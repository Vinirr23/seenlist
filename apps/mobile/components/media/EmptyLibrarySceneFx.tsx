import { memo, useCallback, useEffect, useState } from "react";
import { StyleSheet, View, type ImageSourcePropType, type LayoutChangeEvent } from "react-native";
import { useFocusEffect } from "expo-router";
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

/**
 * 2026-12-08 (a pedido — "anime sutilmente a imagem que aparece quando a
 * home não tem nada pra assistir"; opção 3 "Cena viva", aprovada via mockup)
 * — camadas animadas POR CIMA de `empty-library-scene.webp` (que continua uma
 * imagem só, sem alteração): luz da luminária respirando + feixe, leve
 * oscilação da lâmpada, poeira subindo no feixe (7 partículas, como na opção 2), estrelinhas piscando e "z"
 * subindo da cabeça do gato.
 *
 * Todas as posições são frações da largura/altura da cena (a imagem é 3:2 e
 * preenche a caixa inteira), medidas no mockup aprovado. Os brilhos/feixe são
 * PNGs com canal alfa (sem `react-native-svg` no projeto, sem gradiente radial
 * nativo) — por isso entram por OTA, sem build novo. Sem mistura "screen" no RN:
 * a luz é composta por alfa normal, calibrada pra não embaçar a lâmpada.
 *
 * Respeita "reduzir movimento" do sistema (não renderiza nada) e só anima
 * enquanto a tela está em foco (nada rodando em segundo plano).
 */
const GLOW = require("../../assets/images/empty-scene-glow.png") as ImageSourcePropType;
const FLICK = require("../../assets/images/empty-scene-flick.png") as ImageSourcePropType;
const CONE = require("../../assets/images/empty-scene-cone.png") as ImageSourcePropType;
const STAR = require("../../assets/images/empty-scene-star.png") as ImageSourcePropType;

/** Largura em que o mockup foi calibrado — escala deslocamentos e tamanhos em px. */
const REFERENCE_WIDTH = 360;
const ASPECT = 2 / 3;

interface MoteSpec {
  x: number;
  y: number;
  seconds: number;
  delay: number;
  dx: number;
}
const MOTES: readonly MoteSpec[] = [
  { x: 0.31, y: 0.42, seconds: 8, delay: 0, dx: 8 },
  { x: 0.34, y: 0.36, seconds: 10, delay: 1.8, dx: -6 },
  { x: 0.295, y: 0.33, seconds: 9, delay: 3.4, dx: 10 },
  { x: 0.37, y: 0.4, seconds: 11, delay: 0.9, dx: -8 },
  { x: 0.33, y: 0.29, seconds: 8.5, delay: 5, dx: 6 },
  { x: 0.4, y: 0.33, seconds: 12, delay: 2.6, dx: -10 },
  { x: 0.305, y: 0.44, seconds: 9.5, delay: 6.2, dx: 5 },
];

interface SparkSpec {
  x: number;
  y: number;
  seconds: number;
  delay: number;
}
const SPARKS: readonly SparkSpec[] = [
  { x: 0.236, y: 0.412, seconds: 3.6, delay: 0 },
  { x: 0.669, y: 0.246, seconds: 4.4, delay: 1.2 },
  { x: 0.845, y: 0.328, seconds: 3.9, delay: 2.1 },
  { x: 0.202, y: 0.572, seconds: 4.8, delay: 0.6 },
  { x: 0.737, y: 0.363, seconds: 4.1, delay: 2.9 },
];

interface ZSpec {
  size: number;
  delay: number;
}
const ZS: readonly ZSpec[] = [
  { size: 13, delay: 0 },
  { size: 11, delay: 1.8 },
  { size: 9, delay: 3.6 },
];

function Glow({ w, breath }: { w: number; breath: SharedValue<number> }) {
  const size = w * 0.3;
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(breath.value, [0, 1], [0.26, 0.6]),
    transform: [{ scale: interpolate(breath.value, [0, 1], [0.92, 1.06]) }],
  }));
  return (
    <Animated.Image
      source={GLOW}
      style={[{ position: "absolute", left: w * 0.31 - size / 2, top: w * ASPECT * 0.195 - size / 2, width: size, height: size }, style]}
    />
  );
}

function Cone({ w, breath }: { w: number; breath: SharedValue<number> }) {
  const style = useAnimatedStyle(() => ({ opacity: interpolate(breath.value, [0, 1], [0.1, 0.42]) }));
  return <Animated.Image source={CONE} style={[{ position: "absolute", left: 0, top: 0, width: w, height: w * ASPECT }, style]} />;
}

