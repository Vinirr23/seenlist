import type { SeriesDetails, LibraryStatus, CastMember } from "@seenlist/types";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase, getCurrentAuthUser } from "@/lib/supabase";
import { todayLocalKey } from "@/lib/localDate";
import { notifyWatchedAction } from "@/lib/reviewPrompt";
import { invokeEdge, type EdgeLane } from "@/lib/edgeFunctions";
import { fetchWatchedEpisodeStats } from "@/lib/library";
import {
  buildRecalcSignature,
  computeMemoValidUntil,
  createRecalcRunner,
  isMemoValid,
  parseRecalcMemo,
  type RecalcOutcome,
  type RecalcRunner,
  type RecalcTriggerOutcome,
} from "@/lib/recalcRunner";

/**
 * MIGRAÇÃO SEM VERCEL (2026-11-19) — todas as chamadas deste arquivo ao
 * TMDB/cache agora vão pras Supabase Edge Functions (`series-data`,
 * `library-summaries`, `tmdb-catalog`) via `invokeEdge` (timeout real,
 * retry limitado, teto de concorrência — ver `edgeFunctions.ts`). MESMOS
 * contratos de entrada/saída das rotas Vercel antigas.
 */

/** Idêntico a lib/queries/series.ts do web. */
/**
 * A PEDIDO (auditoria — velocidade percebida) — cache em memória do
 * detalhe de série, com pré-carregamento. Antes, tocar numa série
 * SEMPRE esperava a busca inteira acontecer do zero, mesmo sendo a
 * ação mais previsível do app (o primeiro item de "Continue
 * assistindo" é de longe o mais tocado).
 *
 * `prefetchSeriesDetails` é chamado em silêncio pela Home assim que
 * a lista carrega; quando a pessoa toca, o dado já está pronto e a
 * tela abre sem espera. Falha de rede aqui é ignorada de propósito
 * — é só uma antecipação: se der errado, a tela busca normalmente
 * depois, exatamente como fazia antes.
 */
const SERIES_DETAILS_TTL_MS = 5 * 60 * 1000;
const seriesDetailsCache = new Map<string, { data: SeriesDetails; expiresAt: number }>();

/**
 * CORREÇÃO (2026-09-27, auditoria de performance — Etapa 3, mesmo
 * achado/mesma causa raiz do `peekCachedMovieDetails` em
 * `movieDetails.ts` — ver o comentário lá) — a tela de Série (tela de
 * pilha, desmonta ao sair) reinicia `isLoading` incondicionalmente ao
 * remontar; sem uma forma síncrona de conferir o cache ANTES de
 * decidir isso, o esqueleto pisca mesmo quando a resposta já está
 * pronta (cache-hit ou o pré-carregamento da Home, `prefetchSeriesDetails`
 * abaixo).
 */
export function peekCachedSeriesDetails(seriesId: string, language: string): SeriesDetails | null {
  const cached = seriesDetailsCache.get(`${seriesId}:${language}`);
  return cached && cached.expiresAt > Date.now() ? cached.data : null;
}

export async function fetchSeriesDetails(seriesId: string, language = "pt-BR"): Promise<SeriesDetails> {
  const cacheKey = `${seriesId}:${language}`;
  const cached = seriesDetailsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const { data, error } = await invokeEdge<SeriesDetails>("series-data", {
    body: { operation: "details", seriesId, language },
  });
  if (error || !data) throw new Error("series details fetch failed");
  seriesDetailsCache.set(cacheKey, { data, expiresAt: Date.now() + SERIES_DETAILS_TTL_MS });
  return data;
}

export function prefetchSeriesDetails(seriesId: string, language = "pt-BR"): void {
  const cached = seriesDetailsCache.get(`${seriesId}:${language}`);
  if (cached && cached.expiresAt > Date.now()) return;
  fetchSeriesDetails(seriesId, language).catch(() => {
    // Silencioso de propósito — ver comentário acima.
  });
}

export interface EpisodeContextEpisode {
  seasonNumber: number;
  episodeNumber: number;
}

export interface EpisodeContextSeason {
  seasonNumber: number;
  episodes: EpisodeContextEpisode[];
}

export interface EpisodeSeriesContext {
  title: string;
  matchTitle: string;
  firstAirDate: string | null;
  cast: CastMember[];
  seasons: EpisodeContextSeason[];
}

/**
 * ACHADO DE PERFORMANCE (a pedido — mesmo achado já corrigido na
 * tela de Episódio do web) — a tela de Episódio usava
 * `fetchSeriesDetails`, a MESMA busca pesada da página da série
 * inteira (elenco completo, trailer, galeria, títulos parecidos, e o
 * episódio de TODAS as temporadas) só pra achar "anterior/próximo" e
 * título/elenco pra personagem de anime. Chama a rota nova já criada
 * pro web (`/api/tmdb/series/[id]/season/[season]/episode-context`,
 * o mobile já busca tudo do mesmo backend web) — devolve só o
 * necessário, e busca no máximo 3 temporadas (atual + vizinhas), não
 * todas.
 *
 * Cache em memória por `[seriesId, season]` (não por episódio) —
 * maratonar dentro da mesma temporada não busca nada de novo; só
 * troca ao mudar de temporada. Mesmo espírito do cache de
 * `fetchDisplaySummariesCached` (`lib/library.ts`).
 */
const EPISODE_CONTEXT_TTL_MS = 5 * 60 * 1000;
const episodeContextCache = new Map<string, { data: EpisodeSeriesContext; expiresAt: number }>();

export async function fetchEpisodeSeriesContext(seriesId: string, season: number, language = "pt-BR"): Promise<EpisodeSeriesContext> {
  const key = `${seriesId}:${season}:${language}`;
  const cached = episodeContextCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const { data, error } = await invokeEdge<EpisodeSeriesContext>("series-data", {
    body: { operation: "episode-context", seriesId, season, language },
  });
  if (error || !data) throw new Error("episode series context fetch failed");
  episodeContextCache.set(key, { data, expiresAt: Date.now() + EPISODE_CONTEXT_TTL_MS });
  return data;
}

export type WatchedEpisodeKey = `${number}-${number}`;

export function episodeKey(seasonNumber: number, episodeNumber: number): WatchedEpisodeKey {
  return `${seasonNumber}-${episodeNumber}`;
}

/** Idêntico a watched-episodes-state.ts do web — mesmo filtro por user_id (RLS sozinha não bastava, história documentada no handoff). */
export async function fetchWatchedEpisodes(seriesId: number): Promise<Set<WatchedEpisodeKey>> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return new Set();

  const { data, error } = await supabase
    .from("watched_episodes")
    .select("season_number, episode_number")
    .eq("series_id", seriesId)
    .eq("user_id", user.id);
  if (error) throw error;

  return new Set((data ?? []).map((row) => episodeKey(row.season_number, row.episode_number)));
}

/**
 * NOVO (2026-09-24, a pedido — "quando marco um episódio 'reassistido'
 * não muda nada visualmente, quero que mostre quantas vezes foi
 * reassistido") — `rewatch_count` já existia na tabela e já era
 * incrementado (`incrementEpisodeRewatch`, abaixo), mas nunca tinha
 * sido buscado de volta pra tela mostrar. Função separada (em vez de
 * ampliar `fetchWatchedEpisodes` acima) pra não mudar o tipo de
 * retorno de uma função já usada em outros pontos — quem precisa do
 * contador chama as duas em paralelo (ver `useWatchedEpisodes`,
 * `useSeriesDetails.ts`). Só inclui linhas com `rewatch_count > 0` —
 * a grande maioria dos episódios nunca foi reassistida, e não faz
 * sentido carregar um Map cheio de zeros implícitos.
 */
export async function fetchEpisodeRewatchCounts(seriesId: number): Promise<Map<WatchedEpisodeKey, number>> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return new Map();

  const { data, error } = await supabase
    .from("watched_episodes")
    .select("season_number, episode_number, rewatch_count")
    .eq("series_id", seriesId)
    .eq("user_id", user.id)
    .gt("rewatch_count", 0);
  if (error) throw error;

  return new Map((data ?? []).map((row) => [episodeKey(row.season_number, row.episode_number), row.rewatch_count as number]));
}

/**
 * CORREÇÃO (2026-08-26 — "motor resistente a fusão de temporadas pela
 * TMDB") — companheiro de `fetchWatchedEpisodes`, mesmo raciocínio do
 * web (`watched-episodes-state.ts`): Set com o ID FIXO da TMDB de
 * cada episódio (não-especial) já assistido — sobrevive a uma futura
 * reestruturação de temporadas pela própria TMDB, diferente da chave
 * (temporada-episódio), que ela pode mudar por baixo dos panos (já
 * mudou, pra várias séries — ver migração
 * 20260907000000_watched_episodes_tmdb_episode_id.sql).
 */
export async function fetchWatchedEpisodeIds(seriesId: number): Promise<Set<number>> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return new Set();

  const { data, error } = await supabase
    .from("watched_episodes")
    .select("tmdb_episode_id")
    .eq("series_id", seriesId)
    .eq("user_id", user.id)
    .eq("is_special", false)
    .not("tmdb_episode_id", "is", null);
  if (error) throw error;

  return new Set((data ?? []).map((row) => row.tmdb_episode_id as number));
}

/**
 * CORREÇÃO (2026-08-26 — "motor resistente") — idêntico a
 * `isEpisodeWatched` (watched-episodes-state.ts do web), com outro
 * nome aqui porque este arquivo já exporta um `isEpisodeWatched`
 * diferente (checagem ASSÍNCRONA direto no banco, um episódio só —
 * mais abaixo). Este é síncrono, pra checar contra os Sets já
 * carregados em memória (`watched`/`watchedEpisodeIds`, ambos vindos
 * de `useWatchedEpisodes`). Bate por ID FIXO da TMDB primeiro; sem
 * esses dois argumentos (chamador antigo, ou dado ainda sem
 * backfill), cai pro comportamento de sempre.
 */
export function isEpisodeWatchedSync(
  watched: Set<WatchedEpisodeKey> | undefined,
  seasonNumber: number,
  episodeNumber: number,
  episodeId?: number,
  watchedEpisodeIds?: Set<number>
): boolean {
  if (episodeId !== undefined && watchedEpisodeIds?.has(episodeId)) return true;
  return watched?.has(episodeKey(seasonNumber, episodeNumber)) ?? false;
}

/**
 * TASK-096 (detalhes de série) — porta fiel de
 * `seriesCategoryRecalc.ts` do web. Chamado depois de marcar/
 * desmarcar um episódio: decide se a série deve ser promovida pra
 * "Em dia" ou "Concluída" (ou rebaixada de volta), com base em
 * quantos episódios JÁ NO AR foram assistidos.
 *
 * MUDANÇA (a pedido, decisão revertida) — "paused" excluía o
 * recálculo de propósito até aqui. Na prática, isso bloqueava
 * alguém marcando/desmarcando episódio de propósito pra testar se a
 * série já estava em dia — ficava presa em "Interrompidas" pra
 * sempre até trocar o status manualmente. Agora "paused" também
 * participa do recálculo, igual às outras categorias — mesma
 * mudança já aplicada no web.
 */
