import { Image, Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { Text, Glass } from "@/components/ui";
import { colors, radius, spacing, scrim } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { usePremium } from "@/lib/premium/PremiumProvider";
import { premiumText } from "@/lib/premium/strings";
import { dismissBanner, markPremiumSeen, usePremiumPromo } from "@/lib/premium/promoState";

/**
 * Divulgação do SeenList Premium: banner do Perfil ("Visão geral") e sheet de convite da Home/Séries.
 * Os dois só abrem a tela `/premium` que já existe — nada de compra/assinatura mora aqui.
 */
const TICKET = require("@/assets/images/premium-icon.png");
const AMBER_BORDER = "rgba(232,163,61,0.35)";
const INK = "#141A2B";

export function PremiumPromoBanner() {
  const router = useRouter();
  const { locale } = useTranslation();
  const { isPremium, loading } = usePremium();
  const promo = usePremiumPromo();
  if (loading || isPremium || !promo.ready || promo.bannerHidden) return null;

  return (
    <LinearGradient
      colors={["rgba(232,163,61,0.28)", "rgba(232,163,61,0.06)"]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 0.4 }}
      style={styles.banner}
    >
      <View style={styles.bannerText}>
        <Text style={styles.bannerTitle}>{premiumText(locale, "promoTitle")}</Text>
        <Pressable
          style={styles.cta}
          onPress={() => {
            markPremiumSeen();
            router.push("/premium");
          }}
        >
          <Text style={styles.ctaText}>{premiumText(locale, "promoCta")}</Text>
        </Pressable>
      </View>
      <Image source={TICKET} style={styles.bannerTicket} accessible={false} />
      <Pressable style={styles.close} hitSlop={10} accessibilityLabel={premiumText(locale, "promoLater")} onPress={dismissBanner}>
        <Feather name="x" size={14} color={colors.muted} />
      </Pressable>
    </LinearGradient>
  );
}

export function PremiumPromoSheet({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { locale } = useTranslation();

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable onPress={(e) => e.stopPropagation()}>
          <Glass style={[styles.sheet, { paddingBottom: spacing.lg + insets.bottom }]} variant="dark">
            <View style={styles.handle} />
            <View style={styles.sheetRow}>
              <View style={styles.sheetText}>
                <Text style={styles.sheetTitle}>{premiumText(locale, "promoTitle")}</Text>
                <Text variant="muted" style={styles.sheetBrand}>
                  {premiumText(locale, "title")}
                </Text>
              </View>
              <Image source={TICKET} style={styles.sheetTicket} accessible={false} />
            </View>
            <View style={styles.buttons}>
              <Pressable style={styles.later} onPress={onClose}>
                <Text variant="muted" style={styles.laterText}>
                  {premiumText(locale, "promoLater")}
                </Text>
              </Pressable>
              <Pressable
                style={[styles.cta, styles.sheetCta]}
                onPress={() => {
                  markPremiumSeen();
                  onClose();
                  router.push("/premium");
                }}
              >
                <Text style={[styles.ctaText, styles.sheetCtaText]}>{premiumText(locale, "promoCta")}</Text>
              </Pressable>
            </View>
          </Glass>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AMBER_BORDER,
    overflow: "hidden",
    paddingVertical: 12,
    paddingLeft: 14,
    marginBottom: spacing.md,
  },
  bannerText: { flex: 1, minWidth: 0 },
  bannerTitle: { fontSize: 16, lineHeight: 20, fontWeight: "700" },
  bannerTicket: { width: 104, aspectRatio: 828 / 632, marginRight: -6, transform: [{ rotate: "-6deg" }] },
  close: { position: "absolute", right: 10, bottom: 6 },
  cta: {
    alignSelf: "flex-start",
    marginTop: 10,
    backgroundColor: colors.primary,
    borderRadius: radius.full,
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
  ctaText: { fontSize: 12, fontWeight: "700", color: INK },
  overlay: { flex: 1, justifyContent: "flex-end", backgroundColor: scrim.modal },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: "rgba(232,163,61,0.3)",
  },
  handle: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.2)", marginBottom: spacing.md },
  sheetRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingHorizontal: spacing.sm },
  sheetText: { flex: 1, minWidth: 0 },
  sheetTitle: { fontSize: 20, lineHeight: 25, fontWeight: "700" },
  sheetBrand: { fontSize: 12, marginTop: 6 },
  sheetTicket: { width: 124, aspectRatio: 828 / 632, transform: [{ rotate: "-6deg" }] },
  buttons: { flexDirection: "row", gap: 10, marginTop: spacing.md },
  later: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.full,
    paddingVertical: 12,
  },
  laterText: { fontSize: 13 },
  sheetCta: { flex: 1.4, alignSelf: "stretch", alignItems: "center", marginTop: 0, paddingVertical: 12 },
  sheetCtaText: { fontSize: 14 },
});
