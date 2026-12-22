import { useEffect, useState, type ComponentProps } from "react";
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { Screen, Text, Button, GlassTargetProvider, Glass, AmbientGlow, type GlowBlob } from "@/components/ui";
import { colors, spacing, fontSize } from "@/lib/theme";
import { useTabBarClearance } from "@/lib/useTabBarClearance";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { usePremium } from "@/lib/premium/PremiumProvider";
import { premiumText, type PremiumStringKey } from "@/lib/premium/strings";
import { FALLBACK_PRICE, type PremiumPlan } from "@/lib/premium/products";
import { computeAnnualSavings } from "@/lib/premium/planSavings";
import { VerifiedBadge } from "@/components/common/VerifiedBadge";
import { useBackup } from "@/lib/premium/backup/BackupProvider";
import { backupText, type BackupStringKey } from "@/lib/premium/backup/backupStrings";

const SITE_URL = "https://seenlist.app";

const GLOW_BLOBS: GlowBlob[] = [
  { color: "rgba(27,75,122,0.78)", top: 120, left: -110, size: 256 },
  { color: "rgba(42,127,184,0.7)", top: 440, right: -100, size: 240 },
  { color: "rgba(13,59,92,0.78)", top: 760, left: -90, size: 256 },
];

type FeatureIcon = ComponentProps<typeof MaterialCommunityIcons>["name"];

/** Um ícone por benefício; o 5º (selo azul) usa o próprio selo do app. */
const FEATURES: { key: PremiumStringKey; icon: FeatureIcon | "blue-badge" }[] = [
  { key: "feature1", icon: "cloud-upload-outline" },
  { key: "feature2", icon: "download-outline" },
  { key: "feature3", icon: "devices" },
  { key: "feature4", icon: "calendar-check-outline" },
  { key: "feature5", icon: "blue-badge" },
];

/** "Título: resto" → título em negrito + resto. Sem ": " no texto, tudo vira normal. */
function splitLead(text: string): { lead: string; rest: string } {
  const i = text.indexOf(": ");
  return i > 0 ? { lead: text.slice(0, i + 1), rest: text.slice(i + 1) } : { lead: "", rest: text };
}

/** Estados da assinatura que NÃO dão acesso — mensagem explicativa. */
const STATUS_NOTE: Record<string, PremiumStringKey> = {
  expired: "statusExpired",
  refunded: "statusRefunded",
  revoked: "statusRevoked",
  billing_retry: "statusBillingRetry",
  paused: "statusPaused",
  pending: "statusPending",
};

