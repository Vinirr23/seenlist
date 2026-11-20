import type { LibraryItem, LibraryStatus } from "@seenlist/types";
import { supabase, getCurrentAuthUser, logPerfTest, logPerfTestTimed } from "@/lib/supabase";
import { invokeEdge } from "@/lib/edgeFunctions";


interface MovieStatusRow {
  movie_id: number;
  status: "watched" | "want_to_watch" | "watching";
  created_at: string;
  updated_at: string;
}

interface SeriesStatusRow {
  series_id: number;
  status: LibraryStatus | "removed";
  created_at: string;
  updated_at: string;
  total_watch_events: number | null;
  /**
   * A PEDIDO (2026-09-30, ordenação de "Continue assistindo" por
   * "última alteração e novo episódio lançado") — ver comentário
   * completo em `LibraryItem.lastNewEpisodeAt` (`@seenlist/types`).
   * Opcional (não `| null` sem `?`) de propósito — mesma razão do
   * equivalente no web (`library-state.ts`): evita quebrar qualquer
   * lugar que já monte esse formato na mão, sem vir de uma consulta
   * real. `buildLibraryItemsFromRows` trata ausência igual a `null`.
   */
  last_new_episode_at?: string | null;
}

export interface MediaSummary {
  id: number;
  title: string;
  /**
   * NOVO (a pedido, 2026-09-27 — "quero que a pesquisa [do seletor de
   * banner] funcione independente de idioma") — título ORIGINAL da
   * TMDB. Vem de graça na MESMA busca de resumo (`/api/tmdb/
   * library-summaries`, que já lê/grava isso em `media_summaries_cache`
   * — ver migração `20260927000000_media_summaries_cache_original_title.sql`) —
   * nenhuma chamada nova.
   */
  originalTitle?: string;
  year: number | null;
  posterPath: string | null;
  totalEpisodes?: number;
  ended?: boolean;
  runtimeMinutes?: number;
  /** Só filme (TASK-148). A API já devolve isso — só não estava sendo lido do lado nativo. */
  releaseDate?: string | null;
  /**
   * NOVO (a pedido, 2026-10-15 — "O que assistir?", ver
   * `LibraryItem.voteAverage`/`voteCount` em `@seenlist/types`). Vem
   * de graça na MESMA busca de resumo (`/api/tmdb/library-summaries`,
   * que já lê/grava isso em `media_summaries_cache` — ver migração
   * `20261015000000_media_summaries_cache_vote_average_count.sql`) —
   * nenhuma chamada nova.
   */
  voteAverage?: number;
  voteCount?: number;
}

interface LibrarySummariesResponse {
  movies: MediaSummary[];
  series: MediaSummary[];
}


/**
 * TASK-144 (correção — "0/24 episódios" mesmo já tendo assistido
 * vários) — mesma causa raiz já encontrada e corrigida em
 * `recalculateUpToDateSeriesCategories` (seriesDetails.ts): buscar
 * TODOS os episódios assistidos do usuário numa consulta só, sem
 * paginação, esbarra no limite padrão de 1000 linhas do Supabase pra
 * contas com muito histórico — episódios "depois" desse limite na
 * resposta simplesmente não vinham, contando como 0 pras séries
 * afetadas.
 */
/**
 * TASK-144/149 (correção — "0/24 episódios" + lentidão de ~15s pra
 * carregar) — a correção original buscava página por página, cada
 * uma esperando a anterior terminar (`while` sequencial com `await`
 * dentro) — pra contas com muito histórico assistido, isso virava
 * várias idas e voltas ao banco, uma atrás da outra, somando o tempo
 * de rede de cada uma. Agora busca a CONTAGEM primeiro (uma consulta
 * rápida, sem trazer linha nenhuma) e dispara todas as páginas
 * necessárias AO MESMO TEMPO (`Promise.all`) — o tempo de rede das
 * páginas se sobrepõe, em vez de somar.
 */
export interface WatchedEpisodeStats {
  series_id: number;
  watched_count: number;
  last_watched_at: string;
}

