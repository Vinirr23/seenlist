import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { View, FlatList, RefreshControl, Pressable, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import type { LibraryItem } from "@seenlist/types";
import { useLibraryItems } from "@/lib/useLibraryItems";
import { useViewModePreference } from "@/lib/useViewModePreference";
import { useTabBarClearance } from "@/lib/useTabBarClearance";
import { fetchNextEpisodesToWatchDetailed, type NextEpisodeToWatch } from "@/lib/nextEpisodeToWatch";
import { readNextEpisodesCache, saveNextEpisodesResult } from "@/lib/nextEpisodesCache";
import { coversAllIds, pendingMapFromCache } from "@/lib/nextEpisodesCacheCore";
import { useAuth } from "@/lib/auth/AuthProvider";
import { Screen, Text, GlassTargetProvider, AmbientGlow } from "@/components/ui";
import { ContinueWatchingListRow } from "@/components/media/ContinueWatchingListRow";
import { PosterGridItem, usePosterCardWidth, POSTER_GRID_GAP } from "@/components/media/PosterGrid";
import { ViewModeToggle } from "@/components/media/ViewModeToggle";
import { LibraryListSkeleton } from "@/components/media/LibraryListSkeleton";
import { LibraryGridSkeleton } from "@/components/media/LibraryGridSkeleton";
import { PageError } from "@/components/media/PageError";
import { SUBPAGE_GLOW_BLOBS } from "@/lib/glowBlobs";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { colors, spacing } from "@/lib/theme";

/**
 * PORTE DO WEB (2026-09-09) — destino do botão "Ver tudo" de "Continue
 * assistindo" (`ContinueWatchingAllView.tsx` do web,
 * rota `/series/continue-assistindo`).
 *
 * É a MESMA seleção da Home, sem o corte de 8. O comentário do web diz
 * isso com todas as letras: "visual idêntico, só sem o limite". Por
 * isso aqui se repete a regra de seleção da Home em vez de inventar
 * outra — a mesma exclusão de séries "Em dia" sem pendência real, a
 * mesma ordenação (watching antes de up_to_date, depois por
 * `updatedAt`) e o mesmo corte de 14 dias que separa "Faz um tempo que
 * você não assiste".
 *
 * A tela fica DENTRO da aba Séries (como `watchlist.tsx` e
 * `completed.tsx`), então soma `useTabBarClearance()` no
 * `paddingBottom` — a barra é `position: absolute` e cobriria o último
 * card.
 */
const STALE_AFTER_DAYS = 14;

/**
 * A PEDIDO (2026-09-30 — mesma mudança de `app/(tabs)/series/index.tsx`,
 * ver comentário completo lá) — pega a data mais recente entre
 * `updatedAt` (você mexeu na série) e `lastNewEpisodeAt` (saiu
 * episódio novo, detectado pelo recálculo automático).
 */
function mostRecentActivityAt(item: LibraryItem): string {
  const lastNewEpisodeAt = item.lastNewEpisodeAt;
  return lastNewEpisodeAt && lastNewEpisodeAt > item.updatedAt ? lastNewEpisodeAt : item.updatedAt;
}

/** A PEDIDO (2026-09-30, ver comentário completo em `lib/useLibraryItems.ts`) — mesmo atraso de retry, usado aqui pra `loadNextEpisodes`. */
const RETRY_DELAY_MS = 2500;

export default function ContinueWatchingAllScreen() {
  const router = useRouter();
  const { t, locale } = useTranslation();
  const { session } = useAuth();
  const userId = session?.user?.id;
  const { items, isLoading, isError, refreshing, refetch, refetchSilently } = useLibraryItems();
  /*
   * MESMO ESCOPO da Home (`"series-library"`) de propósito: no web o
   * `viewMode` é o mesmo estado nas duas telas, então trocar pra grade
   * aqui e voltar mantém a grade lá. Escopo próprio faria as duas
   * discordarem.
   */
  const { viewMode, setViewMode, isReady: viewModeReady } = useViewModePreference("series-library");
  const tabBarClearance = useTabBarClearance();
  /**
   * CORREÇÃO DE DESEMPENHO (2026-09-17, a pedido — "listas grandes tem
   * uma lentidão", confirmado pelo usuário testando no aparelho físico
   * com o blur já desligado — ou seja, a causa aqui é outra, não o
   * blur) — esta tela mostra a MESMA seleção da Home, "sem o corte de
   * 8" (ver comentário no topo do arquivo): pode crescer bastante. Era
   * `ScrollView` + `PosterGrid`/`.map()` (sem limite, desenha tudo de
   * uma vez), igual ao achado já corrigido em `movies.tsx`. Vira
   * `FlatList` nos dois modos.
   *
   * RISCO CONHECIDO, aceito a pedido do usuário — o modo LISTA usa
   * `ContinueWatchingListRow`, que depende de `layout={LinearTransition}`
   * do Reanimated pra animação aprovada de "as linhas de baixo deslizam
   * suavemente pra cima" ao marcar um episódio. Essa técnica tem
   * problemas de compatibilidade já documentados com `FlatList`/
   * `VirtualizedList` (o jeito como a lista posiciona/recicla células
   * pode não deixar a transição de layout do Reanimated rodar direito).
   * PRECISA ser conferida no aparelho físico depois: marcar um episódio
   * no modo lista aqui e ver se a animação de "deslizar pra cima"
   * continua suave. Se quebrar, a correção é reverter só o modo LISTA
   * desta tela específica (o modo grade não usa esse componente, não
   * corre esse risco).
   */
  const cardWidth = usePosterCardWidth();

  const recentSeries = useMemo(() => {
    const cutoff = Date.now() - STALE_AFTER_DAYS * 24 * 60 * 60 * 1000;
    return (items ?? []).filter(
      (item) =>
        item.mediaType === "series" &&
        !(item.status === "watching" && new Date(item.lastActivityAt).getTime() < cutoff)
    );
  }, [items]);

  /**
   * A PEDIDO (2026-12-11, "Continue de onde parou parece redundante com o botão Ver tudo", opção 1) — as séries
   * "Assistindo" paradas há mais de 14 dias (antes só em `continue-de-onde-parou.tsx`) entram aqui DEPOIS das
   * recentes, com o rótulo "há X dias" (`staleSince`). A rota antiga continua existindo, mas a Home não aponta mais pra ela.
   */
  const staleSeries = useMemo(() => {
    const cutoff = Date.now() - STALE_AFTER_DAYS * 24 * 60 * 60 * 1000;
    return (items ?? [])
      .filter(
        (item) => item.mediaType === "series" && item.status === "watching" && new Date(item.lastActivityAt).getTime() < cutoff
      )
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  }, [items]);
  const staleIds = useMemo(() => new Set(staleSeries.map((item) => item.id)), [staleSeries]);

  const continueWatching = useMemo(
    () => [
      ...recentSeries
        .filter((item) => item.status === "watching" || item.status === "up_to_date")
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === "watching" ? -1 : 1;
          return mostRecentActivityAt(b).localeCompare(mostRecentActivityAt(a));
        }),
      ...staleSeries,
    ],
    [recentSeries, staleSeries]
  );

  const [nextEpisodes, setNextEpisodes] = useState<Map<number, NextEpisodeToWatch>>(new Map());
  const [nextEpisodesLoaded, setNextEpisodesLoaded] = useState(false);

  /* Esqueleto só na PRIMEIRA carga — ver o comentário longo na Home; refetch com a lista já na tela é o que deixa a animação aparecer. */
  const jaCarregouEpisodiosRef = useRef(false);
  /**
   * CORREÇÃO DE CAUSA RAIZ (2026-09-30, mesmo achado de
   * `lib/useLibraryItems.ts`/Home — ver comentário completo lá) — essa
   * busca engolia qualquer falha de rede em silêncio, sem tentar de
   * novo. Uma única tentativa automática, mesmo atraso da Home.
   */
  const nextEpisodesRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);
  useEffect(() => {
    return () => {
      unmountedRef.current = true;
      if (nextEpisodesRetryTimeoutRef.current) clearTimeout(nextEpisodesRetryTimeoutRef.current);
    };
  }, []);

  /**
   * CORREÇÃO DE CAUSA RAIZ (2026-10-01, mesmo achado da Home — ver
   * comentário completo em `series/index.tsx`/`ContinueWatchingListRow.tsx`)
   * — devolve a Promise de verdade (nos 3 casos: sem nada pra buscar,
   * sucesso, e depois do retry), pro card saber quando a busca REALMENTE
   * terminou antes de desligar a animação de "linhas de baixo deslizam",
   * em vez de confiar num tempo fixo que pode perder a corrida numa rede
   * mais lenta.
   */
  const loadNextEpisodes = useCallback(
    (isRetryAttempt = false): Promise<void> => {
      if (continueWatching.length === 0) {
        setNextEpisodesLoaded(true);
        return Promise.resolve();
      }
      if (!jaCarregouEpisodiosRef.current) setNextEpisodesLoaded(false);
      const requestedIds = continueWatching.map((item) => item.id);
      /*
       * CACHE LOCAL (2026-11-20, a pedido — "informações quase instantâneas") —
       * só na PRIMEIRA carga: se o cache local já cobre TODAS as séries desta lista
       * (inclusive as que não têm pendência), desenha na hora com ele. A busca real
       * abaixo roda sempre e substitui tudo; o cache nunca decide nada sozinho.
       */
      // Fallback de série que FALHOU só na primeira carga da tela: depois de uma marcação do usuário o registro antigo pode estar desatualizado (mostraria de volta um episódio recém-assistido).
      const isFirstLoad = !jaCarregouEpisodiosRef.current;
      let fetchDone = false;
      if (!isRetryAttempt && !jaCarregouEpisodiosRef.current) {
        readNextEpisodesCache(userId, locale).then((cache) => {
          if (fetchDone || unmountedRef.current || jaCarregouEpisodiosRef.current) return;
          if (!coversAllIds(cache, requestedIds)) return;
          setNextEpisodes(pendingMapFromCache(cache, requestedIds));
          jaCarregouEpisodiosRef.current = true;
          setNextEpisodesLoaded(true);
        });
      }
      return fetchNextEpisodesToWatchDetailed(requestedIds, locale)
        .then(async ({ result, failedIds, ok }) => {
          fetchDone = true;
          // Grava o resultado real no cache. Série que FALHOU mantém o último registro conhecido (não some da tela por falha de rede).
          const merged = ok ? await saveNextEpisodesResult(userId, locale, requestedIds, result, failedIds) : null;
          const map = merged && isFirstLoad ? pendingMapFromCache(merged, requestedIds) : result;
          if (unmountedRef.current) return;
          setNextEpisodes(map);
          jaCarregouEpisodiosRef.current = true;
          setNextEpisodesLoaded(true);
        })
        .catch((error) => {
          console.error("[ContinueWatchingAllScreen] Falha ao buscar próximos episódios", error);
          if (!isRetryAttempt) {
            return new Promise<void>((resolve) => {
              nextEpisodesRetryTimeoutRef.current = setTimeout(() => {
                if (!unmountedRef.current) loadNextEpisodes(true).then(resolve, resolve);
                else resolve();
              }, RETRY_DELAY_MS);
            });
          }
          // Não trava no esqueleto pra sempre se der erro de novo — mesma escolha da Home.
          jaCarregouEpisodiosRef.current = true;
          setNextEpisodesLoaded(true);
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [continueWatching.map((i) => i.id).join(","), locale, userId]
  );

  useEffect(() => {
    loadNextEpisodes();
  }, [loadNextEpisodes]);

  /*
   * Mesma regra da Home: série "Em dia" só entra se tiver pendência real.
   *
   * CORREÇÃO DE CAUSA RAIZ (2026-09-30, mesmo fix de
   * `app/(tabs)/series/index.tsx` — ver comentário completo lá) —
   * tinha `item.status === "watching" || nextEpisodes.has(item.id)`:
   * série "watching" sempre passava, pendência real ou não. No modo
   * lista não aparecia (o próprio `ContinueWatchingListRow` se
   * autoesconde sem `nextEpisode`), mas no modo grade
   * (`PosterGrid`/`PosterGridItem`, sem trava nenhuma) a série
   * continuava aparecendo — bug real reportado com print (Outlander
   * sumiu da lista, continuou na grade).
   */
  const visibleContinueWatching = useMemo(
    () => continueWatching.filter((item) => nextEpisodes.has(item.id)),
    [continueWatching, nextEpisodes]
  );

  const [transicoesAtivas, setTransicoesAtivas] = useState(0);
  const handleTransitionActiveChange = useCallback((active: boolean) => {
    setTransicoesAtivas((n) => Math.max(0, n + (active ? 1 : -1)));
  }, []);

  function handlePressItem(item: LibraryItem) {
    router.push(`/series/${item.id}`);
  }

  return (
    <Screen padded={false}>
      <GlassTargetProvider style={styles.glassFill} background={<AmbientGlow blobs={SUBPAGE_GLOW_BLOBS} />}>
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Pressable
              accessibilityLabel={t("common.back")}
              hitSlop={12}
              onPress={() => router.back()}
              style={styles.backButton}
            >
              <Feather name="arrow-left" size={20} color={colors.muted} />
            </Pressable>
            <Text variant="subtitle">{t("seriesHome.continueWatching")}</Text>
          </View>
          <ViewModeToggle viewMode={viewMode} onChange={setViewMode} />
        </View>

        {isError ? (
          <View style={styles.content}>
            <PageError message={t("seriesHome.errorLoadLibrary")} onRetry={() => refetch()} />
          </View>
        ) : !viewModeReady || isLoading || !nextEpisodesLoaded ? (
          <View style={styles.content}>{viewMode === "grid" ? <LibraryGridSkeleton /> : <LibraryListSkeleton />}</View>
        ) : (
          <FlatList
            key={`continue-${viewMode}`}
            data={visibleContinueWatching}
            keyExtractor={(item) => `${item.mediaType}-${item.id}`}
            numColumns={viewMode === "grid" ? 3 : 1}
            columnWrapperStyle={viewMode === "grid" ? styles.gridRow : undefined}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refetch} tintColor={colors.primary} />}
            contentContainerStyle={[styles.content, { paddingBottom: tabBarClearance }]}
            ListEmptyComponent={<Text variant="muted">{t("seriesHome.emptyCaughtUp")}</Text>}
            renderItem={({ item, index }) =>
              viewMode === "grid" ? (
                <PosterGridItem item={item} onPress={handlePressItem} cardWidth={cardWidth} />
              ) : (
                <ContinueWatchingListRow
                  item={item}
                  /* Igual ao web: aqui a curva do destaque vale pra lista INTEIRA, não só pras 8 da Home. */
                  priorityIndex={index}
                  nextEpisode={nextEpisodes.get(item.id) ?? null}
                  layoutActive={transicoesAtivas > 0}
                  onTransitionActiveChange={handleTransitionActiveChange}
                  /* CORREÇÃO DE CAUSA RAIZ (2026-10-01) — mesma correção da Home: devolve a Promise das duas buscas, pro card esperar a conclusão de verdade antes de desligar a animação de layout. */
                  onMarkedWatched={async () => {
                    await refetchSilently();
                    await loadNextEpisodes();
                  }}
                  staleSince={staleIds.has(item.id) ? item.lastActivityAt : undefined}
                />
              )
            }
          />
        )}
      </GlassTargetProvider>
    </Screen>
  );
}

const styles = StyleSheet.create({
  glassFill: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flexShrink: 1,
  },
  backButton: {
    padding: 2,
  },
  content: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
  },
  /** Espaçamento entre pôsteres de fileiras diferentes no grid — mesmo valor de `FilteredSeriesListScreen.tsx`/`movies.tsx`. */
  gridRow: {
    gap: POSTER_GRID_GAP,
    marginBottom: POSTER_GRID_GAP,
  },
});
