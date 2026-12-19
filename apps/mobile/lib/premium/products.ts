/**
 * SeenList Premium — identificadores de produto e planos.
 *
 * PENDÊNCIA DE CONFIGURAÇÃO (não é decisão de código): os IDs abaixo são os
 * NOMES ESPERADOS. Precisam ser exatamente os IDs criados no App Store Connect
 * e no Google Play Console. Se forem diferentes, ajustar AQUI e no segredo
 * `IAP_PRODUCT_PLANS` das Edge Functions (mesmo mapa) — nenhum outro arquivo
 * conhece esses IDs.
 *
 * Apple: duas assinaturas no MESMO grupo (mensal e anual).
 * Google: aceita duas assinaturas (um ID por plano) OU uma assinatura com dois
 *   base plans — a tela resolve o plano pelo `basePlanId` ou pelo ID do produto.
 */
export type PremiumPlan = "monthly" | "annual";

export const PLAN_BY_ID: Record<string, PremiumPlan> = {
  seenlist_premium_monthly: "monthly",
  seenlist_premium_annual: "annual",
};

/** SKUs consultados nas lojas (Apple e Google). */
export const PREMIUM_SKUS: string[] = Object.keys(PLAN_BY_ID);

/** Preços de referência (R$) — só exibidos se a loja não devolver o preço local. */
export const FALLBACK_PRICE: Record<PremiumPlan, string> = {
  monthly: "R$ 4,90",
  annual: "R$ 39,90",
};

export const ANDROID_PACKAGE = "com.seenlist.app";

export const MANAGE_SUBSCRIPTIONS_URL = {
  ios: "https://apps.apple.com/account/subscriptions",
  android: "https://play.google.com/store/account/subscriptions",
} as const;
