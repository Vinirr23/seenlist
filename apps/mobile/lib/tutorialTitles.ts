import { useEffect, useState } from "react";
import { fetchDiscoverList, type DiscoverItem } from "@/lib/discover";
import { tmdbImageUrl } from "@/lib/library";
import { useTranslation } from "@/lib/i18n/LocaleProvider";

/**
 * TÍTULOS E CAPAS REAIS DO TUTORIAL (2026-12-09, pedido do usuário: "ao invés de cores, capas
 * reais de títulos"). As cenas do carrossel usam os títulos em alta do TMDB — a MESMA fonte da
 * aba Explorar (`fetchDiscoverList("trending_series")`) —, com pôster e nome REAIS e consistentes
 * entre si. CORREÇÃO (mesmo dia): a 1ª versão usava `fetchTrendingMedia` (títulos em alta ENTRE
 * USUÁRIOS do app, contando linhas de `series_status` dos últimos 7 dias), que pode vir vazio/curto
 * quando a comunidade é pequena (causa provável do degradê constante; não confirmada por log). O TMDB em alta
 * nunca vem vazio. Se a busca falhar ou não houver internet, a posição cai no reserva (nome
 * fictício + degradê): o tutorial nunca fica sem cena.
 */
export interface TutorialTitle {
  title: string;
  /** URL do pôster (TMDB w342), ou null → a cena desenha o degradê de reserva. */
  posterUri: string | null;
}

const WANTED = 4;
const FALLBACK: TutorialTitle[] = [
  { title: "Severance", posterUri: null },
  { title: "Silo", posterUri: null },
  { title: "The Bear", posterUri: null },
  { title: "Dark", posterUri: null },
];

let cached: TutorialTitle[] | null = null;
let inflight: Promise<TutorialTitle[]> | null = null;

function pick(items: DiscoverItem[], limit: number, seen: Set<string>, out: TutorialTitle[]) {
  for (const item of items) {
    if (out.length >= limit) return;
    if (!item.posterPath || !item.title || seen.has(item.title)) continue;
    seen.add(item.title);
    out.push({ title: item.title, posterUri: tmdbImageUrl(item.posterPath, "w342") });
  }
}

async function load(language: string): Promise<TutorialTitle[]> {
  try {
    const [series, movies] = await Promise.all([
      fetchDiscoverList("trending_series", language),
      fetchDiscoverList("trending_movies", language).catch(() => [] as DiscoverItem[]),
    ]);
    const seen = new Set<string>();
    const result: TutorialTitle[] = [];
    pick(series, WANTED, seen, result);
    pick(movies, WANTED, seen, result); // só entra se faltar série com pôster
    if (result.length === 0) console.warn("[tutorialTitles] O TMDB não devolveu títulos com pôster; usando o reserva.");
    for (const fallback of FALLBACK) {
      if (result.length >= WANTED) break;
      if (!seen.has(fallback.title)) result.push(fallback);
    }
    return result;
  } catch (error) {
    console.warn("[tutorialTitles] Falha ao buscar títulos em alta; usando o reserva.", error);
    return FALLBACK;
  }
}

/** Sempre devolve WANTED posições (reserva até a busca terminar). Busca uma vez por abertura do app. */
export function useTutorialTitles(): TutorialTitle[] {
  const { locale } = useTranslation();
  const [titles, setTitles] = useState<TutorialTitle[]>(cached ?? FALLBACK);
  useEffect(() => {
    if (cached) return;
    let cancelled = false;
    inflight = inflight ?? load(locale);
    void inflight.then((result) => {
      // Só guarda o resultado de uma busca bem-sucedida (com algum pôster) para não "grudar" o reserva.
      if (result.some((entry) => entry.posterUri)) cached = result;
      inflight = null;
      if (!cancelled) setTitles(result);
    });
    return () => {
      cancelled = true;
    };
  }, [locale]);
  return titles;
}
