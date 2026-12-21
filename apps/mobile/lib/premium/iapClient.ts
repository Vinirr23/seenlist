import { Platform } from "react-native";
import { supabase } from "@/lib/supabase";
import { PLAN_BY_ID, PREMIUM_SKUS, type PremiumPlan } from "./products";

/**
 * SeenList Premium — camada fina sobre `expo-iap` (6.7.4).
 *
 * Nomes de API conferidos no código real do pacote 6.7.4 (não na doc 3.4):
 *   initConnection, endConnection, fetchProducts, requestPurchase,
 *   finishTransaction, getAvailablePurchases, restorePurchases,
 *   purchaseUpdatedListener, purchaseErrorListener, deepLinkToSubscriptions,
 *   getTransactionJwsIOS.
 *
 * O módulo é carregado de forma PREGUIÇOSA e protegida: se o binário não tiver
 * o módulo nativo (ex.: build antigo, Expo Go), `isIapAvailable()` devolve
 * false e o app segue normal — nada quebra.
 *
 * REGRA CENTRAL: o app NUNCA concede Premium. Ele envia a compra ao servidor
 * (`iap-verify`) e só chama `finishTransaction` quando o servidor confirmar
 * (`ok && finish`).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type IapModule = Record<string, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyPurchase = Record<string, any>;

let cached: IapModule | null | undefined;

function iap(): IapModule | null {
  if (cached !== undefined) return cached;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cached = require("expo-iap") as IapModule;
  } catch {
    cached = null;
  }
  return cached;
}

export function isIapAvailable(): boolean {
  return (Platform.OS === "ios" || Platform.OS === "android") && iap() !== null;
}

export type PlanOption = {
  plan: PremiumPlan;
  sku: string;
  offerToken: string | null;
  displayPrice: string | null;
};

export type VerifyResult =
  | { kind: "granted" }
  | { kind: "pending" }
  | { kind: "not_granted" }
  | { kind: "not_linked" }
  | { kind: "invalid" }
  | { kind: "retry" };

let connecting: Promise<boolean> | null = null;

export async function ensureConnection(): Promise<boolean> {
  const m = iap();
  if (!m) return false;
  if (!connecting) {
    connecting = (async () => {
      try {
        return (await m.initConnection()) === true;
      } catch {
        connecting = null;
        return false;
      }
    })();
  }
  return connecting;
}

export async function loadPlanOptions(): Promise<PlanOption[]> {
  const m = iap();
  if (!m || !(await ensureConnection())) return [];
  const products: AnyPurchase[] = (await m.fetchProducts({ skus: PREMIUM_SKUS, type: "subs" })) ?? [];
  const options: PlanOption[] = [];

  for (const p of products) {
    if (Platform.OS === "ios") {
      const plan = PLAN_BY_ID[p.id];
      if (plan) options.push({ plan, sku: p.id, offerToken: null, displayPrice: p.displayPrice ?? null });
      continue;
    }
    // Android: cada oferta-base (sem `id` de oferta promocional) vira um plano.
    const offers: AnyPurchase[] = p.subscriptionOffers ?? [];
    for (const offer of offers) {
      // No Android o `id` do plano base é o próprio `basePlanId` (openiap: id = offerId ?: basePlanId); só ofertas com `offerId` real são promocionais.
      if (offer.id && offer.id !== offer.basePlanIdAndroid) continue;
      const plan = PLAN_BY_ID[offer.basePlanIdAndroid ?? ""] ?? PLAN_BY_ID[p.id];
      if (!plan || !offer.offerTokenAndroid) continue;
      options.push({
        plan,
        sku: p.id,
        offerToken: offer.offerTokenAndroid,
        displayPrice: offer.displayPrice ?? p.displayPrice ?? null,
      });
    }
  }
  // Um item por plano.
  const seen = new Set<PremiumPlan>();
  return options.filter((o) => (seen.has(o.plan) ? false : (seen.add(o.plan), true)));
}

/** Inicia a compra. O resultado chega pelo listener (`purchaseUpdatedListener`). */
export async function startPurchase(option: PlanOption, userId: string): Promise<void> {
  const m = iap();
  if (!m || !(await ensureConnection())) throw new Error("iap_unavailable");
  const uid = userId.toLowerCase();
  await m.requestPurchase({
    type: "subs",
    request: {
      // iOS: appAccountToken precisa ser UUID — usamos o id do usuário Supabase.
      apple: { sku: option.sku, appAccountToken: uid },
      google: {
        skus: [option.sku],
        subscriptionOffers: option.offerToken ? [{ sku: option.sku, offerToken: option.offerToken }] : undefined,
        obfuscatedAccountId: uid,
      },
    },
  });
}

