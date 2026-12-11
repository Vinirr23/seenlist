import { memo, useCallback, useState } from "react";
import { View, Image, Pressable, StyleSheet } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { Text, Skeleton, Glass } from "@/components/ui";
import { colors, radius, spacing, fontSize } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { useAuth } from "@/lib/auth/AuthProvider";
import {
  ACHIEVEMENTS,
  EMPTY_ACHIEVEMENTS_STATE,
  fetchAchievementsState,
  fetchFeaturedAchievementIds,
  resolveFeaturedAchievements,
  type AchievementId,
  type AchievementsState,
} from "@/lib/achievements";

const BADGE_SIZE = 56;
/** Emblema pequeno da linha compacta (2026-12-11, opção B): 4 emblemas sobrepostos à direita do progresso. */
const STACK_BADGE_SIZE = 36;
const STACK_OVERLAP = 8;

/**
 * NOVO (2026-10-17, card "Conquistas" de volta pro Perfil — mockup
 * aprovado em 3 cenários: 4+ desbloqueados, poucos desbloqueados, 0
 * desbloqueados). Porta de `ProfileListsPreview.tsx`/`StatisticsCard.tsx`
 * pro mesmo padrão visual (cabeçalho clicável com ícone+título+seta,
 * card único em `Glass`).
 *
 * DECISÃO REGISTRADA (perguntas explícitas ao usuário, 2026-10-17):
 * 1. O card volta pro Perfil (reverte a decisão de 2026-10-16 de
 *    deixar só em Configurações — ver comentário removido em
 *    `app/(tabs)/profile.tsx`).
 * 2. Os até 4 emblemas da linha são ESCOLHA MANUAL do usuário (tela
 *    `/profile/achievements`, botão "Escolher destaques"); até a
 *    primeira escolha, o padrão automático é os últimos desbloqueados
 *    por data (`resolveFeaturedAchievements`, em `lib/achievements.ts`
 *    — a mesma função decide os dois casos, esta tela não duplica a
 *    lógica).
 * 3. SÓ emblemas já desbloqueados aparecem aqui — nunca um bloqueado
 *    com "0/10" (diferente da versão antiga removida, que mostrava os
 *    4 pilotos fixos independente do status). Por isso NENHUM texto de
 *    progresso aparece embaixo de cada emblema — já que só o que está
 *    completo é mostrado, a fração não diria nada de novo (pedido
 *    explícito: "não coloque o '0/10 ou 10/10'").
 * 4. Com 0 desbloqueados, o card continua aparecendo (barra zerada),
 *    sem nenhum ícone — só o texto de incentivo.
 *
 * SEM `evaluateAndUnlockAchievements` aqui — essa chamada (que de fato
 * CONFERE os critérios no Postgres e grava o que for novo) só roda na
 * tela de Conquistas em si (decisão já tomada antes, ver
 * `app/profile/achievements.tsx`); este card só LÊ o estado já
 * calculado, mais barato pra aparecer toda vez que a aba Perfil ganha
 * foco.
 */
