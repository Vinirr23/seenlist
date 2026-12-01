-- =====================================================================
-- Notificação de estreia de filme no cinema (Brasil) — Fase 1, migration.
-- Aprovado em 2026-12-01: marcos 7 dias / 1 dia / hoje; só "Quero ver";
-- só estreia ampla (TMDB tipo 3) no Brasil; tabela própria (P3).
--
-- Três mudanças, todas idempotentes:
--   1. Tabela `movie_release_watch` — guarda, por filme, a data de estreia
--      ampla no Brasil e quando reconsultar o TMDB. Só a Edge Function
--      (service role) acessa: RLS ligada, SEM policy.
--   2. `movie_release` entra em `notifications_type_check` (lista atual
--      medida em produção em 2026-12-01 + 1 tipo novo).
--   3. Coluna `movie_release` em `notification_preferences` (padrão ligado,
--      igual a episode_new / season_premiere).
--
-- Nada aqui altera dados existentes. `target_type`/`target_media_type`
-- já aceitam 'movie' (checado em produção); `target_season_number` não
-- tem CHECK — a Edge Function usa season = -1 como marcador de filme.
-- =====================================================================

create table if not exists public.movie_release_watch (
  movie_id integer primary key,
  title text,
  br_theatrical_date date,
  state text not null default 'pending'
    check (state in ('pending', 'scheduled', 'released', 'no_br_date', 'gone')),
  checked_at timestamptz,
  next_check_on date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists movie_release_watch_next_check_idx
  on public.movie_release_watch (next_check_on)
  where state in ('pending', 'scheduled', 'no_br_date');

alter table public.movie_release_watch enable row level security;
revoke all on public.movie_release_watch from anon, authenticated;

alter table public.notifications
  drop constraint if exists notifications_type_check;
alter table public.notifications
  add constraint notifications_type_check
  check (type = any (array[
    'comment_reply', 'comment_like', 'review_like', 'episode_new', 'season_premiere',
    'recommendation', 'new_follower', 'feedback_reply', 'week_review', 'post_like',
    'new_feedback', 'verified_badge', 'verified_badge_granted', 'list_coowner_invite',
    'list_coowner_accepted', 'list_coowner_declined', 'list_coowner_removed',
    'list_coowner_left', 'whats_new', 'movie_release'
  ]));

alter table public.notification_preferences
  add column if not exists movie_release boolean not null default true;

notify pgrst, 'reload schema';
