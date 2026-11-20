import { supabase, getCurrentAuthUser } from "@/lib/supabase";
import { fetchDisplaySummariesCached, type MediaSummary } from "@/lib/library";
import type { VerifiedTier } from "./publicProfile";
import type { FeedScope } from "./posts";

export type ActivityType = "completed" | "rated" | "watchlist";

export interface ActivityItem {
  id: string;
  userId: string;
  userName: string;
  userUsername: string;
  userAvatarUrl: string | null;
  userVerifiedTier: VerifiedTier;
  activityType: ActivityType;
  mediaTitle: string;
  mediaPosterPath: string | null;
  mediaType: "movie" | "series";
  mediaId: number;
  rating: number | null;
  createdAt: string;
}

interface SeriesStatusActivityRow {
  user_id: string;
  series_id: number;
  status: string;
  created_at: string;
  updated_at: string;
}

interface MovieStatusActivityRow {
  user_id: string;
  movie_id: number;
  status: string;
  updated_at: string;
}

interface ReviewActivityRow {
  id: string;
  user_id: string;
  media_type: "movie" | "series";
  media_id: number;
  rating: number | string;
  created_at: string;
}

interface ActivityProfileRow {
  user_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  verified_tier?: VerifiedTier;
}

/**
 * EXPORTADAS (2026-10-01, a pedido — o filtro server-side do Realtime
 * de `realtime-feed-new-activity`, em `app/(tabs)/feed.tsx`, precisa
 * dos MESMOS valores usados aqui pra montar `status=in.(...)`/
 * `created_at=gte....` sem duplicar o literal solto e sem replicar o
 * resto desta função) — só os 3 valores que já existiam como
 * constante/array inline, agora reaproveitáveis por quem precisar.
 */
export const ACTIVITY_WINDOW_DAYS = 7;
export const SERIES_ACTIVITY_STATUSES = ["completed", "want_to_watch"] as const;

/** Tolerância entre `created_at` (servidor) e `updated_at` (relógio do aparelho) pra ainda contar como "recém-adicionada". */
export const NEW_ENTRY_TOLERANCE_MS = 60 * 60 * 1000;

/**
 * `true` quando a linha de `series_status` já existia bem antes do
 * último `updated_at` — ou seja, foi só uma troca de status numa
 * série que já estava na biblioteca, não uma adição nova.
 */
export function isStatusChangeOnExistingEntry(row: { created_at: string; updated_at: string }): boolean {
  const created = Date.parse(row.created_at);
  const updated = Date.parse(row.updated_at);
  if (Number.isNaN(created) || Number.isNaN(updated)) return false;
  return updated - created > NEW_ENTRY_TOLERANCE_MS;
}
export const MOVIE_ACTIVITY_STATUSES = ["watched", "want_to_watch"] as const;
/**
 * CORREÇÃO (2026-10-16, reportado com vídeo — "gap no feed, atividades
 * até 6 dias atrás não aparecem, embora tenham existido") — CAUSA
 * RAIZ: estes limites (por fonte) + o corte final combinado
 * (`.slice(0, 40)`, logo abaixo em `buildActivityItems`) não eram um
 * bug de janela de data (`ACTIVITY_WINDOW_DAYS` continua correto, 7
 * dias) — era volume. Com o crescimento de atividade diária do app,
 * os "slots" do corte final passaram a ser consumidos inteiros só
 * pelas últimas 24-48h, descartando tudo de 2-6 dias atrás ANTES de
 * chegar na tela, mesmo estando dentro da janela de 7 dias.
 *
 * Ajuste imediato: números maiores (decisão explícita do usuário —
 * "só aumentar os limites agora", opção escolhida entre 3
 * apresentadas; a alternativa de paginação de verdade, sem limite
 * fixo, ficou registrada como próximo passo real, não implementada
 * agora). Isto NÃO é uma correção definitiva — conforme o app crescer
 * mais, o mesmo tipo de corte pode voltar a aparecer em algum ponto,
 * só que com um volume de atividade diária maior do que o de hoje.
 */
const LIMIT_PER_SOURCE_FOLLOWING = 30;
const LIMIT_PER_SOURCE_GLOBAL = 50;