export const AchievementsCard = memo(function AchievementsCard() {
  const router = useRouter();
  const { t } = useTranslation();
  const { session } = useAuth();
  const userId = session?.user?.id;

  const [state, setState] = useState<AchievementsState>(EMPTY_ACHIEVEMENTS_STATE);
  const [featuredIds, setFeaturedIds] = useState<AchievementId[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let cancelled = false;

      Promise.all([fetchAchievementsState(userId), fetchFeaturedAchievementIds(userId)])
        .then(([fresh, featured]) => {
          if (cancelled) return;
          setState(fresh);
          setFeaturedIds(featured);
        })
        .catch((error) => {
          console.error("[AchievementsCard] Falha ao buscar conquistas", error);
        })
        .finally(() => {
          if (!cancelled) setIsLoading(false);
        });

      return () => {
        cancelled = true;
      };
    }, [userId])
  );

  const total = ACHIEVEMENTS.length;
  const unlockedCount = Object.values(state.unlocked).filter(Boolean).length;
  const percent = total > 0 ? Math.round((unlockedCount / total) * 100) : 0;
  const featured = resolveFeaturedAchievements(featuredIds, state);
  /** Linha única (progresso + emblemas) quando há emblema pra mostrar; vazio mantém o card de incentivo. */
  const compact = isLoading || featured.length > 0;

  return (
    <View style={styles.section}>
      <Pressable style={styles.sectionHeader} onPress={() => router.push("/profile/achievements")}>
        <View style={styles.sectionTitle}>
          <Feather name="award" size={16} color={colors.primary} />
          <Text style={styles.sectionTitleText}>{t("achievements.screenTitle")}</Text>
        </View>
        <View style={styles.seeAll}>
          <Text variant="muted" style={styles.seeAllText}>
            {t("achievements.cardSeeAll")}
          </Text>
          <Feather name="chevron-right" size={16} color={colors.muted} />
        </View>
      </Pressable>

      <Glass style={compact ? [styles.card, styles.cardCompact] : styles.card}>
        {isLoading ? (
          <View style={styles.compactRow}>
            <View style={styles.compactProgress}>
              <Skeleton width="70%" height={14} style={{ marginBottom: spacing.sm }} />
              <Skeleton width="100%" height={6} borderRadius={radius.full} />
            </View>
            <View style={styles.badgeStack}>
              {[0, 1, 2, 3].map((i) => (
                <Skeleton
                  key={i}
                  width={STACK_BADGE_SIZE}
                  height={STACK_BADGE_SIZE}
                  borderRadius={radius.full}
                  style={i > 0 ? { marginLeft: -STACK_OVERLAP } : undefined}
                />
              ))}
            </View>
          </View>
        ) : featured.length > 0 ? (
          /*
           * LINHA ÚNICA (2026-12-11, opção B do mockup) — à esquerda o texto
           * pequeno "24 de 28 desbloqueadas" + 86% e a barra (iguais ao que
           * já existia); à direita os emblemas em destaque, pequenos e
           * sobrepostos, cada um ainda abrindo o detalhe. O "+N" e os nomes
           * saíram daqui: "Ver todas" (cabeçalho) leva à lista completa.
           */
          <View style={styles.compactRow}>
            <View style={styles.compactProgress}>
              <View style={styles.progressRow}>
                <Text style={styles.progressLabelCompact} numberOfLines={1}>
                  {t("achievements.cardUnlockedCount", { current: unlockedCount, total })}
                </Text>
                <Text style={styles.progressPercentCompact}>{percent}%</Text>
              </View>
              <View style={styles.progressTrackCompact}>
                <View style={[styles.progressFill, { width: `${percent}%` }]} />
              </View>
            </View>
            <View style={styles.badgeStack}>
              {featured.map((achievement, index) => (
                <Pressable
                  key={achievement.id}
                  hitSlop={4}
                  style={index > 0 ? { marginLeft: -STACK_OVERLAP } : undefined}
                  onPress={() => router.push(`/profile/achievements/${achievement.id}`)}
                >
                  <Image source={achievement.colorImage} style={styles.stackBadgeImage} resizeMode="contain" />
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          <>
            <View style={styles.progressRow}>
              <Text style={styles.progressLabel}>
                {t("achievements.cardUnlockedCount", { current: unlockedCount, total })}
              </Text>
              <Text style={styles.progressPercent}>{percent}%</Text>
            </View>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${percent}%` }]} />
            </View>

            <View style={styles.emptyState}>
              <Feather name="award" size={22} color={colors.muted} style={{ opacity: 0.5 }} />
              <Text variant="muted" style={styles.emptyStateText}>
                {t("achievements.cardEmptyHint")}
              </Text>
            </View>
          </>
        )}
      </Glass>
    </View>
  );
});

const styles = StyleSheet.create({
  section: {
    marginBottom: spacing.lg,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  sectionTitleText: {
    fontSize: fontSize.md,
    fontWeight: "700",
    color: colors.text,
  },
  seeAll: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  seeAllText: {
    fontSize: fontSize.sm,
  },
  card: {
    padding: spacing.md,
    borderRadius: radius.lg,
  },
  cardCompact: {
    padding: spacing.sm + 6,
  },
  compactRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm + 6,
  },
  compactProgress: {
    flex: 1,
    minWidth: 0,
  },
  progressLabelCompact: {
    flexShrink: 1,
    fontSize: fontSize.xsPlus,
    lineHeight: 18,
    color: colors.text,
  },
  progressPercentCompact: {
    fontSize: fontSize.xsPlus,
    lineHeight: 18,
    fontWeight: "700",
    color: colors.primary,
  },
  progressTrackCompact: {
    height: 7,
    borderRadius: radius.full,
    backgroundColor: "rgba(255,255,255,0.08)",
    overflow: "hidden",
  },
  badgeStack: {
    flexDirection: "row",
    alignItems: "center",
  },
  stackBadgeImage: {
    width: STACK_BADGE_SIZE,
    height: STACK_BADGE_SIZE,
  },
  progressRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: spacing.xs,
  },
  progressLabel: {
    fontSize: fontSize.sm,
    color: colors.text,
  },
  progressPercent: {
    fontSize: fontSize.sm,
    fontWeight: "700",
    color: colors.primary,
  },
  // Mesmos valores de `progressTrack`/`progressFill` já usados na tela
  // de detalhe (`app/profile/achievements/[id].tsx`) — mesmo
  // componente visual, não reinventado aqui.
  progressTrack: {
    height: 7,
    borderRadius: radius.full,
    backgroundColor: "rgba(255,255,255,0.08)",
    overflow: "hidden",
    marginBottom: spacing.md,
  },
  progressFill: {
    height: "100%",
    borderRadius: radius.full,
    backgroundColor: colors.primary,
  },
  badgeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  badgeSlot: {
    alignItems: "center",
    width: BADGE_SIZE + spacing.sm,
    gap: spacing.xs,
  },
  badgeImage: {
    width: BADGE_SIZE,
    height: BADGE_SIZE,
  },
  badgeName: {
    textAlign: "center",
    fontSize: fontSize.micro,
    fontWeight: "600",
    color: colors.text,
    lineHeight: 13,
  },
  remainingCircle: {
    width: BADGE_SIZE,
    height: BADGE_SIZE,
    borderRadius: radius.full,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: "rgba(255,255,255,0.25)",
    backgroundColor: "rgba(255,255,255,0.05)",
    alignItems: "center",
    justifyContent: "center",
  },
  remainingText: {
    fontSize: fontSize.sm,
    fontWeight: "700",
    color: colors.text,
  },
  emptyState: {
    alignItems: "center",
    gap: spacing.xs,
    paddingVertical: spacing.sm,
  },
  emptyStateText: {
    textAlign: "center",
    fontSize: fontSize.xs,
    lineHeight: 17,
    paddingHorizontal: spacing.md,
  },
});
