import { supabase } from "@/lib/supabase";
import { readArchive, type Row } from "./archive";
import { specFor, TABLES, type TableSpec } from "./tables";

const BATCH = 500;

export type RestoreReport = {
  /** Linhas realmente inseridas, por tabela. */
  inserted: Record<string, number>;
  /** Linhas que já existiam (ou foram ignoradas) — a restauração nunca sobrescreve. */
  skipped: Record<string, number>;
  /** Tabelas com erro (a restauração continua nas demais; rodar de novo é seguro). */
  failed: string[];
};

function pick(row: Row, columns: string[]): Row {
  const out: Row = {};
  for (const c of columns) if (row[c] !== undefined) out[c] = row[c];
  return out;
}

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Ids das listas que pertencem ao usuário (itens só entram em listas próprias). */
async function ownListIds(userId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("lists")
      .select("id")
      .eq("user_id", userId)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as Row[]) ids.add(String(r.id));
    if ((data ?? []).length < 1000) break;
  }
  return ids;
}

/** Insere sem sobrescrever (ON CONFLICT DO NOTHING) e conta o que entrou de fato. */
async function insertIgnoring(spec: TableSpec, rows: Row[], userId: string): Promise<number> {
  const isItems = spec.table === "list_items";
  const mine = isItems ? await ownListIds(userId) : null;
  const usable = isItems ? rows.filter((r) => mine!.has(String(r.list_id))) : rows;
  let inserted = 0;
  for (const batch of chunks(usable, BATCH)) {
    const payload = batch.map((r) => {
      const picked = pick(r, spec.columns);
      if (isItems) {
        delete picked.id; // o id do item não importa; a identidade é (lista, tipo, título)
        return picked;
      }
      return { ...picked, user_id: userId };
    });
    const { data, error } = await supabase
      .from(spec.table)
      .upsert(payload, { onConflict: spec.conflict, ignoreDuplicates: true })
      .select(spec.columns[0]);
    if (error) throw new Error(error.message);
    inserted += (data ?? []).length;
  }
  return inserted;
}

/** Avaliações: sem UNIQUE confiável (colunas anuláveis) → deduplica por chave natural aqui. */
async function restoreReviews(rows: Row[], userId: string): Promise<{ inserted: number; skipped: number }> {
  const key = (r: Row) => `${r.media_type}|${r.media_id}|${r.season_number ?? ""}|${r.episode_number ?? ""}`;
  const existing = new Set<string>();
  const existingIds = new Set<string>();
  for (let from = 0; ; from += 1000) {
    // Inclui apagadas (soft delete): restaurar não ressuscita o que o usuário removeu.
    const { data, error } = await supabase
      .from("reviews")
      .select("id,media_type,media_id,season_number,episode_number")
      .eq("user_id", userId)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as Row[]) {
      existing.add(key(r));
      existingIds.add(String(r.id));
    }
    if ((data ?? []).length < 1000) break;
  }
  const spec = specFor("reviews");
  const todo = rows.filter((r) => !existing.has(key(r)) && !existingIds.has(String(r.id)));
  let inserted = 0;
  for (const batch of chunks(todo, BATCH)) {
    const payload = batch.map((r) => ({ ...pick(r, spec.columns), user_id: userId }));
    const { data, error } = await supabase.from("reviews").upsert(payload, { onConflict: "id", ignoreDuplicates: true }).select("id");
    if (error) throw new Error(error.message);
    inserted += (data ?? []).length;
  }
  return { inserted, skipped: rows.length - inserted };
}

/** Perfil: só PREENCHE campos hoje vazios; nunca altera privacidade/idioma nem sobrescreve. */
async function restoreProfile(rows: Row[], userId: string): Promise<{ inserted: number; skipped: number }> {
  const saved = rows[0];
  if (!saved) return { inserted: 0, skipped: 0 };
  const fillable = ["display_name", "bio", "country", "avatar_url", "banner_url", "featured_achievement_ids"];
  const { data, error } = await supabase.from("profiles").select(fillable.join(",")).eq("user_id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { inserted: 0, skipped: 1 };
  const current = data as unknown as Row;
  const patch: Row = {};
  for (const c of fillable) {
    const empty = current[c] === null || current[c] === undefined || current[c] === "";
    if (empty && saved[c] !== null && saved[c] !== undefined && saved[c] !== "") patch[c] = saved[c];
  }
  if (Object.keys(patch).length === 0) return { inserted: 0, skipped: 1 };
  const { error: upErr } = await supabase.from("profiles").update(patch).eq("user_id", userId);
  if (upErr) throw new Error(upErr.message);
  return { inserted: 1, skipped: 0 };
}

/**
 * Restauração ADITIVA e IDEMPOTENTE: valida o ZIP inteiro (formato, versão,
 * SHA-256, contagens) ANTES de gravar qualquer coisa; só insere o que falta;
 * tudo é regravado em nome do usuário logado (RLS garante o dono).
 */
export async function restoreBackup(zip: Uint8Array, userId: string): Promise<RestoreReport> {
  const { data } = readArchive(zip); // lança BackupFormatError se algo estiver errado
  const report: RestoreReport = { inserted: {}, skipped: {}, failed: [] };
  for (const spec of TABLES) {
    const rows = data[spec.table] ?? [];
    try {
      let r: { inserted: number; skipped: number };
      if (spec.table === "profiles") r = await restoreProfile(rows, userId);
      else if (spec.table === "reviews") r = await restoreReviews(rows, userId);
      else {
        const inserted = await insertIgnoring(spec, rows, userId);
        r = { inserted, skipped: rows.length - inserted };
      }
      report.inserted[spec.table] = r.inserted;
      report.skipped[spec.table] = r.skipped;
    } catch {
      report.failed.push(spec.table);
    }
  }
  return report;
}