/**
 * ACTIVITY CARDS NO FEED (2026-10-01, a pedido, documento de UX — "o
 * que falta no Feed é parecer vivo"; opção escolhida entre as
 * apresentadas: reaproveitar esta função em vez de criar posts de
 * verdade na tabela `posts`) — até aqui, isto alimentava SÓ a sub-aba
 * "Atividade" de Explorar (removida junto desta mudança, decisão
 * também explícita — ver `app/(tabs)/explore.tsx`), sempre filtrada
 * por quem o usuário segue, com TODOS os tipos de evento (status
 * começou/terminou/adicionou, avaliação, episódio assistido).
 *
 * MUDANÇAS, nesta ordem (todas decisões explícitas, não suposição):
 *
 * 1. `scope` novo parâmetro (mesmo tipo `FeedScope` de `lib/posts.ts`)
 *    — "following" mantém o comportamento de sempre (só quem você
 *    segue); "forYou" busca de QUALQUER usuário (sem filtro de
 *    `follows`) — só pra esta tela, a aba "Para você" do Feed.
 * 2. Só 3 tipos de evento viram card (decisão explícita: sem card por
 *    episódio assistido, aconteceria demais vezes por dia): série/
 *    filme TERMINADO, avaliação nova, e adicionado à watchlist
 *    ("want_to_watch"). A consulta de `watched_episodes` saiu inteira.
 * 3. BUG REAL CORRIGIDO (achado ao mexer aqui, não pedido original) —
 *    o branch de filme comparava `row.status === "completed"`, mas o
 *    enum de `movie_status.status` é `"watched" | "want_to_watch" |
 *    "watching"` — valor DIFERENTE do de série (`LibraryStatus`, que
 *    usa `"completed"`). Essa comparação nunca batia: todo filme
 *    assistido até agora virava "adicionou" por engano, tanto aqui
 *    quanto na aba Atividade antiga. Corrigido comparando com
 *    `"watched"` (valor real do enum de filme).
 * 4. `fetchDisplaySummaries` → `fetchDisplaySummariesCached` (mesmo
 *    cache com TTL já usado por outras telas de biblioteca) — Feed
 *    busca isso toda vez que troca de aba sem cache ainda (ver
 *    `useFeedEntries.ts`), então vale evitar bater 2x no TMDB pros
 *    mesmos títulos que outra tela já buscou há pouco.
 * 5. `userVerifiedTier` novo campo (mesmo padrão de `lib/posts.ts`) —
 *    o card rico mostra o selo de verificado igual ao post normal.
 *
 * SEPARADA EM 2 ETAPAS (2026-10-02, reportado — "o feed demora pra
 * carregar") — CAUSA RAIZ: esta função e `fetchTrendingMedia`/
 * `fetchFriendsWatching` (`lib/trending.ts`), chamadas em PARALELO por
 * `useFeedEntries.ts`, cada uma disparava sua PRÓPRIA chamada
 * independente a `fetchDisplaySummariesCached` (que bate na rota
 * `/api/tmdb/library-summaries` do servidor) — 2 idas à rede em vez de
 * 1, bem no carregamento inicial (antes do conteúdo aparecer). Essa
 * MESMA rota já tem gargalo documentado noutra auditoria deste projeto
 * (pool de só 15 conexões do plano Nano do Supabase — chamadas
 * concorrentes disputam conexão e ficam mais lentas).
 *
 * Esta função virou 2 etapas: `fetchActivityRawData` (tudo que é só
 * banco — sem TMDB) + `buildActivityItems` (monta os itens a partir de
 * resumos JÁ BUSCADOS). `fetchActivityFeed`, abaixo, continua existindo
 * IDÊNTICA pra quem ainda chama assim (`lib/useActivityFeed.ts`) — só
 * que agora por dentro é as 2 etapas em sequência. `useFeedEntries.ts`
 * é quem passou a chamar as etapas separadas, combinando os ids desta
 * função com os de `trending.ts` numa ÚNICA chamada a
 * `fetchDisplaySummariesCached` pros dois.
 */
export interface ActivityRawData {
  typedSeriesRows: SeriesStatusActivityRow[];
  typedMovieRows: MovieStatusActivityRow[];
  typedReviewRows: ReviewActivityRow[];
  profileById: Map<string, ActivityProfileRow>;
  movieIds: number[];
  seriesIds: number[];
}

