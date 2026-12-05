import { memo } from "react";
import { View, StyleSheet } from "react-native";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { useChristmas } from "./ChristmasProvider";

/**
 * Pisca-pisca natalino (mockup aprovado em 2026-12-05): um fio fino com
 * lâmpadas de 4 cores que piscam em sequência (vermelho, amarelo, verde,
 * azul, defasadas em 1/4 de ciclo).
 *
 * Como é desenhado (sem `react-native-svg`, que o app não tem):
 * - lâmpadas são `View` redondas com `boxShadow` (brilho), UMA view por
 *   lâmpada;
 * - as lâmpadas de mesma cor ficam dentro de um único `Animated.View`
 *   (4 grupos), então a piscada custa 4 estilos animados por fio, todos
 *   derivados do MESMO driver (`phase` do `ChristmasProvider`);
 * - quantidade fixa (`BULB_COUNT`) e o excesso é recortado pelo
 *   `overflow: "hidden"` do fio — assim não precisa medir largura
 *   (`onLayout`) nem re-renderizar.
 *
 * Posicionamento: `position: "absolute"`, `pointerEvents="none"` (nunca
 * rouba toque). Quem usa passa `inset` (margem lateral) e `top`.
 * Fora da temporada devolve `null` — nada é montado.
 */

const COLORS = ["#ff4d5e", "#ffc24d", "#3ddc84", "#4dabff"] as const;
const BULB_SPACING = 22;
const BULB_COUNT = 20; // 20 × 22 = 440 px: cobre qualquer largura de celular
const BULB_SIZE = 6;
const STRING_HEIGHT = 10;

function BulbGroup({ phase, index }: { phase: SharedValue<number>; index: number }) {
  const style = useAnimatedStyle(() => {
    // Cosseno defasado em 1/4 de ciclo por cor: 1.0 (aceso) ↔ 0.2 (quase apagado), como o mockup.
    const wave = Math.cos(2 * Math.PI * (phase.value - index * 0.25));
    return { opacity: 0.6 + 0.4 * wave };
  });
  const color = COLORS[index];
  const bulbs = [];
  for (let i = index; i < BULB_COUNT; i += COLORS.length) {
    bulbs.push(
      <View
        key={i}
        style={[
          styles.bulb,
          { left: 6 + i * BULB_SPACING - BULB_SIZE / 2, backgroundColor: color, boxShadow: `0 0 5px 1px ${color}` },
        ]}
      />,
    );
  }
  return <Animated.View style={[StyleSheet.absoluteFill, style]}>{bulbs}</Animated.View>;
}

function ChristmasLightsComponent({ inset = 14, top = -5 }: { inset?: number; top?: number }) {
  const { active, phase } = useChristmas();
  if (!active || !phase) return null;
  return (
    <View pointerEvents="none" style={[styles.string, { left: inset, right: inset, top }]}>
      <View style={styles.wire} />
      {COLORS.map((_, i) => (
        <BulbGroup key={i} phase={phase} index={i} />
      ))}
    </View>
  );
}

export const ChristmasLights = memo(ChristmasLightsComponent);

const styles = StyleSheet.create({
  string: {
    position: "absolute",
    height: STRING_HEIGHT,
    overflow: "hidden",
  },
  wire: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 4,
    height: StyleSheet.hairlineWidth * 2,
    backgroundColor: "rgba(255,255,255,0.28)",
  },
  bulb: {
    position: "absolute",
    top: STRING_HEIGHT / 2 - BULB_SIZE / 2,
    width: BULB_SIZE,
    height: BULB_SIZE,
    borderRadius: BULB_SIZE / 2,
  },
});
