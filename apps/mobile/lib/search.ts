import AsyncStorage from "@react-native-async-storage/async-storage";
import type { MediaSearchResult } from "@seenlist/types";
import { invokeEdge } from "@/lib/edgeFunctions";

const HISTORY_KEY = "seenlist:search-history";
const HISTORY_LIMIT = 8;

/**
 * MIGRAÇÃO SEM VERCEL (2026-11-19) — operação "search" da Edge Function
 * `tmdb-catalog` (antes: rota Vercel `/api/search`). MESMO contrato de
 * saída (`{ results }`).
 */
export async function fetchSearchResults(query: string, language = "pt-BR"): Promise<MediaSearchResult[]> {
  const { data, error } = await invokeEdge<{ results: MediaSearchResult[] }>("tmdb-catalog", {
    body: { operation: "search", query, language },
  });
  if (error || !data) throw new Error("search failed");
  return data.results;
}

/**
 * TASK-094 (Explorar nativa) — mesmo histórico de 8 buscas do
 * `SearchBar.tsx` do web, só trocando `localStorage` (não existe em
 * React Native) por `AsyncStorage` — daí as funções serem
 * assíncronas aqui, diferente do web.
 */
export async function readSearchHistory(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(HISTORY_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

async function writeSearchHistory(history: string[]): Promise<void> {
  await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(history));
}

/** Adiciona no topo, sem duplicar (ignora maiúscula/minúscula), no máximo 8 — mesma regra do web. */
export async function addSearchHistoryTerm(term: string): Promise<string[]> {
  const trimmed = term.trim();
  if (!trimmed) return readSearchHistory();
  const current = (await readSearchHistory()).filter((t) => t.toLowerCase() !== trimmed.toLowerCase());
  const next = [trimmed, ...current].slice(0, HISTORY_LIMIT);
  await writeSearchHistory(next);
  return next;
}

export async function removeSearchHistoryTerm(term: string): Promise<string[]> {
  const next = (await readSearchHistory()).filter((t) => t !== term);
  await writeSearchHistory(next);
  return next;
}

/**
 * NOVO (2026-12-10 — "limpar tudo", mockup aprovado) — apaga o histórico
 * inteiro de pesquisas de uma vez (substitui o (x) de cada linha).
 */
export async function clearSearchHistory(): Promise<void> {
  try {
    await AsyncStorage.removeItem(HISTORY_KEY);
  } catch (error) {
    console.warn("[search] Falha ao limpar o histórico de pesquisas", error);
  }
}
