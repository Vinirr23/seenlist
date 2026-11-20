import { useCallback, useEffect, useState } from "react";
import { buildUpcomingGroups, fetchUpcomingRaw, type UpcomingGroup } from "./upcomingEpisodes";
import { useTranslation } from "./i18n/LocaleProvider";
import { useAuth } from "./auth/AuthProvider";
import { readUpcomingCache, writeUpcomingCache } from "./upcomingCache";
import { dropAlreadyAired } from "./upcomingCacheCore";
import { todayLocalKey } from "./localDate";

export function useUpcomingEpisodes() {
  const { locale } = useTranslation();
  const { session } = useAuth();
  const userId = session?.user?.id;
  const [groups, setGroups] = useState<UpcomingGroup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isError, setIsError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let hasCachedData = false;
    let fetchedFresh = false; // a busca real pode terminar ANTES da leitura do cache — nesse caso o cache velho não pode sobrescrever.
    setIsError(false);

    // Cache local (2026-11-20): desenha na hora o que já se sabia; a busca real abaixo substitui. Só no primeiro carregamento — um refetch manual mantém o que está na tela.
    if (reloadToken === 0) {
      setIsLoading(true);
      readUpcomingCache(userId, locale).then((cached) => {
        if (cancelled || fetchedFresh || !cached) return;
        const episodes = dropAlreadyAired(cached.episodes, todayLocalKey());
        hasCachedData = true;
        setGroups(buildUpcomingGroups(episodes, cached.watchedKeys));
        setIsLoading(false);
      });
    } else {
      setIsLoading(true);
    }

    fetchUpcomingRaw(locale)
      .then((raw) => {
        if (cancelled) return;
        fetchedFresh = true;
        setGroups(buildUpcomingGroups(raw.episodes, raw.watchedKeys));
        void writeUpcomingCache(userId, locale, raw.episodes, raw.watchedKeys);
      })
      .catch((error) => {
        console.error("[useUpcomingEpisodes] Falha ao buscar próximos episódios", error);
        // Com dados do cache na tela, falha de rede não vira tela de erro — mantém o que já está desenhado.
        if (!cancelled && !hasCachedData) setIsError(true);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken, locale, userId]);

  const refetch = useCallback(() => setReloadToken((n) => n + 1), []);

  return { groups, isLoading, isError, refetch };
}