/**
 * TASK-121 (correção — categoria presa em "Assistindo") — porta de
 * `airDateCategory.ts`. A versão anterior comparava contra o TOTAL
 * de episódios anunciados pelo TMDB (incluindo episódios FUTUROS,
 * ainda sem ir ao ar) — uma série com temporada em andamento (ex.:
 * A Casa do Dragão T3, com episódios de agosto/2026 já anunciados)
 * nunca conseguia sair de "Assistindo", mesmo assistindo tudo que já
 * tinha sido exibido. A comparação certa é só contra o que JÁ FOI AO
 * AR até hoje (`airDate <= hoje`).
 */
/**
 * CORREÇÃO (bug real, reportado — Riverdale/Mayfair Witches/Tomb
 * Raider com temporadas aparentando "não assistidas" mesmo tendo
 * visto tudo, e séries "Interrompidas" voltando sozinhas pra
 * "Assistindo") — causa raiz idêntica ao mesmo bug já corrigido no
 * web (`airDateCategory.ts`/`seriesCategoryRecalc.ts`): episódio
 * marcado como ESPECIAL pelo TV Time (`is_special = true`, pode estar
 * DENTRO de uma temporada normal, não só temporada 0) é excluído da
 * contagem de assistidos, mas o mobile nunca excluía o mesmo episódio
 * do lado do TMDB — essa versão nem tinha o conceito de
 * `specialEpisodeKeys` (diferente do web, onde pelo menos existia um
 * parâmetro morto). Série com qualquer episódio especial nunca
 * "batia a conta", ficava presa em "Assistindo" pra sempre.
 */
export interface AirDateDecision {
  category: LibraryStatus;
  nonSpecialEpisodeCount: number;
  allNonSpecialEpisodesWatched: boolean;
}

/**
 * CORREÇÃO (investigação do Bleach, 2026-08-25 — ver comentário
 * grande em `airDateCategory.ts` do web, mesma causa raiz, agora
 * corrigida também no mobile) — achado real: Bleach (366 episódios)
 * tinha 769 linhas gravadas em `watched_episodes` por causa de uma
 * importação bagunçada (numeração absoluta do anime inteiro
 * despejada como se fosse "temporada 1", junto com uma importação
 * separada, certa, cobrindo as temporadas reais do TMDB). Antes,
 * este parâmetro era só `mainEpisodesWatched: number` — um TOTAL
 * agregado, comparado contra `airedByNow.length`. Um total inflado
 * "batia e sobrava" mesmo com episódios de verdade nunca marcados,
 * porque a comparação nunca checava QUAIS episódios foram
 * assistidos, só QUANTOS. Agora recebe o conjunto de chaves
 * "temporada-episódio" de fato assistidas — cada episódio já no ar é
 * conferido por IDENTIDADE contra esse Set, imune a duplicação/
 * inflação do total.
 */
/**
 * CORREÇÃO (2026-08-26 — "motor resistente") — mesmo raciocínio do
 * web (`airDateCategory.ts`): um episódio conta como assistido se o
 * ID FIXO da TMDB estiver entre os assistidos (`watchedEpisodeIds`)
 * OU, quando esse ID ainda não foi gravado pra aquela linha (dado
 * antigo, de antes desta correção, ainda sem backfill), pela chave
 * (temporada-episódio) de sempre.
 */
function episodeIsWatched(
  episode: { seasonNumber: number; episodeNumber: number; episodeId?: number },
  watchedEpisodeKeys: Set<string>,
  watchedEpisodeIds: Set<number>
): boolean {
  if (episode.episodeId !== undefined && watchedEpisodeIds.has(episode.episodeId)) return true;
  return watchedEpisodeKeys.has(`${episode.seasonNumber}-${episode.episodeNumber}`);
}

function decideWatchingVsUpToDate(
  watchedEpisodeKeys: Set<string>,
  liveEpisodes: { seasonNumber: number; episodeNumber: number; airDate: string | null; episodeId?: number }[],
  specialEpisodeKeys: Set<string> = new Set(),
  watchedEpisodeIds: Set<number> = new Set()
): AirDateDecision {
  const nonSpecialLiveEpisodes = liveEpisodes.filter(
    (e) => !specialEpisodeKeys.has(`${e.seasonNumber}-${e.episodeNumber}`)
  );
  const today = todayLocalKey();
  /*
   * CORREÇÃO (bug real, achado investigando "Re:Zero com episódio
   * novo, mas preso em up_to_date há mais de um mês") — mesmo padrão
   * de bug já corrigido em TRÊS outros lugares nesta sessão
   * (`ContinueWatchingCard.tsx` web, `nextEpisodeToWatch.ts` mobile,
   * `check-new-releases`), só que esta função específica — a que
   * decide "watching" vs "up_to_date" pra série já catalogada — tinha
   * ficado de fora daquela rodada. `e.airDate !== null` excluía da
   * contagem qualquer episódio sem data conhecida, mesmo que já
   * tivesse saído de verdade (TMDB às vezes demora a preencher a
   * data do episódio mais recente). Resultado: a conta de "quantos
   * já saíram" ficava artificialmente baixa, a série nunca era
   * promovida de volta pra "watching" — o próprio card de "Continue
   * assistindo" (`nextEpisodeToWatch.ts`) já sabia mostrar o
   * episódio corretamente, só o STATUS da série é que nunca
   * acompanhava.
   *
   * CORREÇÃO 2 (bug NOVO, introduzido pela correção acima — reportado
   * "série com temporada nova confirmada mas SEM data de lançamento
   * foi pra Continue assistindo à toa") — tratar todo `airDate: null`
   * como "já saiu" também captura o caso OPOSTO: temporada anunciada
   * sem nenhuma previsão de estreia — que também tem `airDate: null`,
   * só que por não ter saído NADA ainda, não por atraso do TMDB.
   *
   * A distinção certa: um episódio sem data só conta como "já saiu"
   * se EXISTIR pelo menos um outro episódio da MESMA temporada com
   * data confirmada e já passada — sinal de que a temporada já
   * começou a ir ao ar de verdade, e é só ESSE episódio específico
   * que o TMDB ainda não atualizou. Temporada inteira sem nenhuma
   * data (especulação de futuro) não conta mais.
   */
  const seasonsWithConfirmedAiring = new Set(
    nonSpecialLiveEpisodes.filter((e) => e.airDate !== null && e.airDate <= today).map((e) => e.seasonNumber)
  );
  /*
   * CORREÇÃO DE CAUSA RAIZ (2026-09-17, bug real reportado — "Tomb
   * Raider King preso em 'Assistindo' toda semana", mesma causa raiz
   * já corrigida no web, `airDateCategory.ts` — ver comentário grande
   * lá) — a regra acima (`airDate === null` conta como "já saiu" se a
   * temporada já tem outro episódio confirmado no passado) foi pensada
   * pra um cenário específico (TMDB atrasa pra preencher a data de um
   * episódio QUE JÁ SAIU, no MEIO de uma temporada em andamento), mas
   * também pegava sem querer o cenário oposto: séries de lançamento
   * semanal têm, no momento em que a pessoa marca o episódio
   * recém-lançado, um PRÓXIMO episódio que ainda nem tem data
   * confirmada na TMDB — as duas situações têm `airDate: null`, e a
   * regra antiga tratava as duas como "já saiu". Resultado: toda
   * semana a série ficava presa em "Assistindo" até a TMDB preencher a
   * data real (futura) do próximo episódio.
   *
   * Correção: o episódio de MAIOR número conhecido de cada temporada
   * nunca conta como "já saiu" só por causa desta regra — só entra na
   * exceção um episódio no MEIO da lista (existe outro depois dele na
   * mesma temporada), que é o caso real que a regra foi criada pra
   * cobrir. O caso "o último episódio da temporada já saiu, mas a
   * TMDB não atualizou a data dele" continua coberto por outro
   * mecanismo, mais preciso pra esse cenário específico — ver
   * `recalculateUpToDateSeriesCategories` abaixo, checagem via
   * `next_episode_to_air`.
   */
  const maxKnownEpisodeNumberBySeason = new Map<number, number>();
  for (const e of nonSpecialLiveEpisodes) {
    const currentMax = maxKnownEpisodeNumberBySeason.get(e.seasonNumber) ?? -Infinity;
    if (e.episodeNumber > currentMax) maxKnownEpisodeNumberBySeason.set(e.seasonNumber, e.episodeNumber);
  }
  const airedByNow = nonSpecialLiveEpisodes.filter((e) => {
    if (e.airDate !== null) return e.airDate <= today;
    const isLastKnownEpisodeOfSeason = e.episodeNumber === maxKnownEpisodeNumberBySeason.get(e.seasonNumber);
    if (isLastKnownEpisodeOfSeason) return false;
    return seasonsWithConfirmedAiring.has(e.seasonNumber);
  });
  // CORREÇÃO (Bleach, 2026-08-25) — por identidade, não por total: cada
  // episódio já no ar precisa estar no Set de assistidos, um por um.
  // CORREÇÃO (2026-08-26 — "motor resistente") — `episodeIsWatched` bate por ID FIXO da TMDB primeiro, ver comentário acima.
  const hasUnwatchedAiredEpisode = airedByNow.some((e) => !episodeIsWatched(e, watchedEpisodeKeys, watchedEpisodeIds));
  const allNonSpecialEpisodesWatched = nonSpecialLiveEpisodes.every((e) =>
    episodeIsWatched(e, watchedEpisodeKeys, watchedEpisodeIds)
  );
  return {
    category: hasUnwatchedAiredEpisode ? "watching" : "up_to_date",
    nonSpecialEpisodeCount: nonSpecialLiveEpisodes.length,
    allNonSpecialEpisodesWatched,
  };
}

/**
 * UNIFICAÇÃO (a pedido explícito — "unifique agora por app, não quero
 * voltar a isso mais") — até aqui, a sequência "decide watching/
 * up_to_date, então promove pra completed se a série terminou e
 * bateu a conta, então decide se deve gravar (protegendo 'paused' de
 * virar 'watching' sozinho, e sempre regravando 'watching' pro
 * ranking de Continue assistindo)" estava copiada, à mão, nos 2
 * lugares deste arquivo que gravam `series_status`
 * (`recalculateUpToDateSeriesCategories` e
 * `recalculateSeriesCategoryAfterEpisodeChange`). Mesmo padrão do web
 * (`airDateCategory.ts`) — `resolveSeriesCategory` e
 * `shouldWriteSeriesCategory` são agora as ÚNICAS funções que esses 2
 * lugares chamam pra essa decisão, nada mais recalcula por conta
 * própria.
 */
