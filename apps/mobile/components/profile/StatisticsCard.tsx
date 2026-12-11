// `ScrollView` saiu daqui: era resto do carrossel revertido em
// 2026-09-03 (ver "REVERTIDO" na doc do componente), já não tinha uso.
import { memo, useEffect, useRef } from "react";
import { View, Image, Pressable, StyleSheet, Animated, Easing } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useProfileStats } from "@/lib/useProfileStats";
import { formatWatchDuration } from "@/lib/profileStats";
import { Text, Skeleton, Glass, GelSurface, CountingNumber } from "@/components/ui";
import { PageError } from "../media/PageError";
import { ChristmasLights } from "@/components/christmas/ChristmasLights";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { INTL_LOCALES } from "@/lib/i18n/translations";
import { colors, radius, spacing, fontSize } from "@/lib/theme";

/**
 * Mesma imagem de brilho já desfocada usada pelo `AmbientGlow`
 * (`components/ui/Glass.tsx`) e pelo brilho da aba ativa da barra
 * (`app/(tabs)/_layout.tsx`) — ver o histórico completo no `Glass.tsx`:
 * um `LinearGradient` NÃO reproduz `radial-gradient` (não tem queda
 * radial, a mancha vira faixa/círculo de borda definida), e a solução
 * validada no aparelho foi o PNG que já nasce borrado, colorido por
 * `tintColor`.
 */
const GLOW_IMAGE = require("../../assets/images/glow-soft.png");

/**
 * CORREÇÃO (2026-09-04, print real mobile × web lado a lado — "está um
 * pouco diferente") — o card saía CINZA LAVADO, e por tabela a legenda
 * de cada métrica sumia (mesmo `colors.muted` do web, #8C93A8: o
 * problema nunca foi a cor do texto, foi o fundo atrás dele ficar
 * claro demais e comer o contraste).
 *
 * Causa raiz: o web pinta DUAS manchas RADIAIS pequenas, de canto —
 * `radial-gradient(55% 65% at 14% 10%, rgba(255,255,255,0.17),
 * transparent 55%)` e `radial-gradient(50% 55% at 92% 100%,
 * rgba(42,127,184,0.18), transparent 60%)`. Eu tinha portado as duas
 * como `LinearGradient` do canto superior esquerdo até (0.7, 0.65):
 * um véu branco cobrindo ~2/3 do card, onde o web tem um brilho de
 * canto que já morre aos 55%. Somando com o `gradientNeutral` que o
 * próprio `Glass` desenha, o miolo do card ficava ~1,7× mais branco
 * que o web.
 *
 * A geometria abaixo é lida direto do CSS: numa `radial-gradient` com
 * tamanho explícito, `55% 65%` são os raios (da largura e da altura da
 * caixa) da elipse final, e `transparent 55%` corta a 55% desse raio —
 * então o brilho VISÍVEL tem raio 0,55 × 55% ≈ 30% da largura e
 * 0,55 × 65% ≈ 36% da altura, centrado em (14%, 10%). A caixa da
 * imagem é o dobro disso, deslocada pra manter o mesmo centro. O
 * `Glass` já tem `overflow: "hidden"`, então o que passa da borda é
 * recortado igual ao CSS faz.
 */
const CARD_GLOWS = [
  {
    key: "white",
    tint: "rgb(255,255,255)",
    opacity: 0.17,
    // centro (14%, 10%), raio visível ~30%×36% → caixa 60%×72%
    left: "-16%",
    top: "-26%",
    width: "60%",
    height: "72%",
  },
  {
    key: "blue",
    tint: "rgb(42,127,184)",
    opacity: 0.18,
    // centro (92%, 100%), raio visível ~30%×33% → caixa 60%×66%
    left: "62%",
    top: "67%",
    width: "60%",
    height: "66%",
  },
] as const;

