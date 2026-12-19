import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, Linking, Platform } from "react-native";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { ANDROID_PACKAGE, MANAGE_SUBSCRIPTIONS_URL, type PremiumPlan } from "./products";
import { premiumText, type PremiumStringKey } from "./strings";
import {
  addPurchaseListeners,
  IAP_ERROR_USER_CANCELLED,
  isIapAvailable,
  listStorePurchases,
  loadPlanOptions,
  openStoreSubscriptions,
  startPurchase,
  verifyAndFinish,
  type PlanOption,
  type VerifyResult,
} from "./iapClient";

/**
 * SeenList Premium — estado Premium do usuário + fluxo de compra.
 *
 * FONTE ÚNICA: o Supabase. `isPremium` vem da função `is_premium()` e os
 * detalhes (plano, validade, renovação) de `premium_entitlements` (RLS: o
 * usuário só lê as próprias linhas). O cliente nunca escreve nada disso.
 */

export type EntitlementInfo = {
  productId: string;
  plan: PremiumPlan;
  status: string;
  expiresAt: string | null;
  autoRenew: boolean;
};

export type PurchasePhase = "idle" | "purchasing" | "verifying" | "restoring";

type PremiumContextValue = {
  /** Premium vigente (lido do Supabase). */
  isPremium: boolean;
  /** Primeira leitura ainda em andamento — não mostrar o paywall nesse intervalo. */
  loading: boolean;
  /** Assinatura mais relevante do usuário (vigente ou a mais recente). */
  entitlement: EntitlementInfo | null;
  iapAvailable: boolean;
  plans: PlanOption[];
  plansLoading: boolean;
  phase: PurchasePhase;
  /** Mensagem pronta (já traduzida) para mostrar na tela; null = nada. */
  message: { kind: "info" | "success" | "error"; text: string } | null;
  refresh: () => Promise<void>;
  loadPlans: () => Promise<void>;
  buy: (plan: PremiumPlan) => Promise<void>;
  restore: () => Promise<void>;
  manage: () => Promise<void>;
  clearMessage: () => void;
};

const PremiumContext = createContext<PremiumContextValue | null>(null);