function resolveSeriesCategory(input: {
  watchedEpisodeKeys: Set<string>;
  liveEpisodes: { seasonNumber: number; episodeNumber: number; airDate: string | null; episodeId?: number }[];
  ended: boolean;
  specialEpisodeKeys?: Set<string>;
  /** Ver comentário em `episodeIsWatched`/"motor resistente" (2026-08-26). */
  watchedEpisodeIds?: Set<number>;
}): { category: "watching" | "up_to_date" | "completed"; nonSpecialEpisodeCount: number } {
  const decision = decideWatchingVsUpToDate(
    input.watchedEpisodeKeys,
    input.liveEpisodes,
    input.specialEpisodeKeys ?? new Set(),
    input.watchedEpisodeIds ?? new Set()
  );
  // CORREÇÃO (Bleach, 2026-08-25) — por identidade (mesmo Set já
  // conferido episódio por episódio dentro de decideWatchingVsUpToDate),
  // não mais por `input.watched >= decision.nonSpecialEpisodeCount`
  // (total agregado, o mesmo defeito que causou o bug do Bleach).
  const allEpisodesWatched = decision.allNonSpecialEpisodesWatched;

  if (input.ended && allEpisodesWatched) {
    return { category: "completed", nonSpecialEpisodeCount: decision.nonSpecialEpisodeCount };
  }
  return {
    category: decision.category as "watching" | "up_to_date",
    nonSpecialEpisodeCount: decision.nonSpecialEpisodeCount,
  };
}

/**
 * Mesmas regras do web (`shouldWriteSeriesCategory`,
 * `airDateCategory.ts`): nunca deixa "paused" virar "watching"
 * sozinho (retomar é decisão manual do usuário), e sempre regrava
 * "watching" mesmo sem mudança de categoria (atualiza `updated_at`,
 * usado pra ordenar "Continue assistindo").
 *
 * CORREÇÃO (2026-08-26, mesmo bug real corrigido no web — Primal
 * marcado manualmente como "Assistir depois" voltando sozinho pra
 * "Assistindo" quando saiu episódio novo) — "want_to_watch" ganhou a
 * MESMA proteção que "paused" já tinha, mas só contra o recálculo
 * PASSIVO (sozinho, ninguém tocou na série).
 *
 * BUG REAL CORRIGIDO (2026-09-03, mesmo fix do web, ver comentário
 * completo em `shouldWriteSeriesCategory` de `airDateCategory.ts`) —
 * essa MESMA função também é chamada depois que o usuário, de
 * propósito, marca um episódio como assistido
 * (`recalculateSeriesCategoryAfterEpisodeChange`, abaixo) — nesse
 * caso a promoção É o comportamento certo, e a proteção acima
 * bloqueava os dois casos por igual: reportado como "quando marco
 * episódio numa série 'assistir depois', não muda pra 'assistindo'"
 * (e, por tabela, "não tem opção de retomar" — "Continue assistindo"
 * só lista "watching"/"up_to_date"). `allowWantToWatchPromotion`
 * (default `false`, preserva o comportamento de antes pra quem não
 * passar nada) deixa quem chama dizer qual dos dois casos é.
 */
function shouldWriteSeriesCategory(
  currentStatus: string,
  newCategory: "watching" | "up_to_date" | "completed",
  options?: { allowWantToWatchPromotion?: boolean }
): boolean {
  const allowWantToWatchPromotion = options?.allowWantToWatchPromotion ?? false;
  if (currentStatus === "paused" && newCategory === "watching") return false;
  if (currentStatus === "want_to_watch" && newCategory === "watching" && !allowWantToWatchPromotion) return false;
  return newCategory !== currentStatus || newCategory === "watching";
}

/**
 * TASK-143 (a pedido — série "Em dia" não volta sozinha pra
 * "Assistindo" quando sai episódio novo) — antes, a categoria só era
 * recalculada em resposta a marcar/desmarcar um episódio; passar o
 * tempo e um episódio novo ir ao ar não disparava nada sozinho (nem
 * no web isso existe hoje — decisão nova, só pro nativo, confirmada
 * com o usuário).
 *
 * Chamada toda vez que a aba Séries ganha foco (ver
 * `app/(tabs)/series/index.tsx`). Em LOTE — nunca uma chamada de TMDB
 * por série: busca todas as séries "Em dia" de uma vez, os episódios
 * de todas elas numa chamada só (a rota já aceita lista), e grava as
 * mudanças num único upsert. "Pausada"/"Assistir depois" continuam de
 * fora de propósito (mesma regra do recálculo individual, decisão
 * explícita do usuário).
 *
 * CORREÇÃO (a pedido, auditoria "verifique toda a lógica de status")
 * — "Assistindo" também passou a entrar aqui, igual ao site
 * (`seriesCategoryRecalc.ts`, mesma correção aplicada por lá por
 * causa do bug real "Reacher/Senhor dos Anéis presos em Assistindo").
 * Antes só entravam "Em dia"/"Concluída" — o motivo documentado era
 * "Assistindo já aparece na home de qualquer jeito", mas isso deixava
 * uma série genuinamente em dia (assistiu tudo que já saiu, só falta
 * o que ainda vai sair) presa em "Assistindo" até o usuário marcar/
 * desmarcar algum episódio manualmente — exatamente o mesmo bug já
 * corrigido no site.
 */
/**
 * MIGRAÇÃO SEM VERCEL (2026-11-19) — era 20. Cada série num lote de
 * `episodes-at-export` busca TODAS as temporadas no TMDB (até 5 por vez,
 * por série): um lote de 20 séries gerava até ~100 chamadas simultâneas
 * ao TMDB e ~100 gravações simultâneas em `series_season_episode_counts`
 * (achado da investigação de latência). Com 5 por lote são ≤25
 * simultâneas por chamada, e o semáforo "bulk" de `edgeFunctions.ts` já
 * limita a 3 chamadas ao mesmo tempo. O teto da função (20 ids) continua
 * valendo no servidor.
 */
const TMDB_EPISODES_CHUNK_SIZE = 5;
/** Lote do mapa "ended" (só lê `media_summaries_cache` — barato, aceita lotes maiores). */
const ENDED_CHUNK_SIZE = 100;
const WATCHED_EPISODES_PAGE_SIZE = 1000; // limite padrão de linhas por consulta do Supabase/PostgREST — sem paginação, contagens em lote de usuários com muito histórico vinham incompletas.

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * TASK-143 (correção — várias séries "Em dia" viraram "Assistindo" à
 * toa) — causa real encontrada: a busca de episódios no TMDB
 * (`series-episodes-at-export`) trunca silenciosamente acima de 20
 * séries por chamada (limite da própria rota, `MAX_IDS_PER_REQUEST`);
 * E a contagem de episódios assistidos, buscando TODAS as séries "Em
 * dia" de uma vez sem paginação, podia esbarrar no limite padrão de
 * 1000 linhas por consulta do Supabase — series que apareciam DEPOIS
 * desse limite na resposta ficavam com contagem ZERADA, parecendo
 * "nunca comecei a assistir" e virando "Assistindo" à toa, mesmo
 * 100% em dia de verdade.
 */
/**
 * CORREÇÃO (Bleach, 2026-08-25 — ver comentário grande em
 * `decideWatchingVsUpToDate` acima) — antes devolvia só um TOTAL
 * (`Map<number, number>`) por série. Agora devolve o conjunto real de
 * chaves "temporada-episódio" assistidas por série — decisão por
 * identidade, não por total. Mesma paginação de sempre (Supabase
 * limita a 1000 linhas por consulta por padrão).
 */
/** CORREÇÃO (2026-08-26 — "motor resistente") — ver `WatchedEpisodesLookup` em seriesCategoryRecalc.ts do web, mesmo formato. */
interface WatchedEpisodesLookup {
  keysBySeriesId: Map<number, Set<string>>;
  idsBySeriesId: Map<number, Set<number>>;
}

