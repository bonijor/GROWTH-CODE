import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveActor } from './session.mjs';
const tenant = '00000000-0000-0000-0000-000000000001';
const id = '00000000-0000-0000-0000-000000000002';
const other = '00000000-0000-0000-0000-000000000003';
const user = { id, is_anonymous: false, user_metadata: { role: 'admin' } };
const membership = { tenant_id: tenant, user_id: id, role: 'advisor', active: true };
function mock({ auth = { data: { user } }, row = membership, dbError = null } = {}) {
  const calls = [];
  const query = { select: fields => { calls.push(['select', fields]); return query; }, eq: (...args) => { calls.push(args); return query; }, maybeSingle: async () => ({ data: row, error: dbError }) };
  return { calls, auth: { getUser: async () => auth }, from: table => { calls.push(['table', table]); return query; } };
}
test('verified membership beats editable metadata and scopes query', async () => {
  const client = mock();
  const result = await resolveActor(client, tenant);
  assert.deepEqual(result, { ok: true, actor: { id, tenantId: tenant, role: 'advisor', active: true } });
  assert.equal(Object.isFrozen(result.actor), true);
  assert.deepEqual(client.calls, [['table','gc_memberships'],['select','tenant_id,user_id,role,active'],['tenant_id',tenant],['user_id',id],['active',true]]);
});
for (const [name, options] of [
  ['no membership', { row: null }],
  ['cross tenant row', { row: { ...membership, tenant_id: other } }],
  ['cross user row', { row: { ...membership, user_id: other } }],
  ['inactive membership', { row: { ...membership, active: false } }],
  ['unknown role', { row: { ...membership, role: 'constructor' } }],
  ['anonymous user', { auth: { data: { user: { ...user, is_anonymous: true } } } }],
  ['no user', { auth: { data: { user: null } } }],
  ['invalid token', { auth: { error: { status: 401 } } }],
]) test(name, async () => assert.deepEqual(await resolveActor(mock(options), tenant), { ok: false, reason: 'denied' }));
test('invalid tenant does not query', async () => {
  const client = mock();
  assert.deepEqual(await resolveActor(client, 'not-a-uuid'), { ok: false, reason: 'denied' });
  assert.deepEqual(client.calls, []);
});
test('database failure is fail closed', async () => assert.deepEqual(await resolveActor(mock({ dbError: { message: 'private' } }), tenant), { ok: false, reason: 'unavailable' }));
test('auth provider failure is fail closed', async () => assert.deepEqual(await resolveActor(mock({ auth: { error: { status: 503 } } }), tenant), { ok: false, reason: 'unavailable' }));
test('exception is fail closed', async () => assert.deepEqual(await resolveActor({ auth: { getUser: async () => { throw Error('private'); } } }, tenant), { ok: false, reason: 'unavailable' }));

test('missing session is denied and never starts a membership lookup', async () => {
  for (const error of [{ name: 'AuthSessionMissingError', status: 400 }, { status: 403 }]) {
    const client = mock({ auth: { error } });
    assert.deepEqual(await resolveActor(client, tenant), { ok: false, reason: 'denied' });
    assert.deepEqual(client.calls, []);
  }
});
test('requires explicit non-anonymous identity and valid user id before lookup', async () => {
  for (const fields of [{ is_anonymous: undefined }, { is_anonymous: 'false' }, { id: 'bad' }]) {
    const client = mock({ auth: { data: { user: { ...user, ...fields } } } });
    assert.deepEqual(await resolveActor(client, tenant), { ok: false, reason: 'denied' });
    assert.deepEqual(client.calls, []);
  }
});
test('successive requests recheck membership and do not retain an old role', async () => {
  const row = { ...membership, role: 'admin' };
  const client = mock({ row });
  assert.equal((await resolveActor(client, tenant)).actor.role, 'admin');
  row.role = 'administrative';
  assert.equal((await resolveActor(client, tenant)).actor.role, 'administrative');
  row.active = false;
  assert.deepEqual(await resolveActor(client, tenant), { ok: false, reason: 'denied' });
  assert.equal(client.calls.filter(([key]) => key === 'table').length, 3);
});
test('database exceptions and ambiguous results do not disclose provider detail', async () => {
  const client = mock();
  client.from = () => { throw Error('private'); };
  for (const provider of [client, mock({ row: membership, dbError: { code: 'PGRST116' } })]) {
    assert.deepEqual(await resolveActor(provider, tenant), { ok: false, reason: 'unavailable' });
  }
});
