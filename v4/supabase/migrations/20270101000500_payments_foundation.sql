-- Test-only ledger. No processor credentials, money movement or entitlement writes.
begin;
create table gc_private.payment_test_connections (
  tenant_id uuid primary key references public.gc_workspace_settings(tenant_id),
  connected boolean not null,
  version integer not null default 1,
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default clock_timestamp()
);
create table gc_private.payment_test_connection_events (
  tenant_id uuid not null references gc_private.payment_test_connections,
  version integer not null, connected boolean not null,
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,version)
);
create table gc_private.payment_test_intents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.gc_workspace_settings(tenant_id),
  circuit text not null check(circuit in ('platform','merchant')),
  kind text not null check(kind in ('subscription','service','order')),
  reference text not null check(length(btrim(reference)) between 1 and 100),
  concept text not null check(length(btrim(concept)) between 1 and 160),
  amount_minor bigint not null check(amount_minor between 1 and 1000000000000),
  currency text not null default 'ARS' check(currency='ARS'),
  license_version integer, plan_code text, plan_version integer,
  billing_month date, deal_id uuid,
  status text not null default 'pending' check(status in ('pending','approved','rejected','refunded')),
  version integer not null default 1,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  unique(tenant_id,circuit,reference),
  foreign key(plan_code,plan_version) references gc_private.commercial_plans,
  foreign key(tenant_id,deal_id) references gc_private.deals,
  check((kind='subscription' and circuit='platform' and license_version is not null
    and plan_code is not null and plan_version is not null and billing_month is not null
    and extract(day from billing_month)=1 and deal_id is null)
    or (kind<>'subscription' and license_version is null and plan_code is null and plan_version is null
    and billing_month is null and (circuit='merchant' or deal_id is null)))
);
create unique index payment_test_one_cycle on gc_private.payment_test_intents(tenant_id,billing_month)
  where kind='subscription';
create table gc_private.payment_test_events (
  intent_id uuid not null references gc_private.payment_test_intents,
  version integer not null, previous_status text, status text not null,
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(intent_id,version)
);
alter table gc_private.payment_test_connections enable row level security;
alter table gc_private.payment_test_connection_events enable row level security;
alter table gc_private.payment_test_intents enable row level security;
alter table gc_private.payment_test_events enable row level security;
revoke all on gc_private.payment_test_connections,gc_private.payment_test_connection_events,
  gc_private.payment_test_intents,gc_private.payment_test_events from public,anon,authenticated,gc_api;

create function gc_private.require_payment_test(p_tenant uuid,p_circuit text) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid;
begin
  if p_circuit='platform' then
    actor:=gc_private.require_platform(true);
  elsif p_circuit='merchant' then
    actor:=gc_private.require_permanent_user();
    if not exists(select 1 from public.gc_memberships where tenant_id=p_tenant and user_id=actor
      and active and role='admin') then raise exception 'Access denied' using errcode='42501'; end if;
    -- Match workspace -> membership ordering used by onboarding/profile writes.
    perform 1 from public.gc_workspace_settings where tenant_id=p_tenant for update;
    perform 1 from public.gc_memberships where tenant_id=p_tenant and user_id=actor
      and active and role='admin' for share;
    if not found then raise exception 'Access denied' using errcode='42501'; end if;
  else raise exception 'Invalid circuit' using errcode='22023'; end if;
  return actor;
end $$;
revoke all on function gc_private.require_payment_test(uuid,text) from public,anon,authenticated,gc_api;

