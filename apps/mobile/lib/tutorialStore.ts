import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * ARMAZENAMENTO DO TUTORIAL (2026-12-08) — separado de `firstRunTutorial.ts` para o
 * `AuthProvider` poder limpar as marcas ao sair da conta sem importar o hook (que importa
 * o `AuthProvider`, o que criaria um ciclo de importação).
 *
 * Regra atual (decisão do usuário): o tutorial e as dicas reaparecem A CADA LOGIN, para
 * qualquer conta. Por isso as marcas são apagadas quando a sessão termina (`SIGNED_OUT`).
 */
export type TutorialStep = "carousel" | "series" | "movies" | "lists";

export const STEPS: TutorialStep[] = ["carousel", "series", "movies", "lists"];
// v2: regra nova (reaparece a cada login, qualquer conta). Marcas v1 de testes são ignoradas.
export const PREFIX = "seenlist:tutorial:v2:";

export interface TutorialState {
  loaded: boolean;
  /** null = ainda não decidido. Com a regra "qualquer conta" a série decide `true` na 1ª carga. */
  eligible: boolean | null;
  seen: Record<TutorialStep, boolean>;
}

export const store = new Map<string, TutorialState>();
export const loading = new Map<string, Promise<void>>();
export const listeners = new Set<() => void>();
let resetting: Promise<void> | null = null;

export function emit() {
  listeners.forEach((listener) => listener());
}

export function emptySeen(): Record<TutorialStep, boolean> {
  return { carousel: false, series: false, movies: false, lists: false };
}

export function keyFor(userId: string, name: string) {
  return `${PREFIX}${userId}:${name}`;
}

/** Quem vai ler as marcas espera a limpeza terminar (evita ler marcas velhas num login logo após sair). */
export async function waitForReset(): Promise<void> {
  if (resetting) await resetting;
}

/** Apaga todas as marcas do tutorial (memória + aparelho). Chamada quando a sessão termina. */
export function resetTutorialMarks(): Promise<void> {
  store.clear();
  loading.clear();
  let run: Promise<void> | null = null;
  run = (async () => {
    try {
      const keys = await AsyncStorage.getAllKeys();
      const mine = keys.filter((key) => key.startsWith(PREFIX));
      if (mine.length > 0) await AsyncStorage.multiRemove(mine);
    } catch (error) {
      console.error("[firstRunTutorial] Falha ao limpar as marcas do tutorial.", error);
    } finally {
      if (resetting === run) resetting = null;
    }
  })();
  resetting = run;
  emit();
  return run;
}
