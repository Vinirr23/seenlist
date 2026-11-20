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
export async function fetchEpisodePage(seriesId: string, season: number, episode: number, language = "pt-BR"): Promise<EpisodePageData> {
  const { data, error } = await invokeEdge<EpisodePageData>("series-data", {
    body: { operation: "episode", seriesId, season, episode, language },
  });
  if (error || !data) throw new Error("episode fetch failed");
  return data;
}
