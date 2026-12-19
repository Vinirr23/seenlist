// supabase/functions/_shared/iap/google.ts
//
// Validação de assinaturas do Google Play via Google Play Developer API
// (`purchases.subscriptionsv2`). A verdade vem SEMPRE da API do Google,
// consultada com credencial de conta de serviço — o `purchaseToken` que o
// app envia nunca é aceito sem essa consulta.
//
// Segredos (Supabase → Edge Functions → Secrets):
//   GOOGLE_PLAY_SERVICE_ACCOUNT_JSON  JSON completo da conta de serviço
//                                     (com permissão no Play Console)
//   GOOGLE_PLAY_PACKAGE_NAME          opcional, padrão com.seenlist.app

import { bytesToB64url, normalizePem, pemToDer, planForProduct, textToB64url } from "./common.ts";
import type { EntStatus, NormalizedSubscription } from "./common.ts";

export class GoogleVerifyError extends Error {
  constructor(public code: string, message?: string) {
    super(message ?? code);
  }
}

export function packageName(): string {
  return Deno.env.get("GOOGLE_PLAY_PACKAGE_NAME") ?? "com.seenlist.app";
}

export function googleConfigured(): boolean {
  return !!Deno.env.get("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON");
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

let cachedToken: { value: string; exp: number } | null = null;

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.exp - 60_000 > Date.now()) return cachedToken.value;

  const raw = Deno.env.get("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON");
  if (!raw) throw new GoogleVerifyError("google_not_configured");
  let sa: ServiceAccount;
  try {
    sa = JSON.parse(raw);
  } catch {
    throw new GoogleVerifyError("google_bad_service_account");
  }

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(normalizePem(sa.private_key)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri ?? "https://oauth2.googleapis.com/token";
  const header = textToB64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = textToB64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    }),
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`)),
  );
  const assertion = `${header}.${claims}.${bytesToB64url(sig)}`;

  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!res.ok) throw new GoogleVerifyError(`google_oauth_${res.status}`);
  const body = await res.json();
  cachedToken = { value: body.access_token, exp: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return cachedToken.value;
}

export interface GoogleSubscriptionV2 {
  subscriptionState?: string;
  startTime?: string;
  latestOrderId?: string;
  acknowledgementState?: string;
  linkedPurchaseToken?: string;
  testPurchase?: Record<string, never>;
  externalAccountIdentifiers?: {
    obfuscatedExternalAccountId?: string;
    obfuscatedExternalProfileId?: string;
  };
  lineItems?: Array<{
    productId?: string;
    expiryTime?: string;
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
    offerDetails?: { basePlanId?: string };
  }>;
}

export async function fetchGoogleSubscription(purchaseToken: string): Promise<GoogleSubscriptionV2> {
  const url =
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName())}` +
    `/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken()}` } });
  if (res.status === 404 || res.status === 410) throw new GoogleVerifyError("google_token_not_found");
  if (!res.ok) throw new GoogleVerifyError(`google_api_${res.status}`);
  return await res.json();
}

/** Normaliza a resposta do Google. Devolve null se o produto não for do Premium. */
export function normalizeGoogle(
  purchaseToken: string,
  sub: GoogleSubscriptionV2,
  eventAt: Date = new Date(),
): NormalizedSubscription | null {
  const line = sub.lineItems?.[0];
  if (!line) return null;
  const plan = planForProduct(line.offerDetails?.basePlanId, line.productId);
  if (!plan || !line.productId) return null;

  const state = sub.subscriptionState ?? "";
  let status: EntStatus;
  switch (state) {
    case "SUBSCRIPTION_STATE_ACTIVE":
    case "SUBSCRIPTION_STATE_CANCELED": // cancelada, mas com acesso até o fim do período
      status = "active";
      break;
    case "SUBSCRIPTION_STATE_IN_GRACE_PERIOD":
      status = "grace";
      break;
    case "SUBSCRIPTION_STATE_ON_HOLD":
      status = "billing_retry";
      break;
    case "SUBSCRIPTION_STATE_PAUSED":
      status = "paused";
      break;
    case "SUBSCRIPTION_STATE_PENDING":
      status = "pending";
      break;
    default: // EXPIRED, PENDING_PURCHASE_CANCELED, desconhecido => sem acesso
      status = "expired";
  }

  return {
    platform: "google",
    storeRef: purchaseToken,
    productId: line.productId,
    plan,
    status,
    expiresAt: line.expiryTime ? new Date(line.expiryTime) : null,
    autoRenew: state === "SUBSCRIPTION_STATE_ACTIVE" && line.autoRenewingPlan?.autoRenewEnabled === true,
    environment: sub.testPurchase ? "sandbox" : "production",
    latestTransaction: sub.latestOrderId ?? null,
    eventAt,
    accountRef: sub.externalAccountIdentifiers?.obfuscatedExternalAccountId ?? null,
  };
}

/**
 * G1 — reembolso total + revogação de compra que não pôde ser vinculada a
 * nenhuma conta. Só executa se IAP_G1_AUTO_REVOKE=1 (padrão: desligado). Com o
 * flag desligado a compra fica sem confirmação e o Google a reembolsa sozinho
 * em 3 dias (regra de acknowledge).
 */
export async function revokeGoogleSubscription(purchaseToken: string): Promise<boolean> {
  if (Deno.env.get("IAP_G1_AUTO_REVOKE") !== "1") return false;
  const url =
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName())}` +
    `/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}:revoke`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ revocationContext: { fullRefund: {} } }),
  });
  if (!res.ok) throw new GoogleVerifyError(`google_revoke_${res.status}`);
  return true;
}


/**
 * N1 — exclusão de conta: interrompe as cobranças futuras da assinatura SEM
 * revogar nem reembolsar (o usuário mantém o já pago até o fim do período).
 * `purchases.subscriptionsv2.cancel` com DEVELOPER_REQUESTED_STOP_PAYMENTS.
 * Lança GoogleVerifyError em qualquer falha; quem chama decide o que fazer (N2).
 */
export async function cancelGoogleSubscription(purchaseToken: string): Promise<void> {
  const url =
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName())}` +
    `/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}:cancel`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ cancellationContext: { cancellationType: "DEVELOPER_REQUESTED_STOP_PAYMENTS" } }),
  });
  if (!res.ok) throw new GoogleVerifyError(`google_cancel_${res.status}`);
}

/** Confirmação independente (releitura na API): a renovação automática está encerrada? */
export function googleStopsRenewing(sub: GoogleSubscriptionV2): boolean {
  const state = sub.subscriptionState ?? "";
  if (state === "SUBSCRIPTION_STATE_CANCELED" || state === "SUBSCRIPTION_STATE_EXPIRED") return true;
  const line = sub.lineItems?.[0];
  return state !== "" && line?.autoRenewingPlan?.autoRenewEnabled === false;
}