async function fetchWatchedEpisodeKeysBySeriesId(userId: string, seriesIds: number[]): Promise<WatchedEpisodesLookup> {
  const keysBySeriesId = new Map<number, Set<string>>();
  const idsBySeriesId = new Map<number, Set<number>>();
  const result: WatchedEpisodesLookup = { keysBySeriesId, idsBySeriesId };
  if (seriesIds.length === 0) return result;

  const { count, error: countError } = await supabase
    .from("watched_episodes")
    .select("series_id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("is_special", false)
    .in("series_id", seriesIds);
  if (countError) throw countError;

  const total = count ?? 0;
  if (total === 0) return result;

  /*
   * CORREÇÃO (bug real, reportado no web — várias séries sem relação
   * nenhuma entre si, incluindo terminadas, mudando de categoria ao
   * mesmo tempo) — as páginas abaixo eram buscadas em PARALELO sem
   * nenhuma ordenação (`.order()`) explícita. Sem isso, o
   * Postgres/PostgREST não garante que a página 2 comece exatamente
   * onde a página 1 parou — numa conta com muitas linhas (achado real
   * no web: 16.020 no total, 17 páginas de uma vez), isso podia deixar
   * buracos: linhas de uma série específica que não apareciam em
   * NENHUMA página, gerando um Set incompleto pra ela. Mesma correção
   * aplicada em `seriesCategoryRecalc.ts` do web (ver comentário
   * grande lá, com a evidência real que confirmou a causa). Ordenar
   * por `(series_id, season_number, episode_number)` — mesma ordem das
   * colunas que sobram da chave primária depois de `user_id` (fixo
   * pelo filtro) — torna a paginação determinística.
   */
  const pageCount = Math.ceil(total / WATCHED_EPISODES_PAGE_SIZE);
  const pages = await Promise.all(
    Array.from({ length: pageCount }, (_, index) => {
      const from = index * WATCHED_EPISODES_PAGE_SIZE;
      return supabase
        .from("watched_episodes")
        .select("series_id, season_number, episode_number, tmdb_episode_id")
        .eq("user_id", userId)
        .eq("is_special", false)
        .in("series_id", seriesIds)
        .order("series_id", { ascending: true })
        .order("season_number", { ascending: true })
        .order("episode_number", { ascending: true })
        .range(from, from + WATCHED_EPISODES_PAGE_SIZE - 1);
    })
  );

  for (const page of pages) {
    if (page.error) throw page.error;
    for (const row of (page.data ?? []) as {
      series_id: number;
      season_number: number;
      episode_number: number;
      tmdb_episode_id: number | null;
    }[]) {
      const keySet = keysBySeriesId.get(row.series_id) ?? new Set<string>();
      keySet.add(`${row.season_number}-${row.episode_number}`);
      keysBySeriesId.set(row.series_id, keySet);

      if (row.tmdb_episode_id !== null) {
        const idSet = idsBySeriesId.get(row.series_id) ?? new Set<number>();
        idSet.add(row.tmdb_episode_id);
        idsBySeriesId.set(row.series_id, idSet);
      }
    }
  }
  return result;
}

const EPISODES_EXPORT_RETRY_DELAYS_MS = [1500]; // MIGRAÇÃO SEM VERCEL: era [800, 2000] (até 2 extras, sem jitter) — agora 1 tentativa extra, só pro que falhou, com jitter.

/**
 * CORREÇÃO DE CAUSA RAIZ (2026-09-03, bug real reportado no web —
 * "marquei todos os episódios novos, mas 3 séries ficaram presas em
 * Continue assistindo, mesmo trocando de grade/lista" — mesmo bug
 * conferido e corrigido aqui também, "tudo deve ser padronizado":
 * a causa é a MESMA rota, chamada do mesmo jeito, nos dois apps) —
 * `/api/tmdb/series-episodes-at-export` já distingue "essa série
 * genuinamente não tem episódio nenhum" de "a busca falhou de
 * verdade" através de `failedIds` (ver o comentário grande na própria
 * rota — o MESMO bug já tinha sido corrigido uma vez no web, só que
 * em `seriesEpisodesLight.ts`/`ContinueWatchingCard.tsx`, que só
 * decide o que MOSTRA na tela; a recalculação de STATUS — o que faz a
 * série sumir de "Continue assistindo" de verdade — nunca tinha
 * recebido a mesma correção, nem aqui nem no web (corrigido junto,
 * mesma data, `seriesCategoryRecalc.ts`).
 *
 * Marcar várias séries seguidas (como "marcar todos os episódios
 * novos") dispara várias buscas simultâneas nesta mesma rota — uma
 * rajada bem mais propensa a esbarrar num rate-limit passageiro do
 * TMDB do que uma busca isolada. Antes, `data.series` sem aquele id
 * (por falha OU por "realmente não tem nada") virava a MESMA coisa:
 * lista vazia → a função desiste em silêncio, sem gravar nada — a
 * série ficava PRESA no status antigo até o próximo recálculo
 * automático (só roda de novo depois de todo o intervalo do throttle,
 * ver `RECALC_MIN_INTERVAL_MS`) ou até a pessoa desmarcar/remarcar
 * manualmente pra forçar uma nova tentativa.
 *
 * Agora: até 2 tentativas extras, só pros ids que vierem em
 * `failedIds` (não refaz a rajada inteira, só o que realmente
 * falhou), com uma pausa curta entre elas.
 */
async function fetchSeriesEpisodesAtExportWithRetry(
  seriesIds: number[],
  language: string,
  /**
   * 2026-12-08 — faixa de rede da busca. "bulk" (padrão, o que todos os caminhos em lote usam): no máximo 3
   * simultâneas, FILA sem prioridade. "interactive": sem fila — usada só pelo recálculo disparado por uma
   * marcação do usuário (`recalculateSeriesCategoryAfterEpisodeChange`), que NÃO pode esperar atrás do
   * recálculo em lote/pré-buscas de fundo (medido: 28 s e 48 s parado na fila `bulk` ao marcar episódio).
   */
  lane: EdgeLane = "bulk"
): Promise<Map<number, { seasonNumber: number; episodeNumber: number; name: string; airDate: string | null; episodeId: number }[]>> {
  const result = new Map<number, { seasonNumber: number; episodeNumber: number; name: string; airDate: string | null; episodeId: number }[]>();
  let pending = seriesIds;

  for (let attempt = 0; attempt <= EPISODES_EXPORT_RETRY_DELAYS_MS.length && pending.length > 0; attempt++) {
    if (attempt > 0) {
      const base = EPISODES_EXPORT_RETRY_DELAYS_MS[attempt - 1]!;
      await new Promise((resolve) => setTimeout(resolve, base * (1 + Math.random() * 0.5)));
    }
    // MIGRAÇÃO SEM VERCEL (2026-11-19) — operação "episodes-at-export" da
    // Edge Function `series-data` (antes: `/api/tmdb/series-episodes-at-export`).
    // MESMO contrato (`{ series, failedIds }`, com `episodeId`). `retries: 0`
    // de propósito: o laço desta função JÁ é o retry (só pro que falhou) —
    // somar o retry do helper dobraria a carga. Faixa "bulk" + timeout 30s.
    const { data, error } = await invokeEdge<{
      series: {
        id: number;
        episodes: { seasonNumber: number; episodeNumber: number; name: string; airDate: string | null; episodeId: number }[];
      }[];
      failedIds?: number[];
    }>("series-data", {
      body: { operation: "episodes-at-export", seriesIds: pending, language },
      lane,
      timeoutMs: 30_000,
    });
    if (error || !data) {
      console.error(`[fetchSeriesEpisodesAtExportWithRetry] Falha na tentativa ${attempt + 1} (${error?.kind ?? "sem dados"}).`, error);
      continue;
    }
    for (const s of data.series) result.set(s.id, s.episodes);
    pending = data.failedIds ?? [];
  }

  if (pending.length > 0) {
    console.error(
      `[fetchSeriesEpisodesAtExportWithRetry] ${pending.length} série(s) continuaram falhando depois de todas as tentativas — status não recalculado desta vez pra elas:`,
      pending
    );
  }

  return result;
}

type LiveEpisode = { seasonNumber: number; episodeNumber: number; name: string; airDate: string | null; episodeId: number };

/**
 * CORREÇÃO DE DESEMPENHO (2026-10-01, a pedido — "é possível melhorar
 * ainda mais?" a velocidade do slide ao marcar episódio) — ACHADO: esta
 * função batia na rota `/api/tmdb/series-episodes-at-export` (TMDB) de
 * novo, para TODAS as séries pendentes, toda vez que `loadNextEpisodes`
 * rodava — inclusive ao marcar 1 episódio de 1 série só. O que de fato
 * muda numa marcação é só QUAIS episódios já foram assistidos
 * (`watched_episodes`, buscado à parte em `fetchNextEpisodesToWatch`) —
 * o catálogo de episódios da própria série (nomes, datas de exibição)
 * quase nunca muda de uma marcação pra outra.
 *
 * Mesmo padrão de cache já usado acima (`seriesDetailsCache`), mesmo
 * TTL (5 min, `LIVE_EPISODES_TTL_MS`) — favorece consistência com o
 * resto do arquivo. NÃO estreita o escopo da busca (continua buscando
 * TODAS as séries que precisam, não só a que acabou de ser marcada —
 * essa mudança foi revertida antes por risco de corrida/perda de
 * retry): só evita bater de novo na rede quando o catálogo de uma
 * série já foi buscado há pouco. Falha ou cache-miss continua indo
 * pela rota de sempre, com o mesmo retry (`fetchSeriesEpisodesAtExportWithRetry`)
 * — nada muda pra quem não está no cache.
 */
const LIVE_EPISODES_TTL_MS = 5 * 60 * 1000;
const liveEpisodesCache = new Map<string, { data: LiveEpisode[]; expiresAt: number }>();

export async function fetchLiveEpisodesBySeriesId(
  seriesIds: number[],
  language = "pt-BR"
): Promise<Map<number, LiveEpisode[]>> {
  const result = new Map<number, LiveEpisode[]>();
  const now = Date.now();
  const idsToFetch: number[] = [];

  for (const seriesId of seriesIds) {
    const cached = liveEpisodesCache.get(`${seriesId}:${language}`);
    if (cached && cached.expiresAt > now) result.set(seriesId, cached.data);
    else idsToFetch.push(seriesId);
  }

  if (idsToFetch.length > 0) {
    const chunks = chunkArray(idsToFetch, TMDB_EPISODES_CHUNK_SIZE);
    const chunkResults = await Promise.all(chunks.map((idsChunk) => fetchSeriesEpisodesAtExportWithRetry(idsChunk, language)));
    for (const chunkResult of chunkResults) {
      for (const [id, episodes] of chunkResult) {
        result.set(id, episodes);
        liveEpisodesCache.set(`${id}:${language}`, { data: episodes, expiresAt: now + LIVE_EPISODES_TTL_MS });
      }
    }
  }

  return result;
}

/**
 * CORREÇÃO (ver comentário grande em `decideWatchingVsUpToDate`
 * acima) — busca, pra cada série, o conjunto (temporada, episódio)
 * marcado como ESPECIAL (`is_special = true`) pelo usuário atual.
 * Idêntico a `fetchSpecialEpisodeKeysBySeriesId` do web
 * (`seriesCategoryRecalc.ts`).
 */
async function fetchSpecialEpisodeKeysBySeriesId(userId: string, seriesIds: number[]): Promise<Map<number, Set<string>>> {
  const result = new Map<number, Set<string>>();
  if (seriesIds.length === 0) return result;

  const { data, error } = await supabase
    .from("watched_episodes")
    .select("series_id, season_number, episode_number")
    .eq("user_id", userId)
    .eq("is_special", true)
    .in("series_id", seriesIds);
  if (error) {
    console.error("[fetchSpecialEpisodeKeysBySeriesId] Falha ao buscar episódios especiais.", error);
    return result; // não bloqueia o recálculo por causa disso — na pior das hipóteses, volta ao comportamento antigo só pra este lote.
  }

  for (const row of (data ?? []) as { series_id: number; season_number: number; episode_number: number }[]) {
    const set = result.get(row.series_id) ?? new Set<string>();
    set.add(`${row.season_number}-${row.episode_number}`);
    result.set(row.series_id, set);
  }
  return result;
}

async function fetchEndedBySeriesId(seriesIds: number[]): Promise<Map<number, boolean>> {
  const result = new Map<number, boolean>();
  const chunks = chunkArray(seriesIds, ENDED_CHUNK_SIZE);

  // Edge Function `library-summaries` (antes: rota Vercel). Faixa "bulk": no máximo 3 simultâneas.
  const responses = await Promise.all(
    chunks.map((idsChunk) =>
      invokeEdge<{ series: { id: number; ended: boolean }[] }>("library-summaries", {
        body: { movieIds: [], seriesIds: idsChunk },
        lane: "bulk",
        retries: 1,
      })
    )
  );

  for (const { data, error } of responses) {
    if (error || !data) continue;
    for (const s of data.series) result.set(s.id, s.ended);
  }
  return result;
}

const RECALC_STORAGE_KEY = "seenlist:series-recalc-last-run";
/**
 * CORREÇÃO (porte do web, 2026-09-02 — "vamos implementar as
 * mudanças que foram feitas no web") — era 24h aqui também (mesma
 * decisão copiada do web na época). BUG REAL, já encontrado e
 * corrigido no web nesta mesma sessão, com dado real de um usuário
 * (100 séries "em dia", 3 sumindo de "Continue assistindo" por até
 * 24h+ depois de episódio novo — ver `RECALC_MIN_INTERVAL_MS` em
 * `apps/web/lib/queries/seriesCategoryRecalc.ts` pro histórico
 * completo do diagnóstico) — a causa raiz é a MESMA arquitetura aqui:
 * "Continue assistindo" corta pras 8 mais recentes (`CONTINUE_LIMIT`,
 * `app/(tabs)/series/index.tsx`) ANTES de confirmar quais séries "em
 * dia" têm episódio pendente de verdade — só fica correto se o
 * `updated_at` de cada série estiver em dia, o que depende desta
 * rotina ter rodado recentemente. 24h era tempo demais pra biblioteca
 * grande. Reduzido pra 2h, igual ao web — mesmo valor nas duas
 * plataformas, "mesmo design" inclui o comportamento, não só a cor.
 */
const RECALC_MIN_INTERVAL_MS = 2 * 60 * 60 * 1000;

/**
 * 2026-11-22 (opção A — carregamento, ver investigação "abertura/recálculo/
 * biblioteca") — chaves e limites do recálculo. As regras de QUANDO rodar
 * ficam em `lib/recalcRunner.ts` (puras, testadas); aqui só a cola com o
 * AsyncStorage.
 *
 * - `RECALC_MEMO_KEY`: assinatura do estado (status + episódios assistidos de
 *   cada série) da última execução COMPLETA, com a validade do resultado.
 * - `RECALC_UNCHANGED_MAX_AGE_MS`: por quanto tempo, no máximo, um resultado
 *   anterior ainda vale se NADA mudou do lado do usuário. É o teto do
 *   atraso pra o app notar sozinho um episódio novo que o TMDB passou a
 *   listar (o servidor, via `check-new-releases` a cada 4 h, já atualiza o
 *   status — e mudança de status muda a assinatura e força o recálculo).
 *   Ajustável: valor MENOR = detecta mais cedo, mas gasta mais rede.
 * - `RECALC_FAILURE_COOLDOWN_MS`: depois de uma falha, só tenta de novo após
 *   esse intervalo (antes: ou martelava a cada foco, ou — pior — contava a
 *   falha como sucesso e esperava 2 h).
 */
const RECALC_MEMO_KEY = "seenlist:series-recalc-memo:v1";
const RECALC_UNCHANGED_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const RECALC_FAILURE_COOLDOWN_MS = 2 * 60 * 1000;

const recalcRunners = new Map<string, RecalcRunner>();

/**
 * ACHADO DE PERFORMANCE (a pedido — mesmo achado já corrigido no
 * web, "Home lenta") — `recalculateUpToDateSeriesCategories`
 * (abaixo) é cara: pra cada série "up_to_date" faz 1 chamada TMDB de
 * temporadas + 1 por temporada, e ainda soma o histórico de episódios
 * assistidos. No mobile isso rodava a CADA foco da aba Séries
 * (`useFocusEffect`), ainda mais frequente que o "toda montagem" do
 * web (trocar de aba e voltar já disparava de novo).
 *
 * 2026-11-22 — agora: (1) uma execução por vez (chamadas simultâneas
 * compartilham a mesma promise); (2) intervalo mínimo de 2 h guardado em
 * memória E em AsyncStorage, POR USUÁRIO (antes era um carimbo único do
 * aparelho: trocar de conta pulava o recálculo da conta nova); (3) falha
 * não vira carimbo de sucesso. O retorno diz o que aconteceu —
 * `"wrote"` = categorias foram regravadas (aí vale rebuscar a biblioteca).
 */
export async function recalculateUpToDateSeriesCategoriesThrottled(): Promise<RecalcTriggerOutcome> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return "skipped";

  let runner = recalcRunners.get(user.id);
  if (!runner) {
    const lastRunKey = `${RECALC_STORAGE_KEY}:${user.id}`;
    runner = createRecalcRunner({
      now: Date.now,
      readLastRun: async () => {
        // Cai no carimbo antigo (único do aparelho) só se ainda não há o novo — evita um recálculo à toa logo após a atualização.
        const raw = (await AsyncStorage.getItem(lastRunKey)) ?? (await AsyncStorage.getItem(RECALC_STORAGE_KEY));
        const value = raw ? Number(raw) : NaN;
        return Number.isFinite(value) ? value : null;
      },
      writeLastRun: (at) => AsyncStorage.setItem(lastRunKey, String(at)),
      run: () => recalculateUpToDateSeriesCategories(),
      minIntervalMs: RECALC_MIN_INTERVAL_MS,
      failureCooldownMs: RECALC_FAILURE_COOLDOWN_MS,
    });
    recalcRunners.set(user.id, runner);
  }
  return runner.trigger();
}

