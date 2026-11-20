/**
 * 2026-11-20 (a pedido — "informações quase instantâneas") — lógica
 * PURA do cache local da seção "Em breve". Guarda os DADOS BRUTOS
 * (episódios anunciados + chaves já assistidas), NÃO os grupos
 * prontos: rótulos como "HOJE"/"AMANHÃ"/"QUINTA" dependem do dia em
 * que a tela é desenhada — um grupo pronto guardado ontem mostraria
 * "AMANHÃ" no dia errado. Os grupos são remontados na leitura.
 */
export const UPCOMING_CACHE_VERSION = 1;
export const UPCOMING_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface UpcomingCacheData<E> {
  episodes: E[];
  watchedKeys: string[];
  savedAt: number;
}

export function serializeUpcomingCache<E>(episodes: E[], watchedKeys: string[], now: number): string {
  return JSON.stringify({ v: UPCOMING_CACHE_VERSION, savedAt: now, episodes, watchedKeys });
}

/** Nunca lança: qualquer defeito (nulo, JSON ruim, versão antiga, velho demais, formato estranho) vira `null` = sem cache. */
export function parseUpcomingCache<E>(raw: string | null | undefined, now: number): UpcomingCacheData<E> | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== UPCOMING_CACHE_VERSION) return null;
  const savedAt = obj.savedAt;
  if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return null;
  if (now - savedAt > UPCOMING_CACHE_MAX_AGE_MS) return null;
  if (!Array.isArray(obj.episodes) || !Array.isArray(obj.watchedKeys)) return null;
  if (!obj.watchedKeys.every((key) => typeof key === "string")) return null;
  if (!obj.episodes.every((e) => typeof e === "object" && e !== null && typeof (e as { airDate?: unknown }).airDate === "string")) return null;
  return { episodes: obj.episodes as E[], watchedKeys: obj.watchedKeys as string[], savedAt };
}

/** Na leitura do cache, descarta episódio cuja data já passou (`airDate` < hoje) — a busca real traz o próximo de cada série. `todayKey` = "AAAA-MM-DD" local. */
export function dropAlreadyAired<E extends { airDate: string }>(episodes: E[], todayKey: string): E[] {
  return episodes.filter((episode) => episode.airDate >= todayKey);
}
