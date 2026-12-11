import { useCallback, useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Image } from "expo-image";
import { supabase } from "@/lib/supabase";
import { tmdbImageUrl } from "@/lib/library";
import { fetchDiscoverList, type DiscoverItem } from "@/lib/discover";

/**
 * NOVO (a pedido, 2026-12-10 — "tem como adicionar algum tipo de mini game
 * besta?" → "gostei do jogo da memória", ranking global Top 10 por menos
 * jogadas) — lógica sem tela do jogo da memória: pool de pôsteres, recorde
 * local e chamadas ao ranking (migration `20261210000000_memory_game_ranking.sql`).
 *
 * O ranking é validado no SERVIDOR: `start_memory_game()` anota a hora de
 * início e `submit_memory_game(jogadas)` recusa jogada impossível (< 6) e
 * partida rápida demais. O cliente nunca lê nem grava as tabelas direto.
 */

export const PAIRS = 6;
export const DECK_SIZE = PAIRS * 2;

/* ---------------------------------------------------------------- pôsteres */

export interface MemoryPoster {
  key: string;
  posterPath: string;
}

const POOL_TTL_MS = 10 * 60 * 1000;
let poolCache: { locale: string; at: number; items: MemoryPoster[] } | null = null;

function toPosters(items: DiscoverItem[]): MemoryPoster[] {
  const out: MemoryPoster[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item.posterPath) continue;
    const key = `${item.mediaType}-${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, posterPath: item.posterPath });
  }
  return out;
}

/** Fisher-Yates — não altera o array recebido. */
export function shuffled<T>(list: readonly T[]): T[] {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const a = copy[i] as T;
    copy[i] = copy[j] as T;
    copy[j] = a;
  }
  return copy;
}

/* ----------------------------------------------- pôsteres guardados (offline) */

const POOL_STORE_PREFIX = "seenlist:memory-game:pool:v1:";
const POOL_STORE_MAX = 40;
/** Espera máxima pela rede antes de cair nos pôsteres guardados (rede ruim não pode travar o jogo). */
const POOL_NETWORK_TIMEOUT_MS = 6000;
const NO_POSTERS_ERROR = "MemoryGameNoPostersError";

/** `true` = não há pôsteres nem na rede nem guardados no aparelho (a tela pede "conecte-se uma vez"). */
export function isNoPostersError(error: unknown): boolean {
  return error instanceof Error && error.name === NO_POSTERS_ERROR;
}

async function readStoredPool(locale: string): Promise<MemoryPoster[]> {
  try {
    const raw = await AsyncStorage.getItem(`${POOL_STORE_PREFIX}${locale}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is MemoryPoster =>
        !!item && typeof item === "object" && typeof (item as MemoryPoster).key === "string" && typeof (item as MemoryPoster).posterPath === "string"
    );
  } catch (error) {
    console.warn("[memoryGame] Falha ao ler os pôsteres guardados", error);
    return [];
  }
}