create function public.gc_payment_test_connect(p_tenant uuid,p_connected boolean,p_version integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_payment_test(p_tenant,'merchant');
  current_version integer; saved gc_private.payment_test_connections;
begin
  if p_connected is null or p_version is null or p_version<0 then
    raise exception 'Invalid connection' using errcode='22023'; end if;
  perform 1 from public.gc_workspace_settings where tenant_id=p_tenant for update;
  if not found then raise exception 'Access denied' using errcode='42501'; end if;
  select version into current_version from gc_private.payment_test_connections where tenant_id=p_tenant;
  if coalesce(current_version,0)<>p_version then raise exception 'Stale connection' using errcode='PT409'; end if;
  insert into gc_private.payment_test_connections as c(tenant_id,connected,updated_by)
    values(p_tenant,p_connected,actor)
    on conflict(tenant_id) do update set connected=excluded.connected,version=c.version+1,
      updated_by=actor,updated_at=clock_timestamp() returning * into saved;
  insert into gc_private.payment_test_connection_events(tenant_id,version,connected,actor_id)
    values(p_tenant,saved.version,p_connected,actor);
  return jsonb_build_object('mode','simulation','connected',saved.connected,'version',saved.version);
end $$;

create function public.gc_payment_test_create(p_tenant uuid,p_circuit text,p_kind text,p_reference text,
  p_concept text,p_amount_minor bigint,p_billing_month date,p_deal uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_payment_test(p_tenant,p_circuit);
  saved gc_private.payment_test_intents; lic gc_private.workspace_licenses; plan gc_private.commercial_plans;
  ref text:=btrim(p_reference); label text:=btrim(p_concept); minor bigint:=p_amount_minor;
begin
  if p_kind is null or p_kind not in ('subscription','service','order') then
    raise exception 'Invalid kind' using errcode='22023'; end if;
  perform 1 from public.gc_workspace_settings where tenant_id=p_tenant for update;
  if not found then raise exception 'Access denied' using errcode='42501'; end if;
  if p_kind='subscription' then
    if p_circuit<>'platform' or p_billing_month is null or extract(day from p_billing_month)<>1
      or p_reference is not null or p_concept is not null or p_amount_minor is not null or p_deal is not null then
      raise exception 'Invalid subscription request' using errcode='22023'; end if;
    ref:='subscription:'||to_char(p_billing_month,'YYYY-MM-DD');
    -- Replay returns original immutable monthly snapshot, including after plan changes.
    select * into saved from gc_private.payment_test_intents
      where tenant_id=p_tenant and circuit=p_circuit and reference=ref;
    if found then
      if saved.kind<>'subscription' then raise exception 'Reference conflict' using errcode='PT409'; end if;
      return to_jsonb(saved)-'created_by'||jsonb_build_object('mode','simulation');
    end if;
    select * into lic from gc_private.workspace_licenses where tenant_id=p_tenant;
    if not found or lic.status not in ('draft','active') or lic.monthly_minor<=0 then
      raise exception 'No billable license' using errcode='22023'; end if;
    select * into plan from gc_private.commercial_plans where code=lic.plan_code and version=lic.plan_version;
    if plan.currency<>'ARS' then raise exception 'ARS only' using errcode='22023'; end if;
    minor:=lic.monthly_minor; label:=plan.name||' · '||to_char(p_billing_month,'YYYY-MM');
  else
    if p_billing_month is not null or ref is null or length(ref) not between 1 and 100
      or ref like 'subscription:%' or label is null or length(label) not between 1 and 160
      or minor is null or minor not between 1 and 1000000000000
      or (p_circuit='platform' and p_deal is not null) then
      raise exception 'Invalid payment request' using errcode='22023'; end if;
    select * into saved from gc_private.payment_test_intents where tenant_id=p_tenant and circuit=p_circuit and reference=ref;
    if found then
      if (saved.kind,saved.concept,saved.amount_minor,saved.deal_id) is distinct from (p_kind,label,minor,p_deal) then
        raise exception 'Reference conflict' using errcode='PT409'; end if;
      return to_jsonb(saved)-'created_by'||jsonb_build_object('mode','simulation');
    end if;
    if p_circuit='merchant' then
      if not exists(select 1 from gc_private.payment_test_connections where tenant_id=p_tenant and connected) then
        raise exception 'Test connection required' using errcode='22023'; end if;
      if p_deal is not null and (not gc_private.crm_permission(p_tenant,'admin',false)
        or not exists(select 1 from gc_private.deals where tenant_id=p_tenant and id=p_deal)) then
        raise exception 'Access denied' using errcode='42501'; end if;
    end if;
  end if;
  insert into gc_private.payment_test_intents(tenant_id,circuit,kind,reference,concept,amount_minor,
      license_version,plan_code,plan_version,billing_month,deal_id,created_by)
    values(p_tenant,p_circuit,p_kind,ref,label,minor,lic.version,lic.plan_code,lic.plan_version,p_billing_month,p_deal,actor)
    returning * into saved;
  insert into gc_private.payment_test_events(intent_id,version,status,actor_id)
    values(saved.id,1,'pending',actor);
  return to_jsonb(saved)-'created_by'||jsonb_build_object('mode','simulation');
end $$;

-- Explicit synthetic transition. No public provider-facing webhook exists yet.
create function public.gc_payment_test_simulate(p_tenant uuid,p_circuit text,p_id uuid,p_version integer,p_status text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_payment_test(p_tenant,p_circuit);
  prior gc_private.payment_test_intents; saved gc_private.payment_test_intents;
begin
  select * into prior from gc_private.payment_test_intents
    where tenant_id=p_tenant and circuit=p_circuit and id=p_id for update;
  if not found then raise exception 'Access denied' using errcode='42501'; end if;
  if p_version is distinct from prior.version then raise exception 'Stale payment' using errcode='PT409'; end if;
  if p_status is null or not ((prior.status='pending' and p_status in ('approved','rejected'))
      or (prior.status='approved' and p_status='refunded')) then
    raise exception 'Invalid transition' using errcode='22023'; end if;
  update gc_private.payment_test_intents set status=p_status,version=version+1 where id=p_id returning * into saved;
  insert into gc_private.payment_test_events(intent_id,version,previous_status,status,actor_id)
    values(p_id,saved.version,prior.status,p_status,actor);
  return to_jsonb(saved)-'created_by'||jsonb_build_object('mode','simulation');
end $$;

create function public.gc_payment_test_list(p_tenant uuid,p_circuit text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_payment_test(p_tenant,p_circuit);
begin
  return jsonb_build_object('mode','simulation',
    'connection',case when p_circuit='merchant' then coalesce(
      (select jsonb_build_object('connected',connected,'version',version) from gc_private.payment_test_connections where tenant_id=p_tenant),
      '{"connected":false,"version":0}'::jsonb) else null end,
    'intents',coalesce((select jsonb_agg(to_jsonb(i)-'created_by' order by i.created_at desc,i.id)
      from (select * from gc_private.payment_test_intents where tenant_id=p_tenant and circuit=p_circuit
        order by created_at desc,id limit 100) i),'[]'::jsonb));
end $$;

revoke all on function public.gc_payment_test_connect(uuid,boolean,integer),
  public.gc_payment_test_create(uuid,text,text,text,text,bigint,date,uuid),
  public.gc_payment_test_simulate(uuid,text,uuid,integer,text),public.gc_payment_test_list(uuid,text)
  from public,anon,authenticated,gc_api;
grant execute on function public.gc_payment_test_connect(uuid,boolean,integer),
  public.gc_payment_test_create(uuid,text,text,text,text,bigint,date,uuid),
  public.gc_payment_test_simulate(uuid,text,uuid,integer,text),public.gc_payment_test_list(uuid,text)
  to authenticated;
commit;
