import { useEffect, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Divulgação do SeenList Premium — estado LOCAL (neste aparelho; não vai pro servidor).
 * - `opens`: quantas vezes o app foi aberto (conta 1 por abertura, na Home/Séries).
 * - `sheetShown`: o sheet de convite já foi mostrado (aparece UMA única vez).
 * - `seenPremium`: a pessoa já abriu o Premium por algum atalho (some o ponto e o "NOVO").
 * - `bannerDismissedAt`: quando fechou o banner do Perfil (volta só depois de 30 dias).
 * Quem já é Premium nunca vê nada disso — essa checagem fica em cada ponto de uso (`usePremium`).
 */
const KEY = "seenlist:premium-promo:v1";
export const PROMO_SHEET_MIN_OPENS = 3;
const BANNER_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

type Persisted = { opens: number; sheetShown: boolean; seenPremium: boolean; bannerDismissedAt: number | null };
type State = Persisted & { ready: boolean };

let state: State = { opens: 0, sheetShown: false, seenPremium: false, bannerDismissedAt: null, ready: false };
const listeners = new Set<() => void>();
let loadPromise: Promise<void> | null = null;
let openRegistered = false;

function emit() {
  listeners.forEach((l) => l());
}

function persist() {
  const { opens, sheetShown, seenPremium, bannerDismissedAt } = state;
  AsyncStorage.setItem(KEY, JSON.stringify({ opens, sheetShown, seenPremium, bannerDismissedAt })).catch(() => {});
}

function load(): Promise<void> {
  if (!loadPromise) {
    loadPromise = AsyncStorage.getItem(KEY)
      .then((raw) => {
        let p: Partial<Persisted> = {};
        try {
          p = raw ? JSON.parse(raw) : {};
        } catch {
          p = {};
        }
        state = {
          opens: Number(p.opens) || 0,
          sheetShown: p.sheetShown === true,
          seenPremium: p.seenPremium === true,
          bannerDismissedAt: typeof p.bannerDismissedAt === "number" ? p.bannerDismissedAt : null,
          ready: true,
        };
      })
      .catch(() => {
        // Sem leitura do armazenamento: assume "já visto" para NÃO incomodar a pessoa por engano.
        state = { opens: 0, sheetShown: true, seenPremium: true, bannerDismissedAt: Date.now(), ready: true };
      })
      .finally(emit);
  }
  return loadPromise;
}

function set(patch: Partial<Persisted>) {
  state = { ...state, ...patch };
  persist();
  emit();
}

/** Conta UMA abertura do app por processo (chamado pela Home/Séries quando há sessão). */
export async function registerAppOpen() {
  await load();
  if (openRegistered) return;
  openRegistered = true;
  set({ opens: state.opens + 1 });
}

export function markSheetShown() {
  if (!state.sheetShown) set({ sheetShown: true });
}

export function markPremiumSeen() {
  if (!state.seenPremium) set({ seenPremium: true });
}

export function dismissBanner() {
  set({ bannerDismissedAt: Date.now() });
}

export function usePremiumPromo() {
  const snap = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state
  );
  useEffect(() => {
    load();
  }, []);
  const bannerHidden = snap.bannerDismissedAt != null && Date.now() - snap.bannerDismissedAt < BANNER_COOLDOWN_MS;
  return { ...snap, bannerHidden };
}
