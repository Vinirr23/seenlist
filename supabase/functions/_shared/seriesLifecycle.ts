// supabase/functions/_shared/seriesLifecycle.ts
//
// SÉRIE RENOVADA / CANCELADA (2026-12-01) — usada por `check-new-releases`,
// que JÁ consulta `/tv/{id}` de toda série ativa (sem chamada nova ao TMDB).
// Guarda um "retrato" por série (`series_lifecycle_watch`) e, quando o retrato
// muda, gera a notificação pra quem acompanha a série.
//
// Decisões do usuário (2026-12-01):
//  - roda DENTRO de `check-new-releases` (depois do laço de episódios, em
//    try/catch — nunca atrasa nem derruba o aviso de episódio novo);
//  - "renovada" = o número de temporadas da série SUBIU em relação ao retrato
//    anterior (o TMDB não tem campo "renovada" — é uma dedução);
//  - "cancelada" = `status` passou a `Canceled` e antes não era;
//  - recebem: quem tem a série em watching / up_to_date / paused;
//  - um único interruptor `series_lifecycle` nas preferências.
//
// Primeira vez que uma série aparece: só grava o retrato (baseline), NUNCA
// notifica — senão toda série já cancelada/renovada viraria aviso de uma vez.

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

export interface LifecycleSnapshot {
  status: string | null;
  numberOfSeasons: number | null;
}

export type LifecycleEvent =
  | { kind: "canceled"; seasons: number }
  | { kind: "renewed"; newSeasonNumber: number }
  | null;

/** Marcadores da chave de dedup (`notifications_dedup_idx` não tem `type`): negativos nunca existem em série real. */
export const CANCELED_SEASON_MARKER = -2;
export const RENEWED_SEASON_MARKER = -3;

export const TMDB_STATUS_CANCELED = "Canceled";

/** Decide se houve evento comparando o retrato guardado (`prev`, `null` = série nova) com o de agora. Campo ausente no TMDB (`null`) nunca gera evento. */
export function decideLifecycleEvent(prev: LifecycleSnapshot | null, curr: LifecycleSnapshot): LifecycleEvent {
  if (!prev) return null; // baseline

  if (curr.status === TMDB_STATUS_CANCELED && prev.status !== TMDB_STATUS_CANCELED) {
    return { kind: "canceled", seasons: curr.numberOfSeasons ?? prev.numberOfSeasons ?? 0 };
  }

  if (curr.numberOfSeasons !== null && prev.numberOfSeasons !== null && curr.numberOfSeasons > prev.numberOfSeasons) {
    return { kind: "renewed", newSeasonNumber: curr.numberOfSeasons };
  }

  return null;
}

/** Mescla o retrato novo com o antigo sem apagar dado bom por campo ausente na resposta de agora. */
export function mergeSnapshot(prev: LifecycleSnapshot | null, curr: LifecycleSnapshot): LifecycleSnapshot {
  return {
    status: curr.status ?? prev?.status ?? null,
    numberOfSeasons: curr.numberOfSeasons ?? prev?.numberOfSeasons ?? null,
  };
}

export interface TmdbSeriesLifecycleInput {
  name: string;
  status?: string | null;
  number_of_seasons?: number | null;
}

export interface LifecycleSyncSummary {
  baselined: number;
  changedWithoutEvent: number;
  events: number;
  notificationsInserted: number;
  skippedByPreference: number;
  failedEvents: number;
}

const PAGE_SIZE = 1000;
const WRITE_CHUNK = 500;
const ID_CHUNK = 200;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

interface SnapshotRow {
  series_id: number;
  title: string | null;
  status: string | null;
  number_of_seasons: number | null;
}

