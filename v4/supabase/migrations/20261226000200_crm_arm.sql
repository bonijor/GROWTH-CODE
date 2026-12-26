begin;
-- Dedicated server role. Provision the login separately. No Data API grants.
create role gc_api nologin noinherit nobypassrls;
grant usage on schema gc_private to gc_api;

create function gc_private.lock_member(t uuid, u uuid) returns text
language sql security definer set search_path='' as $$
  select role from public.gc_memberships where tenant_id=t and user_id=u and active for share
$$;
revoke all on function gc_private.lock_member(uuid,uuid) from public, anon, authenticated;
grant execute on function gc_private.lock_member(uuid,uuid) to gc_api;

create table gc_private.deals (
  tenant_id uuid not null, id uuid default gen_random_uuid(),
  owner_id uuid not null, title text not null check(length(btrim(title)) between 1 and 160),
  stage text not null default 'new' check(stage in ('new','contacted','qualified','quoted','negotiation','won','lost')),
  version integer not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  primary key(tenant_id,id),
  foreign key(tenant_id,owner_id) references public.gc_memberships(tenant_id,user_id)
);
create index deals_owner on gc_private.deals(tenant_id,owner_id);
create table gc_private.deal_events (
  tenant_id uuid, deal_id uuid, version integer,
  actor_id uuid not null, previous_stage text, stage text not null, reason text,
  recorded_at timestamptz not null default now(),
  primary key(tenant_id,deal_id,version),
  foreign key(tenant_id,deal_id) references gc_private.deals,
  foreign key(tenant_id,actor_id) references public.gc_memberships,
  check(stage <> 'lost' or (reason is not null and length(btrim(reason)) between 1 and 500))
);

create table gc_private.agents (
  tenant_id uuid references public.gc_tenants, id uuid default gen_random_uuid(),
  active boolean not null default false, mode text not null check(mode in ('read','approval','auto')),
  actions text[] not null, primary key(tenant_id,id)
);
-- Hold the configuration stable until the review transaction commits.
create function gc_private.lock_agent(agent uuid) returns setof gc_private.agents
language sql security definer set search_path='' as $$
  select * from gc_private.agents
  where tenant_id=nullif(current_setting('gc.tenant',true),'')::uuid and id=agent for share
$$;
revoke all on function gc_private.lock_agent(uuid) from public, anon, authenticated;
grant execute on function gc_private.lock_agent(uuid) to gc_api;

create table gc_private.requests (
  tenant_id uuid, id uuid default gen_random_uuid(), deal_id uuid not null,
  version integer not null, agent_id uuid not null, requester uuid not null,
  action text not null check(action in ('send_message','update_record','change_budget')),
  parameters jsonb not null check(jsonb_typeof(parameters)='object'),
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '24 hours',
  primary key(tenant_id,id),
  foreign key(tenant_id,deal_id,version) references gc_private.deal_events,
  foreign key(tenant_id,agent_id) references gc_private.agents,
  foreign key(tenant_id,requester) references public.gc_memberships
);
create index requests_deal on gc_private.requests(tenant_id,deal_id);
create table gc_private.decisions (
  tenant_id uuid, request_id uuid, reviewer uuid not null,
  decision text not null check(decision in ('approved','rejected')),
  decided_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,request_id),
  foreign key(tenant_id,request_id) references gc_private.requests,
  foreign key(tenant_id,reviewer) references public.gc_memberships
);

-- One transaction-local tenant, set only after verifying the bearer and membership.
do $$
declare rel text;
begin
  foreach rel in array array['deals','deal_events','agents','requests','decisions'] loop
    execute format('revoke all on gc_private.%I from public,anon,authenticated',rel);
    execute format('alter table gc_private.%I enable row level security',rel);
    execute format('create policy tenant_scope on gc_private.%I to gc_api using
      (tenant_id = nullif(current_setting(''gc.tenant'',true),'''')::uuid)',rel);
    execute format('grant select on gc_private.%I to gc_api',rel);
  end loop;
end $$;
create policy owner_scope on gc_private.deals as restrictive to gc_api using
  (current_setting('gc.role',true) in ('admin','supervisor','administrative')
   or owner_id=nullif(current_setting('gc.actor',true),'')::uuid);
grant insert(tenant_id,owner_id,title),update(stage,version) on gc_private.deals to gc_api;
grant insert on gc_private.deal_events, gc_private.requests to gc_api;
grant insert(tenant_id,request_id,reviewer,decision) on gc_private.decisions to gc_api;

-- A decision is append-only and cannot be made by its requester.
create function gc_private.guard_decision() returns trigger language plpgsql
set search_path='' as $$
begin
  if new.reviewer is distinct from current_setting('gc.actor',true)::uuid
     or gc_private.lock_member(new.tenant_id,new.reviewer) is distinct from 'admin'
     or not exists(select 1 from gc_private.requests r
       where r.tenant_id=new.tenant_id and r.id=new.request_id
       and r.requester<>new.reviewer and r.expires_at>clock_timestamp())
  then raise exception 'decision refused' using errcode='42501'; end if;
  return new;
end $$;
revoke all on function gc_private.guard_decision() from public, anon, authenticated;
create trigger guard_decision before insert on gc_private.decisions
for each row execute function gc_private.guard_decision();
commit;
