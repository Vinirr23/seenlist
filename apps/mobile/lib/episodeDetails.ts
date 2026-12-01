import type { WatchProvider } from "@seenlist/types";
import { invokeEdge } from "@/lib/edgeFunctions";

export interface EpisodeDetails {
  id: number;
  seasonNumber: number;
  episodeNumber: number;
  name: string;
  overview: string;
  stillPath: string | null;
  runtimeMinutes: number | null;
  airDate: string | null;
  voteAverage: number | null;
}

export interface EpisodePageData {
  episode: EpisodeDetails;
  watchProviders: WatchProvider[];
}

/**
 * MIGRAÇÃO SEM VERCEL (2026-11-19) — operação "episode" da Edge Function
 * `series-data` (antes: `/api/tmdb/episode/[seriesId]/[season]/[episode]`).
 * MESMO contrato de saída (`{ episode, watchProviders }`).
 */
/**
 * CACHE (2026-12-01, "tudo que poderia ir pra cache") — antes, reabrir o mesmo
 * episódio refazia a chamada inteira (`series-data`/`episode`). Mesmo padrão de
 * `movieDetails.ts`/`seriesDetails.ts`: `Map` no módulo (some ao fechar o app),
 * chave `série:temporada:episódio:idioma`. 30 min — sinopse, imagem e provedores
 * quase não mudam; só respostas BEM-SUCEDIDAS entram (falha nunca é guardada).
 * O estado "assistido" NÃO vem desta chamada (`isEpisodeWatched`, sempre fresco).
 */
const EPISODE_PAGE_TTL_MS = 30 * 60 * 1000;
const episodePageCache = new Map<string, { data: EpisodePageData; expiresAt: number }>();

export async function fetchEpisodePage(seriesId: string, season: number, episode: number, language = "pt-BR"): Promise<EpisodePageData> {
  const cacheKey = `${seriesId}:${season}:${episode}:${language}`;
  const cached = episodePageCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const { data, error } = await invokeEdge<EpisodePageData>("series-data", {
    body: { operation: "episode", seriesId, season, episode, language },
  });
  if (error || !data) throw new Error("episode fetch failed");
  episodePageCache.set(cacheKey, { data, expiresAt: Date.now() + EPISODE_PAGE_TTL_MS });
  return data;
}
