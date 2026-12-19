-- SeenList Premium — selo azul de verificação como benefício (regra aprovada 2026-12-19)
--
-- PREPARADA, NÃO APLICADA. Aplicar em produção só com autorização explícita.
--
-- Regras (opção 1 aprovada pelo usuário):
--   * Selos MANUAIS (os 99 azuis dos primeiros usuários, o dourado e qualquer
--     concessão avulsa por SQL) são PERMANENTES: nenhuma lógica do Premium os
--     altera ou remove.
--   * O Premium só CONCEDE `blue` a quem não tem selo e só REMOVE o selo que ele
--     mesmo concedeu (`verified_source = 'premium'`).
--   * O selo some quando o ACESSO termina de verdade (fim do período pago,
--     expiração, reembolso/revogação). Cancelar a renovação NÃO remove: o acesso
--     vale até o fim do período (mesma regra de `premium_entitled_for`).
--   * Quem é fundador e assina Premium continua com o selo manual, mesmo depois
--     que a assinatura acabar.
--   * Qualquer alteração manual de `verified_tier` (SQL do painel / service_role)
--     vira origem 'manual' automaticamente — o processo manual de hoje continua
--     igual (basta `update ... set verified_tier = ...`).
--   * O cliente (usuário autenticado pela API) NÃO pode alterar `verified_tier`
--     nem `verified_source`.
--
-- Nenhuma mudança no app/site: ambos já leem `verified_tier`.

-- 1) Coluna de origem -------------------------------------------------
alter table public.profiles
  add column if not exists verified_source text;

alter table public.profiles
  drop constraint if exists profiles_verified_source_check;
alter table public.profiles
  add constraint profiles_verified_source_check
  check (verified_source is null or verified_source in ('manual', 'premium'));

comment on column public.profiles.verified_source is
  'Origem do selo em verified_tier: ''manual'' (permanente, concedido por SQL) ou ''premium'' (concedido enquanto o Premium estiver ativo). Null quando não há selo.';

-- 2) Backfill: todo selo que existe hoje é manual e permanente ----------
-- (o gatilho abaixo é criado DEPOIS, para não interferir neste update)
update public.profiles
   set verified_source = 'manual'
 where verified_tier is not null
   and verified_source is null;

-- 3) Gatilho de guarda e normalização ---------------------------------
-- * Cliente autenticado não pode mexer em verified_tier / verified_source.
-- * Fora da rotina do Premium, toda mudança de verified_tier fica 'manual'
--   (ou sem origem, se o selo for removido).
create or replace function public.profiles_verified_guard()
returns trigger
language plpgsql
as $$
declare
  old_tier   text := null;
  old_source text := null;
begin
  if tg_op = 'UPDATE' then
    old_tier   := old.verified_tier;
    old_source := old.verified_source;
  end if;

  if new.verified_tier is not distinct from old_tier
     and new.verified_source is not distinct from old_source then
    return new;
  end if;

  if coalesce(auth.role(), '') = 'authenticated' then
    raise exception 'verified_tier e verified_source não podem ser alterados pelo cliente'
      using errcode = '42501';
  end if;

  if coalesce(current_setting('seenlist.badge_sync', true), '') = 'on' then
    return new; -- rotina do Premium: respeita a origem que ela definiu
  end if;

  if new.verified_tier is null then
    new.verified_source := null;
  else
    new.verified_source := 'manual';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_verified_guard on public.profiles;
create trigger trg_profiles_verified_guard
  before insert or update of verified_tier, verified_source on public.profiles
  for each row execute function public.profiles_verified_guard();

-- 4) Sincronização por usuário ----------------------------------------
create or replace function public.premium_sync_verified_badge(p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  cur_tier     text;
  cur_source   text;
  has_access   boolean;
  result       text := 'noop';
begin
  select verified_tier, verified_source
    into cur_tier, cur_source
    from public.profiles
   where user_id = p_user_id
   for update;

  if not found then
    return 'no_profile';
  end if;

  has_access := public.premium_entitled_for(p_user_id);

  perform set_config('seenlist.badge_sync', 'on', true);

  if has_access and cur_tier is null then
    update public.profiles
       set verified_tier = 'blue', verified_source = 'premium'
     where user_id = p_user_id;
    result := 'granted';
  elsif (not has_access) and cur_source = 'premium' then
    update public.profiles
       set verified_tier = null, verified_source = null
     where user_id = p_user_id;
    result := 'revoked';
  end if;

  perform set_config('seenlist.badge_sync', 'off', true);
  return result;
end;
$$;

revoke all on function public.premium_sync_verified_badge(uuid) from public, anon, authenticated;
grant execute on function public.premium_sync_verified_badge(uuid) to service_role;

-- 5) Gatilho: qualquer mudança de assinatura resincroniza o dono -------
create or replace function public.premium_entitlements_sync_badge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.premium_sync_verified_badge(new.user_id);
  return new;
end;
$$;

revoke all on function public.premium_entitlements_sync_badge() from public, anon, authenticated;

drop trigger if exists trg_premium_entitlements_sync_badge on public.premium_entitlements;
create trigger trg_premium_entitlements_sync_badge
  after insert or update of status, expires_at on public.premium_entitlements
  for each row execute function public.premium_entitlements_sync_badge();

-- 6) Varredura periódica (fim do período sem nenhum evento da loja) ------
create or replace function public.premium_sync_all_verified_badges()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  granted int := 0;
  revoked int := 0;
  outcome text;
begin
  -- Quem tem selo do Premium: confere se o acesso continua.
  for r in select user_id from public.profiles where verified_source = 'premium' loop
    outcome := public.premium_sync_verified_badge(r.user_id);
    if outcome = 'revoked' then revoked := revoked + 1; end if;
  end loop;

  -- Quem tem acesso e ainda está sem selo (ex.: carência, evento perdido).
  for r in
    select distinct e.user_id
      from public.premium_entitlements e
      join public.profiles p on p.user_id = e.user_id
     where e.status in ('active', 'grace')
       and (e.expires_at is null or e.expires_at > now())
       and p.verified_tier is null
  loop
    outcome := public.premium_sync_verified_badge(r.user_id);
    if outcome = 'granted' then granted := granted + 1; end if;
  end loop;

  return jsonb_build_object('granted', granted, 'revoked', revoked);
end;
$$;

revoke all on function public.premium_sync_all_verified_badges() from public, anon, authenticated;
grant execute on function public.premium_sync_all_verified_badges() to service_role;

-- 7) Agendamento: a cada hora, no minuto 17 (só SQL, sem chamada HTTP) -----
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'premium-badge-sync';
    perform cron.schedule('premium-badge-sync', '17 * * * *', 'select public.premium_sync_all_verified_badges();');
  else
    raise notice 'pg_cron não está instalado: agende premium_sync_all_verified_badges() manualmente.';
  end if;
end $$;

notify pgrst, 'reload schema';
