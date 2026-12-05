import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import {
  Easing,
  cancelAnimation,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { isChristmasSeason } from "@/lib/season";

/** Duração de um ciclo de piscada das luzes (igual ao mockup aprovado: 2,4 s). */
export const BLINK_PERIOD_MS = 2400;

type ChristmasContextValue = {
  /** `true` só entre 1º/dez e 6/jan (data local do aparelho). */
  active: boolean;
  /** Fase 0→1 em loop linear; TODAS as luzes derivam a opacidade dela (um único driver pro app inteiro). */
  phase: SharedValue<number> | null;
};

const ChristmasContext = createContext<ChristmasContextValue>({ active: false, phase: null });

export function useChristmas(): ChristmasContextValue {
  return useContext(ChristmasContext);
}

/**
 * Decide se a decoração está ativa e mantém UM driver de animação pras
 * luzes. Fora da temporada o driver nem é iniciado (custo zero).
 *
 * A data é reavaliada quando o app volta pra primeiro plano
 * (`AppState === "active"`): cobre quem deixa o app aberto em segundo
 * plano de um dia pro outro (a decoração acende em 1/dez e apaga em
 * 7/jan sem precisar reabrir o app).
 */
export function ChristmasProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(() => isChristmasSeason());
  const phase = useSharedValue(0);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setActive(isChristmasSeason());
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!active) {
      cancelAnimation(phase);
      return;
    }
    phase.value = 0;
    phase.value = withRepeat(withTiming(1, { duration: BLINK_PERIOD_MS, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(phase);
  }, [active, phase]);

  return <ChristmasContext.Provider value={{ active, phase }}>{children}</ChristmasContext.Provider>;
}
