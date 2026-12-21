import { Modal, Pressable, Share, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { Text, Glass } from "@/components/ui";
import { colors, radius, spacing, scrim, fontSize } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { premiumText } from "@/lib/premium/strings";
import { usePremium } from "@/lib/premium/PremiumProvider";
import { markPremiumSeen, usePremiumPromo } from "@/lib/premium/promoState";

/**
 * A PEDIDO (2026-09-15 — "do lado direito, implementa um botão (...)
 * e nele um sheet com 'editar, compartilhar, configurações e ajuda'
 * (editar, compartilhar, configurações são os que já existem e vão
 * ficar dentro desse sheet)") — os 3 primeiros eram ícones soltos em
 * `app/(tabs)/profile.tsx` (lápis + compartilhar + engrenagem, um do
 * lado do outro, sobre a capa) mais o botão "Editar" de baixo (caso
 * sem capa); viraram linhas de UM sheet só, atrás do "...". "Ajuda" é
 * item novo — aponta pra `/settings/feedback`, o único canal de
 * suporte que já existe no app.
 *
 * Mesmo formato de sheet do `SeriesQuickActionsSheet.tsx` (Modal +
 * `Glass` variant `dark` deslizando de baixo, linhas ícone+texto).
 *
 * REMOVIDO (2026-09-16, a pedido — "remove 'editar' do sheet (...)",
 * mesma mudança feita no web) — o item "Editar" (rota
 * `/settings/edit-profile`) saiu daqui porque virou um botão direto
 * no cabeçalho (ver `app/(tabs)/profile.tsx`, no lugar de onde ficava
 * o "@username").
 */
export function ProfileMoreSheet({ username, onClose }: { username?: string | null; onClose: () => void }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t, locale } = useTranslation();
  const { isPremium, loading: premiumLoading } = usePremium();
  const promo = usePremiumPromo();
  // "NOVO" no Premium: some depois da 1ª vez que a pessoa abre o Premium (e nunca aparece para quem já é Premium).
  const showNew = promo.ready && !promo.seenPremium && !isPremium && !premiumLoading;

  async function handleShare() {
    if (!username) {
      onClose();
      return;
    }
    try {
      await Share.share({ message: `https://seenlist.app/u/${username}` });
    } catch (error) {
      console.error("[ProfileMoreSheet] Falha ao compartilhar", error);
    }
    onClose();
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable onPress={(e) => e.stopPropagation()}>
          <Glass style={[styles.sheet, { paddingBottom: spacing.lg + insets.bottom }]} variant="dark">
            {/*
              * REMOVIDO (2026-09-24, a pedido — "remove 'sua semana' do
              * app, que ainda está aparecendo o sheet") — o botão
              * temporário pro Week Review (`app/week-review.tsx`,
              * adicionado na rodada 26) saiu daqui. A feature foi
              * PAUSADA: o card de Compartilhar mostrou um caso real
              * (atividade espalhada por 8 séries, 1 episódio cada) onde
              * o "recorde pessoal" fica sem sentido ("1" ao lado de "8"
              * no card de stats) — o usuário está avaliando uma
              * reformulação maior (ranking "Seus favoritos" e/ou trocar
              * a granularidade de semanal pra mensal) antes de expor a
              * tela de novo. `app/week-review.tsx` e toda a
              * infraestrutura de servidor (pré-geração, notificação,
              * cron) continuam existindo no código, só sem nenhum ponto
              * de entrada na UI por enquanto.
              */}
            <ActionRow icon="share-2" label={t("social.share")} onPress={handleShare} />
            <ActionRow
              icon="settings"
              label={t("settings.title")}
              onPress={() => {
                onClose();
                router.push("/settings");
              }}
            />
            {/* Entrada única do SeenList Premium (antes ficava em Configurações) — mesma tela `/premium`. */}
            <ActionRow
              crown
              label={premiumText(locale, "settingsRow")}
              badge={showNew ? premiumText(locale, "newBadge") : undefined}
              onPress={() => {
                markPremiumSeen();
                onClose();
                router.push("/premium");
              }}
            />
            <ActionRow
              icon="help-circle"
              label={t("profile.help")}
              onPress={() => {
                onClose();
                router.push("/settings/feedback");
              }}
            />

            <Pressable style={styles.cancelButton} onPress={onClose}>
              <Feather name="x" size={16} color={colors.muted} />
              <Text variant="muted">{t("common.cancel")}</Text>
            </Pressable>
          </Glass>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ActionRow({ icon, label, onPress, crown, badge }: { icon?: keyof typeof Feather.glyphMap; label: string; onPress: () => void; crown?: boolean; badge?: string }) {
  return (
    <Pressable style={styles.actionRow} onPress={onPress}>
      {crown ? (
        <LinearGradient colors={["#F6D37A", colors.primary, "#C97F1A"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.premiumChip}>
          <MaterialCommunityIcons name="crown" size={15} color="#141A2B" />
        </LinearGradient>
      ) : (
        <Feather name={icon!} size={16} color={colors.text} />
      )}
      <Text style={[styles.actionLabel, crown && styles.premiumLabel]}>{label}</Text>
      {badge ? (
        <View style={styles.premiumBadge}>
          <Text style={styles.premiumBadgeText}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: scrim.modal,
  },
  sheet: {
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: spacing.md,
    paddingBottom: spacing.lg,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.sm` (era literal 14, mesmo valor).
  actionLabel: {
    fontSize: fontSize.sm,
    color: colors.text,
  },
  // Destaque do Premium: ícone da coroa num quadrado arredondado com degradê âmbar (cor da marca); margens negativas mantêm a altura da linha.
  premiumChip: {
    width: 26,
    height: 26,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: -5,
    marginLeft: -5,
  },
  premiumLabel: {
    fontWeight: "600",
  },
  premiumBadge: {
    borderWidth: 1,
    borderColor: "rgba(232,163,61,0.6)",
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  premiumBadgeText: {
    fontSize: 10,
    fontWeight: "700",
    color: colors.primary,
  },
  cancelButton: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 12,
  },
});
