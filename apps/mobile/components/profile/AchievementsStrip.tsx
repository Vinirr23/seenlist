import { memo, useCallback, useEffect, useRef, useState } from "react";
import { View, Image, Pressable, StyleSheet, Animated, Easing } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { Text, Skeleton } from "@/components/ui";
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

const STACK_BADGE_SIZE = 32;
const STACK_OVERLAP = 8;
/**
 * VIDRO DOS BLOCOS (2026-12-11, opção B do mockup "no padrão do app") —
 * mesma receita dos cards do app, sem `BlurView` aninhado (o card de fora
 * já é um `Glass`): véu branco translúcido + borda de 1px com topo claro e
 * base escura (o "rim" do `Glass`). Compartilhado com os blocos de
 * `StatisticsCard`.
 */
export const GLASS_TILE = {
  backgroundColor: "rgba(255,255,255,0.05)",
  borderWidth: 1,
  borderTopColor: "rgba(255,255,255,0.22)",
  borderLeftColor: "rgba(255,255,255,0.12)",
  borderRightColor: "rgba(255,255,255,0.12)",
  borderBottomColor: "rgba(0,0,0,0.25)",
  borderRadius: radius.md + 6,
  overflow: "hidden",
} as const;

/**
 * FAIXA DE CONQUISTAS (2026-12-11) — o card "Conquistas" separado foi
 * fundido em "Minha Jornada" (opção 4 do mockup). Esta é a faixa larga no
 * pé do card: "CONQUISTAS · 24/28", o percentual, a barra (animada) e os
 * emblemas em destaque pequenos e sobrepostos. Tocar na faixa abre a lista
 * completa; cada emblema abre o próprio detalhe.
 *
 * A lógica de dados é a mesma do `AchievementsCard` antigo (só LÊ o estado
 * já calculado; quem confere e grava critérios é a tela de Conquistas) e
 * as mesmas regras valem: só emblemas já desbloqueados aparecem, e com 0
 * desbloqueados a faixa continua visível (barra zerada), sem emblemas.
 */
export const AchievementsStrip = memo(function AchievementsStrip() {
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
          console.error("[AchievementsStrip] Falha ao buscar conquistas", error);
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

  /**
   * Barra animada: enche de 0 até o percentual quando os dados chegam
   * (900ms, mesma curva do `CountingNumber`). Em refoco o valor não muda e
   * não recomeça; se mudar (nova conquista), só segue pro novo valor.
   * Largura não roda no driver nativo (`useNativeDriver: false`).
   */
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (isLoading) return;
    const animation = Animated.timing(progress, {
      toValue: percent,
      duration: 900,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [isLoading, percent, progress]);
  const progressWidth = progress.interpolate({ inputRange: [0, 100], outputRange: ["0%", "100%"] });

  if (isLoading) {
    return <Skeleton width="100%" height={64} style={styles.skeleton} />;
  }

  return (
    <Pressable style={styles.strip} onPress={() => router.push("/profile/achievements")}>
      <View style={styles.main}>
        <View style={styles.headerRow}>
          <View style={styles.titleRow}>
            <Feather name="award" size={14} color={colors.primary} />
            <Text style={styles.title} numberOfLines={1}>
              {t("achievements.screenTitle")}
            </Text>
          </View>
          <Text style={styles.count} numberOfLines={1}>
            {unlockedCount}/{total} <Text style={styles.percent}>· {percent}%</Text>
          </Text>
        </View>
        <View style={styles.track}>
          <Animated.View style={[styles.fill, { width: progressWidth }]} />
        </View>
      </View>
      {featured.length > 0 && (
        <View style={styles.stack}>
          {featured.map((achievement, index) => (
            <Pressable
              key={achievement.id}
              hitSlop={4}
              style={index > 0 ? { marginLeft: -STACK_OVERLAP } : undefined}
              onPress={() => router.push(`/profile/achievements/${achievement.id}`)}
            >
              <Image source={achievement.colorImage} style={styles.badge} resizeMode="contain" />
            </Pressable>
          ))}
        </View>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  skeleton: {
    borderRadius: 16,
  },
  /** Faixa de vidro (receita `GLASS_TILE`). */
  strip: {
    ...GLASS_TILE,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm + 4,
    paddingVertical: spacing.sm + 4,
    paddingHorizontal: spacing.md - 2,
  },
  main: {
    flex: 1,
    minWidth: 0,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  titleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  title: {
    flexShrink: 1,
    fontSize: fontSize.xsPlus,
    lineHeight: 18,
    fontWeight: "700",
    color: colors.text,
  },
  count: {
    fontSize: fontSize.xs,
    lineHeight: 16,
    fontWeight: "800",
    color: colors.text,
  },
  percent: {
    fontWeight: "700",
    color: colors.primary,
  },
  track: {
    height: 7,
    borderRadius: radius.full,
    backgroundColor: "rgba(255,255,255,0.12)",
    overflow: "hidden",
  },
  fill: {
    height: "100%",
    borderRadius: radius.full,
    backgroundColor: colors.primary,
  },
  stack: {
    flexDirection: "row",
    alignItems: "center",
  },
  badge: {
    width: STACK_BADGE_SIZE,
    height: STACK_BADGE_SIZE,
  },
});
