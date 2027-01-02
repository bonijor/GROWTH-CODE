-- Configurable role restrictions. Never widen the original tenant role.
begin;
create table gc_private.workspace_profiles (
  tenant_id uuid not null references public.gc_workspace_settings(tenant_id),
  role text not null check(role in ('supervisor','advisor','administrative')),
  crm_read boolean not null,
  crm_write boolean not null,
  version integer not null default 1 check(version>0),
  primary key(tenant_id,role),
  check(not crm_write or (crm_read and role<>'administrative'))
);
create table gc_private.workspace_profile_events (
  tenant_id uuid not null, role text not null, version integer not null,
  actor_id uuid not null references auth.users(id),
  before_config jsonb, after_config jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,role,version),
  foreign key(tenant_id,role) references gc_private.workspace_profiles(tenant_id,role)
);
alter table gc_private.workspace_profiles enable row level security;
alter table gc_private.workspace_profile_events enable row level security;
revoke all on gc_private.workspace_profiles,gc_private.workspace_profile_events from public,anon,authenticated,gc_api;

create function public.gc_set_workspace_profile(p_tenant uuid,p_role text,p_read boolean,p_write boolean,p_version integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_permanent_user(); prior gc_private.workspace_profiles; saved gc_private.workspace_profiles;
  tenant_admin boolean; previous jsonb;
begin
  if p_role is null or p_role not in ('supervisor','advisor','administrative') or p_read is null or p_write is null
    or (p_write and (not p_read or p_role='administrative')) or p_version is null or p_version<0 then
    raise exception 'Invalid profile restrictions' using errcode='22023';
  end if;
  select exists(select 1 from public.gc_memberships m where m.tenant_id=p_tenant and m.user_id=actor and m.active and m.role='admin') into tenant_admin;
  if not tenant_admin then perform gc_private.require_platform(true); end if;
  perform 1 from public.gc_workspace_settings s where s.tenant_id=p_tenant for update;
  if not found then raise exception 'Access denied' using errcode='42501'; end if;
  if tenant_admin then
    perform 1 from public.gc_memberships m where m.tenant_id=p_tenant and m.user_id=actor and m.active and m.role='admin' for share;
    if not found then raise exception 'Access denied' using errcode='42501'; end if;
  end if;
  select * into prior from gc_private.workspace_profiles x where x.tenant_id=p_tenant and x.role=p_role;
  if coalesce(prior.version,0)<>p_version then raise exception 'Profile version conflict' using errcode='40001'; end if;
  if prior.version is not null then previous:=to_jsonb(prior); end if;
  insert into gc_private.workspace_profiles as current_profile(tenant_id,role,crm_read,crm_write)
    values(p_tenant,p_role,p_read,p_write)
    on conflict(tenant_id,role) do update set crm_read=excluded.crm_read,crm_write=excluded.crm_write,
    version=current_profile.version+1 returning * into saved;
  insert into gc_private.workspace_profile_events(tenant_id,role,version,actor_id,before_config,after_config)
    values(p_tenant,p_role,saved.version,actor,previous,to_jsonb(saved));
  return to_jsonb(saved);
end $$;
revoke all on function public.gc_set_workspace_profile(uuid,text,boolean,boolean,integer) from public,anon,authenticated,gc_api;
grant execute on function public.gc_set_workspace_profile(uuid,text,boolean,boolean,integer) to authenticated;

-- Read-only decision, layered over original policies and ownership rules.
create function gc_private.crm_permission(p_tenant uuid,p_role text,p_write boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare enabled boolean; profile gc_private.workspace_profiles;
begin
  if p_role is null or p_role not in ('admin','supervisor','advisor','administrative') or p_write is null
    or (p_write and p_role='administrative') then return false; end if;
  select 'crm'=any(s.modules) into enabled from public.gc_workspace_settings s where s.tenant_id=p_tenant;
  if not found then return true; end if; -- explicit legacy compatibility
  if not enabled then return false; end if;
  select * into profile from gc_private.workspace_profiles r where r.tenant_id=p_tenant and r.role=p_role;
  if not found then return true; end if;
  return profile.crm_read and (not p_write or profile.crm_write);
end $$;
revoke all on function gc_private.crm_permission(uuid,text,boolean) from public,anon,authenticated,gc_api;

-- API holds the workspace lock for the whole transaction; a configuration
-- edit cannot race past an already-authorized operation.
create function gc_private.lock_crm_permission(p_tenant uuid,p_role text,p_write boolean) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.gc_workspace_settings s where s.tenant_id=p_tenant for share;
  return gc_private.crm_permission(p_tenant,p_role,p_write);
end $$;
revoke all on function gc_private.lock_crm_permission(uuid,text,boolean) from public,anon,authenticated,gc_api;
grant execute on function gc_private.lock_crm_permission(uuid,text,boolean) to gc_api;

-- Public Data API contacts also enforce the same restrictions.
create function public.gc_my_crm_permission(p_tenant uuid,p_write boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare member_role text;
begin
  if (auth.jwt()->'is_anonymous') is distinct from 'false'::jsonb then return false; end if;
  select m.role into member_role from public.gc_memberships m
    where m.tenant_id=p_tenant and m.user_id=auth.uid() and m.active;
  return gc_private.crm_permission(p_tenant,member_role,p_write);
end $$;
revoke all on function public.gc_my_crm_permission(uuid,boolean) from public,anon,authenticated,gc_api;
grant execute on function public.gc_my_crm_permission(uuid,boolean) to authenticated;

create policy gc_contacts_module_read on public.gc_contacts as restrictive for select to authenticated
  using(public.gc_my_crm_permission(tenant_id,false));
create policy gc_contacts_module_insert on public.gc_contacts as restrictive for insert to authenticated
  with check(public.gc_my_crm_permission(tenant_id,true));
create policy gc_contacts_module_update on public.gc_contacts as restrictive for update to authenticated
  using(public.gc_my_crm_permission(tenant_id,true))
  with check(public.gc_my_crm_permission(tenant_id,true));
commit;