export async function recalculateUpToDateSeriesCategories(): Promise<RecalcOutcome> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return "unchanged";

  /*
   * CORREÇÃO (bug real, reportado — Re:Zero, Tanya the Evil e Tomb
   * Raider King com episódio novo saindo, mas nunca voltando a
   * aparecer em "Continue assistindo") — esta função só reconsiderava
   * série já em `"up_to_date"`. Uma vez que o usuário assiste tudo
   * que existe até então e a série entra em `"completed"` (comum:
   * anime semanal onde a pessoa fica em dia, aí a série "acaba" — só
   * que volta com temporada/episódio novo depois), ela ficava PRESA
   * em completed pra sempre — nada nunca reconsiderava esse status de
   * novo, mesmo o TMDB reportando episódio novo disponível.
   *
   * Agora busca as duas: `up_to_date` E `completed`. A lógica de
   * decisão em si (linha ~334) já estava preparada pra isso — ela
   * calcula a categoria certa do zero a cada vez, a partir do
   * episódio/assistido de verdade, não presume nada do status atual.
   * Só faltava DAR a chance dela reconsiderar série completed.
   */
  const { data: statusRows, error: statusError } = await supabase
    .from("series_status")
    .select("series_id, status, last_known_aired_count, last_new_episode_at")
    .eq("user_id", user.id)
    .in("status", ["up_to_date", "watching", "completed"]);
  if (statusError || !statusRows) return "failed";
  if (statusRows.length === 0) return "unchanged";

  const seriesIds = statusRows.map((row) => row.series_id as number);
  // CORREÇÃO (typecheck real reportado pelo usuário — "Argument of
  // type 'unknown' is not assignable to parameter of type 'string'"
  // na chamada de `shouldWriteSeriesCategory` mais abaixo) — antes,
  // só `row.status` tinha `as LibraryStatus`; `row.series_id` ficava
  // sem cast, e o `Map` construído a partir de `.map(...)` inferia o
  // tipo da chave/valor sem garantia nenhuma. Generics explícitos no
  // `Map<K, V>` eliminam essa inferência ambígua na fonte — `.get()`
  // agora sempre devolve `LibraryStatus | undefined`, nunca `unknown`.
  const currentStatusBySeriesId = new Map<number, LibraryStatus>(
    statusRows.map((row) => [row.series_id as number, row.status as LibraryStatus])
  );
  /**
   * A PEDIDO (2026-09-30, ordenação de "Continue assistindo" por
   * "última alteração e novo episódio lançado") — ver comentário
   * completo na migration `20260930000000_series_status_last_new_
   * episode.sql` e em `LibraryItem.lastNewEpisodeAt` (`@seenlist/types`).
   * Guardado aqui pra comparar "quantos episódios existiam da última
   * vez" contra "quantos existem agora", mais abaixo.
   */
  const lastKnownAiredCountBySeriesId = new Map<number, number | null>(
    statusRows.map((row) => [row.series_id as number, (row.last_known_aired_count as number | null) ?? null])
  );
  const lastNewEpisodeAtBySeriesId = new Map<number, string | null>(
    statusRows.map((row) => [row.series_id as number, (row.last_new_episode_at as string | null) ?? null])
  );

  /*
   * 2026-11-22 (opção A) — "o resultado anterior ainda vale?": 1 RPC leve
   * (`get_watched_episode_stats`, 1 linha por série) em vez das ~13 consultas
   * + dezenas de chamadas de catálogo. Se a assinatura (status + episódios
   * assistidos de cada série) é IGUAL à da última execução completa e ainda
   * estamos dentro da validade (`RECALC_UNCHANGED_MAX_AGE_MS`, e nunca além
   * da virada do dia — `airDate <= hoje` muda à meia-noite), a decisão de
   * cada série seria a mesma: pula tudo. Qualquer dúvida (RPC falhou, memo
   * ausente/corrompido) cai no caminho completo de sempre.
   */
  const seriesIdSet = new Set(seriesIds);
  let statsForSignature: Awaited<ReturnType<typeof fetchWatchedEpisodeStats>> | null = null;
  try {
    statsForSignature = (await fetchWatchedEpisodeStats(user.id)).filter((stat) => seriesIdSet.has(stat.series_id));
  } catch (error) {
    console.warn("[recalculateUpToDateSeriesCategories] Sem estatísticas pra assinatura — segue com o recálculo completo.", error);
  }
  if (statsForSignature) {
    const signatureNow = buildRecalcSignature(
      statusRows.map((row) => ({ series_id: row.series_id as number, status: String(row.status) })),
      statsForSignature
    );
    let storedMemo: ReturnType<typeof parseRecalcMemo> = null;
    try {
      storedMemo = parseRecalcMemo(await AsyncStorage.getItem(RECALC_MEMO_KEY));
    } catch {
      storedMemo = null;
    }
    if (isMemoValid(storedMemo, user.id, signatureNow, Date.now())) return "unchanged";
  }

  let watchedEpisodeKeysBySeriesId: Map<number, Set<string>>;
  let watchedEpisodeIdsBySeriesId: Map<number, Set<number>>;
  let episodesBySeriesId: Map<number, { seasonNumber: number; episodeNumber: number; airDate: string | null; episodeId: number }[]>;
  let endedBySeriesId: Map<number, boolean>;
  let specialKeysBySeriesId: Map<number, Set<string>>;
  /*
   * CAUSA RAIZ (2026-09-10 — "Tomb Raider King fantasma em Continue
   * assistindo", ver migration `20260910000000_series_status_recalc_
   * race_guard.sql`) — marcar vários episódios em sequência rápida
   * disparava um recálculo POR TOQUE, cada um concorrente; sem
   * nenhuma trava, um recálculo mais ANTIGO (que demorou mais pra
   * responder) podia terminar DEPOIS de um mais NOVO e sobrescrever o
   * resultado certo com um cálculo já desatualizado. `recalcSnapshotAt`
   * marca o instante em que a leitura fresca abaixo começou — o banco
   * (gatilho `trg_guard_series_status_recalc_race`) descarta sozinho
   * qualquer gravação cujo instante seja mais velho que a última
   * mudança de verdade na linha.
   */
  const recalcSnapshotAt = new Date().toISOString();
  try {
    const [watchedLookup, episodesMap, endedMap, specialKeysMap] = await Promise.all([
      fetchWatchedEpisodeKeysBySeriesId(user.id, seriesIds),
      fetchLiveEpisodesBySeriesId(seriesIds),
      fetchEndedBySeriesId(seriesIds),
      fetchSpecialEpisodeKeysBySeriesId(user.id, seriesIds),
    ]);
    watchedEpisodeKeysBySeriesId = watchedLookup.keysBySeriesId;
    watchedEpisodeIdsBySeriesId = watchedLookup.idsBySeriesId;
    episodesBySeriesId = episodesMap;
    endedBySeriesId = endedMap;
    specialKeysBySeriesId = specialKeysMap;
  } catch (error) {
    console.error("[recalculateUpToDateSeriesCategories] Falha ao buscar dados em lote — categorias não recalculadas desta vez.", error);
    return "failed";
  }

  // Execução "completa" = toda série foi avaliada e a checagem extra respondeu — só então o resultado pode virar memo (ver o fim da função).
  let runComplete = true;

  const updates: {
    user_id: string;
    series_id: number;
    status: LibraryStatus;
    updated_at: string;
    status_computed_at: string;
    last_known_aired_count: number;
    last_new_episode_at: string | null;
  }[] = [];
  const categoryBySeriesId = new Map<number, LibraryStatus>();
  /**
   * A PEDIDO (2026-09-30, ver comentário grande acima de
   * `lastKnownAiredCountBySeriesId`) — quantos episódios não-especiais
   * `resolveSeriesCategory` viu como "já saíram" NESTA passada, pra
   * comparar contra `lastKnownAiredCountBySeriesId` (o que sabíamos da
   * vez anterior) mais abaixo, na hora de gravar.
   */
  const nonSpecialEpisodeCountBySeriesId = new Map<number, number>();
  for (const seriesId of seriesIds) {
    const liveEpisodes = episodesBySeriesId.get(seriesId) ?? [];
    if (liveEpisodes.length === 0) {
      runComplete = false; // TMDB não devolveu nada pra essa série desta vez — não mexe (mais seguro do que arriscar errado), e não vira memo.
      continue;
    }

    const watchedEpisodeKeys = watchedEpisodeKeysBySeriesId.get(seriesId) ?? new Set<string>();
    const watchedEpisodeIds = watchedEpisodeIdsBySeriesId.get(seriesId) ?? new Set<number>();
    const ended = endedBySeriesId.get(seriesId) ?? false;
    const specialEpisodeKeys = specialKeysBySeriesId.get(seriesId) ?? new Set<string>();
    const { category, nonSpecialEpisodeCount } = resolveSeriesCategory({
      watchedEpisodeKeys,
      liveEpisodes,
      ended,
      specialEpisodeKeys,
      watchedEpisodeIds,
    });
    categoryBySeriesId.set(seriesId, category);
    nonSpecialEpisodeCountBySeriesId.set(seriesId, nonSpecialEpisodeCount);
  }

  /*
   * CORREÇÃO (bug real, específico — Re:Zero "em dia" segundo a lista
   * completa por temporada, mas com episódio novo de verdade
   * (S01E78) que o TMDB só expõe via `next_episode_to_air`, campo
   * separado da lista de temporadas — mesma correção aplicada no web
   * (`seriesCategoryRecalc.ts`). Catálogo desse anime específico
   * numera de forma inconsistente entre "temporada oficial" e
   * "número absoluto", confirmado numa discussão pública no próprio
   * TMDB — a lista completa ainda não tinha esse episódio; o campo
   * `next_episode_to_air` já sabia.
   *
   * Checagem extra, só pras séries que a lista completa concluiu "em
   * dia" — reaproveita `/api/tmdb/upcoming`, a MESMA rota que "Em
   * breve" já usa (`lib/upcomingEpisodes.ts`).
   *
   * CORREÇÃO DE CAUSA RAIZ (2026-09-17, bug real reportado — "Tomb
   * Raider King preso em 'Assistindo', só aparece na grade, some da
   * lista" — mesma correção aplicada no web) — esta checagem promovia
   * pra "watching" só com base em `air_date <= hoje`, SEM NUNCA
   * cruzar com o que a pessoa já assistiu (única decisão de status em
   * todo este arquivo que não fazia essa checagem). A TMDB demora pra
   * atualizar/zerar `next_episode_to_air` depois que o episódio mais
   * recente é lançado — enquanto isso, o campo continua apontando pro
   * episódio que a pessoa JÁ MARCOU como assistido, com uma data que
   * já passou, e essa checagem confundia isso com "tem pendência
   * real", forçando "watching" de novo numa série genuinamente em
   * dia. Isso também explicava o card só aparecer na grade (que só
   * olha o status) e sumir da lista (que exige um episódio pendente
   * de verdade, e a lista de temporadas não tinha mais nenhum).
   *
   * Agora só promove se o episódio específico (temporada-episódio,
   * mesma chave usada em todo o resto do arquivo) AINDA NÃO estiver
   * em `watchedEpisodeKeysBySeriesId` — reaproveita o mesmo lookup já
   * buscado em lote acima, nenhuma chamada nova.
   */
  const upToDateSeriesIds = seriesIds.filter((id) => categoryBySeriesId.get(id) === "up_to_date");
  /**
   * A PEDIDO (2026-09-30) — série promovida pra "watching" por ESTE
   * caminho ganhou episódio novo de verdade (é exatamente pra isso que
   * este bloco existe — ver comentário grande acima), mas
   * `nonSpecialEpisodeCountBySeriesId` não sabe disso: foi calculado
   * ANTES, a partir da lista de temporadas, que ainda não tinha esse
   * episódio específico (por isso a checagem extra foi precisa).
   * Marcado à parte pra contar como "episódio novo" na hora de gravar,
   * mesmo sem uma contagem atualizada pra comparar.
   */
  const forcedNewEpisodeSeriesIds = new Set<number>();
  if (upToDateSeriesIds.length > 0) {
    try {
      // MIGRAÇÃO SEM VERCEL (2026-11-19) — operação "upcoming" da Edge Function `tmdb-catalog` (antes: `/api/tmdb/upcoming`).
      const { data: invokeData, error: invokeError } = await invokeEdge<{
        episodes: { seriesId: number; seasonNumber: number; episodeNumber: number; airDate: string | null }[];
      }>("tmdb-catalog", {
        body: { operation: "upcoming", seriesIds: upToDateSeriesIds },
        lane: "bulk",
        timeoutMs: 30_000,
      });
      if (invokeError || !invokeData) runComplete = false;
      if (!invokeError && invokeData) {
        const today = todayLocalKey();
        const data = invokeData;
        for (const ep of data.episodes) {
          if (!ep.airDate || ep.airDate > today) continue;
          const watchedKeys = watchedEpisodeKeysBySeriesId.get(ep.seriesId) ?? new Set<string>();
          const alreadyWatched = watchedKeys.has(`${ep.seasonNumber}-${ep.episodeNumber}`);
          if (!alreadyWatched) {
            categoryBySeriesId.set(ep.seriesId, "watching");
            forcedNewEpisodeSeriesIds.add(ep.seriesId);
          }
        }
      }
    } catch (error) {
      // Não bloqueia a recalculação principal por causa dessa checagem extra — é um refinamento, não a base.
      runComplete = false;
      console.error("[recalculateUpToDateSeriesCategories] Falha na checagem extra via next_episode_to_air", error);
    }
  }

  for (const seriesId of seriesIds) {
    const newCategory = categoryBySeriesId.get(seriesId);
    if (!newCategory) continue;
    const currentStatus = currentStatusBySeriesId.get(seriesId);

    /*
     * UNIFICAÇÃO (ver `shouldWriteSeriesCategory` acima, mesmo padrão
     * do web em `airDateCategory.ts`) — cobre as duas regras que
     * antes viviam duplicadas aqui: nunca deixa "paused" virar
     * "watching" sozinho (não afeta esta função hoje, já que "paused"
     * nem entra na busca acima — mas protege automaticamente se isso
     * mudar), e sempre regrava "watching" mesmo sem mudança de
     * categoria (achado real — "Tanya the Evil, Tomb Raider King sem
     * aparecer em Continue assistindo": o corte de 8 em "Continue
     * assistindo" ordena por `updated_at`, que só era tocado quando a
     * categoria mudava).
     */
    // Defesa extra no limite da função (belt-and-suspenders) — mesmo
    // que a origem de `currentStatus` mude no futuro, `String(...)`
    // garante um `string` de verdade, nunca `unknown`/`any` vazando
    // pra dentro de `shouldWriteSeriesCategory`.
    if (shouldWriteSeriesCategory(String(currentStatus ?? ""), newCategory as "watching" | "up_to_date" | "completed")) {
      /**
       * A PEDIDO (2026-09-30, ver comentário grande acima de
       * `lastKnownAiredCountBySeriesId`) — compara "quantos episódios
       * existem agora" com "quantos existiam da última vez que
       * conferimos": só quando SOBE de verdade (ou quando este
       * episódio veio do caminho `next_episode_to_air`, que por
       * definição É um episódio novo — ver `forcedNewEpisodeSeriesIds`)
       * é que carimba `last_new_episode_at`. Quando não há contagem
       * anterior (série nunca conferida por esta rotina — biblioteca
       * já existente antes desta mudança, ou série recém-adicionada),
       * só INICIALIZA a contagem, sem carimbar nada — ver a migration
       * pra explicação completa de por que a primeira vez não conta
       * como "episódio novo".
       */
      const previousAiredCount = lastKnownAiredCountBySeriesId.get(seriesId) ?? null;
      const currentAiredCount = nonSpecialEpisodeCountBySeriesId.get(seriesId) ?? previousAiredCount ?? 0;
      const isGenuinelyNewEpisode =
        forcedNewEpisodeSeriesIds.has(seriesId) || (previousAiredCount !== null && currentAiredCount > previousAiredCount);

      updates.push({
        user_id: user.id,
        series_id: seriesId,
        status: newCategory,
        updated_at: new Date().toISOString(),
        status_computed_at: recalcSnapshotAt,
        last_known_aired_count: currentAiredCount,
        last_new_episode_at: isGenuinelyNewEpisode ? new Date().toISOString() : lastNewEpisodeAtBySeriesId.get(seriesId) ?? null,
      });
    }
  }

  if (updates.length > 0) {
    const { error: upsertError } = await supabase.from("series_status").upsert(updates, { onConflict: "user_id,series_id" });
    if (upsertError) {
      console.error("[recalculateUpToDateSeriesCategories] Falha ao gravar categorias recalculadas", upsertError);
      return "failed";
    }
  }

  // Guarda a assinatura do estado FINAL (com o que acabou de ser gravado) — assim a próxima execução, sem mudança nenhuma, bate com ela.
  if (runComplete && statsForSignature) {
    const writtenStatusBySeriesId = new Map<number, string>(updates.map((update): [number, string] => [update.series_id, update.status as string]));
    const finalSignature = buildRecalcSignature(
      statusRows.map((row) => ({
        series_id: row.series_id as number,
        status: writtenStatusBySeriesId.get(row.series_id as number) ?? String(row.status),
      })),
      statsForSignature
    );
    try {
      await AsyncStorage.setItem(
        RECALC_MEMO_KEY,
        JSON.stringify({ userId: user.id, signature: finalSignature, validUntil: computeMemoValidUntil(Date.now(), RECALC_UNCHANGED_MAX_AGE_MS) })
      );
    } catch (error) {
      console.warn("[recalculateUpToDateSeriesCategories] Não consegui guardar a assinatura — próxima execução roda completa.", error);
    }
  }

  return updates.length > 0 ? "wrote" : "unchanged";
}


