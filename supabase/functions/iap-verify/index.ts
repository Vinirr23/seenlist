// supabase/functions/iap-verify/index.ts
//
// SeenList Premium — validação de compra feita pelo app.
//
// POST { platform: "ios" | "android", token: string }
//   - ios:     token = JWS da transação (StoreKit 2) — `purchase.purchaseToken`
//   - android: token = purchaseToken do Google Play
//
// Segurança:
//   * `verify_jwt = true` (supabase/config.toml). A conta do usuário vem do
//     JWT validado (`auth.getUser`), NUNCA do corpo da requisição.
//   * Apple: JWS verificado (x5c + raiz fixada + assinatura). O `appAccountToken`
//     da transação assinada precisa ser o id do usuário autenticado.
//   * Google: estado lido da Google Play Developer API. O
//     `obfuscatedExternalAccountId` precisa ser o id do usuário autenticado.
//   * Propriedade permanente (D2): assinatura já vinculada a outra conta
//     nunca é transferida. Mensagem ao cliente é sempre neutra (não revela se
//     existe outra conta).
//   * O cliente só chama `finishTransaction` quando a resposta tiver
//     `ok: true` e `finish: true`.

import { CORS_HEADERS, json, type NormalizedSubscription } from "../_shared/iap/common.ts";
import { AppleVerifyError, normalizeApple, verifyAppleTransaction } from "../_shared/iap/apple.ts";
import {
  fetchGoogleSubscription,
  GoogleVerifyError,
  normalizeGoogle,
  revokeGoogleSubscription,
} from "../_shared/iap/google.ts";
import {
  adminClient,
  applyEvent,
  readEntitlement,
  rowGrantsAccess,
  userExists,
} from "../_shared/iap/store.ts";

const MAX_TOKEN_LENGTH = 16_384;

function notLinked() {
  // Resposta única e neutra para qualquer caso em que a compra não pertence a
  // esta conta (outra conta existente, sem vínculo, conta inexistente…).
  return json({ ok: false, code: "purchase_not_linked", finish: false });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ ok: false, code: "method_not_allowed" }, 405);

  try {
    // 1. Quem está pedindo (JWT validado pelo Auth).
    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "");
    if (!jwt) return json({ ok: false, code: "unauthenticated" }, 401);

    const admin = adminClient();
    const { data: userData, error: userError } = await admin.auth.getUser(jwt);
    if (userError || !userData.user) return json({ ok: false, code: "unauthenticated" }, 401);
    const uid = userData.user.id.toLowerCase();

    // 2. Entrada.
    let body: { platform?: string; token?: string };
    try {
      body = await req.json();
    } catch {
      return json({ ok: false, code: "bad_request" }, 400);
    }
    const token = typeof body.token === "string" ? body.token : "";
    if (!token || token.length > MAX_TOKEN_LENGTH) return json({ ok: false, code: "bad_request" }, 400);
    if (body.platform !== "ios" && body.platform !== "android") {
      return json({ ok: false, code: "bad_request" }, 400);
    }

    // 3. Estado verificado na loja.
    let sub: NormalizedSubscription | null;
    if (body.platform === "ios") {
      const tx = await verifyAppleTransaction(token);
      sub = normalizeApple(tx, null);
    } else {
      const raw = await fetchGoogleSubscription(token);
      sub = normalizeGoogle(token, raw);
      // Compra de Google ainda não vinculada e sem dono: ver G1 abaixo.
      if (sub && (sub.accountRef ?? "").toLowerCase() !== uid) {
        // P1: se o identificador pertence a OUTRA conta existente, jamais revogar.
        const ownedByExisting = sub.accountRef ? await userExists(admin, sub.accountRef) : false;
        if (!ownedByExisting) {
          // G1: sem conta correspondente → reembolso total + revogação (se habilitado).
          const revoked = await revokeGoogleSubscription(token);
          console.warn("[iap-verify] google compra sem vínculo; revogada:", revoked);
        }
        return notLinked();
      }
    }

    if (!sub) return json({ ok: false, code: "unknown_product", finish: false });

    // Apple: vínculo pelo appAccountToken.
    if (sub.platform === "apple" && (sub.accountRef ?? "") !== uid) {
      return notLinked();
    }

    // 4. Escrita atômica e idempotente.
    const outcome = await applyEvent(admin, sub, uid, true);
    if (outcome === "conflict_owner") return notLinked();
    if (outcome === "owner_not_found") return json({ ok: false, code: "internal" }, 500);

    // 5. Estado final (fonte única = banco).
    const row = await readEntitlement(admin, sub.platform, sub.storeRef);
    if (!row || row.user_id !== uid) return notLinked();

    const premium = rowGrantsAccess(row);
    const pending = row.status === "pending";
    console.log("[iap-verify]", sub.platform, outcome, row.status);

    return json({
      ok: true,
      outcome,
      premium,
      pending,
      status: row.status,
      plan: row.plan,
      expiresAt: row.expires_at,
      autoRenew: row.auto_renew,
      // Só confirma na loja (finishTransaction) quando o Premium foi realmente
      // concedido; pendente/expirado não finaliza aqui.
      finish: premium,
    });
  } catch (err) {
    if (err instanceof AppleVerifyError) {
      console.warn("[iap-verify] apple:", err.code);
      return json({ ok: false, code: "invalid_purchase", finish: false });
    }
    if (err instanceof GoogleVerifyError) {
      console.warn("[iap-verify] google:", err.code);
      // Token inexistente = compra inválida; demais = indisponibilidade (cliente tenta de novo).
      if (err.code === "google_token_not_found") {
        return json({ ok: false, code: "invalid_purchase", finish: false });
      }
      return json({ ok: false, code: "store_unavailable", retry: true, finish: false }, 502);
    }
    console.error("[iap-verify] erro inesperado:", err instanceof Error ? err.message : "unknown");
    return json({ ok: false, code: "internal", retry: true, finish: false }, 500);
  }
});