async function loadSnapshots(supabase: SupabaseClient): Promise<Map<number, SnapshotRow>> {
  const { count, error } = await supabase.from("series_lifecycle_watch").select("series_id", { count: "exact", head: true });
  if (error) throw error;
  const snapshots = new Map<number, SnapshotRow>();
  for (let i = 0; i < Math.ceil((count ?? 0) / PAGE_SIZE); i++) {
    const from = i * PAGE_SIZE;
    const { data, error: pageError } = await supabase
      .from("series_lifecycle_watch")
      .select("series_id, title, status, number_of_seasons")
      .order("series_id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (pageError) throw pageError;
    for (const row of (data ?? []) as SnapshotRow[]) snapshots.set(row.series_id, row);
  }
  return snapshots;
}

async function loadFollowers(supabase: SupabaseClient, seriesId: number, activeStatuses: string[]): Promise<string[]> {
  const { count, error } = await supabase
    .from("series_status")
    .select("user_id", { count: "exact", head: true })
    .eq("series_id", seriesId)
    .in("status", activeStatuses);
  if (error) throw error;
  const userIds: string[] = [];
  for (let i = 0; i < Math.ceil((count ?? 0) / PAGE_SIZE); i++) {
    const from = i * PAGE_SIZE;
    const { data, error: pageError } = await supabase
      .from("series_status")
      .select("user_id")
      .eq("series_id", seriesId)
      .in("status", activeStatuses)
      .order("user_id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (pageError) throw pageError;
    for (const row of data ?? []) userIds.push(row.user_id);
  }
  return userIds;
}

/** Notifica os seguidores de UM evento. Lança erro se algo falhar (o retrato dessa série NÃO é atualizado e a próxima rodada tenta de novo; o índice de dedup impede aviso repetido). */
async function notifyEvent(
  supabase: SupabaseClient,
  seriesId: number,
  title: string,
  event: NonNullable<LifecycleEvent>,
  activeStatuses: string[]
): Promise<{ inserted: number; skipped: number }> {
  const followers = await loadFollowers(supabase, seriesId, activeStatuses);
  if (followers.length === 0) return { inserted: 0, skipped: 0 };

  const prefByUser = new Map<string, boolean | null>();
  for (const ids of chunk(followers, ID_CHUNK)) {
    const { data, error } = await supabase.from("notification_preferences").select("user_id, series_lifecycle").in("user_id", ids);
    if (error) throw error;
    for (const p of data ?? []) prefByUser.set(p.user_id, p.series_lifecycle);
  }

  let skipped = 0;
  const rows = followers
    .filter((userId) => {
      const enabled = prefByUser.get(userId) !== false; // sem linha = ligado (opt-out)
      if (!enabled) skipped++;
      return enabled;
    })
    .map((userId) => ({
      user_id: userId,
      type: event.kind === "canceled" ? "series_canceled" : "series_renewed",
      target_type: "series" as const,
      target_id: null,
      target_media_type: "series" as const,
      target_media_id: seriesId,
      target_season_number: event.kind === "canceled" ? CANCELED_SEASON_MARKER : RENEWED_SEASON_MARKER,
      // renovada: o número da temporada nova (um aviso por temporada); cancelada: quantas temporadas tinha (permite novo aviso se a série voltar e for cancelada de novo)
      target_episode_number: event.kind === "canceled" ? event.seasons : event.newSeasonNumber,
      payload: event.kind === "canceled" ? { title, seasons: event.seasons } : { title, seasonNumber: event.newSeasonNumber },
    }));

  let inserted = 0;
  for (const part of chunk(rows, WRITE_CHUNK)) {
    const { error, count } = await supabase.from("notifications").upsert(part, {
      onConflict: "user_id,target_media_id,target_season_number,target_episode_number",
      ignoreDuplicates: true,
      count: "exact",
    });
    if (error) throw error;
    inserted += count ?? 0;
  }
  return { inserted, skipped };
}

/**
 * Ponto de entrada: recebe os dados do TMDB que `check-new-releases` já buscou
 * (uma entrada por série), compara com `series_lifecycle_watch`, notifica os
 * eventos e só então grava o retrato novo (série cujo aviso falhou fica com o
 * retrato antigo e é retentada na próxima rodada).
 */
export async function syncSeriesLifecycle(
  supabase: SupabaseClient,
  tmdbBySeriesId: Map<number, TmdbSeriesLifecycleInput>,
  activeStatuses: string[]
): Promise<LifecycleSyncSummary> {
  const summary: LifecycleSyncSummary = {
    baselined: 0,
    changedWithoutEvent: 0,
    events: 0,
    notificationsInserted: 0,
    skippedByPreference: 0,
    failedEvents: 0,
  };

  const snapshots = await loadSnapshots(supabase);
  const toWrite: { series_id: number; title: string; status: string | null; number_of_seasons: number | null; updated_at: string }[] = [];
  const nowIso = new Date().toISOString();

  for (const [seriesId, data] of tmdbBySeriesId) {
    const curr: LifecycleSnapshot = {
      status: typeof data.status === "string" && data.status ? data.status : null,
      numberOfSeasons: typeof data.number_of_seasons === "number" ? data.number_of_seasons : null,
    };
    if (curr.status === null && curr.numberOfSeasons === null) continue; // resposta sem os campos: nada a comparar

    const prevRow = snapshots.get(seriesId);
    const prev: LifecycleSnapshot | null = prevRow ? { status: prevRow.status, numberOfSeasons: prevRow.number_of_seasons } : null;
    const merged = mergeSnapshot(prev, curr);
    const changed = !prev || merged.status !== prev.status || merged.numberOfSeasons !== prev.numberOfSeasons;
    if (!changed) continue;

    const event = decideLifecycleEvent(prev, curr);
    const row = { series_id: seriesId, title: data.name, status: merged.status, number_of_seasons: merged.numberOfSeasons, updated_at: nowIso };

    if (!prev) {
      summary.baselined++;
      toWrite.push(row);
      continue;
    }
    if (!event) {
      summary.changedWithoutEvent++;
      toWrite.push(row);
      continue;
    }

    summary.events++;
    try {
      const result = await notifyEvent(supabase, seriesId, data.name, event, activeStatuses);
      summary.notificationsInserted += result.inserted;
      summary.skippedByPreference += result.skipped;
      toWrite.push(row); // só grava o retrato novo depois do aviso ter sido gravado
    } catch (error) {
      summary.failedEvents++;
      console.error(`[series-lifecycle] Falha ao notificar ${event.kind} da série ${seriesId} — retrato mantido, tenta de novo na próxima rodada`, error);
    }
  }

  for (const part of chunk(toWrite, WRITE_CHUNK)) {
    const { error } = await supabase.from("series_lifecycle_watch").upsert(part, { onConflict: "series_id" });
    if (error) console.error("[series-lifecycle] Falha ao gravar series_lifecycle_watch", error);
  }

  return summary;
}
