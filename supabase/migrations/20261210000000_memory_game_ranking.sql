-- SeenList — Jogo da memória: ranking global Top 10
--
-- Decisões do usuário (2026-12-10): ranking GLOBAL, ordenado por MENOS JOGADAS
-- (empate: quem fez primeiro), 1 linha por usuário (melhor resultado), só
-- usuário logado entra, nome de usuário + foto, anti-trapaça B (servidor
-- confere o tempo da partida) e perfis que NÃO são públicos aparecem como
-- "Jogador anônimo" (username/avatar vêm NULL e o app mostra o texto).
--
-- Mesmo padrão de `user_achievements`: tabelas com RLS ligado e SEM policy
-- pro cliente — só as funções SECURITY DEFINER abaixo leem/gravam.

-- 1) Melhor resultado de cada usuário
create table if not exists public.memory_game_scores (
  user_id uuid primary key references auth.users (id) on delete cascade,
  best_moves integer not null check (best_moves between 6 and 500),
  achieved_at timestamptz not null default now()
);

create index if not exists memory_game_scores_rank_idx
  on public.memory_game_scores (best_moves, achieved_at);

-- 2) Partida em andamento (uma por usuário) — só pra medir o tempo no servidor
create table if not exists public.memory_game_sessions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  started_at timestamptz not null default now()
);

alter table public.memory_game_scores enable row level security;
alter table public.memory_game_sessions enable row level security;
-- Sem policies de propósito: o cliente nunca lê nem grava direto.

-- 3) Início da partida
create or replace function public.start_memory_game()
returns void
language plpgsql
volatile
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null then
    return;
  end if;
  insert into public.memory_game_sessions (user_id, started_at)
  values (auth.uid(), now())
  on conflict (user_id) do update set started_at = excluded.started_at;
end;
$function$;

-- 4) Fim da partida. Rejeita jogada impossível (menos de 6) e partida rápida
--    demais (menos de 700 ms por jogada). A sessão é consumida: não dá pra
--    reenviar o mesmo início várias vezes.
create or replace function public.submit_memory_game(p_moves integer)
returns table(accepted boolean, is_record boolean, best_moves integer, rank_position bigint)
language plpgsql
volatile
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_started timestamptz;
  v_elapsed_ms numeric;
  v_prev integer;
  v_best integer;
  v_record boolean := false;
begin
  if v_uid is null then
    return query select false, false, null::integer, null::bigint;
    return;
  end if;

  delete from public.memory_game_sessions
   where user_id = v_uid
  returning started_at into v_started;

  v_elapsed_ms := case when v_started is null then null
                       else extract(epoch from (now() - v_started)) * 1000 end;

  if p_moves is null or p_moves < 6 or p_moves > 500
     or v_started is null
     or v_elapsed_ms < p_moves * 700 then
    -- partida inválida: não grava, mas devolve o estado atual do usuário
    select s.best_moves into v_best from public.memory_game_scores s where s.user_id = v_uid;
    return query
      select false, false, v_best,
        case when v_best is null then null else (
          select 1 + count(*) from public.memory_game_scores o
           where o.best_moves < v_best
              or (o.best_moves = v_best and o.achieved_at < (select achieved_at from public.memory_game_scores where user_id = v_uid))
        ) end;
    return;
  end if;

  select s.best_moves into v_prev from public.memory_game_scores s where s.user_id = v_uid;

  if v_prev is null or p_moves < v_prev then
    insert into public.memory_game_scores (user_id, best_moves, achieved_at)
    values (v_uid, p_moves, now())
    on conflict (user_id) do update
      set best_moves = excluded.best_moves, achieved_at = excluded.achieved_at;
    v_record := true;
    v_best := p_moves;
  else
    v_best := v_prev;
  end if;

  return query
    select true, v_record, v_best,
      (select 1 + count(*) from public.memory_game_scores o
        where o.best_moves < v_best
           or (o.best_moves = v_best and o.achieved_at < (select achieved_at from public.memory_game_scores where user_id = v_uid)));
end;
$function$;

-- 5) Ranking: Top 10 + a linha do próprio usuário quando está fora do Top 10.
--    Perfil que não é 'public' sai com username/avatar NULL (o app mostra
--    "Jogador anônimo"). A linha do próprio usuário sempre mostra o próprio nome.
--    Não devolve user_id de ninguém.
create or replace function public.get_memory_ranking()
returns table(rank_position bigint, username text, avatar_url text, best_moves integer, is_me boolean)
language sql
stable
security definer
set search_path to 'public'
as $function$
  with ranked as (
    select s.user_id, s.best_moves,
           row_number() over (order by s.best_moves, s.achieved_at, s.user_id) as pos
      from public.memory_game_scores s
  )
  select r.pos,
         case when r.user_id = auth.uid() or p.profile_visibility = 'public' then p.username end,
         case when r.user_id = auth.uid() or p.profile_visibility = 'public' then p.avatar_url end,
         r.best_moves,
         (r.user_id = auth.uid())
    from ranked r
    left join public.profiles p on p.user_id = r.user_id
   where r.pos <= 10 or r.user_id = auth.uid()
   order by r.pos;
$function$;

revoke all on function public.start_memory_game() from public;
revoke all on function public.submit_memory_game(integer) from public;
revoke all on function public.get_memory_ranking() from public;
grant execute on function public.start_memory_game() to authenticated;
grant execute on function public.submit_memory_game(integer) to authenticated;
grant execute on function public.get_memory_ranking() to authenticated;

notify pgrst, 'reload schema';
