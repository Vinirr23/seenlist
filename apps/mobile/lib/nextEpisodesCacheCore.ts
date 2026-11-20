/**
 * 2026-11-20 (a pedido — "informações quase instantâneas" na Home de
 * Séries) — lógica PURA (sem React Native, sem rede, sem
 * AsyncStorage) do cache local do "próximo episódio pra assistir".
 * Fica separada de `nextEpisodesCache.ts` (que fala com o
 * AsyncStorage) pra poder ser testada isolada.
 *
 * O QUE O CACHE GUARDA — por série, o RESULTADO já calculado de
 * `fetchNextEpisodesToWatch`: ou o próximo episódio pendente
 * (`entry`), ou `null` = "a busca funcionou e essa série não tem
 * nada pendente". Guardar o `null` é obrigatório: sem ele não dá pra
 * distinguir "ainda não sei" de "não tem nada", e a lista voltaria a
 * mostrar o cartão simples por engano até a busca terminar (o mesmo
 * defeito já corrigido no TASK-176 da Home).
 *
 * O QUE O CACHE NÃO É — não é o catálogo de episódios. O catálogo
 * (`fetchLiveEpisodesBySeriesId`) também alimenta o recálculo de
 * categorias; um catálogo velho ali gravaria categoria errada. Este
 * cache só serve pra DESENHAR a tela mais rápido; a busca real
 * continua rodando por trás e substitui tudo.
 */
export const NEXT_EPISODES_CACHE_VERSION = 1;
export const NEXT_EPISODES_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const NEXT_EPISODES_CACHE_MAX_RECORDS = 300;

export interface NextEpisodeRecord<T> {
  /** Próximo episódio pendente, ou `null` = buscou e não há pendência. */
  entry: T | null;
  /** Quando esta informação foi confirmada pela busca real (ms desde 1970). */
  savedAt: number;
}

export type NextEpisodesCache<T> = Map<number, NextEpisodeRecord<T>>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lê o texto guardado. Qualquer defeito (nulo, JSON ruim, versão antiga, registro estranho, velho demais) vira "sem cache" daquele pedaço — nunca lança. */
export function parseNextEpisodesCache<T>(raw: string | null | undefined, now: number): NextEpisodesCache<T> {
  const result: NextEpisodesCache<T> = new Map();
  if (!raw) return result;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  if (!isPlainObject(parsed) || parsed.v !== NEXT_EPISODES_CACHE_VERSION || !Array.isArray(parsed.records)) return result;
  for (const item of parsed.records) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [id, record] = item as [unknown, unknown];
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) continue;
    if (!isPlainObject(record)) continue;
    const savedAt = record.savedAt;
    if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) continue;
    if (now - savedAt > NEXT_EPISODES_CACHE_MAX_AGE_MS) continue;
    const entry = record.entry;
    if (entry !== null && !isPlainObject(entry)) continue;
    result.set(id, { entry: entry as T | null, savedAt });
  }
  return result;
}

/** Texto pra gravar. Descarta registros velhos e, se passar do limite, mantém os mais recentes. */
export function serializeNextEpisodesCache<T>(cache: NextEpisodesCache<T>, now: number): string {
  const fresh = [...cache.entries()].filter(([, record]) => now - record.savedAt <= NEXT_EPISODES_CACHE_MAX_AGE_MS);
  fresh.sort((a, b) => b[1].savedAt - a[1].savedAt);
  const kept = fresh.slice(0, NEXT_EPISODES_CACHE_MAX_RECORDS);
  return JSON.stringify({ v: NEXT_EPISODES_CACHE_VERSION, records: kept });
}

/**
 * Cache novo depois de uma busca real. Série que FALHOU (`failedIds`)
 * NÃO é sobrescrita: continua com o último registro conhecido — falha
 * de rede não pode apagar o que se sabia (era o que fazia a série
 * "sumir" da Home).
 */
export function applyFetchResult<T>(
  existing: NextEpisodesCache<T>,
  requestedIds: number[],
  result: Map<number, T>,
  failedIds: number[],
  now: number
): NextEpisodesCache<T> {
  const next: NextEpisodesCache<T> = new Map(existing);
  const failed = new Set(failedIds);
  for (const id of requestedIds) {
    if (failed.has(id)) continue;
    next.set(id, { entry: result.get(id) ?? null, savedAt: now });
  }
  return next;
}

/** `true` só se a lista NÃO é vazia e todas as séries têm registro. Lista vazia nunca conta como "coberta" (apareceria o estado vazio da tela por um instante). */
export function coversAllIds<T>(cache: NextEpisodesCache<T> | null, ids: number[]): boolean {
  if (!cache || ids.length === 0) return false;
  return ids.every((id) => cache.has(id));
}

/** Só as séries com pendência, no formato que a tela já usa (`Map<id, próximo episódio>`). */
export function pendingMapFromCache<T>(cache: NextEpisodesCache<T>, ids: number[]): Map<number, T> {
  const map = new Map<number, T>();
  for (const id of ids) {
    const record = cache.get(id);
    if (record && record.entry !== null) map.set(id, record.entry);
  }
  return map;
}

/** Resultado da busca real + o último registro conhecido das séries que FALHARAM (só as que tinham pendência). */
export function mergeFailedFromCache<T>(result: Map<number, T>, failedIds: number[], cache: NextEpisodesCache<T> | null): Map<number, T> {
  if (!cache || failedIds.length === 0) return result;
  const merged = new Map(result);
  for (const id of failedIds) {
    const record = cache.get(id);
    if (record && record.entry !== null && !merged.has(id)) merged.set(id, record.entry);
  }
  return merged;
}
