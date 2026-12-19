// supabase/functions/_shared/iap/apple.ts
//
// Verificação de transações e notificações da Apple (StoreKit 2 / App Store
// Server Notifications V2). Tudo é JWS ES256 com cadeia x5c.
//
// COMO A AUTENTICIDADE É PROVADA (sem confiar no cliente):
//   1. header.alg precisa ser exatamente "ES256" (rejeita none/HS256).
//   2. header.x5c = [folha, intermediário, raiz] (DER em base64).
//   3. cada certificado é assinado pelo seguinte (X509Certificate.verify).
//   4. a RAIZ precisa ter o SHA-256 igual a `APPLE_ROOT_CA_G3_SHA256`
//      (segredo obrigatório — pinning; sem ele, nada é aceito).
//   5. validade dos certificados conferida na data de assinatura do payload.
//   6. a assinatura do JWS é verificada com a chave pública da folha
//      (WebCrypto ECDSA P-256, formato r‖s de 64 bytes).
//   7. bundleId do payload precisa ser o do app.
//
// Mesmos passos validados no Spike 2 (22/22 em Node, Bun e Deno 2.9.9 com
// PKI de teste). NÃO foi testado com um JWS real da Apple (pendência).

import { Buffer } from "node:buffer";
import { X509Certificate } from "node:crypto";
import {
  b64ToBytes,
  b64urlToBytes,
  bytesToB64url,
  normalizePem,
  pemToDer,
  planForProduct,
  textToB64url,
  type EntStatus,
  type NormalizedSubscription,
} from "./common.ts";

export interface AppleTransactionPayload {
  transactionId: string;
  originalTransactionId: string;
  bundleId: string;
  productId: string;
  purchaseDate?: number;
  expiresDate?: number;
  type?: string;
  appAccountToken?: string;
  environment?: "Sandbox" | "Production";
  revocationDate?: number;
  revocationReason?: number;
  signedDate?: number;
  inAppOwnershipType?: string;
}

export interface AppleRenewalPayload {
  autoRenewStatus?: number;
  isInBillingRetryPeriod?: boolean;
  gracePeriodExpiresDate?: number;
  expirationIntent?: number;
  signedDate?: number;
}

export interface AppleNotificationPayload {
  notificationType: string;
  subtype?: string;
  notificationUUID: string;
  signedDate?: number;
  data?: {
    environment?: string;
    bundleId?: string;
    signedTransactionInfo?: string;
    signedRenewalInfo?: string;
  };
}

export class AppleVerifyError extends Error {
  constructor(public code: string, message?: string) {
    super(message ?? code);
  }
}

function bundleId(): string {
  return Deno.env.get("APPLE_BUNDLE_ID") ?? "com.seenlist.ios";
}

