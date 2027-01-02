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
  return { client, id: result.data.user.id };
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
