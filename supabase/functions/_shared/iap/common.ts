// supabase/functions/_shared/iap/common.ts
//
// Tipos e utilitários compartilhados por `iap-verify` e `iap-notify`.
// Nenhum segredo é logado nem devolvido ao cliente.

export type Platform = "apple" | "google";
export type Plan = "monthly" | "annual";
export type EntStatus =
  | "active"
  | "grace"
  | "billing_retry"
  | "paused"
  | "pending"
  | "expired"
  | "revoked"
  | "refunded";

/** Estado normalizado de uma assinatura, independente da loja. */
export interface NormalizedSubscription {
  platform: Platform;
  /** Apple: originalTransactionId. Google: purchaseToken. */
  storeRef: string;
  productId: string;
  plan: Plan;
  status: EntStatus;
  expiresAt: Date | null;
  autoRenew: boolean;
  environment: "production" | "sandbox";
  /** Identificador da transação/pedido mais recente (informativo). */
  latestTransaction: string | null;
  /** Momento do evento na loja — ordena eventos fora de ordem. */
  eventAt: Date;
  /** Identificador de conta embutido na compra (appAccountToken / obfuscatedExternalAccountId). */
  accountRef: string | null;
}

/**
 * Mapa de identificadores de produto → plano.
 *
 * PENDÊNCIA DE CONFIGURAÇÃO: os IDs reais criados nas lojas precisam ser
 * conferidos. Podem ser sobrescritos sem alterar código pelo segredo
 * `IAP_PRODUCT_PLANS` (JSON, ex.: {"id_mensal":"monthly","id_anual":"annual"}).
 * No Google, aceita tanto o ID da assinatura quanto o `basePlanId`.
 */
const DEFAULT_PRODUCT_PLANS: Record<string, Plan> = {
  seenlist_premium_monthly: "monthly",
  seenlist_premium_annual: "annual",
};

export function planForProduct(...ids: Array<string | null | undefined>): Plan | null {
  let map = DEFAULT_PRODUCT_PLANS;
  const raw = Deno.env.get("IAP_PRODUCT_PLANS");
  if (raw) {
    try {
      map = JSON.parse(raw) as Record<string, Plan>;
    } catch {
      console.error("[iap] IAP_PRODUCT_PLANS inválido (JSON)");
    }
  }
  for (const id of ids) {
    if (id && map[id]) return map[id];
  }
  return null;
}

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

// ---- base64 / base64url ------------------------------------------------

export function b64urlToBytes(input: string): Uint8Array {
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64ToBytes(input: string): Uint8Array {
  const bin = atob(input);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function textToB64url(text: string): string {
  return bytesToB64url(new TextEncoder().encode(text));
}

/** Comparação em tempo constante de strings (segredos). */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const len = Math.max(ea.length, eb.length);
  for (let i = 0; i < len; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Chave privada em segredo de ambiente pode vir com "\n" literais (linha única). */
export function normalizePem(raw: string): string {
  return raw.replace(/\\n/g, "\n").trim();
}

export function pemToDer(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  return b64ToBytes(body);
}