/** Token que o servidor valida: JWS (iOS) ou purchaseToken (Android). */
async function tokenFor(purchase: AnyPurchase): Promise<string | null> {
  const token: string | null = purchase.purchaseToken ?? null;
  if (Platform.OS === "ios") {
    if (token && token.split(".").length === 3) return token;
    // Plano B documentado no código: JWS da transação pelo SKU.
    try {
      const jws = await iap()?.getTransactionJwsIOS?.(purchase.productId);
      if (typeof jws === "string" && jws.split(".").length === 3) return jws;
    } catch {
      /* cai no retorno nulo */
    }
    return null;
  }
  return token;
}

const inFlight = new Set<string>();

/**
 * Envia a compra ao servidor e, só se ele confirmar, finaliza na loja.
 * Idempotente: chamadas repetidas para a mesma transação são ignoradas
 * enquanto uma está em andamento (e o servidor também é idempotente).
 */
export async function verifyAndFinish(purchase: AnyPurchase): Promise<VerifyResult> {
  const m = iap();
  if (!m) return { kind: "retry" };
  if (purchase.purchaseState === "pending") return { kind: "pending" };
  if (!PLAN_BY_ID[purchase.productId]) return { kind: "invalid" };

  const key = String(purchase.transactionId ?? purchase.id ?? purchase.purchaseToken ?? purchase.productId);
  if (inFlight.has(key)) return { kind: "retry" };
  inFlight.add(key);

  try {
    const token = await tokenFor(purchase);
    if (!token) return { kind: "invalid" };

    const { data, error } = await supabase.functions.invoke("iap-verify", {
      body: { platform: Platform.OS === "ios" ? "ios" : "android", token },
    });
    if (error) return { kind: "retry" };

    if (!data?.ok) {
      if (data?.code === "purchase_not_linked") return { kind: "not_linked" };
      if (data?.retry) return { kind: "retry" };
      return { kind: "invalid" };
    }
    if (data.pending) return { kind: "pending" };
    if (!data.finish) return { kind: "not_granted" };

    await m.finishTransaction({ purchase, isConsumable: false });
    return { kind: "granted" };
  } catch {
    return { kind: "retry" };
  } finally {
    inFlight.delete(key);
  }
}

export function addPurchaseListeners(
  onPurchase: (purchase: AnyPurchase) => void,
  onError: (error: { code?: string; message?: string }) => void
): () => void {
  const m = iap();
  if (!m) return () => {};
  const subs = [m.purchaseUpdatedListener(onPurchase), m.purchaseErrorListener(onError)];
  return () => subs.forEach((s) => s?.remove?.());
}

/** Compras que a loja ainda considera do usuário (restauração / recuperação). */
export async function listStorePurchases(options: { restore: boolean }): Promise<AnyPurchase[]> {
  const m = iap();
  if (!m || !(await ensureConnection())) return [];
  if (options.restore) {
    try {
      await m.restorePurchases(); // iOS: sincroniza com a App Store (pode pedir login Apple)
    } catch {
      /* segue para a consulta local */
    }
  }
  return ((await m.getAvailablePurchases()) as AnyPurchase[]).filter((p) => !!PLAN_BY_ID[p.productId]);
}

export async function openStoreSubscriptions(productId: string | null, androidPackage: string): Promise<boolean> {
  const m = iap();
  if (!m) return false;
  try {
    await m.deepLinkToSubscriptions({ skuAndroid: productId ?? undefined, packageNameAndroid: androidPackage });
    return true;
  } catch {
    return false;
  }
}

export const IAP_ERROR_USER_CANCELLED = "user-cancelled";
