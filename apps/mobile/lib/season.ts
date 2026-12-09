/**
 * NATAL 2026 — janela da decoração natalina (neve + luzes).
 *
 * Regra decidida pelo usuário (2026-12-05, ajustada em 2026-12-08): liga
 * sozinha todo ano em 1º de dezembro e desliga depois de 28 de dezembro
 * (inclusive), pela data LOCAL do aparelho. Sem interruptor dentro do app.
 *
 * Função pura (recebe a data) pra poder ser testada sem relógio.
 * `getMonth()` é 0-based: 11 = dezembro.
 */
export function isChristmasSeason(now: Date = new Date()): boolean {
  return now.getMonth() === 11 && now.getDate() <= 28;
}