/** Oscilação irregular da lâmpada, ciclo de 7,5 s (mesmos pontos do mockup). */
function Flick({ w }: { w: number }) {
  const size = w * 0.22;
  const level = useSharedValue(0);
  useEffect(() => {
    const step = (to: number, ms: number) => withTiming(to, { duration: ms, easing: Easing.linear });
    level.value = withRepeat(
      withSequence(
        step(0, 825),
        step(0.22, 75),
        step(0.03, 150),
        step(0.18, 150),
        step(0, 225),
        step(0, 2475),
        step(0.16, 75),
        step(0.02, 150),
        step(0.12, 150),
        step(0, 225),
        step(0, 3000)
      ),
      -1,
      false
    );
  }, [level]);
  const style = useAnimatedStyle(() => ({ opacity: level.value }));
  return (
    <Animated.Image
      source={FLICK}
      style={[{ position: "absolute", left: w * 0.31 - size / 2, top: w * ASPECT * 0.195 - size / 2, width: size, height: size }, style]}
    />
  );
}

function Mote({ w, spec }: { w: number; spec: MoteSpec }) {
  const k = w / REFERENCE_WIDTH;
  const size = 3 * k;
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withDelay(
      spec.delay * 1000,
      withRepeat(withTiming(1, { duration: spec.seconds * 1000, easing: Easing.inOut(Easing.ease) }), -1, false)
    );
  }, [progress, spec.delay, spec.seconds]);
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.2, 0.8, 1], [0, 0.85, 0.55, 0]),
    transform: [{ translateX: spec.dx * k * progress.value }, { translateY: -26 * k * progress.value }],
  }));
  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          left: w * spec.x,
          top: w * ASPECT * spec.y,
          width: size,
          height: size,
          borderRadius: size,
          backgroundColor: "#ffe6a8",
          boxShadow: [{ offsetX: 0, offsetY: 0, blurRadius: 4, color: "rgba(255,226,150,0.9)" }],
        },
        style,
      ]}
    />
  );
}

function Spark({ w, spec }: { w: number; spec: SparkSpec }) {
  const size = w * 0.034;
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withDelay(
      spec.delay * 1000,
      withRepeat(withTiming(1, { duration: (spec.seconds * 1000) / 2, easing: Easing.inOut(Easing.ease) }), -1, true)
    );
  }, [progress, spec.delay, spec.seconds]);
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [0, 0.95]),
    transform: [{ scale: interpolate(progress.value, [0, 1], [0.55, 1.08]) }],
  }));
  return (
    <Animated.Image
      source={STAR}
      style={[{ position: "absolute", left: w * spec.x - size / 2, top: w * ASPECT * spec.y - size / 2, width: size, height: size }, style]}
    />
  );
}

function Zzz({ w, spec }: { w: number; spec: ZSpec }) {
  const k = w / REFERENCE_WIDTH;
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withDelay(
      spec.delay * 1000,
      withRepeat(withTiming(1, { duration: 5400, easing: Easing.inOut(Easing.ease) }), -1, false)
    );
  }, [progress, spec.delay]);
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.25, 1], [0, 0.8, 0]),
    transform: [
      { translateX: 16 * k * progress.value },
      { translateY: -36 * k * progress.value },
      { scale: interpolate(progress.value, [0, 1], [0.7, 1.1]) },
    ],
  }));
  return (
    <Animated.Text
      allowFontScaling={false}
      style={[{ position: "absolute", left: w * 0.53, top: w * ASPECT * 0.5, fontSize: spec.size * k, fontWeight: "700", fontStyle: "italic", color: "#f5c35a" }, style]}
    >
      z
    </Animated.Text>
  );
}

function Layers({ w }: { w: number }) {
  const breath = useSharedValue(0);
  useEffect(() => {
    // 2,8 s de ida + 2,8 s de volta = ciclo de 5,6 s (mockup).
    breath.value = withRepeat(withTiming(1, { duration: 2800, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [breath]);
  return (
    <>
      <Glow w={w} breath={breath} />
      <Cone w={w} breath={breath} />
      <Flick w={w} />
      {MOTES.map((spec) => (
        <Mote key={`${spec.x}-${spec.y}`} w={w} spec={spec} />
      ))}
      {SPARKS.map((spec) => (
        <Spark key={`${spec.x}-${spec.y}`} w={w} spec={spec} />
      ))}
      {ZS.map((spec) => (
        <Zzz key={spec.delay} w={w} spec={spec} />
      ))}
    </>
  );
}

/** Ocupa a caixa da ilustração (posição absoluta, sem receber toque). */
export const EmptyLibrarySceneFx = memo(function EmptyLibrarySceneFx() {
  const reduceMotion = useReducedMotion();
  const [focused, setFocused] = useState(true);
  const [width, setWidth] = useState(0);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setWidth(Math.round(event.nativeEvent.layout.width));
  }, []);

  if (reduceMotion) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={handleLayout}>
      {focused && width > 0 ? <Layers w={width} /> : null}
    </View>
  );
});
