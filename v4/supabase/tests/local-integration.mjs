import { testRoutes } from './routes.mjs';
// Standalone CI process, only on an empty throwaway Supabase CLI project.
// The CI job destroys the project, including these committed synthetic rows.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { resolveActor } from '../../core/session.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
const config = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { encoding: 'utf8' }));
const dbURL = new URL(config.DB_URL);
assert.equal(dbURL.host, '127.0.0.1:54322');
assert.equal(new URL(config.API_URL).origin, 'http://127.0.0.1:54321');
assert.ok(config.ANON_KEY);

const connection = () => new pg.Client({
  connectionString: config.DB_URL, statement_timeout: 12000, connectionTimeoutMillis: 5000
});
const api = () => createClient(config.API_URL, config.ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});
async function signIn(anonymous = false) {
  const client = api();
  const result = anonymous ? await client.auth.signInAnonymously() : await client.auth.signUp({
    email: randomUUID() + '@example.com', password: randomUUID() + 'Z9!',
    options: { data: { role: 'admin' } }
  });
  assert.equal(result.error?.message, undefined);
  assert.ok(result.data.session);
  assert.equal(result.data.user.is_anonymous, anonymous);
  return { client, id: result.data.user.id, email:result.data.user.email };
}
async function rows(client) {
  const result = await client.from('gc_contacts').select('tenant_id,name');
  assert.equal(result.error?.message, undefined);
  return result.data;
}

async function assertBlocked(db, other) {
  for (let i=0; i<100; i++) {
    const lock = await db.query('select pg_backend_pid()=any(pg_blocking_pids($1)) as waiting',[other.processID]);
    if (lock.rows[0].waiting) return;
    await delay(40);
  }
  assert.fail('the second operation must wait for the first transaction');
}

