/**
 * NATAL 2026 — janela da decoração natalina (neve + luzes).
 *
 * Regra decidida pelo usuário (2026-12-05): liga sozinha todo ano em
 * 1º de dezembro e desliga depois de 6 de janeiro (inclusive), pela
 * data LOCAL do aparelho. Sem interruptor dentro do app.
 *
 * Função pura (recebe a data) pra poder ser testada sem relógio.
 * `getMonth()` é 0-based: 11 = dezembro, 0 = janeiro.
 */
export function isChristmasSeason(now: Date = new Date()): boolean {
  const month = now.getMonth();
  const day = now.getDate();
  return month === 11 || (month === 0 && day <= 6);
}