function pinnedRootFingerprint(): string {
  const raw = Deno.env.get("APPLE_ROOT_CA_G3_SHA256");
  if (!raw) throw new AppleVerifyError("apple_root_not_configured");
  return raw.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function certDate(value: string): number {
  return Date.parse(value);
}

async function verifyJws<T>(jws: string): Promise<T> {
  const parts = jws.split(".");
  if (parts.length !== 3) throw new AppleVerifyError("jws_malformed");

  let header: { alg?: string; x5c?: string[] };
  let payload: T & { signedDate?: number };
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch {
    throw new AppleVerifyError("jws_malformed");
  }

  if (header.alg !== "ES256") throw new AppleVerifyError("jws_bad_alg");
  if (!Array.isArray(header.x5c) || header.x5c.length < 2) {
    throw new AppleVerifyError("jws_no_chain");
  }

  let certs: X509Certificate[];
  try {
    certs = header.x5c.map((c) => new X509Certificate(Buffer.from(b64ToBytes(c))));
  } catch {
    throw new AppleVerifyError("jws_bad_chain");
  }

  // Cada certificado assinado pelo próximo.
  for (let i = 0; i < certs.length - 1; i++) {
    if (!certs[i].verify(certs[i + 1].publicKey)) throw new AppleVerifyError("chain_signature");
  }
  // Raiz: auto-assinada e com fingerprint fixado.
  const root = certs[certs.length - 1];
  if (!root.verify(root.publicKey)) throw new AppleVerifyError("chain_root_not_self_signed");
  const rootFp = root.fingerprint256.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (rootFp !== pinnedRootFingerprint()) throw new AppleVerifyError("chain_root_not_trusted");

  // Validade na data de assinatura (transações antigas assinadas com certificado
  // que já venceu hoje continuam válidas no momento em que foram assinadas).
  const at = typeof payload.signedDate === "number" ? payload.signedDate : Date.now();
  for (const c of certs) {
    if (at < certDate(c.validFrom) || at > certDate(c.validTo)) {
      throw new AppleVerifyError("chain_expired");
    }
  }

  // Assinatura do JWS com a chave da folha.
  const spki = certs[0].publicKey.export({ type: "spki", format: "der" }) as Uint8Array;
  const key = await crypto.subtle.importKey(
    "spki",
    spki,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const sig = b64urlToBytes(parts[2]);
  if (sig.length !== 64) throw new AppleVerifyError("jws_bad_signature_format");
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    sig,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) throw new AppleVerifyError("jws_bad_signature");

  return payload;
}

export async function verifyAppleTransaction(jws: string): Promise<AppleTransactionPayload> {
  const tx = await verifyJws<AppleTransactionPayload>(jws);
  if (tx.bundleId !== bundleId()) throw new AppleVerifyError("bundle_mismatch");
  if (!tx.originalTransactionId || !tx.productId) throw new AppleVerifyError("payload_incomplete");
  return tx;
}

export async function verifyAppleRenewal(jws: string): Promise<AppleRenewalPayload> {
  return await verifyJws<AppleRenewalPayload>(jws);
}

export async function verifyAppleNotification(signedPayload: string): Promise<AppleNotificationPayload> {
  const n = await verifyJws<AppleNotificationPayload>(signedPayload);
  if (!n.notificationUUID || !n.notificationType) throw new AppleVerifyError("payload_incomplete");
  if (n.data?.bundleId && n.data.bundleId !== bundleId()) throw new AppleVerifyError("bundle_mismatch");
  return n;
}

/** Normaliza transação (+ renovação opcional) no estado interno. */
export function normalizeApple(
  tx: AppleTransactionPayload,
  renewal: AppleRenewalPayload | null,
  now: Date = new Date(),
  eventAtOverride?: number,
): NormalizedSubscription | null {
  const plan = planForProduct(tx.productId);
  if (!plan) return null;

  const expiresMs = tx.expiresDate ?? null;
  let status: EntStatus;
  if (tx.revocationDate) {
    // revocationReason 0 = outro motivo, 1 = problema percebido no app. Ambos = sem acesso.
    status = "revoked";
  } else if (expiresMs !== null && expiresMs > now.getTime()) {
    status = "active";
  } else if (renewal?.gracePeriodExpiresDate && renewal.gracePeriodExpiresDate > now.getTime()) {
    status = "grace";
  } else if (renewal?.isInBillingRetryPeriod) {
    status = "billing_retry";
  } else {
    status = "expired";
  }

  const expiresAt =
    status === "grace" && renewal?.gracePeriodExpiresDate
      ? new Date(renewal.gracePeriodExpiresDate)
      : expiresMs !== null
      ? new Date(expiresMs)
      : null;

  return {
    platform: "apple",
    storeRef: tx.originalTransactionId,
    productId: tx.productId,
    plan,
    status,
    expiresAt,
    autoRenew: renewal ? renewal.autoRenewStatus === 1 : status === "active",
    environment: tx.environment === "Sandbox" ? "sandbox" : "production",
    latestTransaction: tx.transactionId ?? null,
    eventAt: new Date(eventAtOverride ?? tx.signedDate ?? tx.purchaseDate ?? Date.now()),
    accountRef: tx.appAccountToken ? tx.appAccountToken.toLowerCase() : null,
  };
}

// ---------------------------------------------------------------------
// App Store Server API (reconciliação). Requer credenciais da Apple:
//   APPLE_IAP_KEY_ID, APPLE_IAP_ISSUER_ID, APPLE_IAP_PRIVATE_KEY (.p8)
// Sem elas a reconciliação da Apple é pulada (reportado, não é erro).
// ---------------------------------------------------------------------

export function appleServerApiConfigured(): boolean {
  return !!(
    Deno.env.get("APPLE_IAP_KEY_ID") &&
    Deno.env.get("APPLE_IAP_ISSUER_ID") &&
    Deno.env.get("APPLE_IAP_PRIVATE_KEY")
  );
}

async function appleApiJwt(): Promise<string> {
  const keyId = Deno.env.get("APPLE_IAP_KEY_ID")!;
  const issuer = Deno.env.get("APPLE_IAP_ISSUER_ID")!;
  const pem = normalizePem(Deno.env.get("APPLE_IAP_PRIVATE_KEY")!);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(pem),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const header = textToB64url(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
  const body = textToB64url(
    JSON.stringify({ iss: issuer, iat: now, exp: now + 600, aud: "appstoreconnect-v1", bid: bundleId() }),
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${header}.${body}`)),
  );
  return `${header}.${body}.${bytesToB64url(sig)}`;
}

/** Estado atual da assinatura segundo a Apple (para reconciliação). */
export async function fetchAppleSubscription(
  originalTransactionId: string,
  environment: "production" | "sandbox",
): Promise<NormalizedSubscription | null> {
  const host = environment === "sandbox"
    ? "https://api.storekit-sandbox.itunes.apple.com"
    : "https://api.storekit.itunes.apple.com";
  const res = await fetch(`${host}/inApps/v1/subscriptions/${encodeURIComponent(originalTransactionId)}`, {
    headers: { Authorization: `Bearer ${await appleApiJwt()}` },
  });
  if (!res.ok) throw new AppleVerifyError(`apple_api_${res.status}`);
  const body = await res.json();
  for (const group of body.data ?? []) {
    for (const last of group.lastTransactions ?? []) {
      if (last.originalTransactionId !== originalTransactionId) continue;
      const tx = await verifyAppleTransaction(last.signedTransactionInfo);
      const renewal = last.signedRenewalInfo ? await verifyAppleRenewal(last.signedRenewalInfo) : null;
      // Reconciliação: o "agora" da consulta é o momento do evento.
      return normalizeApple(tx, renewal, new Date(), Date.now());
    }
  }
  return null;
}
