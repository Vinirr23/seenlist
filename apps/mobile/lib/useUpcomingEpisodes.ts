import { useCallback, useEffect, useRef, useState } from "react";
import { buildUpcomingGroups, fetchUpcomingRaw, type UpcomingGroup } from "./upcomingEpisodes";
import { useTranslation } from "./i18n/LocaleProvider";
import { useAuth } from "./auth/AuthProvider";
import { readUpcomingCache, writeUpcomingCache } from "./upcomingCache";
import { dropAlreadyAired } from "./upcomingCacheCore";
import { todayLocalKey } from "./localDate";

export interface UseUpcomingEpisodesOptions {
  /**
   * 2026-11-22 (opção A) — `false` = só desenha o que já está no cache local
   * (leitura do AsyncStorage, sem rede); a busca de rede só começa quando vira
   * `true`. A Home liga isto depois de a lista principal estar pronta, ou na
   * hora em que a aba "Em breve" é aberta. Default `true` (mesmo comportamento
   * de antes pra quem não passa nada).
   */
  enabled?: boolean;
  /**
   * `true` = pré-busca de fundo (faixa "bulk", não disputa com o que está na
   * tela); `false` = a pessoa está olhando a aba "Em breve" (faixa
   * "interactive"). Lido só quando a busca começa — mudar depois não refaz a busca.
   */
  background?: boolean;
}

export function useUpcomingEpisodes(options: UseUpcomingEpisodesOptions = {}) {
  const { enabled = true, background = false } = options;
  const { locale } = useTranslation();
  const { session } = useAuth();
  const userId = session?.user?.id;
  const [groups, setGroups] = useState<UpcomingGroup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isError, setIsError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const backgroundRef = useRef(background);
  backgroundRef.current = background;
  // A busca real pode terminar ANTES da leitura do cache — nesse caso o cache velho não pode sobrescrever.
  const fetchedFreshRef = useRef(false);
  const hasCachedDataRef = useRef(false);

  // Cache local (2026-11-20): desenha na hora o que já se sabia; a busca real (efeito abaixo) substitui. Independe de `enabled` — é só leitura local.
  useEffect(() => {
    let cancelled = false;
    fetchedFreshRef.current = false;
    hasCachedDataRef.current = false;
    readUpcomingCache(userId, locale).then((cached) => {
      if (cancelled || fetchedFreshRef.current || !cached) return;
      const episodes = dropAlreadyAired(cached.episodes, todayLocalKey());
      hasCachedDataRef.current = true;
      setGroups(buildUpcomingGroups(episodes, cached.watchedKeys));
      setIsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [locale, userId]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setIsError(false);
    // Sem cache na tela, mostra o esqueleto até a busca terminar; com cache, mantém o que está desenhado.
    if (reloadToken > 0 || !hasCachedDataRef.current) setIsLoading(true);

    fetchUpcomingRaw(locale, backgroundRef.current ? "bulk" : "interactive")
      .then((raw) => {
        if (cancelled) return;
        fetchedFreshRef.current = true;
        setGroups(buildUpcomingGroups(raw.episodes, raw.watchedKeys));
        void writeUpcomingCache(userId, locale, raw.episodes, raw.watchedKeys);
      })
      .catch((error) => {
        console.error("[useUpcomingEpisodes] Falha ao buscar próximos episódios", error);
        // Com dados do cache na tela, falha de rede não vira tela de erro — mantém o que já está desenhado.
        if (!cancelled && !hasCachedDataRef.current) setIsError(true);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, reloadToken, locale, userId]);

  const refetch = useCallback(() => setReloadToken((n) => n + 1), []);

  return { groups, isLoading, isError, refetch };
}