test('real local Auth and RLS', { timeout: 90000 }, async t => {
  const db = connection();
  await db.connect();
  t.after(() => db.end());
  const check = await db.query('select count(*)::int as n from public.gc_tenants');
  assert.equal(check.rows[0].n, 0);
  const grants = await db.query(`
    select p.proowner=c.relowner as same_owner, p.prosecdef as definer,
      has_function_privilege('authenticated',p.oid,'execute') as client_execute,
      has_function_privilege('anon',p.oid,'execute') as anon_execute
    from pg_proc p join pg_class c on c.oid='public.gc_memberships'::regclass
    where p.oid='gc_private.check_contact_owner()'::regprocedure`);
  assert.deepEqual(grants.rows, [{same_owner:true, definer:true, client_execute:false, anon_execute:false}]);
  const a = randomUUID(), b = randomUUID();
  const one = await signIn(), two = await signIn(), guest = await signIn(true);
  await db.query("insert into public.gc_tenants(id,name) values ($1,'A'),($2,'B')", [a,b]);
  await db.query(`insert into public.gc_memberships(tenant_id,user_id,role) values
    ($1,$3,'advisor'),($2,$4,'admin'),($1,$5,'admin'),($1,$4,'supervisor')`,
    [a,b,one.id,two.id,guest.id]);
  await db.query(`insert into public.gc_contacts(tenant_id,owner_id,name)
    values ($1,$3,'First'),($2,$4,'Second')`, [a,b,one.id,two.id]);

  await t.test('request identities, metadata, other tenant and anonymous JWT', async () => {
    const [first, second, foreign, anonymous] = await Promise.all([
      resolveActor(one.client,a), resolveActor(two.client,b),
      resolveActor(one.client,b), resolveActor(guest.client,a)
    ]);
    assert.deepEqual(first.actor, { id:one.id, tenantId:a, role:'advisor', active:true });
    assert.equal(second.actor.role,'admin');
    assert.deepEqual(foreign, {ok:false, reason:'denied'});
    assert.deepEqual(anonymous, {ok:false, reason:'denied'});
    assert.deepEqual(await rows(one.client), [{tenant_id:a,name:'First'}]);
    assert.deepEqual(await rows(guest.client), []);
    assert.equal((await resolveActor(two.client,a)).actor.role,'supervisor');
    const scoped = await two.client.from('gc_contacts').select('name').eq('tenant_id',b);
    assert.deepEqual(scoped.data,[{name:'Second'}]);
  });

  await t.test('PostgREST does not expose the trigger schema', async () => {
    const result = await two.client.schema('gc_private').from('gc_contacts').select('id');
    assert.equal(result.error?.code, 'PGRST106');
  });

  await t.test('platform configuration RPC uses real Auth and separates operator and tenant roles', async () => {
    const operator = await signIn();
    await db.query("insert into gc_private.platform_staff(user_id,role) values($1,'platform_admin')",[operator.id]);
    const params = {p_tenant:null,p_version:null,p_name:'Synthetic workshop',p_business_type:'trades',
      p_brand_color:'#0066FF',p_max_users:8,p_modules:['tasks','quotes','reports']};
    assert.equal((await two.client.rpc('gc_platform_save_workspace',params)).error?.code,'42501');
    const saved = await operator.client.rpc('gc_platform_save_workspace',params).single();
    assert.equal(saved.error?.message,undefined);
    const tenant = saved.data.tenant_id;
    const list = await operator.client.rpc('gc_platform_workspaces');
    assert.equal(list.error?.message,undefined);
    assert.deepEqual(list.data.map(x=>x.tenant_id),[tenant]);
    assert.deepEqual((await operator.client.from('gc_workspace_settings').select('tenant_id')).data,[]);
    assert.deepEqual((await two.client.from('gc_workspace_settings').select('tenant_id')).data,[]);
    await db.query("insert into public.gc_memberships(tenant_id,user_id,role) values($1,$2,'admin')",[tenant,two.id]);
    assert.deepEqual((await two.client.from('gc_workspace_settings').select('tenant_id')).data,[{tenant_id:tenant}]);
    await db.query('update gc_private.platform_staff set active=false where user_id=$1',[operator.id]);
    assert.equal((await operator.client.rpc('gc_platform_workspaces')).error?.code,'42501');
  });

  await t.test('secure onboarding, invitation lifecycle and concurrent workspace seats', async () => {
    const operator=await signIn(), owner=await signIn(), member=await signIn(), rival=await signIn();
    await db.query("insert into gc_private.platform_staff(user_id,role) values($1,'platform_admin')",[operator.id]);
    const params={p_tenant:null,p_version:null,p_name:'Synthetic trade',p_business_type:'trades',
      p_brand_color:'#0066FF',p_max_users:2,p_modules:['crm','tasks','reports']};
    const created=await operator.client.rpc('gc_platform_save_workspace',params).single();
    assert.equal(created.error?.message,undefined);
    const tenant=created.data.tenant_id;
    const issue=(user,email,role)=>user.client.rpc('gc_issue_workspace_invitation',
      {p_tenant:tenant,p_email:email,p_role:role});
    const accept=(user,token)=>user.client.rpc('gc_accept_workspace_invitation',{p_token:token});
    assert.equal((await issue(owner,owner.email,'admin')).error?.code,'42501');
    assert.equal((await issue(operator,owner.email,'advisor')).error?.code,'42501');
    const self=await issue(operator,operator.email,'admin');
    assert.equal(self.error?.message,undefined);
    assert.equal((await accept(operator,self.data.token)).error?.code,'42501');
    const previous=await issue(operator,owner.email,'admin');
    const invitation=await issue(operator,owner.email,'admin');
    assert.equal(invitation.error?.message,undefined);
    assert.equal((await accept(owner,previous.data.token)).error?.code,'42501');
    assert.equal((await accept(member,invitation.data.token)).error?.code,'42501');
    assert.equal((await accept(guest,invitation.data.token)).error?.code,'42501');
    const accepted=await accept(owner,invitation.data.token);
    assert.equal(accepted.error?.message,undefined);
    assert.deepEqual(accepted.data,{tenant_id:tenant,role:'admin'});
    assert.equal((await accept(owner,invitation.data.token)).error?.code,'42501');
    assert.equal((await issue(operator,member.email,'admin')).error?.code,'42501');
    assert.equal((await resolveActor(owner.client,tenant)).actor.role,'admin');
    assert.equal((await resolveActor(operator.client,tenant)).ok,false);
    assert.equal((await issue(member,member.email,'advisor')).error?.code,'42501');
    const expired=await issue(owner,member.email,'advisor');
    await db.query("update gc_private.workspace_invitations set expires_at=now()-interval '1 second' where id=$1",[expired.data.id]);
    assert.equal((await accept(member,expired.data.token)).error?.code,'42501');
    const first=await issue(owner,member.email,'advisor'), second=await issue(owner,rival.email,'supervisor');
    assert.equal(first.error?.message,undefined); assert.equal(second.error?.message,undefined);
    const admitted=await Promise.all([accept(member,first.data.token),accept(rival,second.data.token)]);
    assert.equal(admitted.filter(x=>!x.error).length,1);
    assert.equal(admitted.filter(x=>x.error?.code==='23514').length,1);
    const count=await db.query('select count(*)::int n from public.gc_memberships where tenant_id=$1 and active',[tenant]);
    assert.equal(count.rows[0].n,2);
    const stored=await db.query("select encode(secret_hash,'hex') hash,accepted_at from gc_private.workspace_invitations where id=$1",[invitation.data.id]);
    assert.equal(stored.rows[0].hash.length,64);
    assert.notEqual(stored.rows[0].hash,invitation.data.token);
    assert.ok(stored.rows[0].accepted_at);
    const reduced=await operator.client.rpc('gc_platform_save_workspace',{...params,p_tenant:tenant,p_version:1,p_max_users:1}).single();
    assert.equal(reduced.error?.code,'23514');
    const loser=admitted[0].error?member:rival, loserInvite=admitted[0].error?first:second;
    await db.query('update public.gc_memberships set active=false where tenant_id=$1 and user_id=$2',[tenant,owner.id]);
    assert.equal((await accept(loser,loserInvite.data.token)).error?.code,'42501');
    await db.query('update public.gc_memberships set active=true where tenant_id=$1 and user_id=$2',[tenant,owner.id]);
    assert.equal((await resolveActor(owner.client,tenant)).actor.role,'admin');
  });

  await t.test('commercial plans, immutable revisions, contracted seats and currency-isolated metrics', async () => {
    const operator=await signIn(), support=await signIn();
    await db.query("insert into gc_private.platform_staff(user_id,role) values($1,'platform_admin'),($2,'platform_support')",[operator.id,support.id]);
    const rpc=(user,name,params={})=>user.client.rpc(name,params);
    const core={p_code:'sample-ars',p_version:0,p_name:'Synthetic Commerce',p_currency:'ARS',
      p_monthly_minor:1500000,p_max_users:3,p_modules:['crm','tasks','reports']};
    assert.equal((await rpc(two,'gc_publish_commercial_plan',core)).error?.code,'42501');
    assert.equal((await rpc(support,'gc_platform_commercial_overview')).error?.code,'42501');
    assert.equal((await rpc(guest,'gc_platform_commercial_overview')).error?.code,'42501');
    const published=await rpc(operator,'gc_publish_commercial_plan',core);
    assert.equal(published.error?.message,undefined);
    assert.equal(published.data.version,1);
    const clash=await rpc(operator,'gc_publish_commercial_plan',core);
    assert.equal(clash.status,409,JSON.stringify(clash.error));
    const usd=await rpc(operator,'gc_publish_commercial_plan',{...core,p_code:'sample-usd',p_currency:'USD',p_monthly_minor:4500,p_max_users:7});
    assert.equal(usd.error?.message,undefined);
    async function create(name) {
      const response=await operator.client.rpc('gc_platform_save_workspace',{p_tenant:null,p_version:null,p_name:name,
        p_business_type:'retail',p_brand_color:'#0066FF',p_max_users:8,p_modules:['crm','tasks']}).single();
      assert.equal(response.error?.message,undefined);return response.data.tenant_id;
    }
    const first=await create('Synthetic ARS'),second=await create('Synthetic USD');
    await db.query("insert into public.gc_memberships(tenant_id,user_id,role) values($1,$2,'admin'),($1,$3,'advisor')",[first,two.id,one.id]);
    const license={p_tenant:first,p_version:0,p_workspace_version:1,p_plan_code:'sample-ars',p_plan_version:1,
      p_status:'active',p_monthly_minor:1400000,p_estimated_cost_minor:400000};
    assert.equal((await rpc(two,'gc_set_workspace_license',license)).error?.code,'42501');
    const active=await rpc(operator,'gc_set_workspace_license',license);
    assert.equal(active.error?.message,undefined);assert.equal(active.data.workspace_version,2);
    const config=await db.query('select max_users,modules from public.gc_workspace_settings where tenant_id=$1',[first]);
    assert.deepEqual(config.rows[0],{max_users:3,modules:['crm','tasks','reports']});
    const manual=await operator.client.rpc('gc_platform_save_workspace',{p_tenant:first,p_version:2,p_name:'Synthetic ARS',
      p_business_type:'retail',p_brand_color:'#0066FF',p_max_users:4,p_modules:['crm','tasks','reports']}).single();
    assert.equal(manual.error?.code,'23514');
    const revised=await rpc(operator,'gc_publish_commercial_plan',{...core,p_version:1,p_monthly_minor:2000000,p_max_users:1});
    assert.equal(revised.error?.message,undefined);assert.equal(revised.data.version,2);
    const rejected=await rpc(operator,'gc_set_workspace_license',{...license,p_version:1,p_workspace_version:2,p_plan_version:2});
    assert.equal(rejected.error?.code,'23514');
    const stale=await rpc(operator,'gc_set_workspace_license',{...license,p_workspace_version:2});
    assert.equal(stale.status,409,JSON.stringify(stale.error));
    const other=await rpc(operator,'gc_set_workspace_license',{...license,p_tenant:second,p_plan_code:'sample-usd',
      p_monthly_minor:null,p_estimated_cost_minor:null});
    assert.equal(other.error?.message,undefined);
    const overview=await rpc(operator,'gc_platform_commercial_overview');
    assert.equal(overview.error?.message,undefined);
    assert.deepEqual(overview.data.totals,[
      {currency:'ARS',active_contracts:1,mrr_minor:'1400000',known_cost_contracts:1,estimated_cost_minor:'400000',estimated_margin_minor:'1000000'},
      {currency:'USD',active_contracts:1,mrr_minor:'4500',known_cost_contracts:0,estimated_cost_minor:null,estimated_margin_minor:null}]);
    const tenant=overview.data.workspaces.find(x=>x.tenant_id===first);
    assert.equal(tenant.plan_version,1);assert.equal(tenant.license_version,1);
    assert.equal(tenant.active_users,2);assert.equal(tenant.max_users,3);
    assert.equal(tenant.monthly_minor,1400000);
    assert.equal(overview.data.plans.filter(x=>x.code==='sample-ars').length,2);
    assert.equal((await rpc(two,'gc_platform_commercial_overview')).error?.code,'42501');
    const paused=await rpc(operator,'gc_set_workspace_license',{...license,p_version:1,p_workspace_version:2,p_status:'paused'});
    assert.equal(paused.error?.message,undefined);
    const after=await rpc(operator,'gc_platform_commercial_overview');
    assert.deepEqual(after.data.totals.map(x=>x.currency),['USD']);
    assert.equal(after.data.workspaces.find(x=>x.tenant_id===first).max_users,3);
    const audit=await db.query('select count(*)::int n from gc_private.license_events where tenant_id=$1',[first]);
    assert.equal(audit.rows[0].n,2);
    await db.query('update gc_private.platform_staff set active=false where user_id=$1',[operator.id]);
    assert.equal((await rpc(operator,'gc_platform_commercial_overview')).error?.code,'42501');
  });

  await t.test('HTTP persistence and approvals', async t => {
    await testRoutes({t,db,config,one,two,guest,a,b});
  });

  await t.test('deactivation wins before assignment and revokes the existing session', async () => {
    const other = connection();
    await other.connect();
    let pending;
    try {
      await db.query('begin');
      await db.query('update public.gc_memberships set active=false where tenant_id=$1 and user_id=$2',[a,one.id]);
      pending = other.query(`insert into public.gc_contacts(tenant_id,owner_id,name)
        values ($1,$2,'Concurrent')`,[a,one.id]).then(() => 'unexpected success', err => err.code);
      await assertBlocked(db, other);
      await db.query('commit');
      assert.equal(await pending, '23503');
      assert.deepEqual(await resolveActor(one.client,a), {ok:false,reason:'denied'});
      assert.deepEqual(await rows(one.client), []);
      const history = await db.query('select name from public.gc_contacts where tenant_id=$1',[a]);
      assert.deepEqual(history.rows,[{name:'First'}]);
    } finally {
      await db.query('rollback');
      await pending;
      await other.end();
    }
  });

  await t.test('assignment first preserves history and blocks deactivation until commit', async () => {
    await db.query('update public.gc_memberships set active=true where tenant_id=$1 and user_id=$2',[a,one.id]);
    const other = connection();
    await other.connect();
    let pending;
    try {
      await db.query('begin');
      await db.query("insert into public.gc_contacts(tenant_id,owner_id,name) values ($1,$2,'Before revocation')",
        [a,one.id]);
      pending = other.query('update public.gc_memberships set active=false where tenant_id=$1 and user_id=$2',
        [a,one.id]).then(result => result.rowCount, err => err.code);
      await assertBlocked(db, other);
      await db.query('commit');
      assert.equal(await pending, 1);
      assert.deepEqual(await rows(one.client), []);
      const history = await db.query('select name from public.gc_contacts where tenant_id=$1 order by name',[a]);
      assert.deepEqual(history.rows,[{name:'Before revocation'},{name:'First'}]);
    } finally {
      await db.query('rollback');
      await pending;
      await other.end();
    }
  });
});
