import { useCallback, useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@/lib/auth/AuthProvider";
import { fetchLibraryItems } from "@/lib/library";
import { fetchPublicLibraryItems } from "@/lib/publicProfile";
import { computeProfileStats, type ProfileStats } from "./profileStats";
import { useTranslation } from "./i18n/LocaleProvider";

const PROFILE_STATS_CACHE_VERSION = 1;

function profileStatsCacheKeyFor(userId: string): string {
  return `seenlist:profile-stats:v${PROFILE_STATS_CACHE_VERSION}:${userId}`;
}

/**
 * CACHE-FIRST (2026-12-11, "perfil com cache") — o resultado de
 * `computeProfileStats` (12 números, não a biblioteca inteira) é guardado
 * por usuário. Na abertura do Perfil o último resultado aparece NA HORA
 * (sem esqueleto) e a busca da biblioteca roda em segundo plano
 * atualizando os números; se essa busca falhar e já havia cache na tela,
 * o cache continua visível em vez de virar tela de erro. Os números não
 * dependem do idioma, por isso a chave não leva `locale` (o `locale` só
 * entra na busca, que traz títulos traduzidos).
 */
export function useProfileStats() {
  const { locale } = useTranslation();
  const { session } = useAuth();
  const cacheUserId = session?.user?.id;
  const [stats, setStats] = useState<ProfileStats | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const [isError, setIsError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  /** `true` assim que há números na tela (cache ou rede) — o esqueleto só aparece enquanto não há nada pra mostrar. */
  const hasStats = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setIsError(false);
    if (!hasStats.current) setIsLoading(true);

    // 1) Cache: mostra o último resultado assim que ler do disco.
    if (cacheUserId) {
      AsyncStorage.getItem(profileStatsCacheKeyFor(cacheUserId))
        .then((raw) => {
          if (cancelled || !raw) return;
          const cached = JSON.parse(raw) as ProfileStats;
          if (!cached || typeof cached.episodesWatched !== "number") return;
          hasStats.current = true;
          // Só usa o cache se a busca fresca ainda não respondeu.
          setStats((current) => current ?? cached);
          setIsError(false);
          setIsLoading(false);
        })
        .catch((error) => {
          console.warn("[useProfileStats] Cache local de estatísticas corrompido — ignorando", error);
        });
    }

    // 2) Rede: sempre busca e atualiza (e regrava o cache).
    fetchLibraryItems(undefined, locale)
      .then((items) => {
        if (cancelled) return;
        const fresh = computeProfileStats(items);
        hasStats.current = true;
        setStats(fresh);
        if (cacheUserId) {
          AsyncStorage.setItem(profileStatsCacheKeyFor(cacheUserId), JSON.stringify(fresh)).catch((error) => {
            console.warn("[useProfileStats] Falha ao salvar cache local de estatísticas", error);
          });
        }
      })
      .catch((error) => {
        console.error("[useProfileStats] Falha ao calcular estatísticas", error);
        // Com cache já na tela, não troca por tela de erro.
        if (!cancelled && !hasStats.current) setIsError(true);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken, locale, cacheUserId]);

  const refetch = useCallback(() => setReloadToken((n) => n + 1), []);

  return { stats, isLoading, isError, refetch };
}

export function usePublicProfileStats(userId: string | null) {
  const { locale } = useTranslation();
  const [stats, setStats] = useState<ProfileStats | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const [isError, setIsError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setIsLoading(true);
    setIsError(false);
    fetchPublicLibraryItems(userId, locale)
      .then((items) => {
        if (!cancelled) setStats(computeProfileStats(items));
      })
      .catch((error) => {
        console.error("[usePublicProfileStats] Falha ao calcular estatísticas", error);
        if (!cancelled) setIsError(true);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, reloadToken, locale]);

  const refetch = useCallback(() => setReloadToken((n) => n + 1), []);

  return { stats, isLoading, isError, refetch };
}
