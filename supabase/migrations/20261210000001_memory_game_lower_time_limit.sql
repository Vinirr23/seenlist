-- SeenList — Jogo da memória: afrouxa o limite de tempo do anti-trapaça
--
-- Reportado (2026-12-10): partida de 10 jogadas terminada em menos de 7 s foi
-- recusada ("Esta partida não entrou no ranking") — o limite era 700 ms por
-- jogada, estimativa minha, apertada pra quem lembra das posições. Agora 400 ms
-- por jogada (10 jogadas → mínimo 4 s). Só troca o corpo de
-- `submit_memory_game`; assinatura, tabelas e permissões não mudam.

-- Fim da partida. Rejeita jogada impossível (menos de 6) e envio instantâneo
--    (menos de 400 ms por jogada — era 700, apertado demais: uma partida de 10
--    jogadas terminada em menos de 7 s era recusada). A sessão é consumida: não
--    dá pra reenviar o mesmo início várias vezes.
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
     or v_elapsed_ms < p_moves * 400 then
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

revoke all on function public.submit_memory_game(integer) from public;
grant execute on function public.submit_memory_game(integer) to authenticated;

notify pgrst, 'reload schema';
