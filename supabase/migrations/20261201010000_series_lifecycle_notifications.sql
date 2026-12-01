-- =====================================================================
-- Notificação de série renovada / cancelada — migration (2026-12-01).
-- Decisões do usuário: roda dentro de `check-new-releases`; "renovada" =
-- número de temporadas do TMDB subiu; "cancelada" = status Canceled;
-- recebem quem tem a série em watching / up_to_date / paused; um único
-- interruptor de preferência.
--
-- Mudanças, todas idempotentes:
--   1. Tabela `series_lifecycle_watch` — retrato por série (status e nº de
--      temporadas do TMDB). Só a Edge Function (service role) acessa: RLS
--      ligada, SEM policy.
--   2. `series_renewed` e `series_canceled` entram em
--      `notifications_type_check` (lista medida em produção em 2026-12-01,
--      já com `movie_release`, + 2 tipos novos).
--   3. Coluna `series_lifecycle` em `notification_preferences` (padrão ligado).
--
-- Nada aqui altera dados existentes. `target_type`/`target_media_type` já
-- aceitam 'series'; `target_season_number` não tem CHECK — a função usa
-- season = -2 (cancelada) e -3 (renovada) como marcadores de dedup.
-- =====================================================================

create table if not exists public.series_lifecycle_watch (
  series_id integer primary key,
  title text,
  status text,
  number_of_seasons integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.series_lifecycle_watch enable row level security;
revoke all on public.series_lifecycle_watch from anon, authenticated;

alter table public.notifications
  drop constraint if exists notifications_type_check;
alter table public.notifications
  add constraint notifications_type_check
  check (type = any (array[
    'comment_reply', 'comment_like', 'review_like', 'episode_new', 'season_premiere',
    'recommendation', 'new_follower', 'feedback_reply', 'week_review', 'post_like',
    'new_feedback', 'verified_badge', 'verified_badge_granted', 'list_coowner_invite',
    'list_coowner_accepted', 'list_coowner_declined', 'list_coowner_removed',
    'list_coowner_left', 'whats_new', 'movie_release',
    'series_renewed', 'series_canceled'
  ]));

alter table public.notification_preferences
  add column if not exists series_lifecycle boolean not null default true;

notify pgrst, 'reload schema';
