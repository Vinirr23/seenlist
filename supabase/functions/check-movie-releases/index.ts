// supabase/functions/check-movie-releases/index.ts
//
// ESTREIA DE FILME NO CINEMA (2026-12-01) — roda 1x/dia (cron `1 4 * * *`
// UTC = 01:01 de Brasília, ver README-cron.md). Responsabilidade única:
// descobrir a data de estreia AMPLA (TMDB tipo 3) no BRASIL dos filmes que
// alguém quer ver ("Quero ver") e GRAVAR a notificação nos marcos 7 dias /
// 1 dia / hoje. Nunca envia push — isso é da `send-push-notifications`.
//
// Consulta por filme, mas com a tabela `movie_release_watch` guardando a
// data e a próxima consulta (regras puras em `_shared/movieRelease.ts`,
// testadas): filme longe de estrear é reconsultado a cada 3–7 dias, perto
// de estrear (<= 8 dias) todo dia — assim o marco "hoje" sempre usa uma
// data conferida no mesmo dia (adiamento no TMDB não gera aviso errado).
//
// Corpo (JSON, opcional) — SÓ vale com `Authorization: Bearer <service role>`;
// sem isso é ignorado e a função roda no modo normal (é o que o cron faz):
//   dryRun          true = não grava nada; só loga o que consultaria/enviaria
//   onlyUserId      só gera notificação pra esse usuário (teste)
//   onlyMovieId     só considera esse filme (teste)
//   forceDaysUntil  7 | 1 | 0 — com `onlyUserId`+`onlyMovieId`, trata o filme
//                   como se faltassem esses dias (teste do envio ponta a
//                   ponta). ATENÇÃO: ocupa a chave de dedup desse marco
//                   pra esse usuário+filme.
//   limit           máximo de consultas ao TMDB nesta rodada (padrão 1200)
//   sync            true = espera terminar e devolve o resumo (200) em vez
//                   de 202 + waitUntil (usado na carga inicial/manual)

import { createClient } from "jsr:@supabase/supabase-js@2";
import { tmdbGet } from "../_shared/tmdb.ts";
import {
  daysBetween,
  isFreshEnough,
  markerFor,
  pickBrazilTheatricalDate,
  planNextCheck,
  todayInSaoPaulo,
  type TmdbReleaseDatesCountry,
  type WatchState,
} from "../_shared/movieRelease.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const PAGE_SIZE = 1000;
const TMDB_CONCURRENCY = 15;
const DEFAULT_TMDB_LIMIT = 1200;
const ID_CHUNK = 200;
const INSERT_CHUNK = 500;

interface RunOptions {
  dryRun: boolean;
  onlyUserId: string | null;
  onlyMovieId: number | null;
  forceDaysUntil: number | null;
  limit: number;
}

interface WatchRow {
  movie_id: number;
  title: string | null;
  br_theatrical_date: string | null;
  state: WatchState;
  checked_at: string | null;
  next_check_on: string;
}