/**
 * ACHADO DE PERFORMANCE (a pedido — mesmo achado #2 já corrigido no
 * web) — `fetchAllWatchedEpisodeRows` (linha-por-linha, paginada) baixava CADA linha individual de
 * `watched_episodes`, paginada, só pra usar duas coisas por série:
 * contagem e data do mais recente. Agora chama `get_watched_episode_stats`
 * (RPC já criada no Supabase pra corrigir o mesmo problema no web —
 * mesmo banco dos dois apps, nenhuma migration nova precisa) — o
 * Postgres já devolve uma linha por série, com a soma pronta.
 */
export async function fetchWatchedEpisodeStats(userId: string): Promise<WatchedEpisodeStats[]> {
  const { data, error } = await supabase.rpc("get_watched_episode_stats", { p_user_id: userId });
  if (error) throw error;
  return (data ?? []) as WatchedEpisodeStats[];
}

function toLibraryStatus(movieStatus: MovieStatusRow["status"]): LibraryStatus {
  return movieStatus === "watched" ? "completed" : movieStatus;
}

/**
 * TASK-093 (correção) — a rota `/api/tmdb/library-summaries` tem um
 * teto de 100 ids por chamada (`MAX_IDS_PER_REQUEST`, no arquivo
 * route.ts do web). A primeira versão desta função mandava tudo de
 * uma vez só — funcionava bem pra bibliotecas pequenas, mas qualquer
 * id além do 100º (na ordem que fosse) nunca era sequer pedido, e
 * silenciosamente caía no fallback `Filme #123`/`Série #123`. Uma
 * biblioteca grande (ex.: importada do TV Time) estoura isso fácil.
 * Mesma correção que o web já tinha (`library-state.ts`): quebra em
 * páginas de 100, busca todas em paralelo, junta o resultado.
 */
const LIBRARY_SUMMARIES_PAGE_SIZE = 100;

function chunkIds(ids: number[], size: number): number[][] {
  const chunks: number[][] = [];
  for (let start = 0; start < ids.length; start += size) {
    chunks.push(ids.slice(start, start + size));
  }
  return chunks;
}

async function fetchOneLibrarySummariesPage(
  movieIds: number[],
  seriesIds: number[],
  language: string
): Promise<LibrarySummariesResponse> {
  if (movieIds.length === 0 && seriesIds.length === 0) {
    return { movies: [], series: [] };
  }
  try {
    /**
     * INSTRUMENTAÇÃO TEMPORÁRIA 3 (30-31/10, branch de teste, NÃO
     * publicar) — esta é a MESMA rota (`/api/tmdb/library-summaries`)
     * já implicada em contenção de pool/deadlock na investigação do
     * lado web (ver seções 1-4 do doc de investigação). Medir este
     * `fetch()` especificamente, separado do resto da função, pra
     * confirmar ou descartar se é AQUI que o travamento mobile
     * acontece.
     */
    /**
     * MIGRAÇÃO SEM VERCEL (2026-11-19) — Edge Function `library-summaries`
     * (antes: rota Vercel `/api/tmdb/library-summaries`). MESMO contrato
     * (POST { movieIds, seriesIds, language } → { movies, series, timing }).
     * Faixa "bulk" = no máximo 3 páginas simultâneas (antes: até 8/10 ao
     * mesmo tempo), timeout de 25s por tentativa e 1 retry só em falha
     * transitória — ver `edgeFunctions.ts`. A telemetria temporária acima
     * foi mantida como estava (a remoção dela é outra decisão).
     */
    const { data, error } = await logPerfTestTimed(
      "step_library_summaries_http_fetch",
      () =>
        invokeEdge<LibrarySummariesResponse>("library-summaries", {
          body: { movieIds, seriesIds, language },
          lane: "bulk",
          timeoutMs: 25_000,
          retries: 1,
        }),
      { qtd_movie_ids: movieIds.length, qtd_series_ids: seriesIds.length }
    );
    if (error || !data) {
      console.warn(`[library] library-summaries falhou numa página (${error?.kind ?? "sem dados"}) — itens desta página ficam sem poster/título.`, error);
      return { movies: [], series: [] };
    }
    return data;
  } catch (error) {
    console.warn("[library] Falha ao buscar uma página de resumos do TMDB — itens desta página ficam sem poster/título.", error);
    return { movies: [], series: [] };
  }
}

