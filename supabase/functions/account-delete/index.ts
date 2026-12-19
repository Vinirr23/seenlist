// supabase/functions/account-delete/index.ts
//
// SeenList Premium — exclusão de conta iniciada no app (N5).
//
// POST { confirm: true }   (Authorization: JWT do usuário; verify_jwt = true)
//
// Ordem (decisões aprovadas N1–N3, B1–B3, NT1):
//   1. Lê as assinaturas do usuário em `premium_entitlements`.
//   2. Google (N1): cancela cobranças futuras (STOP_PAYMENTS, sem revogar/
//      reembolsar) e CONFIRMA relendo a API. Falha => segue (N2) com aviso.
//   3. Apple (N3): nada é cancelado aqui; o app orienta o cancelamento manual.
//      Nunca se afirma "cancelada" sem confirmação confiável da Apple.
//   4. Storage (B3): remove tudo sob `<uid>/` em avatars, comment-images,
//      post-images e relista até zerar. Falha => ABORTA (conta preservada,
//      pode repetir).
//   5. RPC `delete_account_data` (B1, B2, NT1, premium_entitlements, conta),
//      uma transação com verificação final.
//
// Resposta separa os três estados: conta, dados sob controle do SeenList e
// arquivos externos (Drive — tratados só pelo app; nunca declarados aqui).

import { CORS_HEADERS, json } from "../_shared/iap/common.ts";
import {
  cancelGoogleSubscription,
  fetchGoogleSubscription,
  googleConfigured,
  googleStopsRenewing,
} from "../_shared/iap/google.ts";
import { adminClient, type Admin } from "../_shared/iap/store.ts";

const BUCKETS = ["avatars", "comment-images", "post-images"] as const;
const LIVE = new Set(["active", "grace", "billing_retry", "paused"]);

type GoogleOutcome = "none" | "stopped" | "failed";

async function listAll(admin: Admin, bucket: string, prefix: string, depth = 0): Promise<string[]> {
  const out: string[] = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await admin.storage.from(bucket).list(prefix, { limit: 1000, offset });
    if (error) throw new Error(`list ${bucket}: ${error.message}`);
    if (!data || data.length === 0) break;
    for (const item of data) {
      const path = `${prefix}/${item.name}`;
      // Pastas aparecem sem `id`.
      if (item.id == null && depth < 5) out.push(...(await listAll(admin, bucket, path, depth + 1)));
      else if (item.id != null) out.push(path);
    }
    if (data.length < 1000) break;
    offset += 1000;
  }
  return out;
}

async function purgeStorage(admin: Admin, uid: string): Promise<number> {
  let removed = 0;
  for (const bucket of BUCKETS) {
    for (let round = 0; round < 20; round++) {
      const files = await listAll(admin, bucket, uid);
      if (files.length === 0) break;
      for (let i = 0; i < files.length; i += 100) {
        const { error } = await admin.storage.from(bucket).remove(files.slice(i, i + 100));
        if (error) throw new Error(`remove ${bucket}: ${error.message}`);
        removed += Math.min(100, files.length - i);
      }
      if (round === 19) throw new Error(`storage ${bucket}: não zerou`);
    }
    if ((await listAll(admin, bucket, uid)).length > 0) throw new Error(`storage ${bucket}: restou conteúdo`);
  }
  return removed;
}

async function stopGoogle(rows: Array<{ platform: string; store_ref: string; status: string }>): Promise<GoogleOutcome> {
  const live = rows.filter((r) => r.platform === "google" && LIVE.has(r.status));
  if (live.length === 0) return "none";
  if (!googleConfigured()) return "failed";
  let outcome: GoogleOutcome = "stopped";
  for (const r of live) {
    try {
      const before = await fetchGoogleSubscription(r.store_ref);
      if (!googleStopsRenewing(before)) await cancelGoogleSubscription(r.store_ref);
      const after = await fetchGoogleSubscription(r.store_ref);
      if (!googleStopsRenewing(after)) outcome = "failed"; // sem confirmação => não afirmar
    } catch (e) {
      console.warn("[account-delete] google:", (e as Error).message);
      outcome = "failed";
    }
  }
  return outcome;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ ok: false, code: "method_not_allowed" }, 405);

  try {
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!jwt) return json({ ok: false, code: "unauthenticated" }, 401);
    const admin = adminClient();
    const { data: userData, error: userError } = await admin.auth.getUser(jwt);
    if (userError || !userData.user) return json({ ok: false, code: "unauthenticated" }, 401);
    const uid = userData.user.id.toLowerCase();

    let body: { confirm?: boolean } = {};
    try {
      body = await req.json();
    } catch { /* corpo vazio => não confirmado */ }
    if (body.confirm !== true) return json({ ok: false, code: "confirmation_required" }, 400);

    // 1. Assinaturas do usuário (lidas ANTES de a linha ser removida).
    const { data: rows, error: rowsError } = await admin
      .from("premium_entitlements")
      .select("platform, store_ref, status")
      .eq("user_id", uid);
    if (rowsError) {
      console.error("[account-delete] read entitlements:", rowsError.message);
      return json({ ok: false, code: "read_failed" }, 500);
    }
    const subs = (rows ?? []) as Array<{ platform: string; store_ref: string; status: string }>;

    // 2. Google (N1/N2) e 3. Apple (N3).
    const google = await stopGoogle(subs);
    const appleManual = subs.some((r) => r.platform === "apple" && LIVE.has(r.status));

    // 4. Storage (B3): falha aborta, conta preservada.
    try {
      await purgeStorage(admin, uid);
    } catch (e) {
      console.error("[account-delete] storage:", (e as Error).message);
      return json({ ok: false, code: "storage_cleanup_failed", subscription: { google, appleManual } }, 500);
    }

    // 5. Dados + conta, numa transação com verificação.
    const { data: counts, error: rpcError } = await admin.rpc("delete_account_data", { p_uid: uid });
    if (rpcError) {
      console.error("[account-delete] rpc:", rpcError.message);
      return json({ ok: false, code: "data_cleanup_failed", subscription: { google, appleManual } }, 500);
    }

    return json({
      ok: true,
      accountDeleted: true,
      seenlistDataDeleted: true,
      subscription: { google, appleManual },
      counts,
    });
  } catch (e) {
    console.error("[account-delete] unexpected:", (e as Error).message);
    return json({ ok: false, code: "internal_error" }, 500);
  }
});