interface TmdbMovieReleaseResponse {
  id: number;
  title?: string;
  release_dates?: { results?: TmdbReleaseDatesCountry[] };
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function run(options: RunOptions): Promise<Record<string, unknown>> {
  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const today = todayInSaoPaulo();
  const now = new Date();

  // 1. Quem quer ver o quê ("Quero ver"), paginado e ORDENADO (mesma razão
  // do `check-new-releases`: página sem ordem pode pular/repetir linha).
  let countQuery = supabase.from("movie_status").select("movie_id", { count: "exact", head: true }).eq("status", "want_to_watch");
  if (options.onlyUserId) countQuery = countQuery.eq("user_id", options.onlyUserId);
  if (options.onlyMovieId) countQuery = countQuery.eq("movie_id", options.onlyMovieId);
  const { count: statusCount, error: countError } = await countQuery;
  if (countError) {
    console.error("[check-movie-releases] Falha ao contar movie_status", countError);
    return { ok: false, error: "count movie_status" };
  }

  const usersByMovie = new Map<number, string[]>();
  const pageCount = Math.ceil((statusCount ?? 0) / PAGE_SIZE);
  for (let i = 0; i < pageCount; i++) {
    const from = i * PAGE_SIZE;
    let query = supabase
      .from("movie_status")
      .select("movie_id, user_id")
      .eq("status", "want_to_watch")
      .order("movie_id", { ascending: true })
      .order("user_id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (options.onlyUserId) query = query.eq("user_id", options.onlyUserId);
    if (options.onlyMovieId) query = query.eq("movie_id", options.onlyMovieId);
    const { data, error } = await query;
    if (error) {
      console.error(`[check-movie-releases] Falha ao paginar movie_status (linhas ${from}+)`, error);
      return { ok: false, error: "paginate movie_status" };
    }
    for (const row of data ?? []) {
      const list = usersByMovie.get(row.movie_id);
      if (list) list.push(row.user_id);
      else usersByMovie.set(row.movie_id, [row.user_id]);
    }
  }
  const movieIds = [...usersByMovie.keys()];

  // 2. Estado já conhecido (tabela pequena: ~2,7 mil linhas).
  const watchById = new Map<number, WatchRow>();
  {
    const { count: watchCount, error } = await supabase.from("movie_release_watch").select("movie_id", { count: "exact", head: true });
    if (error) {
      console.error("[check-movie-releases] Falha ao contar movie_release_watch", error);
      return { ok: false, error: "count movie_release_watch" };
    }
    for (let i = 0; i < Math.ceil((watchCount ?? 0) / PAGE_SIZE); i++) {
      const from = i * PAGE_SIZE;
      const { data, error: pageError } = await supabase
        .from("movie_release_watch")
        .select("movie_id, title, br_theatrical_date, state, checked_at, next_check_on")
        .order("movie_id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (pageError) {
        console.error(`[check-movie-releases] Falha ao paginar movie_release_watch (linhas ${from}+)`, pageError);
        return { ok: false, error: "paginate movie_release_watch" };
      }
      for (const row of (data ?? []) as WatchRow[]) watchById.set(row.movie_id, row);
    }
  }

  // 3. Quais consultar hoje. Prioridade: (a) filme com estreia <= 8 dias
  // (não pode perder marco), (b) filme sem linha (carga inicial), (c) o
  // resto pela consulta mais atrasada. O `limit` corta SÓ o fim da fila.
  const due: { movieId: number; priority: number; sortKey: string }[] = [];
  for (const movieId of movieIds) {
    const row = watchById.get(movieId);
    if (!row) {
      due.push({ movieId, priority: 1, sortKey: "" });
      continue;
    }
    if (row.state === "released" || row.state === "gone") continue;
    if (row.next_check_on > today) continue;
    const near = row.br_theatrical_date !== null && daysBetween(today, row.br_theatrical_date) <= 8;
    due.push({ movieId, priority: near ? 0 : 2, sortKey: row.next_check_on });
  }
  due.sort((a, b) => a.priority - b.priority || a.sortKey.localeCompare(b.sortKey) || a.movieId - b.movieId);
  const toFetch = due.slice(0, options.limit).map((d) => d.movieId);

  // 4. Consulta ao TMDB em lotes paralelos.
  const updates: WatchRow[] = [];
  let failed = 0;
  let gone = 0;
  const sample: string[] = [];
  for (const batch of chunk(toFetch, TMDB_CONCURRENCY)) {
    const results = await Promise.all(
      batch.map(async (movieId) => {
        try {
          const data = await tmdbGet<TmdbMovieReleaseResponse>(`/movie/${movieId}`, { append_to_response: "release_dates" });
          return { movieId, data, status: "ok" as const };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { movieId, data: null, status: message.includes("respondeu 404") ? ("gone" as const) : ("failed" as const), message };
        }
      })
    );
    for (const result of results) {
      const previous = watchById.get(result.movieId);
      if (result.status === "failed") {
        failed++; // mantém a linha como está: tenta de novo na próxima rodada
        console.error(`[check-movie-releases] Falha ao consultar filme ${result.movieId}: ${result.message}`);
        continue;
      }
      const checkedAt = now.toISOString();
      if (result.status === "gone") {
        gone++;
        updates.push({
          movie_id: result.movieId,
          title: previous?.title ?? null,
          br_theatrical_date: null,
          state: "gone",
          checked_at: checkedAt,
          next_check_on: today,
        });
        continue;
      }
      const theatrical = pickBrazilTheatricalDate(result.data!.release_dates?.results, today);
      const plan = planNextCheck(today, theatrical);
      updates.push({
        movie_id: result.movieId,
        title: result.data!.title ?? previous?.title ?? null,
        br_theatrical_date: theatrical,
        state: plan.state,
        checked_at: checkedAt,
        next_check_on: plan.nextCheckOn,
      });
      if (sample.length < 15) sample.push(`${result.movieId} "${result.data!.title}" BR=${theatrical ?? "—"} → ${plan.state}, próxima ${plan.nextCheckOn}`);
    }
  }

  // 5. Grava o estado novo (e já usa na memória pra decidir os marcos de hoje).
  if (!options.dryRun) {
    for (const part of chunk(updates, INSERT_CHUNK)) {
      const { error } = await supabase
        .from("movie_release_watch")
        .upsert(part.map((u) => ({ ...u, updated_at: now.toISOString() })), { onConflict: "movie_id" });
      if (error) console.error("[check-movie-releases] Falha ao gravar movie_release_watch", error);
    }
  }
  for (const u of updates) watchById.set(u.movie_id, u);

  // 6. Marcos de hoje: 7 / 1 / 0 dias — só com data conferida há pouco.
  const toNotify: { movieId: number; title: string; daysUntil: number; userIds: string[] }[] = [];
  for (const movieId of movieIds) {
    const row = watchById.get(movieId);
    const forced = options.forceDaysUntil !== null && options.onlyUserId && options.onlyMovieId === movieId;
    let daysUntil: number | null = null;
    if (forced) {
      daysUntil = options.forceDaysUntil;
    } else if (row && row.state === "scheduled" && row.br_theatrical_date && isFreshEnough(row.checked_at, now)) {
      daysUntil = daysBetween(today, row.br_theatrical_date);
    }
    if (daysUntil === null || markerFor(daysUntil) === null) continue;
    toNotify.push({ movieId, title: row?.title ?? "", daysUntil, userIds: usersByMovie.get(movieId) ?? [] });
  }

  let inserted = 0;
  let skippedByPreference = 0;
  if (toNotify.length > 0) {
    const allUserIds = [...new Set(toNotify.flatMap((m) => m.userIds))];
    const prefByUser = new Map<string, boolean | null>();
    for (const ids of chunk(allUserIds, ID_CHUNK)) {
      const { data, error } = await supabase.from("notification_preferences").select("user_id, movie_release").in("user_id", ids);
      if (error) {
        console.error("[check-movie-releases] Falha ao ler notification_preferences — abortando os avisos desta rodada", error);
        return { ok: false, error: "read notification_preferences" };
      }
      for (const p of data ?? []) prefByUser.set(p.user_id, p.movie_release);
    }

    const rows = toNotify.flatMap((movie) =>
      movie.userIds
        .filter((userId) => {
          const enabled = prefByUser.get(userId) !== false; // sem linha = ligado (opt-out)
          if (!enabled) skippedByPreference++;
          return enabled;
        })
        .map((userId) => ({
          user_id: userId,
          type: "movie_release",
          target_type: "movie" as const,
          target_id: null,
          target_media_type: "movie" as const,
          target_media_id: movie.movieId,
          target_season_number: -1, // nunca existe em série → não colide com episódio de mesmo id TMDB
          target_episode_number: movie.daysUntil, // 7 / 1 / 0 — um aviso por marco
          payload: { title: movie.title, daysUntil: movie.daysUntil },
        }))
    );

    if (options.dryRun) {
      console.log(`[check-movie-releases] DRY RUN — enviaria ${rows.length} notificação(ões) para ${toNotify.length} filme(s):`, toNotify.map((m) => `${m.movieId} "${m.title}" daysUntil=${m.daysUntil} usuários=${m.userIds.length}`));
    } else {
      for (const part of chunk(rows, INSERT_CHUNK)) {
        const { error, count } = await supabase.from("notifications").upsert(part, {
          onConflict: "user_id,target_media_id,target_season_number,target_episode_number",
          ignoreDuplicates: true,
          count: "exact",
        });
        if (error) console.error("[check-movie-releases] Falha ao inserir notificações", error);
        else inserted += count ?? 0;
      }
    }
  }

  const summary = {
    ok: true,
    today,
    dryRun: options.dryRun,
    moviesWanted: movieIds.length,
    due: due.length,
    fetched: toFetch.length,
    fetchedOk: updates.length - gone,
    gone,
    failed,
    notifyMovies: toNotify.length,
    notificationsInserted: inserted,
    skippedByPreference,
    pendingNextRuns: Math.max(0, due.length - toFetch.length),
    sample,
  };
  console.log(`[check-movie-releases] concluído — ${JSON.stringify(summary)}`);
  return summary;
}

function parseOptions(body: Record<string, unknown>, trusted: boolean): RunOptions {
  const defaults: RunOptions = { dryRun: false, onlyUserId: null, onlyMovieId: null, forceDaysUntil: null, limit: DEFAULT_TMDB_LIMIT };
  if (!trusted) return defaults;
  const force = typeof body.forceDaysUntil === "number" && [7, 1, 0].includes(body.forceDaysUntil) ? body.forceDaysUntil : null;
  return {
    dryRun: body.dryRun === true,
    onlyUserId: typeof body.onlyUserId === "string" && body.onlyUserId ? body.onlyUserId : null,
    onlyMovieId: typeof body.onlyMovieId === "number" ? body.onlyMovieId : null,
    forceDaysUntil: force,
    limit: typeof body.limit === "number" && body.limit > 0 ? Math.floor(body.limit) : DEFAULT_TMDB_LIMIT,
  };
}

/**
 * Quem chamou é a chave de SERVIÇO? Duas formas aceitas:
 *  1. cabeçalho idêntico à variável `SUPABASE_SERVICE_ROLE_KEY`;
 *  2. token JWT com `role = service_role` no payload.
 * A forma 2 existe porque a comparação exata falhou na prática (2026-12-01:
 * a chamada com a chave de serviço caiu no modo normal e ignorou
 * `dryRun`/`sync`), e a causa exata da diferença com a variável de ambiente
 * não foi confirmada. Ler o `role` sem checar a assinatura aqui é seguro
 * SÓ porque o gateway do Supabase já valida a assinatura antes de chegar
 * na função (`verify_jwt` ligado — padrão do deploy; esta função NÃO usa
 * `--no-verify-jwt`). Se algum dia isso mudar, esta checagem deixa de ser
 * confiável e precisa ser revista.
 */
function isServiceRoleRequest(request: Request): boolean {
  const header = request.headers.get("Authorization") ?? "";
  if (header === `Bearer ${SERVICE_ROLE_KEY}`) return true;
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const payload = token.split(".")[1];
  if (!payload) return false;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "="));
    return (JSON.parse(json) as { role?: string }).role === "service_role";
  } catch {
    return false;
  }
}

Deno.serve(async (request) => {
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    // sem corpo (é o caso do cron) — segue com os padrões
  }
  const trusted = isServiceRoleRequest(request);
  const options = parseOptions(body, trusted);

  if (trusted && body.sync === true) {
    const summary = await run(options);
    return new Response(JSON.stringify(summary), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  // @ts-expect-error — EdgeRuntime é uma global do runtime do Supabase, não existe no tipo padrão do Deno.
  EdgeRuntime.waitUntil(run(options));
  return new Response(JSON.stringify({ accepted: true }), { status: 202, headers: { "Content-Type": "application/json" } });
});