/**
 * TASK-116 (correção — Perfil) — porta de `StatisticsCard.tsx`.
 * Card com 4 números de prévia — diferente do carrossel de 7
 * (`StatsCarousel`, usado só no perfil PÚBLICO de outra pessoa).
 * "Ver detalhes" leva pra `/profile/stats`, a tela completa com
 * abas Séries/Filmes.
 *
 * Redesign (a pedido, mesmo visual do web) — degradê de verdade via
 * `expo-linear-gradient` (instalado a pedido, precisou de build
 * novo). Ícone por métrica, "Ver detalhes" como pílula preenchida em
 * vez de só a seta. Carregando/erro usam fundo sólido (`cardStatic`)
 * — não faz sentido animar/degradê num estado que nem tem dado pra
 * mostrar ainda.
 *
 * REVERTIDO (2026-09-03, a pedido — "estatísticas, deixa igual web",
 * comparado ao vivo num celular físico) — tinha virado carrossel de
 * rolagem horizontal (pedido anterior, "quero essas estatísticas
 * apareçam como carrossel"), cada item no seu próprio `Glass`
 * (BlurView aninhado) — a 4ª métrica (tempo assistindo filmes) ficava
 * fora da tela, só visível arrastando, e a estrutura toda ficou
 * diferente do card único do web. Voltou a ser uma grade 2×2 (`grid`
 * abaixo) DENTRO do mesmo `Glass` externo do card — igual ao web
 * (`apps/web/components/profile/StatisticsCard.tsx`: `grid grid-cols-2
 * gap-4`, cada item é só ícone + coluna de texto, sem card próprio por
 * item). Toque continua só na pílula "Ver detalhes" — no web também é
 * só o `Link` da pílula, o resto do card não é clicável.
 */
/**
 * MEMOIZADO (2026-09-17, causa raiz do "delay na mudança de abas" —
 * ver `Glass.tsx`/`app/(tabs)/profile.tsx`) — zero props, então
 * `memo()` sem comparador nunca deixa passar um re-render desnecessário:
 * só recalcula quando o PRÓPRIO estado interno (`useProfileStats`)
 * muda, nunca porque um hook IRMÃO em `ProfileScreen` (`useFollowCounts`,
 * `useSeriesActivityIds`, etc.) resolveu e disparou um re-render do pai.
 */
