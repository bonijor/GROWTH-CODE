-- Commercial control plane: versioned plan catalog, contracts and estimates.
-- This does not collect payments, issue invoices or automatically suspend access.
begin;

create table gc_private.commercial_plans (
  code text not null check(code ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  version integer not null check(version>0),
  name text not null check(length(btrim(name)) between 1 and 100),
  currency text not null check(currency in ('ARS','USD')),
  monthly_minor bigint not null check(monthly_minor between 0 and 1000000000000),
  max_users integer not null check(max_users between 1 and 1000),
  modules text[] not null check(cardinality(modules) between 1 and 7 and
    modules <@ array['crm','tasks','quotes','calendar','inbox','marketing','reports']::text[]
    and array_position(modules,null) is null),
  published_by uuid not null references gc_private.platform_staff(user_id),
  published_at timestamptz not null default clock_timestamp(),
  primary key(code,version)
);
create table gc_private.workspace_licenses (
  tenant_id uuid primary key references public.gc_workspace_settings(tenant_id),
  version integer not null check(version>0),
  plan_code text not null, plan_version integer not null,
  status text not null check(status in ('draft','active','paused','cancelled')),
  monthly_minor bigint not null check(monthly_minor between 0 and 1000000000000),
  estimated_cost_minor bigint check(estimated_cost_minor between 0 and 1000000000000),
  updated_by uuid not null references gc_private.platform_staff(user_id),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key(plan_code,plan_version) references gc_private.commercial_plans(code,version)
);
create table gc_private.license_events (
  tenant_id uuid not null references public.gc_workspace_settings(tenant_id),
  version integer not null check(version>0),
  actor_id uuid not null references gc_private.platform_staff(user_id),
  before_config jsonb, after_config jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,version)
);
alter table gc_private.commercial_plans enable row level security;
alter table gc_private.workspace_licenses enable row level security;
alter table gc_private.license_events enable row level security;
revoke all on gc_private.commercial_plans,gc_private.workspace_licenses,gc_private.license_events
  from public,anon,authenticated,gc_api;

