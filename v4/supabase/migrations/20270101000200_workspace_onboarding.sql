-- Isolated onboarding: authenticated acceptance and enforced seats.
begin;

-- A configured workspace may not exceed its active membership capacity.
-- Serialize admissions and capacity edits on the same settings row.
create function gc_private.enforce_workspace_seats() returns trigger
language plpgsql security definer set search_path='' as $$
declare capacity integer; occupied bigint;
begin
  if not new.active then return new; end if;
  if tg_op='UPDATE' and old.active and old.tenant_id=new.tenant_id then return new; end if;
  -- Write the settings tuple as well as acquiring its lock: under a fixed
  -- transaction snapshot, a concurrent admission must retry rather than oversubscribe.
  update public.gc_workspace_settings s set max_users=s.max_users
    where s.tenant_id=new.tenant_id returning s.max_users into capacity;
  -- Existing unconfigured tenants retain their prior behavior.
  if not found then return new; end if;
  select count(*) into occupied from public.gc_memberships m where m.tenant_id=new.tenant_id and m.active;
  if occupied>=capacity then raise exception 'Workspace capacity reached' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function gc_private.enforce_workspace_seats() from public,anon,authenticated,gc_api;
create trigger enforce_workspace_seats before insert or update of active,tenant_id
  on public.gc_memberships for each row execute function gc_private.enforce_workspace_seats();

create function gc_private.guard_workspace_capacity() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.max_users<old.max_users and new.max_users<
    (select count(*) from public.gc_memberships m where m.tenant_id=new.tenant_id and m.active)
  then raise exception 'Capacity below active memberships' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function gc_private.guard_workspace_capacity() from public,anon,authenticated,gc_api;
create trigger guard_workspace_capacity before update of max_users on public.gc_workspace_settings
  for each row execute function gc_private.guard_workspace_capacity();

create table gc_private.workspace_invitations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.gc_workspace_settings(tenant_id),
  email text not null check(length(email) between 3 and 320),
  role text not null check(role in ('admin','supervisor','advisor','administrative')),
  secret_hash bytea not null unique,
  issued_by uuid not null references auth.users(id),
  issuer_scope text not null check(issuer_scope in ('platform','tenant')),
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  accepted_by uuid references auth.users(id),
  accepted_at timestamptz,
  revoked_at timestamptz,
  check((accepted_by is null)=(accepted_at is null)),
  check(not (accepted_at is not null and revoked_at is not null))
);
create index workspace_invites_tenant_idx on gc_private.workspace_invitations(tenant_id);
alter table gc_private.workspace_invitations enable row level security;
revoke all on gc_private.workspace_invitations from public,anon,authenticated,gc_api;

-- Only authenticated non-anonymous people, using the current Auth identity.
create function gc_private.require_permanent_user() returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or (auth.jwt()->'is_anonymous') is distinct from 'false'::jsonb then
    raise exception 'Access denied' using errcode='42501';
  end if;
  return actor;
end $$;
revoke all on function gc_private.require_permanent_user() from public,anon,authenticated,gc_api;

