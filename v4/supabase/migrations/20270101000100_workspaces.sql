-- Isolated control-plane foundation. No platform role implies CRM access.
begin;
create table gc_private.platform_staff (
  user_id uuid primary key references auth.users(id),
  role text not null check(role in ('platform_admin','platform_support')),
  active boolean not null default true
);
revoke all on gc_private.platform_staff from public,anon,authenticated,gc_api;
alter table gc_private.platform_staff enable row level security;

create table public.gc_workspace_settings (
  tenant_id uuid primary key references public.gc_tenants(id),
  business_type text not null check(business_type in ('retail','services','trades','professional','other')),
  brand_color text not null check(brand_color ~ '^#[0-9A-Fa-f]{6}$'),
  max_users integer not null check(max_users between 1 and 1000),
  modules text[] not null check(cardinality(modules) between 1 and 7 and
    modules <@ array['crm','tasks','quotes','calendar','inbox','marketing','reports']::text[]
    and array_position(modules,null) is null),
  version integer not null default 1 check(version>0),
  updated_at timestamptz not null default now()
);
alter table public.gc_workspace_settings enable row level security;
revoke all on public.gc_workspace_settings from public,anon,authenticated,gc_api;
grant select on public.gc_workspace_settings to authenticated;
create policy workspace_member_read on public.gc_workspace_settings for select to authenticated
  using (exists(select 1 from public.gc_memberships m
    where m.tenant_id=gc_workspace_settings.tenant_id and m.user_id=(select auth.uid()) and m.active));

create table gc_private.workspace_events (
  tenant_id uuid not null references public.gc_tenants(id),
  version integer not null,
  actor_id uuid not null references gc_private.platform_staff(user_id),
  before_config jsonb,
  after_config jsonb not null,
  recorded_at timestamptz not null default now(),
  primary key(tenant_id,version)
);
alter table gc_private.workspace_events enable row level security;
revoke all on gc_private.workspace_events from public,anon,authenticated,gc_api;

-- Only this private helper resolves platform authority. A tenant admin does not qualify.
create function gc_private.require_platform(write_access boolean) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid();
begin
  if (auth.jwt()->'is_anonymous') is distinct from 'false'::jsonb or actor is null then
    raise exception 'Platform access denied' using errcode='42501';
  end if;
  perform 1 from gc_private.platform_staff s where s.user_id=actor and s.active
    and (not write_access or s.role='platform_admin') for share;
  if not found then raise exception 'Platform access denied' using errcode='42501'; end if;
  return actor;
end $$;
revoke all on function gc_private.require_platform(boolean) from public,anon,authenticated,gc_api;

-- Lists only configuration, never contacts, deals, messages, or customer reports.
create function public.gc_platform_workspaces() returns table(
  tenant_id uuid, name text, business_type text, brand_color text, max_users integer,
  modules text[], version integer, updated_at timestamptz)
language plpgsql security definer set search_path='' as $$
begin
  perform gc_private.require_platform(false);
  return query select s.tenant_id,t.name,s.business_type,s.brand_color,s.max_users,s.modules,s.version,s.updated_at
    from public.gc_workspace_settings s join public.gc_tenants t on t.id=s.tenant_id order by t.name,t.id;
end $$;

-- A null tenant means create. Otherwise the caller must supply the last read version.
-- No owner membership is provisioned implicitly; invitations are a separate future workflow.
create function public.gc_platform_save_workspace(
  p_tenant uuid,p_version integer,p_name text,p_business_type text,p_brand_color text,
  p_max_users integer,p_modules text[]) returns public.gc_workspace_settings
language plpgsql security definer set search_path='' as $$
declare actor uuid; saved public.gc_workspace_settings; previous jsonb; previous_name text;
begin
  actor:=gc_private.require_platform(true);
  if p_name is null or length(btrim(p_name)) not between 1 and 160
    or p_modules is null or cardinality(p_modules) <> (select count(distinct x) from unnest(p_modules) x)
    or (p_tenant is null and p_version is not null)
    then raise exception 'Invalid workspace configuration' using errcode='22023'; end if;
  if p_tenant is null then
    insert into public.gc_tenants(name) values(btrim(p_name)) returning id into p_tenant;
    insert into public.gc_workspace_settings(tenant_id,business_type,brand_color,max_users,modules)
      values(p_tenant,p_business_type,p_brand_color,p_max_users,p_modules) returning * into saved;
  else
    select t.name into previous_name from public.gc_tenants t where t.id=p_tenant for update;
    select * into saved from public.gc_workspace_settings s where s.tenant_id=p_tenant for update;
    if not found or saved.version is distinct from p_version then
      raise exception 'Workspace version conflict' using errcode='40001';
    end if;
    previous:=to_jsonb(saved)||jsonb_build_object('name',previous_name);
    update public.gc_tenants set name=btrim(p_name) where id=p_tenant;
    update public.gc_workspace_settings set business_type=p_business_type,brand_color=p_brand_color,
      max_users=p_max_users,modules=p_modules,version=version+1,updated_at=clock_timestamp()
      where tenant_id=p_tenant returning * into saved;
  end if;
  insert into gc_private.workspace_events(tenant_id,version,actor_id,before_config,after_config)
    values(saved.tenant_id,saved.version,actor,previous,to_jsonb(saved)||jsonb_build_object('name',btrim(p_name)));
  return saved;
end $$;

revoke all on function public.gc_platform_workspaces() from public,anon,authenticated,gc_api;
grant execute on function public.gc_platform_workspaces() to authenticated;
revoke all on function public.gc_platform_save_workspace(uuid,integer,text,text,text,integer,text[]) from public,anon,authenticated,gc_api;
grant execute on function public.gc_platform_save_workspace(uuid,integer,text,text,text,integer,text[]) to authenticated;
commit;