/** A PEDIDO — título/gênero/pôster sempre vinham em português. `language` opcional, default `"pt-BR"` — preserva todo comportamento já existente em quem chama sem passar nada. */
export async function fetchDisplaySummaries(
  movieIds: number[],
  seriesIds: number[],
  language = "pt-BR"
): Promise<{ movies: Record<number, MediaSummary>; series: Record<number, MediaSummary> }> {
  if (movieIds.length === 0 && seriesIds.length === 0) {
    return { movies: {}, series: {} };
  }

  const movieChunks = chunkIds(movieIds, LIBRARY_SUMMARIES_PAGE_SIZE);
  const seriesChunks = chunkIds(seriesIds, LIBRARY_SUMMARIES_PAGE_SIZE);
  const pageCount = Math.max(movieChunks.length, seriesChunks.length, 1);

  const pages = await Promise.all(
    Array.from({ length: pageCount }, (_, index) =>
      fetchOneLibrarySummariesPage(movieChunks[index] ?? [], seriesChunks[index] ?? [], language)
    )
  );

  const movies: MediaSummary[] = [];
  const series: MediaSummary[] = [];
  for (const page of pages) {
    movies.push(...page.movies);
    series.push(...page.series);
  }

  return {
    movies: Object.fromEntries(movies.map((item) => [item.id, item])),
    series: Object.fromEntries(series.map((item) => [item.id, item])),
  };
}

/**
 * ACHADO DE PERFORMANCE (a pedido — mesmo achado #3 já corrigido no
 * Perfil do web, "esquece tudo ao trocar de tela") — o carrossel do
 * Perfil (`ProfileMediaCarousel.tsx`) buscava pôster/título com
 * `useEffect` + estado local puro: sair do Perfil e voltar
 * esquecia tudo, buscando os mesmos pôsteres de novo do zero.
 *
 * O mobile não usa React Query (decisão arquitetural do projeto,
 * mesmo padrão de `useMyLists.ts`) — em vez de um cache de
 * biblioteca externa, um cache simples em memória, no MÓDULO (não
 * no componente): sobrevive a montar/desmontar a tela, só se perde
 * se o app fechar de vez. 5 minutos de validade — mesma janela já
 * usada no resto do app pra resumo do TMDB.
 */
const SUMMARY_CACHE_TTL_MS = 5 * 60 * 1000;
const summaryCache = new Map<string, { data: MediaSummary; expiresAt: number }>();

export async function fetchDisplaySummariesCached(
  movieIds: number[],
  seriesIds: number[],
  language = "pt-BR"
): Promise<{ movies: Record<number, MediaSummary>; series: Record<number, MediaSummary> }> {
  const now = Date.now();
  const movies: Record<number, MediaSummary> = {};
  const series: Record<number, MediaSummary> = {};
  const missingMovieIds: number[] = [];
  const missingSeriesIds: number[] = [];

  for (const id of movieIds) {
    const cached = summaryCache.get(`movie:${id}:${language}`);
    if (cached && cached.expiresAt > now) {
      movies[id] = cached.data;
    } else {
      missingMovieIds.push(id);
    }
  }
  for (const id of seriesIds) {
    const cached = summaryCache.get(`series:${id}:${language}`);
    if (cached && cached.expiresAt > now) {
      series[id] = cached.data;
    } else {
      missingSeriesIds.push(id);
    }
  }

  if (missingMovieIds.length > 0 || missingSeriesIds.length > 0) {
    const fetched = await fetchDisplaySummaries(missingMovieIds, missingSeriesIds, language);
    const expiresAt = Date.now() + SUMMARY_CACHE_TTL_MS;
    for (const [id, summary] of Object.entries(fetched.movies)) {
      summaryCache.set(`movie:${id}:${language}`, { data: summary, expiresAt });
      movies[Number(id)] = summary;
    }
    for (const [id, summary] of Object.entries(fetched.series)) {
      summaryCache.set(`series:${id}:${language}`, { data: summary, expiresAt });
      series[Number(id)] = summary;
    }
  }

  return { movies, series };
}