export async function fetchActivityRawData(scope: FeedScope = "following"): Promise<ActivityRawData> {
  const {
    data: { user: viewer },
  } = await getCurrentAuthUser();
  if (!viewer) {
    return { typedSeriesRows: [], typedMovieRows: [], typedReviewRows: [], profileById: new Map(), movieIds: [], seriesIds: [] };
  }

  let followedIds: string[] | null = null;
  if (scope === "following") {
    const { data: followRows, error: followError } = await supabase.from("follows").select("following_id").eq("follower_id", viewer.id);
    if (followError) throw followError;
    followedIds = (followRows ?? []).map((r) => r.following_id);
    if (followedIds.length === 0) {
      // não segue ninguém ainda
      return { typedSeriesRows: [], typedMovieRows: [], typedReviewRows: [], profileById: new Map(), movieIds: [], seriesIds: [] };
    }
  }

  const since = new Date();
  since.setDate(since.getDate() - ACTIVITY_WINDOW_DAYS);
  const sinceIso = since.toISOString();
  const limit = scope === "following" ? LIMIT_PER_SOURCE_FOLLOWING : LIMIT_PER_SOURCE_GLOBAL;

  let seriesQuery = supabase
    .from("series_status")
    .select("user_id, series_id, status, created_at, updated_at")
    .in("status", SERIES_ACTIVITY_STATUSES)
    .gte("updated_at", sinceIso)
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (followedIds) seriesQuery = seriesQuery.in("user_id", followedIds);

  let movieQuery = supabase
    .from("movie_status")
    .select("user_id, movie_id, status, updated_at")
    .in("status", MOVIE_ACTIVITY_STATUSES)
    .gte("updated_at", sinceIso)
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (followedIds) movieQuery = movieQuery.in("user_id", followedIds);

  /*
   * BUG REAL CORRIGIDO (2026-10-01, reportado — "avaliação da Irly não
   * pegou, aparece sem estrelas marcadas") — `reviews.rating` é
   * opcional DE PROPÓSITO desde a migration `20260810000000_episode_
   * reactions.sql`: a linha de review de um EPISÓDIO é criada já na
   * primeira interação pós-"assistido" (onde assistiu / humor /
   * personagem favorito), mesmo sem nota nenhuma ainda ("precisa
   * poder existir sem nota ainda", comentário da própria migration).
   * Esta consulta pegava TODAS as linhas de `reviews` sem filtrar
   * `rating`/`season_number`/`episode_number` — uma reação de episódio
   * sem nota virava card "avaliou [a série inteira]" com `Number(null)
   * = 0`, mostrando 5 estrelas vazias como se a nota tivesse "falhado
   * ao salvar", quando na real nunca existiu nota nenhuma ali. Dois
   * filtros novos: só linha com nota de verdade (`rating` não nulo) E
   * só review de SÉRIE/FILME INTEIRO (`season_number`/`episode_number`
   * nulos) — nota de episódio específico não vira "avaliou a série"
   * (seria impreciso mesmo com nota real).
   */
  let reviewQuery = supabase
    .from("reviews")
    .select("id, user_id, media_type, media_id, rating, created_at")
    .is("deleted_at", null)
    .not("rating", "is", null)
    .is("season_number", null)
    .is("episode_number", null)
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (followedIds) reviewQuery = reviewQuery.in("user_id", followedIds);

  const [seriesStatusRows, movieStatusRows, reviewRows] = await Promise.all([seriesQuery, movieQuery, reviewQuery]);
  if (seriesStatusRows.error) throw seriesStatusRows.error;
  if (movieStatusRows.error) throw movieStatusRows.error;
  if (reviewRows.error) throw reviewRows.error;

  /*
   * BUG REAL CORRIGIDO (2026-11-20, reportado — "coloquei The Chosen e
   * Georgie & Mandy em 'assistir depois' (já tinha assistido
   * temporadas anteriores) e foi pro feed como 'adicionou 2 à
   * lista'") — o feed não tem um registro de evento, ele lê o ESTADO
   * atual de `series_status`: toda linha `want_to_watch` com
   * `updated_at` recente virava "adicionou à lista". Só que
   * `setSeriesStatus` regrava `updated_at` em QUALQUER troca de status
   * — trocar uma série que já estava na biblioteca (assistindo, em
   * dia...) pra "assistir depois" ficava idêntico a adicionar uma
   * nova. Dado real confirmado em produção: as duas séries tinham
   * `created_at` de 2025 e 2023 (49 e 40 episódios assistidos) e
   * `updated_at` de poucos segundos atrás.
   *
   * Uma adição de verdade cria a linha agora: `created_at` e
   * `updated_at` ficam praticamente iguais. Se a linha já existia
   * antes (`updated_at` bem depois de `created_at`), foi só mudança de
   * status — não vira "adicionou à lista". Tolerância de 1 hora
   * (`created_at` é do servidor, `updated_at` é do relógio do
   * aparelho — pode haver diferença de relógio). Sem consulta extra
   * (usa colunas que já vêm na mesma busca). Limitação conhecida:
   * série que só tinha episódios marcados e nenhuma linha em
   * `series_status` (derivada) não é detectada aqui — a linha é criada
   * no momento da troca.
   */
  const typedSeriesRows = ((seriesStatusRows.data ?? []) as SeriesStatusActivityRow[]).filter(
    (row) => row.status !== "want_to_watch" || !isStatusChangeOnExistingEntry(row)
  );
  const typedMovieRows = (movieStatusRows.data ?? []) as MovieStatusActivityRow[];
  const typedReviewRows = (reviewRows.data ?? []) as ReviewActivityRow[];

  const userIds = new Set<string>();
  [typedSeriesRows, typedMovieRows, typedReviewRows].forEach((rows) => rows.forEach((r) => userIds.add(r.user_id)));

  const { data: profiles } = await supabase
    .from("profiles")
    .select("user_id, username, display_name, avatar_url, verified_tier")
    .in("user_id", [...userIds]);
  const profileById = new Map(((profiles ?? []) as ActivityProfileRow[]).map((p) => [p.user_id, p]));

  const movieIds = [
    ...new Set([
      ...typedMovieRows.map((r) => r.movie_id),
      ...typedReviewRows.filter((r) => r.media_type === "movie").map((r) => r.media_id),
    ]),
  ];
  const seriesIds = [
    ...new Set([
      ...typedSeriesRows.map((r) => r.series_id),
      ...typedReviewRows.filter((r) => r.media_type === "series").map((r) => r.media_id),
    ]),
  ];

  return { typedSeriesRows, typedMovieRows, typedReviewRows, profileById, movieIds, seriesIds };
}

