/**
 * 2026-11-22 (opção A — carregamento) — utilitários puros (sem React Native,
 * sem rede) pra limitar concorrência. Separados pra serem testáveis em Node/Bun.
 */

/** Quebra `items` em pedaços de no máximo `size` (size < 1 vira 1). */
export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const step = Math.max(1, Math.floor(size));
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += step) {
    chunks.push(items.slice(start, start + step));
  }
  return chunks;
}

/**
 * Roda `worker` sobre cada item com no máximo `limit` execuções ao mesmo
 * tempo. Devolve os resultados NA ORDEM dos itens. Na primeira falha, para
 * de iniciar itens novos e rejeita com o primeiro erro (itens já em andamento
 * terminam sozinhos, o resultado deles é descartado) — mesmo contrato
 * "tudo ou nada" que o `Promise.all` que isto substitui.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;

  async function lane(): Promise<void> {
    while (!failed) {
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index] as T, index);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        return;
      }
    }
  }

  const lanes = Math.max(1, Math.min(Math.floor(limit), items.length));
  await Promise.all(Array.from({ length: lanes }, () => lane()));
  if (failed) throw firstError;
  return results;
}
