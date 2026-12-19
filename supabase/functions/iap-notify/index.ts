// supabase/functions/iap-notify/index.ts
//
// SeenList Premium — notificações das lojas e reconciliação.
//
//   POST /iap-notify/apple      App Store Server Notifications V2  { signedPayload }
//   POST /iap-notify/google     Google Play RTDN via Pub/Sub push   ?token=<GOOGLE_PUSH_SECRET>
//   POST /iap-notify/reconcile  reconciliação periódica             Authorization: Bearer <RECONCILE_SECRET>
//
// `verify_jwt = false` (as lojas e o cron não têm JWT de usuário do Supabase) —
// por isso CADA rota tem a sua própria prova de autenticidade:
//   * Apple: JWS com cadeia x5c + raiz fixada (ver _shared/iap/apple.ts).
//   * Google: segredo na URL (comparação em tempo constante) E o conteúdo da
//     notificação nunca é usado como verdade — o estado é relido da API do
//     Google com a credencial da conta de serviço.
//   * Reconcile: segredo dedicado (RECONCILE_SECRET), sem service-role no cron.
//
// Regra aprovada: notificação NUNCA cria vínculo. Se a assinatura ainda não
// existe em `premium_entitlements`, a notificação é ignorada (`owner_not_found`)
// e o estado correto chega pelo iap-verify ou pela reconciliação.

import { CORS_HEADERS, json, safeEqual } from "../_shared/iap/common.ts";
import {
  appleServerApiConfigured,
  AppleVerifyError,
  fetchAppleSubscription,
  normalizeApple,
  verifyAppleNotification,
  verifyAppleRenewal,
  verifyAppleTransaction,
} from "../_shared/iap/apple.ts";
import {
  fetchGoogleSubscription,
  googleConfigured,
  GoogleVerifyError,
  normalizeGoogle,
  packageName,
} from "../_shared/iap/google.ts";
import { adminClient, applyEvent, type Admin } from "../_shared/iap/store.ts";

async function alreadyLogged(admin: Admin, id: string): Promise<boolean> {
  const { data, error } = await admin.from("premium_notification_log").select("id").eq("id", id).maybeSingle();
  if (error) throw new Error(`log read: ${error.message}`);
  return !!data;
}

async function writeLog(admin: Admin, id: string, platform: string, outcome: string): Promise<void> {
  const { error } = await admin
    .from("premium_notification_log")
    .upsert({ id, platform, outcome }, { onConflict: "id" });
  if (error) console.error("[iap-notify] log write:", error.message);
}

// ---------------------------------------------------------------- Apple

async function handleApple(req: Request): Promise<Response> {
  let body: { signedPayload?: string };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, code: "bad_request" }, 400);
  }
  if (!body.signedPayload) return json({ ok: false, code: "bad_request" }, 400);

  let notification;
  try {
    notification = await verifyAppleNotification(body.signedPayload);
  } catch (err) {
    if (err instanceof AppleVerifyError) {
      console.warn("[iap-notify/apple] rejeitada:", err.code);
      // 400: Apple não repete indefinidamente uma notificação inválida.
      return json({ ok: false, code: "invalid_notification" }, 400);
    }
    throw err;
  }

  const admin = adminClient();
  if (await alreadyLogged(admin, notification.notificationUUID)) {
    return json({ ok: true, outcome: "duplicate" });
  }

  const txJws = notification.data?.signedTransactionInfo;
  if (!txJws) {
    // TEST e tipos sem transação: nada a aplicar.
    await writeLog(admin, notification.notificationUUID, "apple", "no_transaction");
    return json({ ok: true, outcome: "no_transaction" });
  }

  const tx = await verifyAppleTransaction(txJws);
  const renewalJws = notification.data?.signedRenewalInfo;
  const renewal = renewalJws ? await verifyAppleRenewal(renewalJws) : null;

  const sub = normalizeApple(tx, renewal, new Date(), notification.signedDate);
  if (!sub) {
    await writeLog(admin, notification.notificationUUID, "apple", "unknown_product");
    return json({ ok: true, outcome: "unknown_product" });
  }
  if (notification.notificationType === "REFUND") sub.status = "refunded";

  const outcome = await applyEvent(admin, sub, null, false);
  await writeLog(admin, notification.notificationUUID, "apple", outcome);
  console.log("[iap-notify/apple]", notification.notificationType, notification.subtype ?? "-", outcome);
  return json({ ok: true, outcome });
}

// --------------------------------------------------------------- Google

interface GoogleRtdn {
  packageName?: string;
  eventTimeMillis?: string;
  testNotification?: unknown;
  subscriptionNotification?: { notificationType?: number; purchaseToken?: string; subscriptionId?: string };
  voidedPurchaseNotification?: { purchaseToken?: string; orderId?: string; productType?: number; refundType?: number };
}