/** Guarda a lista no aparelho (completando com a anterior, até 40) e baixa as imagens pro cache em disco. */
async function storePool(locale: string, fresh: MemoryPoster[]): Promise<void> {
  try {
    const old = await readStoredPool(locale);
    const seen = new Set(fresh.map((poster) => poster.key));
    const merged = [...fresh, ...old.filter((poster) => !seen.has(poster.key))].slice(0, POOL_STORE_MAX);
    await AsyncStorage.setItem(`${POOL_STORE_PREFIX}${locale}`, JSON.stringify(merged));
    merged.forEach((poster) => {
      const url = tmdbImageUrl(poster.posterPath, "w342");
      if (url) Image.prefetch(url).catch(() => {});
    });
  } catch (error) {
    console.warn("[memoryGame] Falha ao guardar os pôsteres", error);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/**
 * Pôsteres de filmes e séries em alta (mesmas listas do Explorar, no idioma do
 * app). Guarda 10 min em memória pra "Jogar de novo" não rebuscar.
 *
 * OFFLINE (a pedido, 2026-12-10 — "quero que o jogo seja possível jogar mesmo
 * sem internet"): toda busca bem-sucedida guarda a lista no aparelho (até 40
 * pôsteres) e baixa as imagens pro cache em disco; sem rede (ou rede lenta
 * demais), o jogo usa a lista guardada. Só lança erro (`isNoPostersError`) se
 * o aparelho nunca baixou as cartas — a tela pede "conecte-se uma vez".
 */
export async function loadMemoryPosters(locale: string): Promise<MemoryPoster[]> {
  if (poolCache && poolCache.locale === locale && Date.now() - poolCache.at < POOL_TTL_MS && poolCache.items.length >= PAIRS) {
    return poolCache.items;
  }
  let items: MemoryPoster[] = [];
  try {
    const [movies, series] = await withTimeout(
      Promise.allSettled([fetchDiscoverList("trending_movies", locale), fetchDiscoverList("trending_series", locale)]),
      POOL_NETWORK_TIMEOUT_MS
    );
    const all: DiscoverItem[] = [];
    if (movies.status === "fulfilled") all.push(...movies.value);
    if (series.status === "fulfilled") all.push(...series.value);
    items = toPosters(all);
  } catch {
    items = [];
  }
  if (items.length >= PAIRS) {
    poolCache = { locale, at: Date.now(), items };
    void storePool(locale, items);
    return items;
  }
  const stored = await readStoredPool(locale);
  if (stored.length >= PAIRS) return stored;
  const error = new Error("memory game: sem pôsteres (nem na rede, nem guardados)");
  error.name = NO_POSTERS_ERROR;
  throw error;
}

/** Sorteia `PAIRS` pôsteres distintos e devolve as 12 cartas já embaralhadas. */
export function buildDeck(pool: readonly MemoryPoster[]): MemoryPoster[] {
  const chosen = shuffled(pool).slice(0, PAIRS);
  return shuffled([...chosen, ...chosen]);
}

/* ---------------------------------------------------------- recorde local */

const BEST_PREFIX = "seenlist:memory-game:best:v1:";
const bestCache = new Map<string, number | null>();
const bestListeners = new Set<() => void>();

function bestKey(userId: string | null | undefined): string {
  return `${BEST_PREFIX}${userId ?? "guest"}`;
}

async function readBest(userId: string | null | undefined): Promise<number | null> {
  const key = bestKey(userId);
  if (bestCache.has(key)) return bestCache.get(key) ?? null;
  let value: number | null = null;
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed = raw == null ? NaN : Number(raw);
    value = Number.isFinite(parsed) && parsed >= PAIRS ? parsed : null;
  } catch (error) {
    console.warn("[memoryGame] Falha ao ler o recorde local", error);
  }
  bestCache.set(key, value);
  return value;
}

/** Guarda `moves` como recorde local só se for melhor (menor) que o atual. Devolve o recorde vigente. */
export async function saveBestIfBetter(userId: string | null | undefined, moves: number): Promise<number> {
  const current = await readBest(userId);
  if (current != null && current <= moves) return current;
  const key = bestKey(userId);
  bestCache.set(key, moves);
  try {
    await AsyncStorage.setItem(key, String(moves));
  } catch (error) {
    console.warn("[memoryGame] Falha ao salvar o recorde local", error);
  }
  bestListeners.forEach((listener) => listener());
  return moves;
}

/** Recorde (menos jogadas) deste aparelho/usuário; `null` se nunca terminou uma partida. */
export function useMemoryGameBest(userId: string | null | undefined): number | null {
  const [best, setBest] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      readBest(userId).then((value) => {
        if (alive) setBest(value);
      });
    };
    load();
    bestListeners.add(load);
    return () => {
      alive = false;
      bestListeners.delete(load);
    };
  }, [userId]);
  return best;
}

/* ----------------------------------------------------------------- ranking */