/** Idêntico a `buildLibraryItemsFromRows` do web (lib/queries/library-state.ts) — mesma regra, sem alteração, só copiada pro lado nativo (os apps não importam código um do outro neste monorepo). */
function buildLibraryItemsFromRows(
  movieRows: MovieStatusRow[],
  seriesRows: SeriesStatusRow[],
  episodeStats: WatchedEpisodeStats[],
  summaries: { movies: Record<number, MediaSummary>; series: Record<number, MediaSummary> }
): LibraryItem[] {
  const episodeAgg = new Map<number, { count: number; lastWatchedAt: string }>();
  for (const stat of episodeStats) {
    episodeAgg.set(stat.series_id, { count: stat.watched_count, lastWatchedAt: stat.last_watched_at });
  }

  const explicitSeriesById = new Map(seriesRows.map((row) => [row.series_id, row]));

  const seriesIds = new Set<number>([
    ...seriesRows.filter((row) => row.status !== "removed").map((row) => row.series_id),
    ...episodeAgg.keys(),
  ]);
  for (const row of seriesRows) {
    if (row.status === "removed") seriesIds.delete(row.series_id);
  }

  const seriesEntries = [...seriesIds].map((seriesId) => {
    const explicit = explicitSeriesById.get(seriesId);
    const agg = episodeAgg.get(seriesId);
    const watchedCount = agg?.count ?? 0;
    const updatedAt = explicit?.updated_at ?? agg?.lastWatchedAt ?? new Date(0).toISOString();

    return {
      seriesId,
      status: (explicit && explicit.status !== "removed" ? explicit.status : "watching") as LibraryStatus,
      isDerived: !explicit,
      createdAt: explicit?.created_at ?? agg?.lastWatchedAt ?? new Date(0).toISOString(),
      updatedAt,
      // Maior entre "categoria mudou" e "episódio marcado" — mesma
      // correção já aplicada no web (lib/queries/library-state.ts).
      lastActivityAt: agg?.lastWatchedAt && agg.lastWatchedAt > updatedAt ? agg.lastWatchedAt : updatedAt,
      watchedCount,
      totalWatchEvents: explicit?.total_watch_events ?? null,
      lastNewEpisodeAt: explicit?.last_new_episode_at ?? null,
    };
  });

  const movieEntries = movieRows.map((row) => ({
    movieId: row.movie_id,
    status: toLibraryStatus(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  const movieItems: LibraryItem[] = movieEntries.map((entry) => {
    const summary = summaries.movies[entry.movieId];
    return {
      mediaType: "movie",
      id: entry.movieId,
      status: entry.status,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      lastActivityAt: entry.updatedAt,
      title: summary?.title ?? `Filme #${entry.movieId}`,
      originalTitle: summary?.originalTitle,
      year: summary?.year ?? null,
      posterPath: summary?.posterPath ?? null,
      runtimeMinutes: summary?.runtimeMinutes,
      releaseDate: summary?.releaseDate ?? null,
      voteAverage: summary?.voteAverage,
      voteCount: summary?.voteCount,
    };
  });

  const seriesItems: LibraryItem[] = seriesEntries.map((entry) => {
    const summary = summaries.series[entry.seriesId];
    const totalEpisodes = summary?.totalEpisodes ?? 0;
    const status: LibraryStatus = entry.isDerived ? "watching" : entry.status;

    return {
      mediaType: "series",
      id: entry.seriesId,
      status,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      lastActivityAt: entry.lastActivityAt,
      lastNewEpisodeAt: entry.lastNewEpisodeAt,
      title: summary?.title ?? `Série #${entry.seriesId}`,
      originalTitle: summary?.originalTitle,
      year: summary?.year ?? null,
      posterPath: summary?.posterPath ?? null,
      progress: {
        watchedEpisodes: entry.watchedCount,
        totalEpisodes,
        totalWatchEvents: entry.totalWatchEvents ?? undefined,
      },
      runtimeMinutes: summary?.runtimeMinutes,
      voteAverage: summary?.voteAverage,
      voteCount: summary?.voteCount,
    };
  });

  return [...movieItems, ...seriesItems];
}

/**
 * O ESTADO da Biblioteca vem inteiramente das 3 tabelas (RLS filtra
 * por conta própria quando `userId` não é passado; quando é, o
 * chamador É o visitante olhando a biblioteca de outra pessoa — a
 * RLS de visibilidade pública decide o que aparece, não este código;
 * ver `fetchPublicLibraryItems` em `lib/publicProfile.ts`); o TMDB só
 * decora depois com poster/título — mesma ordem de responsabilidades
 * do web.
 */
/**
 * CORREÇÃO DE DESEMPENHO (2026-09-27, auditoria de performance — item
 * 2 da Etapa 1B: "Explorar — deduplicar busca da biblioteca") —
 * `useFavoriteGenres` e `useAnchorTitle` cada um chama seu próprio
 * `useLibraryItems()` (arquivo separado, `useState`/`useEffect`
 * próprios, sem nada em comum entre as duas instâncias) — como as
 * duas são usadas na MESMA tela (`ExploreMoviesTab`/`ExploreSeriesTab`),
 * abrir a aba Explorar disparava 2 buscas completas e independentes
 * da Biblioteca em paralelo, a mesma consulta pesada (contagem +
 * páginas de `series_status`/`movie_status` + TMDB), sem nenhuma
 * aproveitar o resultado da outra.
 *
 * Fix: deduplicação de PROMISE EM VOO, no nível mais baixo possível
 * (aqui, não em cada hook) — assim todo chamador de `fetchLibraryItems`
 * ganha o benefício (`useLibraryItems.ts`, `useProfileStats.ts`,
 * `upcomingEpisodes.ts`, `LibraryImagePickerSheet.tsx`, além dos dois
 * hooks do Explorar), sem duplicar a lógica de dedup em cada um.
 * Chamadas concorrentes com o MESMO `userId`+`language` compartilham a
 * mesma promise; uma vez resolvida (sucesso ou erro), a entrada sai do
 * mapa — a PRÓXIMA chamada (ex.: puxar-pra-atualizar) sempre dispara
 * uma busca de rede nova, sem cache "preso". Nenhuma mudança de
 * arquitetura nova: é o mesmo princípio já usado em
 * `fetchDisplaySummariesCached`/`seriesDetailsCache`, só que sem TTL —
 * aqui o objetivo é só evitar o "mesmo pedido 2x ao mesmo tempo", não
 * cachear entre pedidos diferentes.
 */
const libraryItemsInFlight = new Map<string, Promise<LibraryItem[]>>();

export function fetchLibraryItems(userId?: string, language = "pt-BR"): Promise<LibraryItem[]> {
  const key = `${userId ?? "self"}:${language}`;
  const inFlight = libraryItemsInFlight.get(key);
  if (inFlight) return inFlight;

  const promise = fetchLibraryItemsUncached(userId, language).finally(() => {
    libraryItemsInFlight.delete(key);
  });
  libraryItemsInFlight.set(key, promise);
  return promise;
}

/**
 * INSTRUMENTAÇÃO TEMPORÁRIA 2 (branch de teste, NÃO publicar) — volta
 * a medir, igual antes, mas só loga quando `duracao_ms > 500` — ver
 * comentário em `getCurrentAuthUser`, `lib/supabase.ts`.
 */
async function fetchLibraryItemsUncached(userId?: string, language = "pt-BR"): Promise<LibraryItem[]> {
  const inicioPerfTest = Date.now();
  try {
    return await fetchLibraryItemsUncachedReal(userId, language);
  } finally {
    const duracao_ms = Date.now() - inicioPerfTest;
    if (duracao_ms > 3000) {
      logPerfTest("fetch_library_items", { duracao_ms, inicio: inicioPerfTest });
    }
  }
}

async function fetchLibraryItemsUncachedReal(userId?: string, language = "pt-BR"): Promise<LibraryItem[]> {
  let targetUserId = userId;
  if (!targetUserId) {
    const {
      data: { user },
    } = await getCurrentAuthUser();
    if (!user) return [];
    targetUserId = user.id;
  }

  /*
   * A PEDIDO — auditoria a fundo, mesmo padrão de bug já confirmado
   * em `check-new-releases` (Supabase corta em 1000 linhas por
   * padrão) e corrigido no web (`library-state.ts`, mesma consulta
   * exata). Sem confirmação de que algum usuário já passou de 1000
   * séries acompanhadas, mas o mesmo risco existe — corrigido por
   * precaução, mesmo padrão de paginação.
   */
  /**
   * INSTRUMENTAÇÃO TEMPORÁRIA 3 (30-31/10, branch de teste, NÃO
   * publicar) — cada passo abaixo medido separadamente (ver
   * `logPerfTestTimed`, `lib/supabase.ts`) pra achar qual consulta
   * específica trava, não só a função como um todo.
   */
  const { count: seriesStatusCount } = await logPerfTestTimed("step_series_status_count", () =>
    supabase.from("series_status").select("series_id", { count: "exact", head: true }).eq("user_id", targetUserId)
  );
  const SERIES_STATUS_PAGE_SIZE = 1000;
  const seriesStatusPages = await logPerfTestTimed(
    "step_series_status_pages",
    () =>
      Promise.all(
        Array.from({ length: Math.ceil((seriesStatusCount ?? 0) / SERIES_STATUS_PAGE_SIZE) }, (_, i) =>
          supabase
            .from("series_status")
            .select("series_id, status, created_at, updated_at, total_watch_events, last_new_episode_at")
            .eq("user_id", targetUserId)
            // CORREÇÃO (paginação sem .order() — mesma causa raiz já
            // corrigida em seriesCategoryRecalc.ts/repair-series-categories/
            // route.ts/library-state.ts/seriesDetails.ts): sem ordem
            // explícita, o Postgres não garante o mesmo recorte de página
            // entre chamadas paralelas — risco de linha duplicada ou
            // faltando pra conta com biblioteca grande. Ordena pela chave
            // que sobra do PK (user_id, series_id) depois do filtro por
            // user_id.
            .order("series_id", { ascending: true })
            .range(i * SERIES_STATUS_PAGE_SIZE, i * SERIES_STATUS_PAGE_SIZE + SERIES_STATUS_PAGE_SIZE - 1)
        )
      ),
    { qtd_paginas: Math.ceil((seriesStatusCount ?? 0) / SERIES_STATUS_PAGE_SIZE) }
  );
  const seriesStatusError = seriesStatusPages.find((p) => p.error)?.error;
  const seriesStatusData = seriesStatusPages.flatMap((p) => p.data ?? []);

  /*
   * CORREÇÃO DE CAUSA RAIZ (2026-09-27, auditoria de performance —
   * item 9.1: "movie_status — paginação") — `series_status` (acima)
   * já tem a paginação por causa do corte padrão de 1000 linhas do
   * Supabase/PostgREST; `movie_status`, a tabela irmã, usava uma
   * consulta simples sem paginação nenhuma — usuário com mais de 1000
   * filmes marcados teria filmes "sumindo" silenciosamente da
   * Biblioteca. Mesmo princípio exato já aplicado acima: contagem
   * primeiro, depois páginas de 1000 em paralelo, ordenadas por
   * `movie_id` (mesma razão do `.order("series_id")` acima — sem ordem
   * explícita o Postgres não garante o mesmo recorte de página entre
   * chamadas paralelas).
   */
  const [movieStatusCountResult, episodeStats] = await logPerfTestTimed("step_movie_count_and_episode_stats", () =>
    Promise.all([
      supabase.from("movie_status").select("movie_id", { count: "exact", head: true }).eq("user_id", targetUserId),
      fetchWatchedEpisodeStats(targetUserId),
    ])
  );
  const MOVIE_STATUS_PAGE_SIZE = 1000;
  const movieStatusPages = await logPerfTestTimed(
    "step_movie_status_pages",
    () =>
      Promise.all(
        Array.from({ length: Math.ceil((movieStatusCountResult.count ?? 0) / MOVIE_STATUS_PAGE_SIZE) }, (_, i) =>
          supabase
            .from("movie_status")
            .select("movie_id, status, created_at, updated_at")
            .eq("user_id", targetUserId)
            .order("movie_id", { ascending: true })
            .range(i * MOVIE_STATUS_PAGE_SIZE, i * MOVIE_STATUS_PAGE_SIZE + MOVIE_STATUS_PAGE_SIZE - 1)
        )
      ),
    { qtd_paginas: Math.ceil((movieStatusCountResult.count ?? 0) / MOVIE_STATUS_PAGE_SIZE) }
  );
  const movieStatusError = movieStatusPages.find((p) => p.error)?.error;
  const movieResult = { data: movieStatusPages.flatMap((p) => p.data ?? []), error: movieStatusError };
  const seriesResult = { data: seriesStatusData, error: seriesStatusError };

  if (movieResult.error) throw movieResult.error;
  if (seriesResult.error) throw seriesResult.error;

  const movieRows = (movieResult.data ?? []) as MovieStatusRow[];
  const seriesRows = (seriesResult.data ?? []) as SeriesStatusRow[];

  const validSeriesIds = new Set<number>([
    ...seriesRows.filter((row) => row.status !== "removed").map((row) => row.series_id),
    ...episodeStats.map((stat) => stat.series_id),
  ]);
  for (const row of seriesRows) {
    if (row.status === "removed") validSeriesIds.delete(row.series_id);
  }

  /*
   * CORREÇÃO DE CAUSA RAIZ (2026-10-02, reportado — "lentidão ao
   * marcar episódio continua mesmo sem a animação de slide") —
   * `fetchLibraryItems` roda a cada marcação (`handleMarkedWatched`,
   * `app/(tabs)/series/index.tsx`, via `refetchSilently`), e até
   * agora buscava resumo (título/pôster/ano) de TODA a biblioteca
   * pela versão SEM cache (`fetchDisplaySummaries`), batendo direto na
   * rota `/api/tmdb/library-summaries` — a MESMA rota com gargalo de
   * conexão já confirmado com dado real noutra auditoria deste
   * projeto (plano Nano do Supabase, pool de só 15 conexões;
   * chamadas concorrentes competem por conexão e ficam mais lentas,
   * chegou a gerar timeout de verdade num teste anterior).
   *
   * Por causa desse gargalo já conhecido, toda outra busca de resumo
   * do app foi corrigida pra usar `fetchDisplaySummariesCached`
   * (cache em memória de 5 min, ver a função acima) —
   * `trending.ts`, `activityFeed.ts`, `useFeedEntries.ts`,
   * `seriesDetails.ts`. Esta função (biblioteca) tinha ficado de fora
   * dessa correção, e é justamente o caminho que roda a cada episódio
   * marcado — ou seja, toda marcação reabria a disputa pelo mesmo
   * pool de conexões, independente de qualquer animação.
   *
   * Troca pra `fetchDisplaySummariesCached`: título/pôster/ano de
   * itens já vistos nos últimos 5 minutos (praticamente sempre o caso
   * — a tela acabou de carregar) deixam de bater na rede, vira
   * leitura em memória. Status, progresso e episódio assistido
   * continuam vindo direto do Supabase, sempre frescos — nada disso
   * passa por este cache, que é só do resumo do TMDB.
   */
  const summaries = await logPerfTestTimed("step_display_summaries_cached", () =>
    fetchDisplaySummariesCached(
      movieRows.map((row) => row.movie_id),
      [...validSeriesIds],
      language
    )
  );

  return buildLibraryItemsFromRows(movieRows, seriesRows, episodeStats, summaries);
}

/**
 * URL de pôster do TMDB — mesma função do web (lib/tmdb/image.ts), só
 * copiada.
 *
 * CORREÇÃO DE CAUSA RAIZ (2026-09-17, typecheck real — 3 chamadores
 * usando "w300"/"w1280" pra bater com os tamanhos do web em telas de
 * backdrop/still, mas o tipo desta cópia nunca foi atualizado junto)
 * — a união de tamanhos aceitos tinha ficado desatualizada em relação
 * ao web (`"w185" | "w342" | "w780"` aqui vs. `"w185" | "w300" |
 * "w342" | "w500" | "w780" | "w1280"` lá). Sincronizada de novo com o
 * tipo `TmdbImageSize` do web — mesmos 6 tamanhos, todos válidos na
 * API de imagens da TMDB.
 */
export function tmdbImageUrl(
  path: string | null,
  size: "w185" | "w300" | "w342" | "w500" | "w780" | "w1280" = "w342"
): string | null {
  return path ? `https://image.tmdb.org/t/p/${size}${path}` : null;
}
