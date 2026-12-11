import { useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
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
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState<MemoryGameOrigin | undefined>(undefined);
  const buttonRef = useRef<View>(null);
  const openGame = () => {
    buttonRef.current?.measureInWindow((x, y, w, h) => {
      setOrigin({ x: x + w / 2, y: y + h / 2 });
      setOpen(true);
    });
  };

  return (
    <>
      <View style={[styles.wrapper, { bottom }]} pointerEvents="box-none">
        <View style={styles.shadowDisc} pointerEvents="none" />
        <Pressable
          ref={buttonRef}
          collapsable={false}
          onPress={openGame}
          hitSlop={8}
          style={styles.button}
          accessibilityRole="button"
          accessibilityLabel={t("memoryGame.fabLabel")}
        >
          <LinearGradient
            colors={["#f3bd62", "#e8a33d", "#c8861f"]}
            locations={[0, 0.55, 1]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={styles.disc}
            pointerEvents="none"
          />
          <View style={styles.rim} pointerEvents="none" />
          <View style={styles.miniCard}>
            <Image source={LOGO} style={styles.miniLogo} contentFit="contain" />
          </View>
        </Pressable>
      </View>
      {open && <MemoryGameModal origin={origin} onClose={() => setOpen(false)} />}
    </>
  );
}

const styles = StyleSheet.create({
  wrapper: { position: "absolute", right: spacing.md, width: SIZE, height: SIZE },
  /**
   * CORREÇÃO (2026-12-10, "o botão não ficou totalmente redondo, tem umas
   * falhas nos lados, em cima e em baixo") — antes: gradiente de 52px DENTRO
   * de uma borda translúcida de 1px num círculo de 54px com `overflow:
   * "hidden"`, e a sombra saindo de um `Pressable` sem fundo. Três contornos
   * quase iguais mas não idênticos → falhas de antialiasing nos 4 pontos
   * cardeais. Agora todas as camadas são o MESMO círculo de 54px: disco de
   * sombra com fundo sólido (a sombra sai de um círculo cheio), gradiente com
   * `borderRadius` próprio (sem `overflow: hidden`) e a borda clara como
   * camada por cima. Sem pulso (a pedido).
   */
  shadowDisc: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: radius.full,
    backgroundColor: colors.primary,
    shadowColor: colors.primary,
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: elevation.high.elevation,
  },
  button: {
    width: SIZE,
    height: SIZE,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  disc: { ...StyleSheet.absoluteFillObject, borderRadius: radius.full },
  rim: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.28)",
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
