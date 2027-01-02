import test from 'node:test';import assert from 'node:assert/strict';
import {qaPreflight,requireQaAccountIsolation} from './mp-qa-preflight.mjs';
const config={GC_MP_TEST_BUYER_EMAIL:'test_user_fixture@testuser.com',GC_MP_TEST_MERCHANT_IDS:'11,12',GC_MP_TEST_BILLING_IDS:'13',GC_MP_CONNECT_APP_ID:'101',GC_MP_BILLING_APP_ID:'102'};
test('QA preflight accepts generated buyer only and separate collectors without enabling external payments',()=>{
 const r=qaPreflight(config);assert.equal(r.readyForAccountValidation,true);assert.equal(r.externalPaymentsEnabled,false);
 for(const e of [{GC_MP_TEST_BUYER_EMAIL:'real@example.com'},{GC_MP_TEST_BUYER_EMAIL:'other@testuser.com'},{GC_MP_TEST_BILLING_IDS:'11'},{GC_MP_TEST_MERCHANT_IDS:'11,11'},{GC_MP_TEST_MERCHANT_IDS:'11'},{GC_MP_CONNECT_APP_ID:'102'}])assert.equal(qaPreflight({...config,...e}).readyForAccountValidation,false);
});
test('preflight does not print email or account IDs or secrets',()=>{const r=JSON.stringify(qaPreflight({...config,GC_MP_CONNECT_CLIENT_SECRET:'secret'}));assert.ok(!r.includes('test_user_fixture'));assert.ok(!r.includes('101'));assert.ok(!r.includes('secret'));});

test('external startup rejects shared receiver, missing sellers or multiple Billing receivers',()=>{
 assert.equal(requireQaAccountIsolation(config).readyForAccountValidation,true);
 for(const patch of [{GC_MP_TEST_BILLING_IDS:'11'},{GC_MP_TEST_BILLING_IDS:'13,14'},{GC_MP_TEST_MERCHANT_IDS:''},{GC_MP_TEST_MERCHANT_IDS:'11'}])
  assert.throws(()=>requireQaAccountIsolation({...config,...patch}),/sandbox_account_isolation_required/);
});
