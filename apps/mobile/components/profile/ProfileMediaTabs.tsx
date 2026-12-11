import { useSeriesActivityIds, useMovieActivityIds, useFavoriteIds } from "@/lib/profileMediaCarousel";
import { ProfileMediaCarousel } from "@/components/profile/ProfileMediaCarousel";
import { useTranslation } from "@/lib/i18n/LocaleProvider";

/**
 * Conteúdo das abas "Séries" e "Filmes" do Perfil. Os hooks que buscam
 * a ordem de atividade/favoritos moram AQUI (e não mais no
 * `ProfileScreen`), então só rodam depois que a aba é aberta pela
 * primeira vez — antes as 4 consultas disparavam na abertura do Perfil
 * mesmo com os carrosséis lá embaixo na tela.
 */
export function ProfileSeriesTab({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const seriesActivity = useSeriesActivityIds(userId);
  const favoriteSeries = useFavoriteIds(userId, "series");
  return (
    <>
      <ProfileMediaCarousel
        icon="tv"
        label={t("nav.series")}
        href="/profile/series"
        mediaType="series"
        ids={seriesActivity.ids}
        isLoadingIds={seriesActivity.isLoading}
      />
      <ProfileMediaCarousel
        icon="star"
        label={t("profile.favoriteSeries")}
        href="/profile/favorite-series"
        mediaType="series"
        ids={favoriteSeries.ids}
        isLoadingIds={favoriteSeries.isLoading}
        emptyLabel={t("profile.addFavoriteSeries")}
        emptyHref="/profile/series"
      />
    </>
  );
}

export function ProfileMoviesTab({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const movieActivity = useMovieActivityIds(userId);
  const favoriteMovies = useFavoriteIds(userId, "movie");
  return (
    <>
      <ProfileMediaCarousel
        icon="film"
        label={t("nav.movies")}
        href="/profile/movies"
        mediaType="movie"
        ids={movieActivity.ids}
        isLoadingIds={movieActivity.isLoading}
      />
      <ProfileMediaCarousel
        icon="star"
        label={t("profile.favoriteMovies")}
        href="/profile/favorite-movies"
        mediaType="movie"
        ids={favoriteMovies.ids}
        isLoadingIds={favoriteMovies.isLoading}
        emptyLabel={t("profile.addFavoriteMovies")}
        emptyHref="/profile/movies"
      />
    </>
  );
}
