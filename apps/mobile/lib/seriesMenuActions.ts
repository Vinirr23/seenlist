import type { LibraryStatus } from "@seenlist/types";

/**
 * 2026-11-20 (a pedido — "uma série que ainda não assisti não tem como
 * entrar em nenhuma categoria") — decide QUAIS ações de status o menu
 * "..." da série mostra, conforme a situação atual dela. Função pura
 * (sem React nem rede) pra poder ser testada isolada.
 *
 * Por que cada regra existe (confirmado no código, não suposto):
 *
 *  - Tocar no status que JÁ está ativo APAGA a linha de `series_status`
 *    (`setSeriesStatus`, "volta pro derivado"). Por isso "Começar a
 *    assistir" NUNCA aparece quando a série já está em "Assistindo"
 *    (nem na derivada, com episódios marcados e sem linha): tocar
 *    nele removeria a série da biblioteca.
 *  - O recálculo automático (`resolveSeriesCategory`) só mantém
 *    "Assistindo" se existir episódio JÁ LANÇADO pendente; sem nenhum
 *    lançado, ele rebaixa pra "Em dia" (ou "Assistidas") na próxima
 *    abertura da Home. Por isso "Começar a assistir" só aparece se
 *    `hasAiredEpisode`.
 *  - "Interrompida" nunca volta pra "Assistindo" sozinha
 *    (`shouldWriteSeriesCategory`) — antes não havia como retomar.
 *    Agora "Retomar" faz isso, de propósito, pelo menu.
 *  - "Parar de assistir" só faz sentido pra série que está sendo
 *    assistida (Assistindo/Em dia, ou derivada com episódios).
 *  - Em "Assistir depois", tocar de novo no mesmo item apaga a linha
 *    (comportamento já existente) — vira "Tirar de Assistir depois",
 *    pra o rótulo dizer o que acontece.
 */
export type SeriesMenuStatusAction = "startWatching" | "resumeWatching" | "wantToWatch" | "removeFromWatchLater" | "stopWatching";

export function getSeriesMenuStatusActions(input: {
  status: LibraryStatus | null;
  watchedCount: number;
  hasAiredEpisode: boolean;
}): SeriesMenuStatusAction[] {
  const { status, watchedCount, hasAiredEpisode } = input;
  const start: SeriesMenuStatusAction[] = hasAiredEpisode ? ["startWatching"] : [];

  switch (status) {
    case null:
      // Sem linha: ou nunca tocada (sem episódios), ou derivada "Assistindo" (com episódios marcados).
      return watchedCount > 0 ? ["wantToWatch", "stopWatching"] : [...start, "wantToWatch"];
    case "want_to_watch":
      return [...start, "removeFromWatchLater"];
    case "watching":
    case "up_to_date":
      return ["wantToWatch", "stopWatching"];
    case "completed":
      return ["wantToWatch"];
    case "paused":
      return ["resumeWatching", "wantToWatch"];
    default:
      // Status desconhecido (futuro): mantém o menu de antes, sem arriscar esconder ação.
      return ["wantToWatch", "stopWatching"];
  }
}