export const StatisticsCard = memo(function StatisticsCard() {
  const router = useRouter();
  const { stats, isLoading, refetch } = useProfileStats();
  const { t, locale } = useTranslation();
  const numberFormatter = new Intl.NumberFormat(INTL_LOCALES[locale]);

  /**
   * Faixas de séries/filmes (2026-12-11, opção "G. duas faixas"): uma
   * animação só (0 → 1, 900ms, mesma curva do `CountingNumber`) enche as
   * duas barras quando os números aparecem pela primeira vez. Depois
   * disso (cache → número fresco da rede) o `progress` já está em 1 e a
   * barra só vai pro novo tamanho, sem recomeçar. Largura não roda no
   * driver nativo (`useNativeDriver: false`), igual ao `CountingNumber`.
   */
  const progress = useRef(new Animated.Value(0)).current;
  const hasStats = !!stats;
  useEffect(() => {
    if (!hasStats) return;
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 900,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [hasStats, progress]);

  if (isLoading && !stats) {
    return (
      <View style={[styles.card, styles.cardStatic]}>
        <View style={styles.header}>
          <Skeleton width={120} height={16} />
        </View>
        <Skeleton width={110} height={fontSize.xxl} />
        <Skeleton width={90} height={11} style={styles.skeletonLabel} />
        <Skeleton width="100%" height={6} style={styles.skeletonTrack} />
        <Skeleton width="100%" height={6} style={styles.skeletonTrack} />
      </View>
    );
  }
  if (!stats) {
    return (
      <View style={[styles.card, styles.cardStatic]}>
        <PageError message={t("profile.errorLoadStats")} onRetry={() => refetch()} />
      </View>
    );
  }

  /**
   * Números do card: o total (séries + filmes, em tempo) e as duas
   * faixas. Cada faixa é proporcional à MAIOR das duas (a maior enche
   * 100%), não a uma meta — o comprimento só compara séries com filmes.
   * Com tudo zerado as duas faixas ficam vazias (sem divisão por zero).
   */
  const totalMinutes = stats.seriesWatchMinutes + stats.movieWatchMinutes;
  const maxMinutes = Math.max(stats.seriesWatchMinutes, stats.movieWatchMinutes, 1);
  const tracks = [
    { key: "series", label: t("nav.series"), minutes: stats.seriesWatchMinutes, color: colors.primary },
    { key: "movies", label: t("nav.movies"), minutes: stats.movieWatchMinutes, color: colors.secondary },
  ];
  const bottomStats: { label: string; rawValue: number }[] = [
    { label: t("profile.stats.episodesWatched"), rawValue: stats.episodesWatched },
    { label: t("profile.stats.moviesCompleted"), rawValue: stats.moviesCompleted },
    { label: t("profile.stats.seriesCompleted"), rawValue: stats.seriesCompleted },
  ];

  /*
   * Este card foi o corpo de prova da calibração do vidro (2026-09-04,
   * aprovada no aparelho): a cor do véu, medida contra os pixels do
   * web, virou o `base` das receitas em `lib/theme.ts` e vale pra todo
   * `Glass` do app. Nada especial aqui — usa o padrão, como os outros.
   */
  return (
    <Glass style={styles.card}>
      {/* NATAL 2026 — pisca-pisca no topo do card (só na temporada). */}
      <ChristmasLights top={0} />
      {/*
        * CORREÇÃO (a pedido, 2026-09-02 — comparação lado a lado com
        * print real do web, "não está igual") — `StatisticsCard.tsx`
        * do web pinta o card com DOIS `radial-gradient`: um branco no
        * canto superior esquerdo, outro azulado no canto inferior
        * direito, por CIMA do vidro neutro. O `Glass` genérico daqui
        * só tem o gradiente neutro (`glass.gradientNeutral`,
        * `Glass.tsx`, igual em todo card do app) — sem essas duas
        * manchas extras, o card ficava mais uniforme/chapado que o
        * web. Camadas extra aqui, iguais ao mesmo ajuste feito nas
        * pílulas de contagem do Perfil (`profile.tsx`) — ajuste no
        * COMPONENTE, `Glass.tsx` continua intocado.
        */}
      {/* `pointerEvents` é prop de `View`, não de `Image` — daí a View em volta (mesma caixa, geometria inalterada). */}
      <View style={StyleSheet.absoluteFillObject} pointerEvents="none">
        {CARD_GLOWS.map((glow) => (
          <Image
            key={glow.key}
            source={GLOW_IMAGE}
            // `stretch` (e não `cover`): o web usa raios diferentes pra
            // largura e altura, ou seja uma ELIPSE — esticar a imagem na
            // caixa calculada é o que reproduz isso.
            resizeMode="stretch"
            style={{
              position: "absolute",
              left: glow.left,
              top: glow.top,
              width: glow.width,
              height: glow.height,
              tintColor: glow.tint,
              opacity: glow.opacity,
            }}
          />
        ))}
      </View>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Feather name="bar-chart-2" size={16} color={colors.primary} />
          <Text variant="label">{t("profile.statistics")}</Text>
        </View>
        <Pressable onPress={() => router.push("/profile/stats")}>
          <GelSurface style={styles.pillButton} webCalibrated>
            <Text style={styles.pillButtonText}>{t("profile.viewDetails")}</Text>
            <Feather name="chevron-right" size={12} color={colors.background} />
          </GelSurface>
        </Pressable>
      </View>
      <CountingNumber
        value={totalMinutes}
        formatter={(n) => formatWatchDuration(n, t).primary}
        style={styles.bigValue}
        numberOfLines={1}
      />
      <Text variant="muted" style={styles.label}>
        {t("profile.stats.totalWatched")}
      </Text>

      <View style={styles.tracks}>
        {tracks.map((track) => (
          <View key={track.key} style={styles.trackRow}>
            <Text variant="muted" style={styles.trackLabel} numberOfLines={1}>
              {track.label}
            </Text>
            <View style={styles.trackBar}>
              <Animated.View
                style={[
                  styles.trackFill,
                  {
                    backgroundColor: track.color,
                    width: progress.interpolate({
                      inputRange: [0, 1],
                      outputRange: ["0%", `${(track.minutes / maxMinutes) * 100}%`],
                    }),
                  },
                ]}
              />
            </View>
            <Text style={styles.trackValue} numberOfLines={1}>
              {formatWatchDuration(track.minutes, t).primary}
            </Text>
          </View>
        ))}
      </View>

      <View style={styles.bottomRow}>
        {bottomStats.map((item) => (
          <View key={item.label} style={styles.bottomItem}>
            <CountingNumber
              value={item.rawValue}
              formatter={(n) => numberFormatter.format(n)}
              style={styles.bottomValue}
              numberOfLines={1}
            />
            <Text variant="muted" style={styles.bottomLabel}>
              {item.label}
            </Text>
          </View>
        ))}
      </View>
    </Glass>
  );
});

const styles = StyleSheet.create({
  skeletonLabel: {
    marginTop: 4,
  },
  card: {
    borderRadius: radius.lg,
    padding: spacing.md,
    /*
     * A borda deste card NÃO é definida aqui de propósito. Ela vem do
     * `Glass` com a prop `rim`, que pinta COR POR LADO no mesmo anel de
     * 1px (topo claro, laterais no 0.10 literal do web, base escura) —
     * ver `rimBorder` em `components/ui/Glass.tsx`, com a medição.
     *
     * Uma tentativa anterior fixava `borderColor` uniforme em 0.06 aqui.
     * Removida: como o `style` do componente é a ÚLTIMA camada do array
     * no `Glass`, ela sobrescrevia as cores por lado e apagava
     * justamente a espessura de vidro que se queria.
     */
  },
  cardStatic: {
    backgroundColor: colors.surface,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm + 4,
  },
  /** CORREÇÃO (2026-09-03, comparado com o web) — era `spacing.xs` (4); o web usa `gap-2` (`StatisticsCard.tsx`, "flex items-center gap-2" do cabeçalho) = 8px. */
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  /**
   * CORREÇÃO (2026-09-04, print real mobile × web) — a pílula estava
   * visivelmente menor que a do web. Valores do web
   * (`StatisticsCard.tsx`, classes do `Link`): `px-3.5` = 14px,
   * `py-2` = 8px, `gap-1` = 4px. Eu tinha 10 / 4 / 2 — cada um pela
   * metade ou perto disso, o que encolhia o botão inteiro.
   */
  pillButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    borderRadius: radius.full,
    paddingHorizontal: 14,
    /**
     * CORREÇÃO (2026-09-04, medido) — o web usa `py-2` (8) e o mobile
     * também usava, mas a altura final saía menor: normalizando pela
     * largura do card, 7.51% contra 7.78% do web (~1px a menos). A causa
     * é a caixa de linha: o mesmo texto de 11px ocupa menos altura no RN
     * do que no navegador. Meio pixel de cada lado fecha exatamente essa
     * diferença, sem mexer em fonte nem em largura.
     */
    paddingVertical: spacing.sm + 0.5,
  },
  /**
   * CORREÇÃO (2026-09-03, a pedido — "o botão 'ver detalhes' ainda não
   * está igual ao web") — faltava `textTransform: "uppercase"` (web:
   * classe `uppercase`, `StatisticsCard.tsx`) — o texto vinha da
   * tradução em "Ver detalhes" (frase normal) e ficava assim na tela,
   * só o "Editar" (`profile.tsx`, `editButtonText`) já tinha esse
   * ajuste. Ver comentário em `Glass.tsx` (`gelWrap`) pro resto da
   * correção (borda + sombra que faltavam no botão em si).
   */
  // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.xxs` (era literal 11, mesmo valor).
  pillButtonText: {
    fontSize: fontSize.xxs,
    fontWeight: "700",
    color: colors.background,
    textTransform: "uppercase",
    /** `tracking-wide` do web = 0.025em; a 11px dá ~0.275px. Faltava aqui. */
    letterSpacing: 0.275,
  },
  skeletonTrack: {
    marginTop: spacing.md,
    borderRadius: radius.full,
  },
  /** Total de tempo assistido (séries + filmes). Número grande no topo do card. */
  bigValue: {
    fontSize: fontSize.xxl,
    fontWeight: "800",
    color: colors.text,
    // `lineHeight` explícito: sem ele a Plus Jakarta no iOS reserva uma caixa de linha bem mais alta que o texto.
    lineHeight: 32,
  },
  tracks: {
    marginTop: spacing.sm + 4,
    gap: spacing.sm,
  },
  trackRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  trackLabel: {
    width: 52,
    fontSize: fontSize.xs,
    lineHeight: 16,
  },
  trackBar: {
    flex: 1,
    height: 6,
    borderRadius: radius.full,
    backgroundColor: "rgba(255,255,255,0.10)",
    overflow: "hidden",
  },
  trackFill: {
    height: "100%",
    borderRadius: radius.full,
  },
  trackValue: {
    minWidth: 64,
    textAlign: "right",
    fontSize: fontSize.sm,
    lineHeight: 18,
    fontWeight: "700",
    color: colors.text,
  },
  bottomRow: {
    flexDirection: "row",
    gap: spacing.md,
    marginTop: spacing.sm + 4,
    paddingTop: spacing.sm + 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  bottomItem: {
    flex: 1,
    minWidth: 0,
  },
  bottomValue: {
    fontSize: fontSize.lg,
    lineHeight: 22,
    fontWeight: "700",
    color: colors.text,
  },
  bottomLabel: {
    fontSize: fontSize.xs,
    lineHeight: 15,
  },
  /** CORREÇÃO (2026-09-03, comparado com o web) — era 11; o web usa `text-xs` (`StatisticsCard.tsx`, legenda de cada métrica) = 12px. */
  label: {
    fontSize: fontSize.xs,
    lineHeight: 16,
  },
});
