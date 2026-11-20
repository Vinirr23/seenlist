import { invokeEdge } from "@/lib/edgeFunctions";

export interface SeasonRecapData {
  inThirtySeconds: string;
  /**
   * POLIMENTO (2026-10-07, a pedido do usuário) — deixou de ser texto
   * corrido e virou array de acontecimentos discretos, pra render como
   * lista numerada na tela cheia (`[season].tsx`) em vez de dividir
   * texto arbitrariamente no cliente.
   */
  keyEvents: string[];
  whereItEnded: string | null;
}

interface SeasonRecapResponseBody {
  available: boolean;
  inThirtySeconds?: string;
  keyEvents?: unknown;
  whereItEnded?: string | null;
}

function isValidKeyEventsArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.trim().length > 0);
}

/**
 * TASK (Resumo da Temporada) — mesmo padrão de `episodeDetails.ts`
 * (rota já liberada no middleware pro app nativo). Devolve `null`
 * tanto em "sem dados suficientes" quanto em qualquer erro de
 * rede/servidor — o card some silenciosamente nos dois casos (seção 9
 * da auditoria), sem distinguir "indisponível" de "erro" pro usuário
 * comum.
 */
export async function fetchSeasonRecap(seriesId: number, seasonNumber: number, language = "pt-BR"): Promise<SeasonRecapData | null> {
  try {
    // MIGRAÇÃO SEM VERCEL (2026-11-19) — Edge Function `season-recap` (antes: `/api/season-recap/[seriesId]/[season]`).
    // 60s: pode gerar o recap com IA (cache miss); o teto de espera da Edge Function é 150s.
    const { data: raw, error } = await invokeEdge<SeasonRecapResponseBody>("season-recap", {
      body: { seriesId, season: seasonNumber, language },
      timeoutMs: 60_000,
      requireUser: true, // a função valida a sessão (auth.getUser) — anon key daria 401
    });
    if (error || !raw) return null;
    const data = raw;
    if (!data.available || !data.inThirtySeconds || !isValidKeyEventsArray(data.keyEvents)) return null;
    return { inThirtySeconds: data.inThirtySeconds, keyEvents: data.keyEvents, whereItEnded: data.whereItEnded ?? null };
  } catch (error) {
    console.error(`[seasonRecap] Falha ao buscar recap de ${seriesId}/${seasonNumber}.`, error);
    return null;
  }
}
