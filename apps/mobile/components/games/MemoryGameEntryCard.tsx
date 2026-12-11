import { useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { Glass, Text } from "@/components/ui";
import { MemoryGameModal, type MemoryGameOrigin } from "@/components/games/MemoryGameModal";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useMemoryGameBest } from "@/lib/memoryGame";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { colors, fontSize, radius, spacing } from "@/lib/theme";

/**
 * NOVO (a pedido, 2026-12-10 — "combinar, explorar e tudo em dia") — card de
 * vidro do jogo da memória no Explorar, logo depois do primeiro carrossel
 * ("Em alta") nas abas Filmes e Séries. Mostra o recorde da pessoa (ou
 * "Encontre os pares de pôsteres" se ainda não jogou) e um "Jogar" dourado.
 * As cartas do jogo voam daqui (origem = centro da cartinha do card).
 */

const LOGO = require("@/assets/images/splash-mark.png");

export function MemoryGameEntryCard() {
  const { t } = useTranslation();
  const { session } = useAuth();
  const best = useMemoryGameBest(session?.user?.id ?? null);
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState<MemoryGameOrigin | undefined>(undefined);
  const iconRef = useRef<View>(null);

  const openGame = () => {
    iconRef.current?.measureInWindow((x, y, w, h) => {
      setOrigin({ x: x + w / 2, y: y + h / 2 });
      setOpen(true);
    });
  };

  return (
    <View style={styles.wrap}>
      <Pressable onPress={openGame} accessibilityRole="button" accessibilityLabel={t("memoryGame.title")}>
        <Glass style={styles.card}>
          <View ref={iconRef} collapsable={false} style={styles.miniCard}>
            <Image source={LOGO} style={styles.miniLogo} contentFit="contain" />
          </View>
          <View style={styles.texts}>
            <Text style={styles.title}>{t("memoryGame.title")}</Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {best != null ? t("memoryGame.entryRecord", { n: best }) : t("memoryGame.entryNoRecord")}
            </Text>
          </View>
          <View style={styles.playPill}>
            <Text style={styles.playText}>{t("memoryGame.play")}</Text>
          </View>
        </Glass>
      </Pressable>
      {open && <MemoryGameModal origin={origin} onClose={() => setOpen(false)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: spacing.md, marginTop: spacing.sm, marginBottom: spacing.xs },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "rgba(232,163,61,0.45)",
    borderRadius: 16,
  },
  miniCard: {
    width: 40,
    height: 54,
    borderRadius: 8,
    backgroundColor: "#141b30",
    borderWidth: 1.5,
    borderColor: "rgba(232,163,61,0.65)",
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "-6deg" }],
  },
  miniLogo: { width: "60%", height: "60%" },
  texts: { flex: 1, minWidth: 0 },
  title: { fontSize: fontSize.smPlus, fontWeight: "800", color: colors.text },
  subtitle: { fontSize: fontSize.xs, color: colors.muted, marginTop: 2 },
  playPill: { backgroundColor: colors.primary, borderRadius: radius.full, paddingHorizontal: 14, paddingVertical: 7 },
  playText: { fontSize: fontSize.xs, fontWeight: "800", color: colors.background },
});