export interface MemoryRankRow {
  position: number;
  /** `null` = jogador com perfil não público ("Jogador anônimo"). */
  username: string | null;
  avatarUrl: string | null;
  moves: number;
  isMe: boolean;
}

export interface MemorySubmitResult {
  accepted: boolean;
  isRecord: boolean;
  bestMoves: number | null;
  position: number | null;
}

/** Avisa o servidor que uma partida começou (mede o tempo no servidor). Falha nunca trava o jogo. */
export async function startMemoryGame(): Promise<void> {
  const { error } = await supabase.rpc("start_memory_game");
  if (error) console.warn("[memoryGame] Falha ao registrar o início da partida", error);
}

/** Envia o resultado. `null` se falhou (sem rede, sem sessão…) — a partida só não entra no ranking. */
export async function submitMemoryGame(moves: number): Promise<MemorySubmitResult | null> {
  const { data, error } = await supabase.rpc("submit_memory_game", { p_moves: moves });
  if (error) {
    console.warn("[memoryGame] Falha ao enviar o resultado", error);
    return null;
  }
  const row = (Array.isArray(data) ? data[0] : data) as
    | { accepted: boolean; is_record: boolean; best_moves: number | null; rank_position: number | string | null }
    | null
    | undefined;
  if (!row) return null;
  return {
    accepted: !!row.accepted,
    isRecord: !!row.is_record,
    bestMoves: row.best_moves ?? null,
    position: row.rank_position == null ? null : Number(row.rank_position),
  };
}

/** Top 10 + a linha do próprio usuário quando está fora do Top 10. Lança erro se falhar. */
export async function fetchMemoryRanking(): Promise<MemoryRankRow[]> {
  const { data, error } = await supabase.rpc("get_memory_ranking");
  if (error) throw error;
  const rows = (data ?? []) as {
    rank_position: number | string;
    username: string | null;
    avatar_url: string | null;
    best_moves: number;
    is_me: boolean;
  }[];
  return rows.map((row) => ({
    position: Number(row.rank_position),
    username: row.username,
    avatarUrl: row.avatar_url,
    moves: row.best_moves,
    isMe: !!row.is_me,
  }));
}

/* ------------------------------------------------ minha posição (card do Explorar) */

const MY_RANK_TTL_MS = 2 * 60 * 1000;
let myRankCache: { userId: string; at: number; position: number | null } | null = null;

/**
 * Posição da pessoa no ranking global (`null` = sem pontuação, sem login ou sem
 * resposta do servidor). Guarda 2 min em memória; `refresh()` força nova busca
 * (o card chama ao fechar o jogo). Sem rede, mantém o que já tinha — o card cai
 * no recorde local.
 */
export function useMyMemoryRank(userId: string | null | undefined): { position: number | null; refresh: () => void } {
  const [position, setPosition] = useState<number | null>(() => (myRankCache && myRankCache.userId === userId ? myRankCache.position : null));
  const aliveRef = useRef(true);

  const load = useCallback(
    (force: boolean) => {
      if (!userId) {
        setPosition(null);
        return;
      }
      if (!force && myRankCache && myRankCache.userId === userId && Date.now() - myRankCache.at < MY_RANK_TTL_MS) {
        setPosition(myRankCache.position);
        return;
      }
      fetchMemoryRanking()
        .then((rows) => {
          const mine = rows.find((row) => row.isMe);
          const next = mine ? mine.position : null;
          myRankCache = { userId, at: Date.now(), position: next };
          if (aliveRef.current) setPosition(next);
        })
        .catch(() => {
          // sem rede / erro: mantém o valor atual (o card cai no recorde local)
        });
    },
    [userId]
  );

  useEffect(() => {
    aliveRef.current = true;
    load(false);
    return () => {
      aliveRef.current = false;
    };
  }, [load]);

  const refresh = useCallback(() => load(true), [load]);
  return { position, refresh };
}