export async function recalculateSeriesCategoryAfterEpisodeChange(seriesId: number): Promise<boolean> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return false;

  const { data: statusRow, error: statusError } = await supabase
    .from("series_status")
    .select("status")
    .eq("user_id", user.id)
    .eq("series_id", seriesId)
    .maybeSingle();
  if (statusError) return false;

  const currentStatus = statusRow?.status ?? "watching";
  /*
   * CORREÇÃO (a pedido — Re:Zero/Tanya the Evil/Tomb Raider King
   * presos em "completed" mesmo com episódio novo saindo) — mesmo
   * bug corrigido no web (`seriesCategoryRecalc.ts`) e na função em
   * lote logo acima (`recalculateUpToDateSeriesCategories`):
   * "completed" nunca era elegível pra reconsideração aqui.
   */
  const eligible =
    currentStatus === "watching" ||
    currentStatus === "up_to_date" ||
    currentStatus === "want_to_watch" ||
    currentStatus === "paused" ||
    currentStatus === "completed";

  if (!eligible) return false;

  // CORREÇÃO (Bleach, 2026-08-25) — antes, a busca de episódios
  // assistidos era só um `{ count }` (agregado) e vivia FORA do
  // try/catch das chamadas ao TMDB logo abaixo — uma falha ali
  // silenciosamente virava `watched = 0` em vez de abortar o
  // recálculo. Agora busca a IDENTIDADE de fato assistida (mesma
  // função paginada usada pelo recálculo em lote acima) e entra no
  // MESMO Promise.all + try/catch das chamadas ao TMDB: qualquer
  // falha (banco ou TMDB) aborta o recálculo inteiro, sem gravar nada
  // com dado incompleto.
  let watchedEpisodeKeys = new Set<string>();
  let watchedEpisodeIds = new Set<number>();
  let specialKeys = new Set<string>();
  let liveEpisodes: { seasonNumber: number; episodeNumber: number; airDate: string | null; episodeId: number }[] = [];
  let ended = false;
  // Ver comentário grande em `recalculateUpToDateSeriesCategories`,
  // acima — mesma trava de corrida, mesmo motivo.
  const recalcSnapshotAt = new Date().toISOString();
  try {
    const [watchedLookup, specialKeysBySeriesId, episodesBySeriesId, summaryResponse] = await Promise.all([
      fetchWatchedEpisodeKeysBySeriesId(user.id, [seriesId]),
      fetchSpecialEpisodeKeysBySeriesId(user.id, [seriesId]),
      // CORREÇÃO (2026-09-03 — "3 séries presas em Continue
      // assistindo", ver comentário grande em
      // `fetchSeriesEpisodesAtExportWithRetry` acima) — era um `fetch`
      // cru aqui, que tratava "a busca falhou" e "série sem episódio
      // nenhum" como a MESMA coisa. Agora tenta de novo sozinho quando
      // a rota sinaliza falha de verdade (`failedIds`).
      fetchSeriesEpisodesAtExportWithRetry([seriesId], "pt-BR", "interactive"),
      // MIGRAÇÃO SEM VERCEL (2026-11-19) — Edge Function `library-summaries`, mesmo contrato de saída.
      invokeEdge<{ series: { id: number; ended: boolean }[] }>("library-summaries", {
        body: { movieIds: [], seriesIds: [seriesId] },
      }),
    ]);
    watchedEpisodeKeys = watchedLookup.keysBySeriesId.get(seriesId) ?? new Set<string>();
    watchedEpisodeIds = watchedLookup.idsBySeriesId.get(seriesId) ?? new Set<number>();
    specialKeys = specialKeysBySeriesId.get(seriesId) ?? new Set<string>();
    liveEpisodes = episodesBySeriesId.get(seriesId) ?? [];
    if (!summaryResponse.error && summaryResponse.data) {
      ended = summaryResponse.data.series.find((s) => s.id === seriesId)?.ended ?? false;
    }
  } catch (error) {
    console.error("[series-category-recalc] Falha ao buscar dados — categoria não recalculada desta vez.", error);
    return false;
  }

  if (liveEpisodes.length === 0) {
    return false;
  }

  // UNIFICAÇÃO (ver `resolveSeriesCategory`/`shouldWriteSeriesCategory`
  // acima, mesmo padrão do web) — nenhuma regra é reimplementada
  // aqui: decisão de categoria e decisão de gravação vêm das mesmas
  // duas funções usadas por `recalculateUpToDateSeriesCategories`,
  // logo acima neste arquivo.
  const { category: newCategory } = resolveSeriesCategory({
    watchedEpisodeKeys,
    liveEpisodes,
    ended,
    specialEpisodeKeys: specialKeys,
    watchedEpisodeIds,
  });
  /**
   * BUG REAL CORRIGIDO (2026-09-03, mesmo fix do web — ver comentário
   * completo em `shouldWriteSeriesCategory`, acima) —
   * `allowWantToWatchPromotion: true` só AQUI, nunca no recálculo em
   * lote (`recalculateUpToDateSeriesCategories`): esta função só roda
   * quando o usuário marcou/desmarcou episódio NESTA série, de
   * propósito.
   */
  if (!shouldWriteSeriesCategory(currentStatus, newCategory, { allowWantToWatchPromotion: true })) return false;

  const { error: updateError } = await supabase
    .from("series_status")
    .upsert(
      {
        user_id: user.id,
        series_id: seriesId,
        status: newCategory,
        updated_at: new Date().toISOString(),
        status_computed_at: recalcSnapshotAt,
      },
      { onConflict: "user_id,series_id" }
    );
  if (updateError) {
    console.error("[series-category-recalc] Falha ao atualizar categoria depois de marcar episódio.", updateError);
  }
  return !updateError;
}