-- Platform admins can invite the first owner only. Once a tenant admin
-- exists, only an active admin of that tenant can invite additional staff.
-- Token returned once; transport/email delivery is not implemented here.
create function public.gc_issue_workspace_invitation(p_tenant uuid,p_email text,p_role text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_permanent_user(); scope text;
  address text:=lower(btrim(p_email)); secret text; invite_id uuid; expiry timestamptz;
begin
  if address is null or length(address) not between 3 and 320 or address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or p_role is null or p_role not in ('admin','supervisor','advisor','administrative') then
    raise exception 'Invalid invitation' using errcode='22023'; end if;
  -- Check authority before acquiring tenant row locks, to avoid a global scan.
  if exists(select 1 from public.gc_memberships m where m.tenant_id=p_tenant and m.user_id=actor and m.active and m.role='admin') then
    scope:='tenant';
  else
    perform gc_private.require_platform(true);
    scope:='platform';
    if p_role<>'admin' then raise exception 'Access denied' using errcode='42501'; end if;
  end if;
  perform 1 from public.gc_workspace_settings s where s.tenant_id=p_tenant for update;
  if not found then raise exception 'Access denied' using errcode='42501'; end if;
  if scope='tenant' then
    perform 1 from public.gc_memberships m where m.tenant_id=p_tenant and m.user_id=actor and m.active and m.role='admin' for share;
    if not found then raise exception 'Access denied' using errcode='42501'; end if;
  end if;
  if scope='platform' and exists(select 1 from public.gc_memberships m where m.tenant_id=p_tenant and m.role='admin') then
    raise exception 'Owner already established' using errcode='42501';
  end if;
  -- Only one outstanding first-owner invite; issue again explicitly revokes it.
  if scope='platform' then
    update gc_private.workspace_invitations set revoked_at=clock_timestamp()
      where tenant_id=p_tenant and issuer_scope='platform' and accepted_at is null and revoked_at is null;
  else
    update gc_private.workspace_invitations set revoked_at=clock_timestamp()
      where tenant_id=p_tenant and email=address and accepted_at is null and revoked_at is null;
  end if;
  secret:=gen_random_uuid()::text||gen_random_uuid()::text;
  expiry:=clock_timestamp()+interval '48 hours';
  insert into gc_private.workspace_invitations(tenant_id,email,role,secret_hash,issued_by,issuer_scope,expires_at)
    values(p_tenant,address,p_role,sha256(convert_to(secret,'UTF8')),actor,scope,expiry) returning id into invite_id;
  return jsonb_build_object('id',invite_id,'token',secret,'expires_at',expiry);
end $$;
revoke all on function public.gc_issue_workspace_invitation(uuid,text,text) from public,anon,authenticated,gc_api;
grant execute on function public.gc_issue_workspace_invitation(uuid,text,text) to authenticated;

-- Accept only with the confirmed Auth email matching the invitation. The
-- capacity check is atomic; failure leaves the invitation unused.
create function public.gc_accept_workspace_invitation(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=gc_private.require_permanent_user(); address text; invitation gc_private.workspace_invitations;
  tenant uuid; digest bytea;
begin
  if p_token is null or length(p_token)<>72 then raise exception 'Invitation unavailable' using errcode='42501'; end if;
  select lower(u.email) into address from auth.users u
    where u.id=actor and u.email_confirmed_at is not null and u.is_anonymous=false;
  if address is null then raise exception 'Invitation unavailable' using errcode='42501'; end if;
  digest:=sha256(convert_to(p_token,'UTF8'));
  select i.tenant_id into tenant from gc_private.workspace_invitations i where i.secret_hash=digest;
  if not found then raise exception 'Invitation unavailable' using errcode='42501'; end if;
  -- Consistent lock order with issuance and quota changes.
  perform 1 from public.gc_workspace_settings s where s.tenant_id=tenant for update;
  select * into invitation from gc_private.workspace_invitations i where i.secret_hash=digest for update;
  if not found or invitation.email<>address or invitation.expires_at<=clock_timestamp()
    or invitation.accepted_at is not null or invitation.revoked_at is not null then
    raise exception 'Invitation unavailable' using errcode='42501';
  end if;
  -- Recheck issuer authority at acceptance. A revoked issuer cannot grant access.
  if invitation.issuer_scope='platform' then
    perform 1 from gc_private.platform_staff s where s.user_id=invitation.issued_by and s.active and s.role='platform_admin' for share;
    if not found or exists(select 1 from gc_private.platform_staff s where s.user_id=actor)
      or exists(select 1 from public.gc_memberships m where m.tenant_id=tenant and m.role='admin') then
      raise exception 'Invitation unavailable' using errcode='42501';
    end if;
  else
    perform 1 from public.gc_memberships m where m.tenant_id=tenant and m.user_id=invitation.issued_by and m.active and m.role='admin' for share;
    if not found then raise exception 'Invitation unavailable' using errcode='42501'; end if;
  end if;
  if exists(select 1 from public.gc_memberships m where m.tenant_id=tenant and m.user_id=actor) then
    raise exception 'Membership already exists' using errcode='23505';
  end if;
  insert into public.gc_memberships(tenant_id,user_id,role) values(tenant,actor,invitation.role);
  update gc_private.workspace_invitations set accepted_by=actor,accepted_at=clock_timestamp() where id=invitation.id;
  return jsonb_build_object('tenant_id',tenant,'role',invitation.role);
end $$;
revoke all on function public.gc_accept_workspace_invitation(text) from public,anon,authenticated,gc_api;
grant execute on function public.gc_accept_workspace_invitation(text) to authenticated;
commit;
