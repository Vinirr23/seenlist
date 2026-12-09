import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@/lib/auth/AuthProvider";
import {
  STEPS,
  emit,
  emptySeen,
  keyFor,
  listeners,
  loading,
  store,
  waitForReset,
  type TutorialState,
  type TutorialStep,
} from "@/lib/tutorialStore";

export type { TutorialStep } from "@/lib/tutorialStore";

/**
 * TUTORIAL DE BOAS-VINDAS (2026-12-08, mockup A + C aprovado pelo usuário) —
 * marcas guardadas NO APARELHO, uma por usuário (decisão do usuário: nada no backend).
 *
 * Regra (decisão do usuário, 2026-12-08): reaparece A CADA LOGIN, para QUALQUER conta.
 * As marcas são apagadas quando a sessão termina (`SIGNED_OUT`, ver `AuthProvider`) e o
 * carrossel abre de novo no próximo login. Abrir o app já logado não repete. Os focos nas
 * telas vazias seguem só aparecendo quando a tela está de fato vazia.
 *
 * Passos:
 * - `carousel`: carrossel de boas-vindas (rota `/tutorial`);
 * - `series` / `movies`: foco no botão "Explorar séries/filmes" do estado vazio;
 * - `lists`: foco no cartão "Criar sua primeira lista" do Perfil.
 * Cada foco só aparece depois do carrossel ter sido visto/pulado, e some pra sempre
 * assim que a pessoa toca (no botão/cartão ou fora).
 */
async function ensureLoaded(userId: string): Promise<void> {
  await waitForReset();
  if (store.get(userId)?.loaded) return;
  let pending = loading.get(userId);
  if (!pending) {
    pending = (async () => {
      const next: TutorialState = { loaded: true, eligible: null, seen: emptySeen() };
      try {
        const pairs = await AsyncStorage.multiGet([
          keyFor(userId, "eligible"),
          ...STEPS.map((step) => keyFor(userId, `seen:${step}`)),
        ]);
        const values = new Map(pairs);
        const eligible = values.get(keyFor(userId, "eligible"));
        next.eligible = eligible === "1" ? true : eligible === "0" ? false : null;
        for (const step of STEPS) next.seen[step] = values.get(keyFor(userId, `seen:${step}`)) === "1";
      } catch (error) {
        // Sem leitura confiável, melhor não mostrar nada do que repetir o tutorial a cada abertura.
        console.error("[firstRunTutorial] Falha ao ler as marcas do tutorial.", error);
        next.eligible = false;
      }
      store.set(userId, next);
      emit();
    })().finally(() => loading.delete(userId));
    loading.set(userId, pending);
  }
  await pending;
}

async function persist(userId: string, name: string, value: string) {
  try {
    await AsyncStorage.setItem(keyFor(userId, name), value);
  } catch (error) {
    console.error("[firstRunTutorial] Falha ao gravar a marca do tutorial.", error);
  }
}

export function useFirstRunTutorial() {
  const { session } = useAuth();
  const userId = session?.user?.id;
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!userId) return;
    const listener = () => setTick((n) => n + 1);
    listeners.add(listener);
    void ensureLoaded(userId);
    return () => {
      listeners.delete(listener);
    };
  }, [userId]);

  const state = userId ? store.get(userId) : undefined;

  /** Decide a elegibilidade uma única vez (primeira carga da biblioteca). */
  const decideEligibility = useCallback(
    (libraryIsEmpty: boolean) => {
      if (!userId) return;
      const current = store.get(userId);
      if (!current?.loaded || current.eligible !== null) return;
      current.eligible = libraryIsEmpty;
      emit();
      void persist(userId, "eligible", libraryIsEmpty ? "1" : "0");
    },
    [userId]
  );

  const markSeen = useCallback(
    (step: TutorialStep) => {
      if (!userId) return;
      const current = store.get(userId);
      if (!current || current.seen[step]) return;
      current.seen[step] = true;
      emit();
      void persist(userId, `seen:${step}`, "1");
    },
    [userId]
  );

  const eligible = state?.eligible === true;
  const seen = state?.seen ?? emptySeen();

  return {
    ready: !!state?.loaded,
    decided: state?.eligible !== null && state?.eligible !== undefined,
    eligible,
    seen,
    /** Foco de um estado vazio só entra depois do carrossel (visto ou pulado) e uma única vez. */
    shouldSpotlight: (step: Exclude<TutorialStep, "carousel">) => !!state?.loaded && eligible && seen.carousel && !seen[step],
    decideEligibility,
    markSeen,
  };
}