-- Changes append a revision; prior contracts keep their exact plan version.
create function public.gc_publish_commercial_plan(
  p_code text,p_version integer,p_name text,p_currency text,p_monthly_minor bigint,
  p_max_users integer,p_modules text[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_platform(true); latest integer; saved gc_private.commercial_plans;
begin
  if p_code is null or p_code !~ '^[a-z0-9][a-z0-9_-]{0,39}$' or p_version is null or p_version<0
    or p_name is null or length(btrim(p_name)) not between 1 and 100
    or p_modules is null or cardinality(p_modules)<>(select count(distinct x) from unnest(p_modules) x)
  then raise exception 'Invalid plan configuration' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('gc.plan:'||p_code,0));
  select coalesce(max(p.version),0) into latest from gc_private.commercial_plans p where p.code=p_code;
  if latest<>p_version then raise exception 'Plan revision conflict' using errcode='PT409'; end if;
  insert into gc_private.commercial_plans(code,version,name,currency,monthly_minor,max_users,modules,published_by)
    values(p_code,latest+1,btrim(p_name),p_currency,p_monthly_minor,p_max_users,p_modules,actor) returning * into saved;
  return to_jsonb(saved)-'published_by';
end $$;
revoke all on function public.gc_publish_commercial_plan(text,integer,text,text,bigint,integer,text[])
  from public,anon,authenticated,gc_api;
grant execute on function public.gc_publish_commercial_plan(text,integer,text,text,bigint,integer,text[]) to authenticated;

-- Prevent individual workspace changes from silently overriding active
-- contractual entitlements. Quota admission writes the same settings tuple
-- and therefore remains compatible with this guard.
create function gc_private.guard_active_license() returns trigger
language plpgsql security definer set search_path='' as $$
declare plan gc_private.commercial_plans;
begin
  select p.* into plan from gc_private.workspace_licenses l
    join gc_private.commercial_plans p on p.code=l.plan_code and p.version=l.plan_version
    where l.tenant_id=new.tenant_id and l.status='active';
  if found and (new.max_users<>plan.max_users or not (new.modules @> plan.modules and new.modules <@ plan.modules))
  then raise exception 'Active license defines workspace entitlements' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function gc_private.guard_active_license() from public,anon,authenticated,gc_api;
create trigger guard_active_license before update of max_users,modules on public.gc_workspace_settings
  for each row execute function gc_private.guard_active_license();

-- Activation and entitlement configuration are atomic. The same workspace
-- lock order as the existing platform configuration RPC prevents inversion.
create function public.gc_set_workspace_license(
  p_tenant uuid,p_version integer,p_workspace_version integer,p_plan_code text,p_plan_version integer,
  p_status text,p_monthly_minor bigint,p_estimated_cost_minor bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_platform(true); plan gc_private.commercial_plans;
  workspace public.gc_workspace_settings; previous gc_private.workspace_licenses; saved gc_private.workspace_licenses;
  tenant_name text; previous_config jsonb;
begin
  if p_version is null or p_version<0 or p_workspace_version is null or p_workspace_version<1
    or p_status is null or p_status not in ('draft','active','paused','cancelled')
  then raise exception 'Invalid license configuration' using errcode='22023'; end if;
  select p.* into plan from gc_private.commercial_plans p where p.code=p_plan_code and p.version=p_plan_version;
  if not found then raise exception 'Unknown plan revision' using errcode='22023'; end if;
  select t.name into tenant_name from public.gc_tenants t where t.id=p_tenant for update;
  select s.* into workspace from public.gc_workspace_settings s where s.tenant_id=p_tenant for update;
  if not found or workspace.version is distinct from p_workspace_version then
    raise exception 'Workspace version conflict' using errcode='PT409'; end if;
  select l.* into previous from gc_private.workspace_licenses l where l.tenant_id=p_tenant;
  if coalesce(previous.version,0)<>p_version then raise exception 'License version conflict' using errcode='PT409'; end if;
  if previous.version is not null then previous_config:=to_jsonb(previous); end if;
  insert into gc_private.workspace_licenses as current_license
    (tenant_id,version,plan_code,plan_version,status,monthly_minor,estimated_cost_minor,updated_by)
    values(p_tenant,p_version+1,p_plan_code,p_plan_version,p_status,coalesce(p_monthly_minor,plan.monthly_minor),
      p_estimated_cost_minor,actor)
    on conflict(tenant_id) do update set version=excluded.version,plan_code=excluded.plan_code,
      plan_version=excluded.plan_version,status=excluded.status,monthly_minor=excluded.monthly_minor,
      estimated_cost_minor=excluded.estimated_cost_minor,updated_by=excluded.updated_by,updated_at=clock_timestamp()
    returning * into saved;
  if p_status='active' then
    -- Existing workspace function enforces the active user count and appends
    -- its own audit event. A capacity violation rolls back this license too.
    workspace:=public.gc_platform_save_workspace(p_tenant,workspace.version,tenant_name,
      workspace.business_type,workspace.brand_color,plan.max_users,plan.modules);
  end if;
  insert into gc_private.license_events(tenant_id,version,actor_id,before_config,after_config)
    values(p_tenant,saved.version,actor,previous_config,to_jsonb(saved));
  return (to_jsonb(saved)-'updated_by')||jsonb_build_object('currency',plan.currency,'workspace_version',workspace.version);
end $$;
revoke all on function public.gc_set_workspace_license(uuid,integer,integer,text,integer,text,bigint,bigint)
  from public,anon,authenticated,gc_api;
grant execute on function public.gc_set_workspace_license(uuid,integer,integer,text,integer,text,bigint,bigint) to authenticated;

-- Commercial data is platform-admin-only. No private customer business data,
-- contact details or member identities are returned.
create function public.gc_platform_commercial_overview() returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  perform gc_private.require_platform(true);
  -- One statement snapshot keeps totals and customer rows coherent.
  with clients as (
    select s.tenant_id,t.name,s.version as workspace_version,s.max_users,s.modules,
      (select count(*) from public.gc_memberships m where m.tenant_id=s.tenant_id and m.active) as active_users,
      l.version as license_version,l.plan_code,l.plan_version,l.status,l.monthly_minor,l.estimated_cost_minor,p.currency
    from public.gc_workspace_settings s join public.gc_tenants t on t.id=s.tenant_id
    left join gc_private.workspace_licenses l on l.tenant_id=s.tenant_id
    left join gc_private.commercial_plans p on p.code=l.plan_code and p.version=l.plan_version
  ), totals as (
    select currency,count(*) as active_contracts,sum(monthly_minor)::text as mrr_minor,
      count(estimated_cost_minor) as known_cost_contracts,
      case when count(estimated_cost_minor)=count(*) then sum(estimated_cost_minor)::text end as estimated_cost_minor,
      case when count(estimated_cost_minor)=count(*) then
        (sum(monthly_minor)-sum(estimated_cost_minor))::text end as estimated_margin_minor
    from clients where status='active' group by currency
  )
  select jsonb_build_object(
    'plans',(select coalesce(jsonb_agg(to_jsonb(p)-'published_by' order by p.code,p.version desc),'[]'::jsonb)
      from gc_private.commercial_plans p),
    'workspaces',(select coalesce(jsonb_agg(to_jsonb(c) order by c.name,c.tenant_id),'[]'::jsonb) from clients c),
    'totals',(select coalesce(jsonb_agg(to_jsonb(t) order by t.currency),'[]'::jsonb) from totals t)
  ) into result;
  return result;
end $$;
revoke all on function public.gc_platform_commercial_overview() from public,anon,authenticated,gc_api;
grant execute on function public.gc_platform_commercial_overview() to authenticated;
commit;
