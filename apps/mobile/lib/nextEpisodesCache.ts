import AsyncStorage from "@react-native-async-storage/async-storage";
import type { NextEpisodeToWatch } from "@/lib/nextEpisodeToWatch";
import {
  applyFetchResult,
  parseNextEpisodesCache,
  serializeNextEpisodesCache,
  NEXT_EPISODES_CACHE_VERSION,
  type NextEpisodesCache,
} from "@/lib/nextEpisodesCacheCore";

/**
 * 2026-11-20 (a pedido — "informações quase instantâneas") — cache
 * local (AsyncStorage) do "próximo episódio pra assistir" por série.
 * Só serve pra DESENHAR a tela na hora; a busca real roda por trás e
 * substitui tudo. Chave por usuário + idioma (cada conta só enxerga o
 * próprio cache). Toda falha de leitura/gravação é silenciosa: sem
 * cache, o app se comporta exatamente como antes.
 */
function keyFor(userId: string, locale: string): string {
  return `seenlist:next-episodes:v${NEXT_EPISODES_CACHE_VERSION}:${userId}:${locale}`;
}

export async function readNextEpisodesCache(userId: string | undefined, locale: string): Promise<NextEpisodesCache<NextEpisodeToWatch>> {
  if (!userId) return new Map();
  try {
    return parseNextEpisodesCache<NextEpisodeToWatch>(await AsyncStorage.getItem(keyFor(userId, locale)), Date.now());
  } catch (error) {
    console.error("[nextEpisodesCache] Falha ao ler o cache local — segue sem cache.", error);
    return new Map();
  }
}

// Fila de gravações: duas buscas terminando juntas (Home + Ver tudo) não se atropelam (ler → mesclar → gravar em sequência).
let writeQueue: Promise<unknown> = Promise.resolve();

/** Mescla o resultado de uma busca real no cache gravado e devolve o cache novo. Séries que falharam (`failedIds`) mantêm o registro anterior. */
export function saveNextEpisodesResult(
  userId: string | undefined,
  locale: string,
  requestedIds: number[],
  result: Map<number, NextEpisodeToWatch>,
  failedIds: number[]
): Promise<NextEpisodesCache<NextEpisodeToWatch>> {
  const task = writeQueue.then(async () => {
    const existing = await readNextEpisodesCache(userId, locale);
    const next = applyFetchResult(existing, requestedIds, result, failedIds, Date.now());
    if (!userId) return next;
    try {
      await AsyncStorage.setItem(keyFor(userId, locale), serializeNextEpisodesCache(next, Date.now()));
    } catch (error) {
      console.error("[nextEpisodesCache] Falha ao gravar o cache local — a tela continua normal.", error);
    }
    return next;
  });
  writeQueue = task.catch(() => undefined);
  return task;
}