/**
 * 2026-12-08 (causa raiz medida: marcar episódio no sheet de pendentes travava 29–48 s e o card da Home só
 * atualizava ao trocar de aba) — `toggleEpisodeWatched`/`markEpisodesWatched` AGUARDAVAM o recálculo de categoria
 * antes de devolver, e quem chama (o sheet) só atualizava lista/card depois disso. Esse recálculo busca o
 * catálogo pela rede; enquanto o recálculo em lote de fundo saturava a faixa `bulk`, ele esperava na fila.
 *
 * Sem `onRecalcSettled` (todos os outros chamadores): comportamento de sempre — aguarda o recálculo.
 * Com `onRecalcSettled`: devolve assim que a GRAVAÇÃO termina e o recálculo segue por trás, em ordem por série
 * (um por vez — cada um lê o estado já atualizado pelo anterior). Ao terminar chama `onRecalcSettled(mudou)` —
 * `mudou` = a categoria da série foi regravada (aí quem chama pode rebuscar a biblioteca). Falha do recálculo só
 * é logada (já era assim: o recálculo nunca derrubava a marcação).
 */
const deferredRecalcChain = new Map<number, Promise<unknown>>();

async function recalcAfterEpisodeChange(seriesId: number, onRecalcSettled?: (categoryChanged: boolean) => void): Promise<void> {
  if (!onRecalcSettled) {
    await recalculateSeriesCategoryAfterEpisodeChange(seriesId);
    return;
  }
  const previous = deferredRecalcChain.get(seriesId) ?? Promise.resolve();
  const run = previous.then(() => recalculateSeriesCategoryAfterEpisodeChange(seriesId));
  const tail = run.then(
    (categoryChanged) => {
      try {
        onRecalcSettled(categoryChanged);
      } catch (error) {
        console.error("[series-category-recalc] Falha ao avisar o fim do recálculo adiado.", error);
      }
    },
    (error) => {
      console.error("[series-category-recalc] Falha no recálculo adiado depois de marcar episódio.", error);
    }
  );
  deferredRecalcChain.set(seriesId, tail);
  void tail.then(() => {
    if (deferredRecalcChain.get(seriesId) === tail) deferredRecalcChain.delete(seriesId);
  });
}

/**
 * Idêntico a useToggleEpisodeWatched do web, sem otimismo de cache
 * (o hook em useWatchedEpisodes.ts cuida disso).
 *
 * CORREÇÃO (2026-08-26 — "motor resistente a fusão de temporadas
 * pela TMDB", ver migração 20260907000000_watched_episodes_tmdb_episode_id.sql
 * e o comentário idêntico em watched-episodes-mutations.ts do web)
 * — `episodeId` (opcional) é o ID PERMANENTE do episódio na TMDB.
 * Quando quem chama já tem esse valor à mão, ele é gravado junto —
 * usado depois pra bater "assistido?" por identidade estável, não só
 * por (season_number, episode_number), que pode mudar se a TMDB
 * reestruturar temporadas de novo no futuro.
 */
export async function toggleEpisodeWatched(
  seriesId: number,
  seasonNumber: number,
  episodeNumber: number,
  currentlyWatched: boolean,
  episodeId?: number,
  /** Ver `recalcAfterEpisodeChange`: com `onRecalcSettled`, não espera o recálculo de categoria terminar. */
  options?: { onRecalcSettled?: (categoryChanged: boolean) => void }
): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  if (currentlyWatched) {
    const { error } = await supabase
      .from("watched_episodes")
      .delete()
      .match({ series_id: seriesId, season_number: seasonNumber, episode_number: episodeNumber, user_id: user.id });
    if (error) throw error;
  } else {
    const { error } = await supabase.from("watched_episodes").insert({
      user_id: user.id,
      series_id: seriesId,
      season_number: seasonNumber,
      episode_number: episodeNumber,
      tmdb_episode_id: episodeId ?? null,
    });
    if (error) throw error;
    // Gatilho do prompt de avaliação (rodada 2026-09-24) — só na
    // marcação de verdade (branch do insert), nunca ao desmarcar.
    void notifyWatchedAction();
  }

  await recalcAfterEpisodeChange(seriesId, options?.onRecalcSettled);
}

/**
 * TASK-113 (retoques de Séries) — porta de useMarkEpisodesWatched:
 * marca vários episódios de uma vez (um UPSERT só, não um insert por
 * episódio) — usado tanto por "marcar episódios anteriores?" quanto
 * por "marcar temporada inteira".
 *
 * `episodeId` por item — ver comentário em `toggleEpisodeWatched` acima.
 */
export async function markEpisodesWatched(
  seriesId: number,
  episodes: { seasonNumber: number; episodeNumber: number; episodeId?: number }[],
  /** Ver `recalcAfterEpisodeChange`: com `onRecalcSettled`, não espera o recálculo de categoria terminar. */
  options?: { onRecalcSettled?: (categoryChanged: boolean) => void }
): Promise<void> {
  if (episodes.length === 0) return;
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const rows = episodes.map((e) => ({
    user_id: user.id,
    series_id: seriesId,
    season_number: e.seasonNumber,
    episode_number: e.episodeNumber,
    tmdb_episode_id: e.episodeId ?? null,
  }));

  const { error } = await supabase
    .from("watched_episodes")
    .upsert(rows, { onConflict: "user_id,series_id,season_number,episode_number", ignoreDuplicates: true });
  if (error) throw error;
  // Gatilho do prompt de avaliação (rodada 2026-09-24) — conta todos
  // os itens do lote como "marcados"; `ignoreDuplicates` pode incluir
  // algum episódio que já estava assistido, então isso é uma
  // aproximação (soma um pouco a mais em casos raros), aceitável pra
  // um contador heurístico que só decide QUANDO pedir avaliação, não
  // uma métrica que precisa ser exata.
  void notifyWatchedAction(episodes.length);

  await recalcAfterEpisodeChange(seriesId, options?.onRecalcSettled);
}

/** Idêntico a useUnmarkSeasonWatched do web — um DELETE só (por series_id + season_number), não um por episódio. */
export async function unmarkSeasonWatched(seriesId: number, seasonNumber: number): Promise<void> {
  const { error } = await supabase.from("watched_episodes").delete().match({ series_id: seriesId, season_number: seasonNumber });
  if (error) throw error;

  await recalculateSeriesCategoryAfterEpisodeChange(seriesId);
}

/**
 * Idêntico a useIncrementEpisodeRewatch do web — incrementa
 * `rewatch_count` na MESMA linha (nunca cria outra) e
 * `total_watch_events` em `series_status`. Não mexe no conjunto de
 * episódios assistidos nem recalcula categoria — reassistir não muda
 * progresso nem status, só estatística de consumo.
 */
