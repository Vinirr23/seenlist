import { useEffect } from "react";
import { View, StyleSheet } from "react-native";
import { Image } from "expo-image";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSegments } from "expo-router";
import { useChristmas } from "./ChristmasProvider";

/**
 * Neve caindo devagar, em 2 camadas (mockup aprovado em 2026-12-05):
 * flocos grandes (mais rápidos) e flocos pequenos (mais lentos, mais
 * suaves) — profundidade de paralaxe.
 *
 * Como funciona (barato de propósito):
 * - cada camada é uma coluna de 4 cópias do MESMO PNG (tile 390×390,
 *   desenhado pra emendar na vertical, `assets/images/snow-*.png`);
 * - UMA animação de `translateY` por camada (linear, em loop) na thread
 *   de UI do Reanimated: anda exatamente 1 tile e recomeça — como o
 *   tile emenda, o salto é invisível;
 * - overlay `pointerEvents="none"` (nunca rouba toque) e FORA do
 *   `BlurTargetView`: nada animado entra no alvo de desfoque do vidro
 *   (ver `Glass.tsx`), então o blur não é refeito a cada quadro.
 *
 * Só aparece nas 5 abas principais (`segments[0] === "(tabs)"`) e só
 * na temporada (ver `lib/season.ts`). Por pedido do usuário NÃO há
 * exceção pra "reduzir movimento" do sistema: a neve cai sempre.
 */

const TILE = 390;
const TILES_PER_LAYER = 4; // 4 × 390 = 1560 px: cobre telas altas (até ~1170 px) + 1 tile de deslocamento
const SNOW_LARGE = require("@/assets/images/snow-large.png");
const SNOW_SMALL = require("@/assets/images/snow-small.png");

function SnowLayer({ source, durationMs, opacity }: { source: number; durationMs: number; opacity: number }) {
  const y = useSharedValue(-TILE);
  useEffect(() => {
    y.value = -TILE;
    y.value = withRepeat(withTiming(0, { duration: durationMs, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(y);
  }, [y, durationMs]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  return (
    <Animated.View style={[styles.layer, { opacity }, style]}>
      {Array.from({ length: TILES_PER_LAYER }, (_, i) => (
        <Image key={i} source={source} style={styles.tile} contentFit="fill" />
      ))}
    </Animated.View>
  );
}

export function ChristmasSnow() {
  const { active } = useChristmas();
  const segments = useSegments();
  if (!active || segments[0] !== "(tabs)") return null;
  return (
    <View pointerEvents="none" style={styles.overlay}>
      {/* grandes: 390 px em 26 s (~15 px/s); pequenos: 390 px em 55 s (~7 px/s) — mesmas velocidades do mockup */}
      <SnowLayer source={SNOW_SMALL} durationMs={55000} opacity={0.75} />
      <SnowLayer source={SNOW_LARGE} durationMs={26000} opacity={0.9} />
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    overflow: "hidden",
  },
  layer: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    height: TILE * TILES_PER_LAYER,
  },
  tile: {
    width: "100%",
    height: TILE,
  },
});