export function PremiumProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const { locale } = useTranslation();
  const userId = session?.user?.id ?? null;

  const [isPremium, setIsPremium] = useState(false);
  const [loading, setLoading] = useState(true);
  const [entitlement, setEntitlement] = useState<EntitlementInfo | null>(null);
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [phase, setPhase] = useState<PurchasePhase>("idle");
  const [message, setMessage] = useState<PremiumContextValue["message"]>(null);

  const iapAvailable = isIapAvailable();
  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;
  const isPremiumRef = useRef(false);
  const recoveredFor = useRef<string | null>(null);

  const say = useCallback(
    (kind: "info" | "success" | "error", key: PremiumStringKey) => setMessage({ kind, text: premiumText(locale, key) }),
    [locale]
  );

  const refresh = useCallback(async () => {
    const uid = userIdRef.current;
    if (!uid) {
      setIsPremium(false);
      isPremiumRef.current = false;
      setEntitlement(null);
      setLoading(false);
      return;
    }
    try {
      const [{ data: premium }, { data: rows }] = await Promise.all([
        supabase.rpc("is_premium"),
        supabase
          .from("premium_entitlements")
          .select("product_id, plan, status, expires_at, auto_renew")
          .eq("user_id", uid)
          .order("updated_at", { ascending: false })
          .limit(5),
      ]);
      if (userIdRef.current !== uid) return; // conta trocou durante a consulta
      const entitled = premium === true;
      setIsPremium(entitled);
      isPremiumRef.current = entitled;

      const list = (rows ?? []) as { product_id: string; plan: PremiumPlan; status: string; expires_at: string | null; auto_renew: boolean }[];
      const best = list.find((r) => r.status === "active" || r.status === "grace") ?? list[0] ?? null;
      setEntitlement(
        best
          ? { productId: best.product_id, plan: best.plan, status: best.status, expiresAt: best.expires_at, autoRenew: best.auto_renew }
          : null
      );
    } catch {
      /* mantém o último estado conhecido */
    } finally {
      setLoading(false);
    }
  }, []);

  const handleResult = useCallback(
    async (result: VerifyResult, source: "purchase" | "restore" | "recover") => {
      if (result.kind === "granted") {
        await refresh();
        if (source !== "recover") say("success", source === "restore" ? "restoreOk" : "purchaseOk");
      } else if (result.kind === "pending") {
        say("info", "pendingStore");
      } else if (source === "recover") {
        // recuperação silenciosa: sem mensagem para o usuário
      } else if (result.kind === "not_linked") {
        say("error", "notLinked");
      } else if (result.kind === "retry") {
        say("error", "retry");
      } else if (result.kind === "invalid") {
        say("error", "invalid");
      }
    },
    [refresh, say]
  );

  // Estado Premium: ao entrar, ao trocar de conta e ao voltar ao primeiro plano.
  useEffect(() => {
    setLoading(true);
    setMessage(null);
    recoveredFor.current = null;
    void refresh();
  }, [userId, refresh]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  // Listeners da loja (compra concluída fora do fluxo da tela, pendente, etc.).
  useEffect(() => {
    if (!userId || !iapAvailable) return;
    let cancelled = false;
    let remove: (() => void) | null = null;

    void (async () => {
      remove = addPurchaseListeners(
        async (purchase) => {
          if (cancelled || !userIdRef.current) return;
          setPhase((p) => (p === "purchasing" ? "verifying" : p));
          const result = await verifyAndFinish(purchase);
          setPhase("idle");
          await handleResult(result, "purchase");
        },
        (error) => {
          setPhase("idle");
          if (error?.code === IAP_ERROR_USER_CANCELLED) return;
          say("error", "genericError");
        }
      );

      // Recuperação (1x por conta/sessão): compra paga que o servidor ainda não
      // registrou. Só roda se o usuário ainda não é Premium — não gera chamadas
      // a cada abertura para quem já assina.
      if (recoveredFor.current !== userId) {
        recoveredFor.current = userId;
        try {
          await refresh();
          if (cancelled || isPremiumRef.current) return;
          const purchases = await listStorePurchases({ restore: false });
          for (const purchase of purchases) {
            if (cancelled) return;
            await handleResult(await verifyAndFinish(purchase), "recover");
          }
        } catch {
          /* silencioso */
        }
      }
    })();

    return () => {
      cancelled = true;
      remove?.();
    };
  }, [userId, iapAvailable, handleResult, refresh, say]);

  const loadPlans = useCallback(async () => {
    if (!iapAvailable) return;
    setPlansLoading(true);
    try {
      setPlans(await loadPlanOptions());
    } catch {
      setPlans([]);
    } finally {
      setPlansLoading(false);
    }
  }, [iapAvailable]);

  const buy = useCallback(
    async (plan: PremiumPlan) => {
      const uid = userIdRef.current;
      const option = plans.find((p) => p.plan === plan);
      if (!uid || !option || phase !== "idle") return;
      setMessage(null);
      setPhase("purchasing");
      try {
        await startPurchase(option, uid);
        // O resultado chega pelo listener; `phase` volta a "idle" lá.
      } catch (error) {
        setPhase("idle");
        const code = (error as { code?: string } | null)?.code;
        if (code !== IAP_ERROR_USER_CANCELLED) say("error", "genericError");
      }
    },
    [plans, phase, say]
  );

  const restore = useCallback(async () => {
    if (!userIdRef.current || phase !== "idle") return;
    setMessage(null);
    setPhase("restoring");
    try {
      const purchases = await listStorePurchases({ restore: true });
      if (purchases.length === 0) {
        say("info", "restoreNone");
        return;
      }
      let last: VerifyResult = { kind: "invalid" };
      for (const purchase of purchases) {
        last = await verifyAndFinish(purchase);
        if (last.kind === "granted") break;
      }
      await handleResult(last, "restore");
    } catch {
      say("error", "retry");
    } finally {
      setPhase("idle");
    }
  }, [phase, handleResult, say]);

  const manage = useCallback(async () => {
    const opened = await openStoreSubscriptions(entitlement?.productId ?? null, ANDROID_PACKAGE);
    if (!opened) {
      await Linking.openURL(MANAGE_SUBSCRIPTIONS_URL[Platform.OS === "ios" ? "ios" : "android"]);
    }
  }, [entitlement]);

  const value = useMemo<PremiumContextValue>(
    () => ({
      isPremium,
      loading,
      entitlement,
      iapAvailable,
      plans,
      plansLoading,
      phase,
      message,
      refresh,
      loadPlans,
      buy,
      restore,
      manage,
      clearMessage: () => setMessage(null),
    }),
    [isPremium, loading, entitlement, iapAvailable, plans, plansLoading, phase, message, refresh, loadPlans, buy, restore, manage]
  );

  return <PremiumContext.Provider value={value}>{children}</PremiumContext.Provider>;
}

export function usePremium(): PremiumContextValue {
  const ctx = useContext(PremiumContext);
  if (!ctx) throw new Error("usePremium precisa estar dentro de <PremiumProvider>");
  return ctx;
}
