import { useCallback, useEffect, useState, type RefObject } from "react";
import { Modal, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { useFocusEffect } from "expo-router";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { colors } from "@/lib/theme";

const SCRIM = "rgba(0,0,0,0.72)";
const PAD = 6;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * FOCO NA TELA (2026-12-08, mockup aprovado) — escurece a tela inteira (inclusive a barra de
 * navegação, que mora fora das telas — por isso um `Modal`) e deixa só o elemento-alvo aceso,
 * com um contorno âmbar que pulsa. Sem texto. Tocar no alvo executa a ação dele; tocar fora
 * (ou no botão voltar do Android) só dispensa o foco. Nos dois casos ele nunca mais volta.
 *
 * O recorte arredondado usa a técnica da "borda gigante": uma View com `borderWidth` enorme
 * e `borderRadius` = raio do recorte + borda, posicionada em volta do alvo.
 */
export function SpotlightHint({
  active,
  targetRef,
  borderRadius,
  onPressTarget,
  onDismiss,
}: {
  active: boolean;
  targetRef: RefObject<View | null>;
  borderRadius: number;
  onPressTarget: () => void;
  onDismiss: () => void;
}) {
  const { width: screenW, height: screenH } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  // As abas ficam montadas em segundo plano — o foco só vale pra tela que está em primeiro plano.
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );

  const visible = active && focused;
  const [rect, setRect] = useState<Rect | null>(null);

  useEffect(() => {
    if (!visible) {
      setRect(null);
      return;
    }
    const measure = () => {
      targetRef.current?.measureInWindow((x, y, width, height) => {
        if (width <= 0 || height <= 0) return;
        setRect((prev) =>
          prev && prev.x === x && prev.y === y && prev.width === width && prev.height === height
            ? prev
            : { x, y, width, height }
        );
      });
    };
    // Mede depois do layout assentar e de novo logo depois (imagem/fonte podem mexer na altura).
    const first = setTimeout(measure, 450);
    const second = setTimeout(measure, 1200);
    return () => {
      clearTimeout(first);
      clearTimeout(second);
    };
  }, [visible, targetRef]);

  const pulse = useSharedValue(0);
  useEffect(() => {
    if (!visible || !rect || reduceMotion) {
      pulse.value = 0;
      return;
    }
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }),
        withTiming(0, { duration: 900, easing: Easing.inOut(Easing.quad) })
      ),
      -1,
      false
    );
    return () => cancelAnimation(pulse);
  }, [visible, rect, reduceMotion, pulse]);

  const ringStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 + 0.07 * pulse.value }] }));

  if (!visible || !rect) return null;

  const border = Math.max(screenW, screenH);
  const radius = Math.min(borderRadius, rect.height / 2) + PAD;

  return (
    <Modal transparent visible animationType="fade" statusBarTranslucent onRequestClose={onDismiss}>
      <View style={StyleSheet.absoluteFill}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onDismiss} accessibilityRole="button" />
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: rect.x - PAD - border,
            top: rect.y - PAD - border,
            width: rect.width + 2 * (PAD + border),
            height: rect.height + 2 * (PAD + border),
            borderWidth: border,
            borderColor: SCRIM,
            borderRadius: radius + border,
          }}
        />
        <Animated.View
          pointerEvents="none"
          style={[
            {
              position: "absolute",
              left: rect.x - PAD,
              top: rect.y - PAD,
              width: rect.width + 2 * PAD,
              height: rect.height + 2 * PAD,
              borderRadius: radius,
              borderWidth: 2,
              borderColor: colors.primary,
            },
            ringStyle,
          ]}
        />
        <Pressable
          onPress={onPressTarget}
          accessibilityRole="button"
          style={{ position: "absolute", left: rect.x, top: rect.y, width: rect.width, height: rect.height, borderRadius: radius - PAD }}
        />
      </View>
    </Modal>
  );
}
