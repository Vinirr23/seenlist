import AsyncStorage from "@react-native-async-storage/async-storage";
import type { NextEpisodeToAir } from "@/lib/upcomingEpisodes";
import { parseUpcomingCache, serializeUpcomingCache, UPCOMING_CACHE_VERSION, type UpcomingCacheData } from "@/lib/upcomingCacheCore";

/**
 * 2026-11-20 (cache local) — cache dos DADOS BRUTOS de "Em breve"
 * (ver `upcomingCacheCore.ts`). Falhas são silenciosas.
 */
function keyFor(userId: string, locale: string): string {
  return `seenlist:upcoming:v${UPCOMING_CACHE_VERSION}:${userId}:${locale}`;
}

export async function readUpcomingCache(userId: string | undefined, locale: string): Promise<UpcomingCacheData<NextEpisodeToAir> | null> {
  if (!userId) return null;
  try {
    return parseUpcomingCache<NextEpisodeToAir>(await AsyncStorage.getItem(keyFor(userId, locale)), Date.now());
  } catch (error) {
    console.error("[upcomingCache] Falha ao ler o cache local — segue sem cache.", error);
    return null;
  }
}

export async function writeUpcomingCache(userId: string | undefined, locale: string, episodes: NextEpisodeToAir[], watchedKeys: string[]): Promise<void> {
  if (!userId) return;
  try {
    await AsyncStorage.setItem(keyFor(userId, locale), serializeUpcomingCache(episodes, watchedKeys, Date.now()));
  } catch (error) {
    console.error("[upcomingCache] Falha ao gravar o cache local — a tela continua normal.", error);
  }
}
