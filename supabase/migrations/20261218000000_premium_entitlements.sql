-- SeenList Premium — estrutura do servidor (Fase de implementação, 2026-12-18)
--
-- PREPARADA, NÃO APLICADA. Nenhuma migration foi executada em produção.
-- Aplicar só com autorização explícita (supabase db push / SQL Editor).
--
-- Regras (planejamento v3.8):
--   * Supabase é a FONTE ÚNICA do status Premium.
--   * O cliente NUNCA escreve nestas tabelas: só `service_role` (Edge
--     Functions `iap-verify` / `iap-notify`) executa a função de escrita.
--   * Propriedade permanente (D2): uma assinatura pertence à conta
--     Supabase que a comprou primeiro; não há transferência.
--   * PK (platform, store_ref): Apple = originalTransactionId,
--     Google = purchaseToken.
--   * `user_id` SEM foreign key para `auth.users` de propósito: a exclusão
--     de conta não deve ser bloqueada nem apagar em cascata o registro
--     financeiro da assinatura. O tratamento da linha na exclusão de conta
--     (estados de exclusão aprovados) fica para a rotina de exclusão.

create table if not exists public.premium_entitlements (
  platform            text        not null check (platform in ('apple', 'google')),
  store_ref           text        not null,
  user_id             uuid        not null,
  product_id          text        not null,
  plan                text        not null check (plan in ('monthly', 'annual')),
  status              text        not null check (status in (
                        'active',        -- vigente
                        'grace',         -- falha de cobrança, período de carência (mantém acesso)
                        'billing_retry', -- em nova tentativa de cobrança (sem acesso)
                        'paused',        -- Google: pausada (sem acesso)
                        'pending',       -- compra pendente (sem acesso)
                        'expired',
                        'revoked',
                        'refunded')),
  expires_at          timestamptz,
  auto_renew          boolean     not null default false,
  environment         text        not null default 'production'
                        check (environment in ('production', 'sandbox')),
  latest_transaction  text,
  last_event_at       timestamptz not null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  primary key (platform, store_ref)
);

create index if not exists premium_entitlements_user_idx
  on public.premium_entitlements (user_id);
create index if not exists premium_entitlements_reconcile_idx
  on public.premium_entitlements (status, expires_at);

-- Idempotência de notificações (Apple notificationUUID / Google messageId).
create table if not exists public.premium_notification_log (
  id          text        primary key,
  platform    text        not null check (platform in ('apple', 'google')),
  received_at timestamptz not null default now(),
  outcome     text
);

alter table public.premium_entitlements   enable row level security;
alter table public.premium_notification_log enable row level security;

-- Leitura: cada usuário só vê as próprias linhas. Sem política de
-- INSERT/UPDATE/DELETE: o cliente não consegue conceder nem alterar Premium.
drop policy if exists premium_entitlements_select_own on public.premium_entitlements;
create policy premium_entitlements_select_own
  on public.premium_entitlements
  for select
  to authenticated
  using (user_id = auth.uid());

revoke all on public.premium_entitlements     from anon, authenticated;
revoke all on public.premium_notification_log from anon, authenticated;
grant select on public.premium_entitlements to authenticated;

-- ---------------------------------------------------------------
-- is_premium(): status Premium do usuário autenticado.
-- Acesso = status 'active' ou 'grace' E (sem validade OU validade futura).
-- ---------------------------------------------------------------
create or replace function public.premium_entitled_for(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.premium_entitlements e
     where e.user_id = p_user_id
       and e.status in ('active', 'grace')
       and (e.expires_at is null or e.expires_at > now())
  );
$$;

-- Versão com parâmetro: SÓ service_role (evita consultar o status de terceiros).
revoke all on function public.premium_entitled_for(uuid) from public, anon, authenticated;
grant execute on function public.premium_entitled_for(uuid) to service_role;

create or replace function public.is_premium()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
           when auth.uid() is null then false
           else public.premium_entitled_for(auth.uid())
         end;
$$;

revoke all on function public.is_premium() from public, anon;
grant execute on function public.is_premium() to authenticated, service_role;

-- ---------------------------------------------------------------
-- premium_apply_event(): escrita atômica e idempotente.
--
-- Resultados: inserted | updated | noop_same | noop_older |
--             conflict_owner | tie_needs_reconcile | owner_not_found
--
--  * p_user_id NOT NULL  -> vem do iap-verify (usuário autenticado);
--                           pode criar a linha (p_allow_create = true).
--  * p_user_id NULL      -> vem de notificação/reconciliação; NUNCA cria
--                           vínculo (notificações não criam link).
-- ---------------------------------------------------------------
create or replace function public.premium_apply_event(
  p_platform       text,
  p_store_ref      text,
  p_user_id        uuid,
  p_product_id     text,
  p_plan           text,
  p_status         text,
  p_expires_at     timestamptz,
  p_auto_renew     boolean,
  p_environment    text,
  p_transaction    text,
  p_event_at       timestamptz,
  p_allow_create   boolean
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  cur public.premium_entitlements%rowtype;
begin
  select * into cur
    from public.premium_entitlements
   where platform = p_platform and store_ref = p_store_ref
   for update;

  if not found then
    if p_user_id is null or not p_allow_create then
      return 'owner_not_found';
    end if;

    insert into public.premium_entitlements as e (
      platform, store_ref, user_id, product_id, plan, status, expires_at,
      auto_renew, environment, latest_transaction, last_event_at)
    values (
      p_platform, p_store_ref, p_user_id, p_product_id, p_plan, p_status,
      p_expires_at, p_auto_renew, p_environment, p_transaction, p_event_at)
    on conflict (platform, store_ref) do nothing;

    if found then
      return 'inserted';
    end if;

    -- Corrida: outra requisição inseriu entre o SELECT e o INSERT. Relê com trava.
    select * into cur
      from public.premium_entitlements
     where platform = p_platform and store_ref = p_store_ref
     for update;
  end if;

  -- Propriedade permanente (D2): outro usuário tentando assumir uma
  -- assinatura que já tem dono.
  if p_user_id is not null and cur.user_id <> p_user_id then
    return 'conflict_owner';
  end if;

  if p_event_at < cur.last_event_at then
    return 'noop_older';
  end if;

  if p_event_at = cur.last_event_at then
    if cur.status = p_status
       and cur.expires_at is not distinct from p_expires_at
       and cur.auto_renew = p_auto_renew
       and cur.product_id = p_product_id then
      return 'noop_same';
    end if;
    return 'tie_needs_reconcile';
  end if;

  update public.premium_entitlements
     set product_id         = p_product_id,
         plan               = p_plan,
         status             = p_status,
         expires_at         = p_expires_at,
         auto_renew         = p_auto_renew,
         environment        = p_environment,
         latest_transaction = p_transaction,
         last_event_at      = p_event_at,
         updated_at         = now()
   where platform = p_platform and store_ref = p_store_ref;

  return 'updated';
end;
$$;

revoke all on function public.premium_apply_event(
  text, text, uuid, text, text, text, timestamptz, boolean, text, text, timestamptz, boolean)
  from public, anon, authenticated;
grant execute on function public.premium_apply_event(
  text, text, uuid, text, text, text, timestamptz, boolean, text, text, timestamptz, boolean)
  to service_role;

-- Dono de uma assinatura (para P1: o identificador do Google pertence a
-- outra conta existente?). Só service_role.
create or replace function public.premium_user_exists(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (select 1 from auth.users where id = p_user_id);
$$;

revoke all on function public.premium_user_exists(uuid) from public, anon, authenticated;
grant execute on function public.premium_user_exists(uuid) to service_role;
