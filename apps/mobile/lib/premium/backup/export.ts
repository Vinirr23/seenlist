import { supabase } from "@/lib/supabase";
import { buildArchive, type Row } from "./archive";
import { TABLES, type TableSpec } from "./tables";

const PAGE = 1000;

/** Lê uma tabela inteira, paginando por faixa com ordenação estável pela chave natural. */
async function readAll(spec: TableSpec, userId: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    let query;
    if (spec.table === "list_items") {
      // Só itens de listas PRÓPRIAS (RLS também mostra as de co-dono).
      query = supabase
        .from("list_items")
        .select(`${spec.columns.join(",")},lists!inner(user_id)`)
        .eq("lists.user_id", userId);
    } else if (spec.table === "profiles") {
      query = supabase.from("profiles").select(spec.columns.join(",")).eq("user_id", userId);
    } else {
      query = supabase.from(spec.table).select(spec.columns.join(",")).eq("user_id", userId);
      if (spec.table === "reviews") query = query.is("deleted_at", null);
    }
    for (const col of spec.order) query = query.order(col, { ascending: true });
    const { data, error } = await query.range(from, from + PAGE - 1);
    if (error) throw new Error(`${spec.table}: ${error.message}`);
    const page = (data ?? []) as unknown as Row[];
    for (const row of page) {
      delete (row as Row).lists;
      rows.push(row);
    }
    if (page.length < PAGE) break;
  }
  return rows;
}

/** Gera o ZIP do backup do usuário. Devolve também as contagens (para a tela). */
export async function exportBackup(userId: string): Promise<{ zip: Uint8Array; counts: Record<string, number> }> {
  const data: Record<string, Row[]> = {};
  const counts: Record<string, number> = {};
  for (const spec of TABLES) {
    const rows = await readAll(spec, userId);
    data[spec.table] = rows;
    counts[spec.table] = rows.length;
  }
  return { zip: buildArchive(data), counts };
}
