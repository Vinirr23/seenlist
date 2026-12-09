import { useEffect } from "react";
import {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

/**
 * Linha do tempo em loop (0 → 1) das cenas do carrossel. Só roda enquanto o slide está ativo;
 * com "reduzir movimento" ligado fica parada no quadro final.
 */
export function useLoop(durationMs: number, active: boolean): SharedValue<number> {
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  useEffect(() => {
    cancelAnimation(progress);
    if (reduceMotion) {
      progress.value = 0.99;
      return;
    }
    progress.value = 0;
    if (!active) return;
    progress.value = withRepeat(withTiming(1, { duration: durationMs, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(progress);
  }, [active, durationMs, reduceMotion, progress]);
  return progress;
}

/** 0 antes de `a`, sobe linear até 1 em `b`, fica em 1. */
export function seg(p: number, a: number, b: number): number {
  "worklet";
  return interpolate(p, [a, b], [0, 1], Extrapolation.CLAMP);
}
