// supabase/functions/_shared/movieRelease.ts
//
// ESTREIA DE FILME NO CINEMA (2026-12-01) — regras PURAS (sem rede, sem
// banco, sem `Deno.*`) da notificação "faltam 7 dias / amanhã / hoje",
// separadas da Edge Function `check-movie-releases` só pra poderem ser
// testadas sozinhas (`movieRelease.test.ts`).
//
// Decisões do usuário (2026-12-01): marcos 7 dias / 1 dia / hoje; só
// estreia AMPLA (TMDB `type = 3`, "Theatrical") no BRASIL; "hoje" é a data
// de Brasília (America/Sao_Paulo) pra todo mundo na v1.

/** Marcos de aviso, em dias até a estreia. */
export const MARKERS = [7, 1, 0] as const;
export type Marker = (typeof MARKERS)[number];

export type WatchState = "pending" | "scheduled" | "released" | "no_br_date" | "gone";

/** Tipo 3 do TMDB = "Theatrical" (estreia ampla). Tipo 2 (limitada) e 1 (festival/pré-estreia) NÃO contam — decisão do usuário. */
export const TMDB_RELEASE_TYPE_THEATRICAL = 3;

export interface TmdbReleaseDatesCountry {
  iso_3166_1: string;
  release_dates: { release_date: string; type: number }[];
}

/** Dias de antecedência a partir dos quais o filme é reconsultado TODO dia (cobre 7, 1 e 0 + qualquer mudança de data perto da estreia). */
export const DAILY_CHECK_WINDOW_DAYS = 8;

/** "Hoje" no calendário de Brasília, formato `YYYY-MM-DD`. `Intl` cuida do fuso (sem aritmética de hora fixa). */
export function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function ymdToUtcMs(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Soma `n` dias a uma data `YYYY-MM-DD` (calendário puro, UTC — sem horário de verão no meio). */
export function addDays(ymd: string, n: number): string {
  return new Date(ymdToUtcMs(ymd) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Dias inteiros de `fromYmd` até `toYmd` (positivo = `toYmd` está no futuro). */
export function daysBetween(fromYmd: string, toYmd: string): number {
  return Math.round((ymdToUtcMs(toYmd) - ymdToUtcMs(fromYmd)) / 86_400_000);
}

/**
 * Escolhe a data de estreia ampla no Brasil a partir de `release_dates.results`
 * do TMDB. Várias datas tipo 3 podem existir (reestreia, data corrigida): usa a
 * PRIMEIRA data de hoje em diante; se todas já passaram, a MAIS RECENTE.
 * `null` se o Brasil não tem nenhuma estreia ampla cadastrada.
 */
export function pickBrazilTheatricalDate(
  results: TmdbReleaseDatesCountry[] | undefined | null,
  todayYmd: string
): string | null {
  const brazil = (results ?? []).find((entry) => entry.iso_3166_1 === "BR");
  if (!brazil) return null;

  const dates = [
    ...new Set(
      (brazil.release_dates ?? [])
        .filter((release) => release.type === TMDB_RELEASE_TYPE_THEATRICAL && typeof release.release_date === "string")
        .map((release) => release.release_date.slice(0, 10))
        .filter((ymd) => /^\d{4}-\d{2}-\d{2}$/.test(ymd))
    ),
  ].sort();
  if (dates.length === 0) return null;

  const upcoming = dates.find((ymd) => ymd >= todayYmd);
  return upcoming ?? dates[dates.length - 1];
}

/** 7, 1 ou 0 quando `daysUntil` é um marco; senão `null`. */
export function markerFor(daysUntil: number): Marker | null {
  return (MARKERS as readonly number[]).includes(daysUntil) ? (daysUntil as Marker) : null;
}

/**
 * Estado + próxima consulta ao TMDB depois de uma consulta bem-sucedida.
 *  - sem data BR ampla ........ `no_br_date`, reconsulta em 30 dias
 *  - estreia já passou ......... `released` (nunca mais consulta)
 *  - faltam <= 8 dias .......... `scheduled`, reconsulta AMANHÃ (todo dia)
 *  - faltam 9..30 dias ......... `scheduled`, a cada 3 dias
 *  - faltam > 30 dias .......... `scheduled`, a cada 7 dias
 * Em todos os casos "longe", a próxima consulta NUNCA passa do dia em que faltam
 * exatamente 8 dias — assim nenhum marco (7/1/0) cai num buraco entre consultas.
 */
export function planNextCheck(todayYmd: string, theatricalYmd: string | null): { state: WatchState; nextCheckOn: string } {
  if (!theatricalYmd) return { state: "no_br_date", nextCheckOn: addDays(todayYmd, 30) };

  const diff = daysBetween(todayYmd, theatricalYmd);
  if (diff < 0) return { state: "released", nextCheckOn: todayYmd };
  if (diff <= DAILY_CHECK_WINDOW_DAYS) return { state: "scheduled", nextCheckOn: addDays(todayYmd, 1) };

  const interval = diff <= 30 ? 3 : 7;
  const cap = addDays(theatricalYmd, -DAILY_CHECK_WINDOW_DAYS);
  const candidate = addDays(todayYmd, interval);
  return { state: "scheduled", nextCheckOn: candidate < cap ? candidate : cap };
}

/** Só confia na data guardada se ela foi conferida há pouco (padrão: 36 h) — evita avisar com dado velho quando o TMDB falhou hoje. */
export function isFreshEnough(checkedAtIso: string | null | undefined, now: Date = new Date(), maxHours = 36): boolean {
  if (!checkedAtIso) return false;
  const checkedAt = Date.parse(checkedAtIso);
  if (!Number.isFinite(checkedAt)) return false;
  return now.getTime() - checkedAt <= maxHours * 3_600_000;
}
