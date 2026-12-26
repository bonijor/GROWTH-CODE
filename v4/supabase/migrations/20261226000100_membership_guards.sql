-- Apply after 20261215220300 on a fresh disposable local Supabase instance.
begin;

-- Supabase anonymous sign-ins also use authenticated. All current tenant
-- and contact policies require a visible gc_memberships row as the caller.
create policy gc_memberships_permanent on public.gc_memberships
  as restrictive for select to authenticated
  using (((select auth.jwt()) -> 'is_anonymous') = 'false'::jsonb);

-- The caller can only see their own membership. Check another owner's
-- active state in a private trigger, after the caller has passed RLS.
create schema gc_private;
revoke all on schema gc_private from public, anon, authenticated;
create function gc_private.check_contact_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.tenant_id, new.owner_id) is not distinct from (old.tenant_id, old.owner_id) then
      return new;
    end if;
  end if;
  -- Serialize new assignments with deactivation. Existing history stays intact.
  perform 1 from public.gc_memberships m
    where m.tenant_id = new.tenant_id and m.user_id = new.owner_id and m.active
    for share;
  if not found then
    raise exception 'Contact owner must be an active member of this tenant'
      using errcode = '23503';
  end if;
  return new;
end;
$$;
revoke all on function gc_private.check_contact_owner() from public, anon, authenticated;
create trigger gc_check_contact_owner
  after insert or update of tenant_id, owner_id on public.gc_contacts
  for each row execute function gc_private.check_contact_owner();

commit;
