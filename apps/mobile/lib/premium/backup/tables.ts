/**
 * Mapa das tabelas do backup (derivado das migrations — ver relatório).
 * ESCOPO: biblioteca, progresso, avaliações, listas, favoritos e dados
 * pessoais/preferências pertinentes. FORA: dados sociais (posts, comentários,
 * curtidas, seguidores, notificações, enquetes, conquistas) e ARQUIVOS de
 * imagem — só as URLs/referências (avatar_url, banner_url) vão no backup.
 */
export type TableSpec = {
  /** Tabela no Supabase. */
  table: string;
  /** Arquivo dentro do ZIP. */
  file: string;
  /** Colunas exportadas (user_id nunca vai: a restauração usa o usuário logado). */
  columns: string[];
  /** Chave natural (ordenação estável da paginação). */
  order: string[];
  /** Colunas da restrição única usada em `onConflict` (restauração idempotente). */
  conflict?: string;
};

export const BACKUP_FORMAT = "seenlist-backup";
export const BACKUP_VERSION = 1;

export const TABLES: TableSpec[] = [
  {
    table: "profiles",
    file: "profiles.ndjson",
    columns: [
      "display_name",
      "bio",
      "country",
      "language",
      "profile_visibility",
      "favorites_visibility",
      "library_visibility",
      "avatar_url",
      "banner_url",
      "featured_achievement_ids",
    ],
    order: ["user_id"],
  },
  {
    table: "movie_status",
    file: "movie_status.ndjson",
    columns: ["movie_id", "status", "created_at", "updated_at", "watched_at", "rewatch_count"],
    order: ["movie_id"],
    conflict: "user_id,movie_id",
  },
  {
    table: "series_status",
    file: "series_status.ndjson",
    columns: [
      "series_id",
      "status",
      "created_at",
      "updated_at",
      "total_watch_events",
      "tvtime_status",
      "last_activity_at",
      "last_known_aired_count",
      "last_new_episode_at",
    ],
    order: ["series_id"],
    conflict: "user_id,series_id",
  },
  {
    table: "watched_episodes",
    file: "watched_episodes.ndjson",
    columns: [
      "series_id",
      "season_number",
      "episode_number",
      "watched_at",
      "is_special",
      "rewatch_count",
      "tmdb_episode_id",
    ],
    order: ["series_id", "season_number", "episode_number"],
    conflict: "user_id,series_id,season_number,episode_number",
  },
  {
    table: "favorites",
    file: "favorites.ndjson",
    columns: ["media_type", "media_id", "created_at"],
    order: ["media_type", "media_id"],
    conflict: "user_id,media_type,media_id",
  },
  {
    // Só listas PRÓPRIAS; co-dono/convite é dado social e não entra.
    table: "lists",
    file: "lists.ndjson",
    columns: ["id", "name", "created_at", "updated_at"],
    order: ["id"],
    conflict: "id",
  },
  {
    // Itens das listas próprias (lido via junção com `lists`).
    table: "list_items",
    file: "list_items.ndjson",
    columns: ["id", "list_id", "media_type", "media_id", "added_at"],
    order: ["id"],
    conflict: "list_id,media_type,media_id",
  },
  {
    // Só avaliações do usuário não apagadas. Sem chave única confiável (colunas
    // anuláveis) — a restauração deduplica por chave natural no cliente.
    table: "reviews",
    file: "reviews.ndjson",
    columns: [
      "id",
      "media_type",
      "media_id",
      "season_number",
      "episode_number",
      "rating",
      "review_text",
      "contains_spoiler",
      "created_at",
      "updated_at",
    ],
    order: ["id"],
  },
];

export function specFor(table: string): TableSpec {
  const spec = TABLES.find((t) => t.table === table);
  if (!spec) throw new Error(`tabela desconhecida: ${table}`);
  return spec;
}
