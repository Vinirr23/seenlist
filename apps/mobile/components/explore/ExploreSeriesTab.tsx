import { memo, useMemo } from "react";
import { View, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Text } from "@/components/ui";
import { useDiscoverList, useDiscoverByGenre, useDiscoverSimilar } from "@/lib/useDiscoverList";
import { useFavoriteGenres } from "@/lib/useFavoriteGenres";
import { useAnchorTitle } from "@/lib/useAnchorTitle";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { highlightTitle } from "@/lib/i18n/highlightTitle";
import { DiscoverCarousel } from "./DiscoverCarousel";
import { GenreChips } from "./GenreChips";
import { ExploreSectionDivider } from "./ExploreSectionDivider";
import { MemoryGameEntryCard } from "@/components/games/MemoryGameEntryCard";
import { colors, spacing } from "@/lib/theme";

/**
 * PORTE DO WEB (2026-09-02 — "vamos implementar as mudanças que
 * foram feitas no web", reformulação completa da Explorar) — mesma
 * estrutura/ordem exata de `apps/web/components/explore/ExploreSeriesTab.tsx`
 * (ver `ExploreMoviesTab.tsx` deste app pro racional completo das
 * diferenças deliberadas em relação ao web — mesmo aqui):
 *
 * 1. Populares no SeenList (`trending_series`, ícone de chama âmbar).
 * 2. Porque você assistiu a [X] (só se houver título-âncora).
 * 3. Seus gêneros favoritos (chips, clicáveis).
 * 4. Principais séries para você (só se houver gênero favorito).
 * 5. Novas séries (`on_the_air_series`).
 *
 * CORREÇÃO (2026-09-02 — "no web, explorar tem uma seta '>' e
 * infinite scroll, implementa TUDO no mobile, não assuma nada") — toda
 * seção agora tem `viewAllHref`, igual ao web — ver comentário
 * completo em `ExploreMoviesTab.tsx`.
 */
/**
 * MEMOIZADO (2026-09-17, mesmo achado/correção de `ExploreMoviesTab.tsx`
 * — ver o comentário grande lá pro racional completo) — mesmo padrão
 * de vários hooks independentes forçando re-render à toa dos 4
 * `DiscoverCarousel` filhos.
 */
export const ExploreSeriesTab = memo(function ExploreSeriesTab() {
  const { topSeriesGenres, isLoading: favoriteGenresLoading, hasCompletedItems } = useFavoriteGenres();
  const topGenre = topSeriesGenres[0] ?? null;
  const forYou = useDiscoverByGenre("genre_series", topGenre?.genreId ?? null);
  const { anchor, isLoading: anchorLoading } = useAnchorTitle("series");
  const becauseYouWatched = useDiscoverSimilar("similar_series", anchor?.id ?? null);
  const trendingSeries = useDiscoverList("trending_series");
  const onTheAirSeries = useDiscoverList("on_the_air_series");
  const { t } = useTranslation();

  const showForYou = hasCompletedItems && (favoriteGenresLoading || !!topGenre);
  const showBecauseYouWatched = hasCompletedItems && (anchorLoading || !!anchor);

  const trendingTitle = useMemo(
    () => (
      <View style={styles.flameTitleRow}>
        <Ionicons name="flame" size={16} color={colors.primary} />
        <Text variant="subtitle" style={{ color: colors.primary }}>
          {t("seriesHome.popularSeries")}
        </Text>
      </View>
    ),
    [t]
  );
  const becauseYouWatchedTitle = useMemo(
    () => (
      <Text variant="subtitle" style={styles.title}>
        {anchor ? highlightTitle(t("explore.discover.becauseYouWatched"), anchor.title) : "…"}
      </Text>
    ),
    [t, anchor]
  );
  const forYouTitle = useMemo(
    () => (
      <Text variant="subtitle" style={styles.title}>
        {t("explore.discover.topSeriesForYou")}
      </Text>
    ),
    [t]
  );
  const onTheAirTitle = useMemo(
    () => (
      <Text variant="subtitle" style={styles.title}>
        {t("explore.discover.onTheAir")}
      </Text>
    ),
    [t]
  );

  /** Gêneros só aparecem se carregando ou com algum gênero (mesma regra interna do `GenreChips`) — a linha acompanha. */
  const showGenres = favoriteGenresLoading || topSeriesGenres.length > 0;

  return (
    <View style={styles.wrap}>
      <DiscoverCarousel
        sectionGap={24}
        title={trendingTitle}
        items={trendingSeries.items}
        isLoading={trendingSeries.isLoading}
        viewAllHref="/explore/all/trending_series"
      />

      {/* NOVO (2026-12-10) — entrada do jogo da memória, logo depois do primeiro carrossel. */}
      <ExploreSectionDivider />
      <MemoryGameEntryCard />

      {showBecauseYouWatched && (
        <>
          <ExploreSectionDivider />
          <DiscoverCarousel
            sectionGap={24}
            title={becauseYouWatchedTitle}
            items={becauseYouWatched.items}
            isLoading={anchorLoading || becauseYouWatched.isLoading}
            viewAllHref={anchor ? `/explore/similar/series/${anchor.id}?title=${encodeURIComponent(anchor.title)}` : undefined}
          />
        </>
      )}

      {showGenres && (
        <>
          <ExploreSectionDivider />
          <GenreChips title={t("explore.discover.yourGenres")} genres={topSeriesGenres} isLoading={favoriteGenresLoading} mediaType="series" />
        </>
      )}

      {showForYou && (
        <>
          <ExploreSectionDivider />
          <DiscoverCarousel
            sectionGap={24}
            title={forYouTitle}
            items={forYou.items}
            isLoading={favoriteGenresLoading || forYou.isLoading}
            viewAllHref={topGenre ? `/explore/genre/series/${topGenre.genreId}` : undefined}
          />
        </>
      )}

      <ExploreSectionDivider />
      <DiscoverCarousel
        title={onTheAirTitle}
        items={onTheAirSeries.items}
        isLoading={onTheAirSeries.isLoading}
        viewAllHref="/explore/all/on_the_air_series"
      />
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    paddingTop: spacing.sm,
  },
  title: {
    color: colors.text,
  },
  flameTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
});