export async function incrementEpisodeRewatch(seriesId: number, seasonNumber: number, episodeNumber: number): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const { data: episodeRow, error: readError } = await supabase
    .from("watched_episodes")
    .select("rewatch_count")
    .eq("user_id", user.id)
    .eq("series_id", seriesId)
    .eq("season_number", seasonNumber)
    .eq("episode_number", episodeNumber)
    .maybeSingle();
  if (readError) throw readError;
  if (!episodeRow) throw new Error("Episódio não está marcado como assistido — não dá pra reassistir.");

  const { error: updateError } = await supabase
    .from("watched_episodes")
    .update({ rewatch_count: (episodeRow.rewatch_count ?? 0) + 1 })
    .eq("user_id", user.id)
    .eq("series_id", seriesId)
    .eq("season_number", seasonNumber)
    .eq("episode_number", episodeNumber);
  if (updateError) throw updateError;

  const { data: statusRow, error: statusReadError } = await supabase
    .from("series_status")
    .select("total_watch_events")
    .eq("user_id", user.id)
    .eq("series_id", seriesId)
    .maybeSingle();
  if (statusReadError) throw statusReadError;
  if (statusRow) {
    const { error: statusUpdateError } = await supabase
      .from("series_status")
      .update({ total_watch_events: (statusRow.total_watch_events ?? 0) + 1 })
      .eq("user_id", user.id)
      .eq("series_id", seriesId);
    if (statusUpdateError) throw statusUpdateError;
  }
}

/**
 * NOVO (2026-09-24, a pedido — sheet de temporada com "Desmarcar" e
 * "Reassistir" em vez de só "Confirmar") — versão em lote de
 * `incrementEpisodeRewatch`, acima: incrementa `rewatch_count` de
 * TODOS os episódios já assistidos desta temporada (nunca desmarca
 * nenhum — só faz sentido reassistir o que já foi visto) e soma o
 * total de episódios afetados em `total_watch_events`, de uma vez só,
 * em vez de um `total_watch_events + 1` por episódio (evitaria N
 * idas ao banco só pra essa métrica).
 */
export async function rewatchSeason(seriesId: number, seasonNumber: number): Promise<number> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const { data: episodeRows, error: readError } = await supabase
    .from("watched_episodes")
    .select("episode_number, rewatch_count")
    .eq("user_id", user.id)
    .eq("series_id", seriesId)
    .eq("season_number", seasonNumber);
  if (readError) throw readError;
  if (!episodeRows || episodeRows.length === 0) return 0;

  await Promise.all(
    episodeRows.map((row) =>
      supabase
        .from("watched_episodes")
        .update({ rewatch_count: (row.rewatch_count ?? 0) + 1 })
        .eq("user_id", user.id)
        .eq("series_id", seriesId)
        .eq("season_number", seasonNumber)
        .eq("episode_number", row.episode_number)
        .then(({ error }) => {
          if (error) throw error;
        })
    )
  );

  const { data: statusRow, error: statusReadError } = await supabase
    .from("series_status")
    .select("total_watch_events")
    .eq("user_id", user.id)
    .eq("series_id", seriesId)
    .maybeSingle();
  if (statusReadError) throw statusReadError;
  if (statusRow) {
    const { error: statusUpdateError } = await supabase
      .from("series_status")
      .update({ total_watch_events: (statusRow.total_watch_events ?? 0) + episodeRows.length })
      .eq("user_id", user.id)
      .eq("series_id", seriesId);
    if (statusUpdateError) throw statusUpdateError;
  }

  return episodeRows.length;
}

/** TASK-115 (episódio) — checagem leve, um episódio só (a tela de detalhes do episódio não precisa da lista inteira de watched_episodes da série). */
/**
 * CORREÇÃO (2026-08-26 — "motor resistente") — `episodeId` (opcional)
 * é o ID FIXO da TMDB deste episódio, quando quem chama já tem esse
 * valor à mão (a tela de Detalhe do Episódio busca antes via
 * `fetchEpisodePage`). Checado PRIMEIRO — sobrevive a uma futura
 * reestruturação de temporadas pela TMDB, diferente de
 * (season_number, episode_number), que ela pode mudar sem aviso.
 * Sem esse argumento (chamador antigo), cai pro comportamento de
 * sempre.
 */
export interface EpisodeWatchedState {
  watched: boolean;
  /** `watched_episodes.watched_at` (coluna já existia desde a migração original, `not null default now()`) — null só quando `watched` é false. */
  watchedAt: string | null;
}

/**
 * CORREÇÃO (2026-09-25 — "tira o 'assistido', mostra a data real que
 * foi assistido", tela de detalhe do episódio) — antes retornava só
 * `boolean`; único chamador é `EpisodeDetailScreen`, então trocar o
 * retorno pra trazer também `watched_at` (coluna que já existia, ver
 * `20260705000000_watched_episodes.sql`) não quebra mais ninguém.
 * Mesmo padrão de `watchedDateLabel` já usado em `MovieHeader.tsx`.
 */
export async function isEpisodeWatched(
  seriesId: number,
  seasonNumber: number,
  episodeNumber: number,
  episodeId?: number
): Promise<EpisodeWatchedState> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return { watched: false, watchedAt: null };

  if (episodeId !== undefined) {
    const { data: byId, error: byIdError } = await supabase
      .from("watched_episodes")
      .select("series_id, watched_at")
      .eq("series_id", seriesId)
      .eq("user_id", user.id)
      .eq("tmdb_episode_id", episodeId)
      .maybeSingle();
    if (byIdError) throw byIdError;
    if (byId) return { watched: true, watchedAt: byId.watched_at };
  }

  const { data, error } = await supabase
    .from("watched_episodes")
    .select("series_id, watched_at")
    .eq("series_id", seriesId)
    .eq("season_number", seasonNumber)
    .eq("episode_number", episodeNumber)
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throw error;
  return { watched: Boolean(data), watchedAt: data?.watched_at ?? null };
}

export async function fetchIsFavorite(seriesId: number): Promise<boolean> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return false;

  const { data, error } = await supabase
    .from("favorites")
    .select("user_id")
    .eq("user_id", user.id)
    .eq("media_type", "series")
    .eq("media_id", seriesId)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/** Idêntico a useToggleFavorite do web. */
export async function toggleFavorite(seriesId: number, currentlyFavorite: boolean): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  if (currentlyFavorite) {
    const { error } = await supabase.from("favorites").delete().match({ user_id: user.id, media_type: "series", media_id: seriesId });
    if (error) throw error;
  } else {
    const { error } = await supabase.from("favorites").insert({ user_id: user.id, media_type: "series", media_id: seriesId });
    if (error) throw error;
  }
}

/** Idêntico a useRemoveLibraryItem do web (ramo série): apaga episódios assistidos E o status — reset completo, não soft-delete. */
export async function removeSeriesFromLibrary(seriesId: number): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const { error: episodesError } = await supabase.from("watched_episodes").delete().match({ series_id: seriesId, user_id: user.id });
  if (episodesError) throw episodesError;

  const { error: statusError } = await supabase.from("series_status").delete().match({ series_id: seriesId, user_id: user.id });
  if (statusError) throw statusError;
}

// ---------------------------------------------------------------
// Carrossel de "próximos episódios" (topo da aba Episódios)
// ---------------------------------------------------------------

export interface EpisodeRef {
  seasonNumber: number;
  episode: SeriesDetails["seasons"][number]["episodes"][number];
}

function isAired(episode: EpisodeRef["episode"], today: Date): boolean {
  if (!episode.airDate) return false;
  return new Date(`${episode.airDate}T00:00:00`) <= today;
}

/**
 * Pedido explícito do usuário (diferente do web neste ponto
 * específico): o carrossel deve mostrar episódios já lançados EM
 * ORDEM, estejam assistidos ou não — não só os pendentes. O web
 * escondia os já assistidos (`getPendingEpisodes`); aqui não.
 */
function getPendingEpisodes(seasons: SeriesDetails["seasons"], _watched: Set<WatchedEpisodeKey>): EpisodeRef[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const result: EpisodeRef[] = [];

  for (const season of [...seasons].sort((a, b) => a.seasonNumber - b.seasonNumber)) {
    for (const episode of [...season.episodes].sort((a, b) => a.episodeNumber - b.episodeNumber)) {
      if (!isAired(episode, today)) continue;
      result.push({ seasonNumber: season.seasonNumber, episode });
    }
  }
  return result;
}

/**
 * Idêntico a resolveCarouselEpisodes do web, com divergência
 * proposital (achado real, TASK-170, ajustado duas vezes a pedido)
 * — não depende mais da categoria pra decidir o que mostrar. Sempre
 * mostra todos os episódios já lançados em ordem (assistidos ou
 * não), pra qualquer status de biblioteca, inclusive "Concluída"/
 * "Assistir depois"/sem status nenhum — antes disso ficava vazio
 * bem na hora que a série virava "Em dia" ou "Concluída", que era
 * exatamente quando um histórico completo fazia mais sentido de
 * ver. `category` continua no parâmetro só pra não quebrar quem já
 * chama esta função — não é mais usado no corpo.
 */
export function resolveCarouselEpisodes(
  _category: LibraryStatus | null | undefined,
  seasons: SeriesDetails["seasons"],
  watched: Set<WatchedEpisodeKey>
): EpisodeRef[] {
  return getPendingEpisodes(seasons, watched);
}
export async function fetchSeriesStatus(seriesId: number): Promise<LibraryStatus | null> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) return null;

  const { data, error } = await supabase
    .from("series_status")
    .select("status")
    .eq("series_id", seriesId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throw error;

  const status = data?.status as LibraryStatus | "removed" | undefined;
  return status && status !== "removed" ? status : null;
}

/** Idêntico a useSetSeriesStatus do web: tocar no status já ativo remove (volta pro derivado); tocar em outro substitui. */
export async function setSeriesStatus(seriesId: number, status: LibraryStatus, currentStatus: LibraryStatus | null): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  if (currentStatus === status) {
    const { error } = await supabase.from("series_status").delete().match({ series_id: seriesId, user_id: user.id });
    if (error) throw error;
  } else {
    const { error } = await supabase.from("series_status").upsert({
      user_id: user.id,
      series_id: seriesId,
      status,
      updated_at: new Date().toISOString(),
      /*
       * CORREÇÃO (2026-09-10, ver migration `20260910000000_series_
       * status_recalc_race_guard.sql`) — precisa gravar `null`
       * EXPLICITAMENTE, não só deixar de citar a coluna: como o
       * `upsert` do Supabase só toca as colunas presentes no payload,
       * OMITIR `status_computed_at` faria o gatilho novo do banco
       * herdar o valor antigo (de um recálculo automático anterior) e
       * arriscar rejeitar esta troca manual por engano, achando que
       * ela também era "uma decisão calculada desatualizada". `null`
       * aqui sinaliza "isso é uma escolha explícita da pessoa, sempre
       * vale" — nunca é bloqueada pela trava.
       */
      status_computed_at: null,
    });
    if (error) throw error;
  }
}
