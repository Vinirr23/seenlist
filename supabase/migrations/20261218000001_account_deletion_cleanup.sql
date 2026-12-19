-- =====================================================================
-- Premium — exclusão de conta: limpeza explícita de dados e referências.
--
-- Função chamada SOMENTE pela Edge Function `account-delete` (service_role),
-- depois do cancelamento da assinatura e da limpeza do Storage.
-- Cobre as decisões já aprovadas: B1, B2, NT1 e a remoção de
-- `premium_entitlements`. Tudo em UMA transação: qualquer falha de
-- verificação lança exceção e desfaz tudo (a conta continua intacta).
--
-- Colunas de `posts`/`post_comments` não existem nas migrations do
-- repositório (criadas pelo painel) — por isso são DESCOBERTAS em runtime
-- via pg_constraint; se não forem encontradas, a função aborta.
--
-- NÃO aplicar em produção sem autorização.
-- =====================================================================

create or replace function public.delete_account_data(p_uid uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_pc_post_col   text;   -- post_comments -> posts
  v_pc_parent_col text;   -- post_comments -> post_comments (resposta)
  v_comments      uuid[];
  v_post_comments uuid[];
  v_reviews       uuid[];
  v_lists         uuid[];
  v_posts         uuid[];
  v_feedback      uuid[];
  v_recs          uuid[];
  n_likes int := 0;
  n_notifs int := 0;
  n_reports int := 0;
  n_shadow int := 0;
  n_prem int := 0;
  left_likes int; left_notifs int; left_reports int;
  v_exists boolean;
begin
  if p_uid is null then
    raise exception 'delete_account_data: uid obrigatório';
  end if;

  -- idempotência: conta já inexistente → só varredura final
  select exists(select 1 from auth.users where id = p_uid) into v_exists;

  -- ---- descoberta de colunas de post_comments (nada assumido) ----------
  if to_regclass('public.post_comments') is not null and to_regclass('public.posts') is not null then
    select a.attname into v_pc_post_col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and array_length(c.conkey,1) = 1
       and c.conrelid = 'public.post_comments'::regclass
       and c.confrelid = 'public.posts'::regclass
     limit 1;
    if v_pc_post_col is null then
      raise exception 'delete_account_data: FK post_comments->posts não encontrada; abortado sem alterações';
    end if;
    select a.attname into v_pc_parent_col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and array_length(c.conkey,1) = 1
       and c.conrelid = 'public.post_comments'::regclass
       and c.confrelid = 'public.post_comments'::regclass
     limit 1;
  end if;

  -- ---- conteúdo que será removido pelo CASCADE de auth.users -----------
  select coalesce(array_agg(id), '{}') into v_reviews from public.reviews where user_id = p_uid;
  select coalesce(array_agg(id), '{}') into v_lists   from public.lists   where user_id = p_uid;

  -- comentários: os do usuário + descendentes (parent_comment_id cascade)
  with recursive t as (
    select id from public.comments where user_id = p_uid
    union
    select c.id from public.comments c join t on c.parent_comment_id = t.id
  )
  select coalesce(array_agg(id), '{}') into v_comments from t;

  if v_pc_post_col is not null then
    select coalesce(array_agg(id), '{}') into v_posts from public.posts where user_id = p_uid;
    if v_pc_parent_col is not null then
      execute format($q$
        with recursive t as (
          select id from public.post_comments
           where user_id = $1 or %1$I = any($2)
          union
          select c.id from public.post_comments c join t on c.%2$I = t.id
        ) select coalesce(array_agg(id), '{}') from t
      $q$, v_pc_post_col, v_pc_parent_col)
      into v_post_comments using p_uid, v_posts;
    else
      execute format($q$
        select coalesce(array_agg(id), '{}') from public.post_comments
         where user_id = $1 or %1$I = any($2)
      $q$, v_pc_post_col)
      into v_post_comments using p_uid, v_posts;
    end if;
  else
    v_posts := '{}'; v_post_comments := '{}';
  end if;

  if to_regclass('public.user_feedback') is not null then
    select coalesce(array_agg(id), '{}') into v_feedback from public.user_feedback where user_id = p_uid;
  else v_feedback := '{}'; end if;
  if to_regclass('public.recommendations') is not null then
    select coalesce(array_agg(id), '{}') into v_recs from public.recommendations
     where sender_id = p_uid or recipient_id = p_uid;
  else v_recs := '{}'; end if;

  -- ---- B2: referências polimórficas ao conteúdo removido ---------------
  -- NT1: NUNCA apagar notificações de terceiros por actor_id.
  delete from public.likes where
       (target_type = 'comment'      and target_id = any(v_comments))
    or (target_type = 'review'       and target_id = any(v_reviews))
    or (target_type = 'list'         and target_id = any(v_lists))
    or (target_type = 'post'         and target_id = any(v_posts))
    or (target_type = 'post_comment' and target_id = any(v_post_comments));
  get diagnostics n_likes = row_count;

  delete from public.notifications where
       (target_type = 'comment'        and target_id = any(v_comments))
    or (target_type = 'review'         and target_id = any(v_reviews))
    or (target_type = 'list'           and target_id = any(v_lists))
    or (target_type = 'post'           and target_id = any(v_posts))
    or (target_type = 'post_comment'   and target_id = any(v_post_comments))
    or (target_type = 'user_feedback'  and target_id = any(v_feedback))
    or (target_type = 'recommendation' and target_id = any(v_recs));
  get diagnostics n_notifs = row_count;

  delete from public.content_reports where
       (target_type = 'comment' and target_id = any(v_comments))
    or (target_type = 'review'  and target_id = any(v_reviews));
  get diagnostics n_reports = row_count;

  -- ---- B1 + Premium ----------------------------------------------------
  if to_regclass('public.shadow_diff') is not null then
    delete from public.shadow_diff where user_id = p_uid;
    get diagnostics n_shadow = row_count;
  end if;

  delete from public.premium_entitlements where user_id = p_uid;
  get diagnostics n_prem = row_count;

  -- ---- a conta (CASCADE leva o restante; actor_id vira NULL) -----------
  if v_exists then
    delete from auth.users where id = p_uid;
  end if;

  -- ---- varredura final + verificação (anti-join) -----------------------
  select count(*) into left_likes from public.likes l where
       (l.target_type = 'comment' and l.target_id = any(v_comments))
    or (l.target_type = 'review'  and l.target_id = any(v_reviews))
    or (l.target_type = 'list'    and l.target_id = any(v_lists))
    or (l.target_type = 'post'    and l.target_id = any(v_posts))
    or (l.target_type = 'post_comment' and l.target_id = any(v_post_comments));
  select count(*) into left_notifs from public.notifications n where
       (n.target_type = 'comment' and n.target_id = any(v_comments))
    or (n.target_type = 'review'  and n.target_id = any(v_reviews))
    or (n.target_type = 'list'    and n.target_id = any(v_lists))
    or (n.target_type = 'post'    and n.target_id = any(v_posts))
    or (n.target_type = 'post_comment' and n.target_id = any(v_post_comments))
    or (n.target_type = 'user_feedback' and n.target_id = any(v_feedback))
    or (n.target_type = 'recommendation' and n.target_id = any(v_recs));
  select count(*) into left_reports from public.content_reports r where
       (r.target_type = 'comment' and r.target_id = any(v_comments))
    or (r.target_type = 'review'  and r.target_id = any(v_reviews));

  if left_likes + left_notifs + left_reports > 0
     or exists(select 1 from auth.users where id = p_uid)
     or exists(select 1 from public.premium_entitlements where user_id = p_uid) then
    raise exception 'delete_account_data: verificação final falhou (likes=%, notifications=%, reports=%)',
      left_likes, left_notifs, left_reports;
  end if;

  return jsonb_build_object(
    'likes', n_likes, 'notifications', n_notifs, 'content_reports', n_reports,
    'shadow_diff', n_shadow, 'premium_entitlements', n_prem
  );
end;
$$;

revoke all on function public.delete_account_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_account_data(uuid) to service_role;
