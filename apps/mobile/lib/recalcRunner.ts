/**
 * 2026-11-22 (opção A — carregamento) — regras PURAS (sem React Native, sem
 * rede, sem AsyncStorage) que decidem QUANDO o recálculo de categorias de
 * séries pode rodar. Tudo que depende do ambiente entra por `deps`, então os
 * mesmos testes que rodam em Node/Bun valem pro app.
 *
 * O que isto resolve (ver investigação 2026-11-22):
 *  1. Uma execução por vez — chamadas simultâneas (foco repetido, troca de
 *     tela, duas telas) compartilham a MESMA promise em vez de disparar
 *     recálculos paralelos.
 *  2. Intervalo mínimo entre execuções (como antes: 2 h), agora também em
 *     memória (sem reler o AsyncStorage a cada foco) e POR USUÁRIO.
 *  3. Falha NÃO conta como sucesso: antes, qualquer erro engolido dentro do
 *     recálculo ainda gravava o carimbo "rodou" e a próxima tentativa só
 *     vinha 2 h depois. Agora falha libera nova tentativa depois de um
 *     intervalo curto (`failureCooldownMs`), sem martelar a rede a cada foco.
 *  4. Resultado ainda válido: se nada relevante mudou (assinatura igual) e a
 *     checagem anterior é recente, o recálculo pesado é pulado.
 */

export type RecalcOutcome = "wrote" | "unchanged" | "failed";
export type RecalcTriggerOutcome = RecalcOutcome | "skipped";

export interface RecalcRunnerDeps {
  now: () => number;
  /** Carimbo persistido da última execução bem-sucedida (ms) — ou null. */
  readLastRun: () => Promise<number | null>;
  writeLastRun: (at: number) => Promise<void>;
  /** O recálculo de verdade. Nunca deve lançar — mas se lançar, conta como "failed". */
  run: () => Promise<RecalcOutcome>;
  minIntervalMs: number;
  failureCooldownMs: number;
}

export interface RecalcRunner {
  trigger: () => Promise<RecalcTriggerOutcome>;
}

export function createRecalcRunner(deps: RecalcRunnerDeps): RecalcRunner {
  let inFlight: Promise<RecalcTriggerOutcome> | null = null;
  let lastOkAt: number | null = null;
  let lastFailAt: number | null = null;

  async function execute(): Promise<RecalcTriggerOutcome> {
    const startedAt = deps.now();

    if (lastOkAt === null) {
      try {
        lastOkAt = await deps.readLastRun();
      } catch {
        lastOkAt = null; // storage ilegível: trata como "nunca rodou"
      }
    }
    if (lastOkAt !== null && startedAt - lastOkAt < deps.minIntervalMs) return "skipped";
    if (lastFailAt !== null && startedAt - lastFailAt < deps.failureCooldownMs) return "skipped";

    let outcome: RecalcOutcome;
    try {
      outcome = await deps.run();
    } catch {
      outcome = "failed";
    }

    const finishedAt = deps.now();
    if (outcome === "failed") {
      lastFailAt = finishedAt;
      return "failed";
    }
    lastFailAt = null;
    lastOkAt = finishedAt;
    try {
      await deps.writeLastRun(finishedAt);
    } catch {
      // Sem persistir, só perde o intervalo entre reaberturas do app — o de memória continua valendo.
    }
    return outcome;
  }

  return {
    trigger() {
      if (inFlight) return inFlight;
      const promise = execute().finally(() => {
        inFlight = null;
      });
      inFlight = promise;
      return promise;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Assinatura do estado — "nada relevante mudou?"                      */
/* ------------------------------------------------------------------ */

export interface SignatureStatusRow {
  series_id: number;
  status: string;
}
export interface SignatureStatsRow {
  series_id: number;
  watched_count: number;
  last_watched_at: string | null;
}

function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Assinatura determinística (independe da ordem das linhas) de tudo que, do
 * lado do usuário, pode mudar a categoria de uma série: status atual de cada
 * série considerada + quantidade e data do último episódio assistido de cada
 * uma. Marcar, desmarcar ou trocar de episódio muda `watched_count` ou
 * `last_watched_at`; adicionar/remover/pausar série muda o conjunto/status.
 * Duas funções hash de 32 bits independentes → 64 bits (colisão desprezível).
 */
export function buildRecalcSignature(statusRows: readonly SignatureStatusRow[], statsRows: readonly SignatureStatsRow[]): string {
  const statsBySeries = new Map<number, SignatureStatsRow>();
  for (const stat of statsRows) statsBySeries.set(stat.series_id, stat);

  const lines = statusRows
    .map((row) => {
      const stat = statsBySeries.get(row.series_id);
      return `${row.series_id}:${row.status}:${stat?.watched_count ?? 0}:${stat?.last_watched_at ?? ""}`;
    })
    .sort();
  const text = lines.join("|");
  const a = fnv1a(text, 2166136261).toString(16).padStart(8, "0");
  const b = fnv1a(text, 3266489917).toString(16).padStart(8, "0");
  return `${lines.length}.${a}${b}`;
}

export interface RecalcMemo {
  userId: string;
  signature: string;
  /** Até quando o resultado anterior continua valendo (ms desde epoch). */
  validUntil: number;
}

/** Início do próximo dia LOCAL — `airDate <= hoje` muda na virada do dia. */
export function nextLocalMidnight(now: number): number {
  const date = new Date(now);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

/** Validade do resultado: no máximo `maxAgeMs`, e nunca além da virada do dia local. */
export function computeMemoValidUntil(now: number, maxAgeMs: number): number {
  return Math.min(now + maxAgeMs, nextLocalMidnight(now));
}

export function isMemoValid(memo: RecalcMemo | null, userId: string, signature: string, now: number): boolean {
  return memo !== null && memo.userId === userId && memo.signature === signature && now < memo.validUntil;
}

export function parseRecalcMemo(raw: string | null): RecalcMemo | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RecalcMemo>;
    if (typeof value.userId === "string" && typeof value.signature === "string" && typeof value.validUntil === "number") {
      return { userId: value.userId, signature: value.signature, validUntil: value.validUntil };
    }
  } catch {
    // memo corrompido = sem memo (roda o recálculo completo, que é o caminho seguro)
  }
  return null;
}