async function handleGoogle(req: Request, url: URL): Promise<Response> {
  const secret = Deno.env.get("GOOGLE_PUSH_SECRET");
  const provided = url.searchParams.get("token") ?? "";
  if (!secret || !safeEqual(provided, secret)) return json({ ok: false, code: "unauthorized" }, 401);

  let envelope: { message?: { data?: string; messageId?: string } };
  try {
    envelope = await req.json();
  } catch {
    return json({ ok: false, code: "bad_request" }, 400);
  }
  const messageId = envelope.message?.messageId;
  const data = envelope.message?.data;
  if (!messageId || !data) return json({ ok: false, code: "bad_request" }, 400);

  let rtdn: GoogleRtdn;
  try {
    rtdn = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0))));
  } catch {
    return json({ ok: false, code: "bad_request" }, 400);
  }

  const admin = adminClient();
  if (await alreadyLogged(admin, messageId)) return json({ ok: true, outcome: "duplicate" });

  if (rtdn.packageName && rtdn.packageName !== packageName()) {
    await writeLog(admin, messageId, "google", "other_package");
    return json({ ok: true, outcome: "other_package" });
  }

  const token = rtdn.subscriptionNotification?.purchaseToken ??
    (rtdn.voidedPurchaseNotification?.productType === 1 ? rtdn.voidedPurchaseNotification.purchaseToken : undefined);
  if (!token) {
    await writeLog(admin, messageId, "google", "ignored");
    return json({ ok: true, outcome: "ignored" });
  }

  // A verdade vem da API do Google, não do corpo da notificação.
  const state = await fetchGoogleSubscription(token);
  const sub = normalizeGoogle(token, state);
  if (!sub) {
    await writeLog(admin, messageId, "google", "unknown_product");
    return json({ ok: true, outcome: "unknown_product" });
  }
  if (rtdn.voidedPurchaseNotification?.productType === 1) sub.status = "refunded";

  const outcome = await applyEvent(admin, sub, null, false);
  await writeLog(admin, messageId, "google", outcome);
  console.log("[iap-notify/google]", rtdn.subscriptionNotification?.notificationType ?? "voided", outcome);
  return json({ ok: true, outcome });
}

// ------------------------------------------------------------ Reconcile

const RECONCILE_BATCH = 50;

async function handleReconcile(req: Request): Promise<Response> {
  const secret = Deno.env.get("RECONCILE_SECRET");
  const provided = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !safeEqual(provided, secret)) return json({ ok: false, code: "unauthorized" }, 401);

  const admin = adminClient();
  const horizon = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
  const { data: rows, error } = await admin
    .from("premium_entitlements")
    .select("platform, store_ref, environment")
    .in("status", ["active", "grace", "billing_retry", "pending", "paused"])
    .or(`expires_at.is.null,expires_at.lt.${horizon}`)
    .order("updated_at", { ascending: true })
    .limit(RECONCILE_BATCH);
  if (error) throw new Error(`reconcile select: ${error.message}`);

  const summary: Record<string, number> = { checked: 0, skipped: 0, failed: 0 };
  for (const row of rows ?? []) {
    try {
      let sub = null;
      if (row.platform === "google") {
        if (!googleConfigured()) {
          summary.skipped++;
          continue;
        }
        sub = normalizeGoogle(row.store_ref, await fetchGoogleSubscription(row.store_ref));
      } else {
        if (!appleServerApiConfigured()) {
          summary.skipped++;
          continue;
        }
        sub = await fetchAppleSubscription(row.store_ref, row.environment === "sandbox" ? "sandbox" : "production");
      }
      if (!sub) {
        summary.skipped++;
        continue;
      }
      const outcome = await applyEvent(admin, sub, null, false);
      summary.checked++;
      summary[outcome] = (summary[outcome] ?? 0) + 1;
    } catch (err) {
      summary.failed++;
      console.warn("[iap-notify/reconcile] falha em uma assinatura:", err instanceof Error ? err.message : "unknown");
    }
  }
  console.log("[iap-notify/reconcile]", JSON.stringify(summary));
  return json({ ok: true, ...summary });
}

// ----------------------------------------------------------------- Rota

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ ok: false, code: "method_not_allowed" }, 405);

  const url = new URL(req.url);
  const route = url.pathname.replace(/\/+$/, "").split("/").pop();

  try {
    if (route === "apple") return await handleApple(req);
    if (route === "google") return await handleGoogle(req, url);
    if (route === "reconcile") return await handleReconcile(req);
    return json({ ok: false, code: "not_found" }, 404);
  } catch (err) {
    // 5xx => a loja / Pub/Sub repete a entrega mais tarde.
    const code = err instanceof GoogleVerifyError || err instanceof AppleVerifyError ? err.code : "internal";
    console.error("[iap-notify] erro:", code, err instanceof Error ? err.message : "");
    return json({ ok: false, code }, 500);
  }
});