export default function PremiumScreen() {
  const router = useRouter();
  const espacoDoDock = useTabBarClearance();
  const { locale } = useTranslation();
  const tx = (key: PremiumStringKey) => premiumText(locale, key);
  const { isPremium, loading, entitlement, iapAvailable, plans, plansLoading, phase, message, loadPlans, buy, restore, manage } =
    usePremium();
  const [selected, setSelected] = useState<PremiumPlan>("annual");
  const bk = useBackup();
  const bt = (key: BackupStringKey) => backupText(locale, key);
  const bkBusy = bk.busy !== "idle";
  const lastBackupText = bk.lastBackupAt
    ? `${bk.lastBackupAt.toLocaleDateString(locale)} ${bk.lastBackupAt.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}`
    : bt("never");

  function confirmRestore() {
    Alert.alert(bt("restoreConfirmTitle"), bt("restoreConfirmBody"), [
      { text: bt("cancel"), style: "cancel" },
      { text: bt("restoreConfirmYes"), onPress: () => void bk.restoreFromDrive() },
    ]);
  }

  // Backup manual: se a troca do backup do Drive for suspeita (bem menor/ilegível), pede confirmação explícita.
  async function onBackupNow() {
    const warning = await bk.backupNow();
    if (!warning) return;
    const body =
      warning.kind === "unreadable"
        ? bt("overwriteUnreadable")
        : bt("overwriteSmaller").replace("{new}", String(warning.newRows)).replace("{old}", String(warning.existingRows));
    Alert.alert(bt("overwriteTitle"), body, [
      { text: bt("cancel"), style: "cancel" },
      { text: bt("overwriteYes"), style: "destructive", onPress: () => void bk.backupNow(true) },
    ]);
  }

  useEffect(() => {
    if (!isPremium) void loadPlans();
  }, [isPremium, loadPlans]);

  const busy = phase !== "idle";
  const busyText = phase === "restoring" ? tx("restoring") : tx("processing");

  function priceFor(plan: PremiumPlan): string {
    return plans.find((p) => p.plan === plan)?.displayPrice ?? FALLBACK_PRICE[plan];
  }

  // Economia do anual: só aparece se os dois preços da LOJA puderem ser lidos com segurança.
  const savings = computeAnnualSavings(
    plans.find((p) => p.plan === "monthly")?.displayPrice,
    plans.find((p) => p.plan === "annual")?.displayPrice
  );

  const showSheet = !loading && !isPremium;

  const expiresText = entitlement?.expiresAt
    ? new Date(entitlement.expiresAt).toLocaleDateString(locale === "pt-BR" ? "pt-BR" : locale)
    : null;

  return (
    <Screen padded={false}>
      <GlassTargetProvider style={styles.fill} background={<AmbientGlow blobs={GLOW_BLOBS} />}>
        {/* Cabeçalho DENTRO do provider (como em lists/index.tsx): o brilho de fundo passa por baixo dele, sem emenda/linha. */}
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} hitSlop={8} accessibilityLabel={tx("back")}>
            <Feather name="arrow-left" size={20} color={colors.muted} />
          </Pressable>
          <Text style={styles.headerTitle}>{tx("title")}</Text>
        </View>
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: showSheet ? spacing.lg : espacoDoDock }]}>
          <Image source={require("@/assets/images/premium-icon.png")} style={isPremium ? styles.heroIconSmall : styles.heroIcon} accessible={false} />
          {loading ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xl }} />
          ) : isPremium ? (
            <>
              <Glass style={styles.card}>
                <View style={styles.cardInner}>
                  <View style={styles.badgeRow}>
                    <Feather name="check-circle" size={20} color={colors.success} />
                    <Text style={styles.activeTitle}>{tx("activeTitle")}</Text>
                  </View>
                  {entitlement && (
                    <>
                      <Text variant="muted" style={styles.line}>
                        {entitlement.plan === "annual" ? tx("annual") : tx("monthly")}
                        {expiresText ? ` · ${tx("activeUntil")} ${expiresText}` : ""}
                      </Text>
                      <Text variant="muted" style={styles.line}>
                        {entitlement.autoRenew ? tx("renews") : tx("endsOnDate")}
                      </Text>
                      {entitlement.status === "grace" && <Text style={styles.warn}>{tx("graceNote")}</Text>}
                    </>
                  )}
                </View>
              </Glass>
              <Glass style={styles.card}>
                <View style={styles.cardInner}>
                  <Text style={styles.activeTitle}>{bt("sectionTitle")}</Text>
                  <Text variant="muted" style={styles.line}>
                    {bt("lastBackup")}: {lastBackupText}
                  </Text>
                  {!bk.driveConfigured ? (
                    <Text variant="muted" style={styles.line}>
                      {bt("notConfigured")}
                    </Text>
                  ) : !bk.connected ? (
                    <>
                      <Text variant="muted" style={styles.line}>
                        {bt("connectHint")}
                      </Text>
                      <Button onPress={bk.connect} loading={bk.busy === "connecting"} disabled={bkBusy}>
                        {bt("connect")}
                      </Button>
                    </>
                  ) : (
                    <>
                      {bk.autoBlocked && <Text style={[styles.warn, { color: colors.danger }]}>{bt("blockedAuto")}</Text>}
                      <Button onPress={() => void onBackupNow()} loading={bk.busy === "backup"} disabled={bkBusy}>
                        {bt("backupNow")}
                      </Button>
                      <Button variant="outline" onPress={confirmRestore} loading={bk.busy === "restore"} disabled={bkBusy}>
                        {bt("restore")}
                      </Button>
                    </>
                  )}
                  <Button variant="outline" onPress={bk.exportFile} loading={bk.busy === "export"} disabled={bkBusy}>
                    {bt("exportFile")}
                  </Button>
                  {bk.driveConfigured && bk.connected && (
                    <Pressable onPress={bk.disconnect} hitSlop={8} disabled={bkBusy}>
                      <Text style={styles.link}>{bt("disconnect")}</Text>
                    </Pressable>
                  )}
                  {bk.message && (
                    <Text style={[styles.message, bk.message.kind === "error" && { color: colors.danger }, bk.message.kind === "success" && { color: colors.success }]}>
                      {bk.message.text}
                    </Text>
                  )}
                </View>
              </Glass>
              <View style={styles.actions}>
                <Button variant="outline" onPress={manage}>
                  {tx("manage")}
                </Button>
                <Button variant="outline" onPress={restore} loading={phase === "restoring"} disabled={busy}>
                  {tx("restore")}
                </Button>
              </View>
            </>
          ) : (
            <>
              <Text style={styles.headline}>{tx("headline")}</Text>
              <Text variant="muted" style={styles.sub}>
                {tx("subheadline")}
              </Text>

              <View style={styles.featureList}>
                {FEATURES.map(({ key, icon }) => {
                  const { lead, rest } = splitLead(tx(key));
                  return (
                    <View key={key} style={styles.featureRow}>
                      <View style={[styles.featureTile, icon === "blue-badge" && styles.featureTileBlue]}>
                        {icon === "blue-badge" ? (
                          <VerifiedBadge tier="blue" size={22} style={styles.featureBadge} />
                        ) : (
                          <MaterialCommunityIcons name={icon} size={20} color={colors.primary} />
                        )}
                      </View>
                      <Text style={styles.featureText}>
                        {lead ? <Text style={styles.featureLead}>{lead}</Text> : null}
                        {rest}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </>
          )}

          {!showSheet && busy && (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.primary} />
              <Text variant="muted">{busyText}</Text>
            </View>
          )}

          {!showSheet && message && (
            <Text
              style={[
                styles.message,
                message.kind === "error" && { color: colors.danger },
                message.kind === "success" && { color: colors.success },
              ]}
            >
              {message.text}
            </Text>
          )}

          <Text variant="muted" style={styles.legal}>
            {tx("legal")}
          </Text>
          <View style={styles.links}>
            <Pressable onPress={() => WebBrowser.openBrowserAsync(`${SITE_URL}/profile/settings/terms`)} hitSlop={8}>
              <Text style={styles.link}>{tx("terms")}</Text>
            </Pressable>
            <Pressable onPress={() => WebBrowser.openBrowserAsync(`${SITE_URL}/profile/settings/privacy`)} hitSlop={8}>
              <Text style={styles.link}>{tx("privacy")}</Text>
            </Pressable>
          </View>
        </ScrollView>
      </GlassTargetProvider>

      {showSheet && (
        <View style={[styles.sheet, { paddingBottom: espacoDoDock }]}>
          {entitlement && STATUS_NOTE[entitlement.status] && (
            <Text style={styles.warn}>{tx(STATUS_NOTE[entitlement.status] as PremiumStringKey)}</Text>
          )}

          {!iapAvailable ? (
            <Text variant="muted" style={styles.note}>
              {tx("iapUnavailable")}
            </Text>
          ) : plansLoading ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.primary} />
              <Text variant="muted">{tx("loadingPlans")}</Text>
            </View>
          ) : plans.length === 0 ? (
            <Text variant="muted" style={styles.note}>
              {tx("plansUnavailable")}
            </Text>
          ) : (
            <>
              {(["annual", "monthly"] as PremiumPlan[]).map((plan) => {
                const active = selected === plan;
                const isAnnual = plan === "annual";
                return (
                  <Pressable
                    key={plan}
                    style={[styles.plan, active && styles.planActive]}
                    onPress={() => setSelected(plan)}
                    disabled={busy}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                  >
                    <View style={[styles.radio, active && styles.radioActive]} />
                    <View style={styles.planInfo}>
                      <Text style={styles.planName}>{isAnnual ? tx("annual") : tx("monthly")}</Text>
                      {isAnnual && savings ? (
                        <Text variant="muted" style={styles.planPer}>
                          {tx("equivalentPerMonth").replace("{price}", savings.perMonthPrice)}
                        </Text>
                      ) : null}
                    </View>
                    <View style={styles.planPriceCol}>
                      {isAnnual && savings ? (
                        <Text style={styles.saveBadge}>{tx("saveBadge").replace("{pct}", String(savings.percent))}</Text>
                      ) : null}
                      <Text style={styles.planPrice}>{priceFor(plan)}</Text>
                    </View>
                  </Pressable>
                );
              })}

              <Button onPress={() => buy(selected)} loading={phase === "purchasing"} disabled={busy}>
                {tx("subscribe")}
              </Button>
            </>
          )}

          {busy && (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.primary} />
              <Text variant="muted">{busyText}</Text>
            </View>
          )}

          {message && (
            <Text
              style={[
                styles.message,
                message.kind === "error" && { color: colors.danger },
                message.kind === "success" && { color: colors.success },
              ]}
            >
              {message.text}
            </Text>
          )}

          {iapAvailable && (
            <Pressable onPress={restore} disabled={busy} hitSlop={8} style={styles.restoreBtn}>
              <Text style={styles.restoreText}>{tx("restore")}</Text>
            </Pressable>
          )}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
  },
  headerTitle: { fontSize: fontSize.lgPlus, fontWeight: "700", color: colors.text },
  content: { paddingHorizontal: spacing.md, gap: spacing.md },
  // Tíquete sem quadrado (PNG transparente 828×632): proporção mantida.
  heroIcon: {
    width: 226,
    height: 173,
    alignSelf: "center",
    // marginTop maior que spacing.sm: o ScrollView recorta sua própria viewport
    // no topo, e o brilho (shadowRadius 22, offset 8) precisa de ~14-22px livres
    // acima do ícone para não ficar cortado (bug reportado no iOS 1.3.0).
    marginTop: spacing.lg,
    shadowColor: "#F5B83C",
    shadowOpacity: 0.4,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 8 },
  },
  heroIconSmall: { width: 118, height: 90, alignSelf: "center" },
  headline: { fontSize: fontSize.xl, fontWeight: "800", color: colors.text, textAlign: "center" },
  sub: { fontSize: fontSize.sm, textAlign: "center" },
  card: { borderRadius: 8 },
  cardInner: { padding: spacing.md, gap: spacing.sm },
  featureList: { gap: spacing.md, marginTop: spacing.xs },
  featureRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  featureTile: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(232,163,61,0.14)",
    borderWidth: 1,
    borderColor: "rgba(232,163,61,0.28)",
  },
  featureTileBlue: { backgroundColor: "rgba(43,144,240,0.14)", borderColor: "rgba(43,144,240,0.35)" },
  featureBadge: { marginLeft: 0 },
  featureText: { fontSize: fontSize.sm, color: colors.text, flex: 1, lineHeight: 20 },
  featureLead: { fontWeight: "700", color: colors.text },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  plan: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.2)",
  },
  planActive: { borderWidth: 2, borderColor: colors.primary, backgroundColor: "rgba(232,163,61,0.12)" },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: colors.muted },
  radioActive: { borderWidth: 6, borderColor: colors.primary },
  planInfo: { flex: 1 },
  planPriceCol: { alignItems: "flex-end", gap: 2 },
  saveBadge: {
    fontSize: fontSize.xxs,
    fontWeight: "800",
    color: "#1A1204",
    backgroundColor: colors.primary,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: "hidden",
  },
  restoreBtn: { alignItems: "center", paddingVertical: spacing.sm },
  restoreText: { fontSize: fontSize.sm, fontWeight: "600", color: colors.text },
  planName: { fontSize: fontSize.smPlus, fontWeight: "700", color: colors.text },
  planPrice: { fontSize: fontSize.lg, fontWeight: "700", color: colors.text },
  planPer: { fontSize: fontSize.xs },
  actions: { gap: spacing.sm },
  loadingRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm },
  badgeRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  activeTitle: { fontSize: fontSize.lg, fontWeight: "700", color: colors.text },
  line: { fontSize: fontSize.sm },
  warn: { fontSize: fontSize.sm, color: colors.warning },
  note: { fontSize: fontSize.sm, textAlign: "center" },
  message: { fontSize: fontSize.sm, color: colors.text, textAlign: "center" },
  legal: { fontSize: fontSize.xs, textAlign: "center", marginTop: spacing.sm },
  links: { flexDirection: "row", justifyContent: "center", gap: spacing.lg },
  link: { fontSize: fontSize.xs, color: colors.muted, textDecorationLine: "underline" },
});
