import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useReducedMotion } from "react-native-reanimated";
import { MemoryGameModal, type MemoryGameOrigin } from "@/components/games/MemoryGameModal";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { colors, elevation, radius, spacing } from "@/lib/theme";

/**
 * NOVO (a pedido, 2026-12-10 — "gostei do botão flutuante", Home de Séries
 * em "Tudo em dia") — botão redondo dourado com a cartinha do SeenList, no
 * canto direito acima do dock, que abre o jogo da memória com a animação
 * "cartas saem do botão" (a origem das cartas é o centro deste botão).
 *
 * Quem usa decide QUANDO mostrar (só em "Tudo em dia" — ver
 * `series/index.tsx`) e a altura (`bottom`, normalmente `tabBarClearance`).
 * O estado do jogo mora aqui dentro, então a tela não precisa conhecer o
 * modal.
 */

const LOGO = require("@/assets/images/splash-mark.png");

const SIZE = 54;

export function MemoryGameFab({ bottom }: { bottom: number }) {
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState<MemoryGameOrigin | undefined>(undefined);
  const buttonRef = useRef<View>(null);
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reducedMotion) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 2400, easing: Easing.out(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 0, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reducedMotion]);

  const openGame = () => {
    buttonRef.current?.measureInWindow((x, y, w, h) => {
      setOrigin({ x: x + w / 2, y: y + h / 2 });
      setOpen(true);
    });
  };

  return (
    <>
      <View style={[styles.wrapper, { bottom }]} pointerEvents="box-none">
        {!reducedMotion && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.pulseRing,
              {
                opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.7, 0] }),
                transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.5] }) }],
              },
            ]}
          />
        )}
        <Pressable
          ref={buttonRef}
          collapsable={false}
          onPress={openGame}
          hitSlop={8}
          style={styles.button}
          accessibilityRole="button"
          accessibilityLabel={t("memoryGame.fabLabel")}
        >
          <View style={styles.inner}>
            <LinearGradient
              colors={["#f3bd62", "#e8a33d", "#c8861f"]}
              locations={[0, 0.55, 1]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={StyleSheet.absoluteFillObject}
              pointerEvents="none"
            />
            <View style={styles.miniCard}>
              <Image source={LOGO} style={styles.miniLogo} contentFit="contain" />
            </View>
          </View>
        </Pressable>
      </View>
      {open && <MemoryGameModal origin={origin} onClose={() => setOpen(false)} />}
    </>
  );
}

const styles = StyleSheet.create({
  wrapper: { position: "absolute", right: spacing.md, width: SIZE, height: SIZE },
  pulseRing: { ...StyleSheet.absoluteFillObject, borderRadius: radius.full, borderWidth: 2, borderColor: "rgba(232,163,61,0.7)" },
  button: {
    width: SIZE,
    height: SIZE,
    borderRadius: radius.full,
    shadowColor: colors.primary,
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: elevation.high.elevation,
  },
  inner: {
    flex: 1,
    borderRadius: radius.full,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.28)",
    alignItems: "center",
    justifyContent: "center",
  },
  miniCard: {
    width: 26,
    height: 36,
    borderRadius: 6,
    backgroundColor: "#141b30",
    borderWidth: 1.5,
    borderColor: "rgba(232,163,61,0.65)",
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "-8deg" }],
  },
  miniLogo: { width: "60%", height: "60%" },
});
