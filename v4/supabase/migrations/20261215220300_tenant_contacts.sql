-- Draft migration for a fresh local Supabase database only.
begin;
create table public.gc_tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 160),
  created_at timestamptz not null default now()
);
create table public.gc_memberships (
  tenant_id uuid not null references public.gc_tenants(id),
  user_id uuid not null references auth.users(id),
  role text not null check (role in ('admin','supervisor','advisor','administrative')),
  active boolean not null default true,
  primary key (tenant_id,user_id)
);
create index gc_memberships_user_idx on public.gc_memberships(user_id);
create table public.gc_contacts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.gc_tenants(id),
  owner_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 160),
  email text check (length(email) <= 320),
  created_at timestamptz not null default now(),
  foreign key (tenant_id,owner_id) references public.gc_memberships(tenant_id,user_id)
);
create index gc_contacts_tenant_owner_idx on public.gc_contacts(tenant_id,owner_id);
alter table public.gc_tenants enable row level security;
alter table public.gc_memberships enable row level security;
alter table public.gc_contacts enable row level security;

revoke all on public.gc_tenants, public.gc_memberships, public.gc_contacts from public, anon, authenticated;
grant select on public.gc_tenants, public.gc_memberships, public.gc_contacts to authenticated;
grant insert (tenant_id, owner_id, name, email) on public.gc_contacts to authenticated;
grant update (owner_id, name, email) on public.gc_contacts to authenticated;
-- Client cannot change tenant/id/timestamps, delete rows, or provision memberships.

create policy gc_memberships_self on public.gc_memberships for select to authenticated
using (user_id = (select auth.uid()) and active);
create policy gc_tenants_member on public.gc_tenants for select to authenticated
using (exists (select 1 from public.gc_memberships m where m.tenant_id = gc_tenants.id and m.user_id = (select auth.uid()) and m.active));
create policy gc_contacts_read on public.gc_contacts for select to authenticated
using (exists (select 1 from public.gc_memberships m where m.tenant_id = gc_contacts.tenant_id and m.user_id = (select auth.uid()) and m.active
  and (m.role in ('admin','supervisor','administrative') or (m.role = 'advisor' and gc_contacts.owner_id = m.user_id))));
create policy gc_contacts_insert on public.gc_contacts for insert to authenticated
with check (exists (select 1 from public.gc_memberships m where m.tenant_id = gc_contacts.tenant_id and m.user_id = (select auth.uid()) and m.active
  and (m.role in ('admin','supervisor') or (m.role = 'advisor' and gc_contacts.owner_id = m.user_id))));
create policy gc_contacts_update on public.gc_contacts for update to authenticated
using (exists (select 1 from public.gc_memberships m where m.tenant_id = gc_contacts.tenant_id and m.user_id = (select auth.uid()) and m.active
  and (m.role in ('admin','supervisor') or (m.role = 'advisor' and gc_contacts.owner_id = m.user_id))))
with check (exists (select 1 from public.gc_memberships m where m.tenant_id = gc_contacts.tenant_id and m.user_id = (select auth.uid()) and m.active
  and (m.role in ('admin','supervisor') or (m.role = 'advisor' and gc_contacts.owner_id = m.user_id))));
commit;
