-- External sandbox evidence is separate from manually simulated payment_test_*.
begin;
create role gc_payment_sandbox_api nologin noinherit nobypassrls;
grant usage on schema gc_private to gc_payment_sandbox_api;
create table gc_private.mp_oauth_states (
 state_hash text primary key check(state_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid not null references public.gc_workspace_settings,
 actor_id uuid not null references auth.users,
 verifier_ciphertext text not null,
 expires_at timestamptz not null,
 consumed_at timestamptz
);
create table gc_private.mp_test_sellers (
 tenant_id uuid primary key references public.gc_workspace_settings,
 seller_id text not null unique check(seller_id ~ '^[0-9]{1,20}$'),
 grant_ciphertext text not null,
 expires_at timestamptz not null,
 connected_by uuid not null references auth.users,
 active boolean not null default true,
 updated_at timestamptz not null default clock_timestamp()
);
alter table gc_private.payment_test_intents add constraint mp_sandbox_source_identity unique(id,tenant_id,circuit);
create table gc_private.mp_sandbox_attempts (
 intent_id uuid primary key,
 tenant_id uuid not null references public.gc_workspace_settings,
 circuit text not null check(circuit in ('platform','merchant')),
 seller_id text not null check(seller_id ~ '^[0-9]{1,20}$'),
 application_id text not null check(application_id ~ '^[0-9]{1,20}$'),
 kind text not null check(kind in ('subscription','order','service')),
 amount_minor bigint not null check(amount_minor between 1 and 1000000000000),
 currency text not null check(currency='ARS'),
 concept text not null,
 payer_email text not null,
 attempt_state text not null check(attempt_state in ('sending','uncertain','created')),
 provider_id text unique,
 provider_status text,
 provider_updated_at timestamptz,
 checkout_url text,
 actor_id uuid not null references auth.users,
 created_at timestamptz not null default clock_timestamp(),
 check((circuit='platform' and kind='subscription') or (circuit='merchant' and kind in ('order','service'))),
 foreign key(intent_id,tenant_id,circuit) references gc_private.payment_test_intents(id,tenant_id,circuit),
 check((attempt_state='created')=(provider_id is not null))
);
-- Never open a second subscription agreement automatically for a tenant.
create unique index mp_sandbox_one_subscription on gc_private.mp_sandbox_attempts(tenant_id) where kind='subscription';
create table gc_private.mp_sandbox_recurring_payments (
 provider_id text primary key,
 intent_id uuid not null references gc_private.mp_sandbox_attempts,
 provider_status text not null,
 provider_updated_at timestamptz not null,
 recorded_at timestamptz not null default clock_timestamp()
);
create table gc_private.mp_sandbox_deliveries (
 circuit text not null check(circuit in ('platform','merchant')),
 request_id text not null,
 resource_id text not null,
 topic text not null,
 received_at timestamptz not null default clock_timestamp(),
 primary key(circuit,request_id)
);
do $$ declare rel text; begin
 foreach rel in array array['mp_oauth_states','mp_test_sellers','mp_sandbox_attempts','mp_sandbox_recurring_payments','mp_sandbox_deliveries'] loop
  execute format('alter table gc_private.%I enable row level security',rel);
  execute format('revoke all on gc_private.%I from public,anon,authenticated,gc_api',rel);
  execute format('create policy sandbox_backend on gc_private.%I to gc_payment_sandbox_api using (true) with check (true)',rel);
  execute format('grant select,insert,update on gc_private.%I to gc_payment_sandbox_api',rel);
 end loop;
end $$;
-- The role is a trusted server boundary; never granted to anon/authenticated or gc_api.
-- Caller identity is exclusively supplied by the server after Supabase Auth getUser.
create function gc_private.mp_sandbox_authorize(p_actor uuid,p_tenant uuid,p_circuit text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if p_actor is null or p_tenant is null then raise exception 'Access denied' using errcode='42501'; end if;
 if p_circuit='platform' then
  perform 1 from gc_private.platform_staff where user_id=p_actor and active and role='platform_admin' for share;
  if not found then raise exception 'Access denied' using errcode='42501'; end if;
  perform 1 from public.gc_workspace_settings where tenant_id=p_tenant for update;
 elsif p_circuit='merchant' then
  if not exists(select 1 from public.gc_memberships where user_id=p_actor and tenant_id=p_tenant and active and role='admin') then
   raise exception 'Access denied' using errcode='42501'; end if;
  perform 1 from public.gc_workspace_settings where tenant_id=p_tenant for update;
  perform 1 from public.gc_memberships where user_id=p_actor and tenant_id=p_tenant and active and role='admin' for share;
 else raise exception 'Access denied' using errcode='42501'; end if;
 if not found then raise exception 'Access denied' using errcode='42501'; end if;
end $$;
create function gc_private.mp_sandbox_intent(p_actor uuid,p_tenant uuid,p_intent uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i gc_private.payment_test_intents;
begin
 select * into i from gc_private.payment_test_intents where id=p_intent and tenant_id=p_tenant;
 if not found then raise exception 'Access denied' using errcode='42501'; end if;
 perform gc_private.mp_sandbox_authorize(p_actor,p_tenant,i.circuit);
 -- Never reconcile an external provider into the simulated ledger.
 -- This is a read-only snapshot of a separately created, pending synthetic request.
 select * into i from gc_private.payment_test_intents where id=p_intent and tenant_id=p_tenant for share;
 if not found or i.status<>'pending' then raise exception 'Not a pending synthetic intent' using errcode='22023'; end if;
 return to_jsonb(i)-'created_by';
end $$;
revoke all on function gc_private.mp_sandbox_authorize(uuid,uuid,text),gc_private.mp_sandbox_intent(uuid,uuid,uuid)
 from public,anon,authenticated,gc_api;
grant execute on function gc_private.mp_sandbox_authorize(uuid,uuid,text),gc_private.mp_sandbox_intent(uuid,uuid,uuid) to gc_payment_sandbox_api;
commit;