/**
 * Monta os `ActivityItem[]` a partir de dados JÁ buscados (ver
 * comentário grande de `fetchActivityRawData`, acima) — `summaries`
 * agora vem de FORA (combinado com os ids de `trending.ts` numa única
 * chamada, em `useFeedEntries.ts`), em vez de cada fonte buscar o seu
 * próprio.
 */
export function buildActivityItems(
  raw: ActivityRawData,
  summaries: { movies: Record<number, MediaSummary>; series: Record<number, MediaSummary> }
): ActivityItem[] {
  const { typedSeriesRows, typedMovieRows, typedReviewRows, profileById } = raw;
  const items: ActivityItem[] = [];

  for (const row of typedSeriesRows) {
    const profile = profileById.get(row.user_id);
    const summary = summaries.series[row.series_id];
    if (!profile || !summary) continue;
    items.push({
      id: `series-status-${row.user_id}-${row.series_id}-${row.updated_at}`,
      userId: row.user_id,
      userName: profile.display_name || profile.username,
      userUsername: profile.username,
      userAvatarUrl: profile.avatar_url,
      userVerifiedTier: profile.verified_tier ?? null,
      activityType: row.status === "completed" ? "completed" : "watchlist",
      mediaTitle: summary.title,
      mediaPosterPath: summary.posterPath,
      mediaType: "series",
      mediaId: row.series_id,
      rating: null,
      createdAt: row.updated_at,
    });
  }

  for (const row of typedMovieRows) {
    const profile = profileById.get(row.user_id);
    const summary = summaries.movies[row.movie_id];
    if (!profile || !summary) continue;
    items.push({
      id: `movie-status-${row.user_id}-${row.movie_id}-${row.updated_at}`,
      userId: row.user_id,
      userName: profile.display_name || profile.username,
      userUsername: profile.username,
      userAvatarUrl: profile.avatar_url,
      userVerifiedTier: profile.verified_tier ?? null,
      // Bug corrigido (ver comentário grande acima, item 3): "watched", não "completed".
      activityType: row.status === "watched" ? "completed" : "watchlist",
      mediaTitle: summary.title,
      mediaPosterPath: summary.posterPath,
      mediaType: "movie",
      mediaId: row.movie_id,
      rating: null,
      createdAt: row.updated_at,
    });
  }

  for (const row of typedReviewRows) {
    const profile = profileById.get(row.user_id);
    const summary = row.media_type === "movie" ? summaries.movies[row.media_id] : summaries.series[row.media_id];
    if (!profile || !summary) continue;
    items.push({
      id: `review-${row.id}`,
      userId: row.user_id,
      userName: profile.display_name || profile.username,
      userUsername: profile.username,
      userAvatarUrl: profile.avatar_url,
      userVerifiedTier: profile.verified_tier ?? null,
      activityType: "rated",
      mediaTitle: summary.title,
      mediaPosterPath: summary.posterPath,
      mediaType: row.media_type as "movie" | "series",
      mediaId: row.media_id,
      rating: Number(row.rating),
      createdAt: row.created_at,
    });
  }

  // CORREÇÃO (2026-10-16) — era 40; ver comentário grande de
  // `LIMIT_PER_SOURCE_GLOBAL`/`LIMIT_PER_SOURCE_FOLLOWING`, acima, pra
  // causa raiz completa do gap que este corte causava.
  return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 80);
}

/**
 * VERSÃO "1 TIRO SÓ" (continua existindo, idêntica por fora) — pra
 * quem ainda chama assim sem precisar combinar com outra fonte
 * (`lib/useActivityFeed.ts`). Por dentro, agora é só as 2 etapas acima
 * em sequência — ver comentário grande de `fetchActivityRawData`.
 */
export async function fetchActivityFeed(scope: FeedScope = "following", language = "pt-BR"): Promise<ActivityItem[]> {
  const raw = await fetchActivityRawData(scope);
  const summaries = await fetchDisplaySummariesCached(raw.movieIds, raw.seriesIds, language);
  return buildActivityItems(raw, summaries);
}
