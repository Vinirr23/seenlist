import { useEffect, useState } from "react";
import { fetchNextEpisodesToWatchDetailed, type NextEpisodeToWatch } from "@/lib/nextEpisodeToWatch";
import { readNextEpisodesCache, saveNextEpisodesResult } from "@/lib/nextEpisodesCache";

/**
 * A PEDIDO (2026-12-11, "o botão 'ver tudo' só deve aparecer quando tiver mais cards do que o
 * limite", opção B) — conta QUANTAS séries da lista têm episódio pendente de verdade, não só as
 * poucas que a Home desenha.
 *
 * Por que existe: a Home só busca o "próximo episódio" das séries que mostra (o corte
 * `CONTINUE_LIMIT`), então a contagem por status ("Assistindo"/"Em dia") enganava o botão
 * "Ver tudo": 12 séries "Em dia" e 3 pendentes → botão aparecia e a tela de destino mostrava as
 * mesmas 3.
 *
 * Como conta (sem pesar a abertura da Home):
 * - séries que a Home já buscou (`shownIds`): vale o resultado vivo (`shownPending`);
 * - as demais: vale o cache local de próximos episódios (`nextEpisodesCache`), se o registro for
 *   recente (`MAX_AGE_MS`); o que faltar (ou estiver velho) é buscado UMA vez, em segundo plano, numa
 *   única chamada, e gravado no mesmo cache (a tela de "Ver tudo" e a Home reaproveitam).
 * - `null` = ainda não sabe. Enquanto houver série sem resposta, o número é um MÍNIMO (série sem
 *   resposta não conta) — então o botão nunca aparece "por engano", no máximo demora a aparecer.
 */
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

export function useTotalPendingCount({
  userId,
  locale,
  allIds,
  shownIds,
  shownPending,
  ready,
}: {
  userId: string | undefined;
  locale: string;
  /** Todas as séries da lista (antes do corte da Home). */
  allIds: number[];
  /** As que a Home já buscou ao vivo (as exibidas). */
  shownIds: number[];
  /** Resultado vivo da Home: só as séries COM pendência. */
  shownPending: Map<number, NextEpisodeToWatch>;
  /** A busca da Home terminou (`nextEpisodesLoaded`). */
  ready: boolean;
}): number | null {
  const [count, setCount] = useState<number | null>(null);
  const allKey = allIds.join(",");
  const shownKey = shownIds.join(",");
  // Só muda quando muda QUEM tem pendência entre as exibidas (não a cada novo Map).
  const pendingKey = shownIds.filter((id) => shownPending.has(id)).join(",");

  useEffect(() => {
    if (!ready || !userId) return;
    let cancelled = false;
    const shownSet = new Set(shownIds);
    const shownPendingCount = shownIds.reduce((total, id) => total + (shownPending.has(id) ? 1 : 0), 0);
    const others = allIds.filter((id) => !shownSet.has(id));

    const run = async () => {
      const cache = await readNextEpisodesCache(userId, locale);
      if (cancelled) return;
      const now = Date.now();
      const isFresh = (id: number) => {
        const record = cache.get(id);
        return !!record && now - record.savedAt <= MAX_AGE_MS;
      };
      const countFrom = (source: typeof cache) =>
        shownPendingCount + others.reduce((total, id) => total + (source.get(id)?.entry != null ? 1 : 0), 0);

      setCount(countFrom(cache));

      const missing = others.filter((id) => !isFresh(id));
      if (missing.length === 0) return;
      try {
        const { result, failedIds, ok } = await fetchNextEpisodesToWatchDetailed(missing, locale);
        if (!ok || cancelled) return;
        const merged = await saveNextEpisodesResult(userId, locale, missing, result, failedIds);
        if (!cancelled) setCount(countFrom(merged));
      } catch (error) {
        // Sem rede / falha: fica com o mínimo já calculado (o botão só deixa de aparecer, nunca aparece errado).
        console.warn("[useTotalPendingCount] Falha ao buscar pendências em segundo plano", error);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, userId, locale, allKey, shownKey, pendingKey]);

  return count;
}
