// Runs only on the disposable CI stack; fake remote transport, actual DB/store.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID,randomBytes,createHmac} from 'node:crypto';
import pg from 'pg';
import {sandboxStore} from '../../server/mp-sandbox-store.mjs';
import {sandboxService} from '../../server/mp-sandbox-service.mjs';
assert.equal(process.env.GITHUB_ACTIONS,'true');
const cfg=JSON.parse(execFileSync('supabase',['status','-o','json'],{encoding:'utf8'}));
assert.equal(new URL(cfg.DB_URL).host,'127.0.0.1:54322');
test('real Supabase store: tenant scope, OAuth replay, concurrent reserve, verified webhook and no simulated mutation',async t=>{
 const pool=new pg.Pool({connectionString:cfg.DB_URL,max:4});t.after(()=>pool.end());
 const staff=randomUUID(),a=randomUUID(),b=randomUUID(),db=await pool.connect();let tenant,foreign,intent;
 try{
  await db.query('begin');
  for(const id of [staff,a,b])await db.query('insert into auth.users(id,email) values($1,$2)',[id,id+'@example.invalid']);
  await db.query("insert into gc_private.platform_staff(user_id,role) values($1,'platform_admin')",[staff]);
  await db.query('set local role authenticated');
  const claims=async id=>db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:id,role:'authenticated',is_anonymous:false})]);
  await claims(staff);
  const ws=async name=>(await db.query("select (public.gc_platform_save_workspace(null,null,$1,'retail','#0066FF',4,array['crm'])).tenant_id id",[name])).rows[0].id;
  tenant=await ws('MP fixture A');foreign=await ws('MP fixture B');
  await db.query('reset role');
  await db.query("insert into public.gc_memberships(tenant_id,user_id,role) values($1,$2,'admin'),($3,$4,'admin')",[tenant,a,foreign,b]);
  await db.query('set local role authenticated');await claims(a);
  await db.query('select public.gc_payment_test_connect($1,true,0)',[tenant]);
  intent=(await db.query("select public.gc_payment_test_create($1,'merchant','order','QA-1','QA fixture',125050,null,null) as v",[tenant])).rows[0].v;
  await db.query('commit');
 }catch(e){await db.query('rollback');throw e}finally{db.release()}
 const store=sandboxStore(pool),key=randomBytes(32),seller='987654321',app='99',secret='fixture-webhook',email='test_user_fixture@testuser.com';
 const config={mode:'test',payer:email,merchantSellers:new Set([seller]),billingSellers:new Set(),merchant:{clientId:app,clientSecret:'fixture',redirect:'https://example.invalid/return',webhookSecret:secret},platform:{clientId:'100',backUrl:'https://example.invalid/return',webhookSecret:'billing'},billing:null};
 const remote={id:'ORDTSTFIXTURE1234567890',external_reference:intent.id,user_id:seller,integration_data:{application_id:app},currency:'ARS',type:'online',processing_mode:'manual',total_amount:'1250.50',status:'created',last_updated_date:'2027-01-02T00:00:00Z',checkout_url:'https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=ORDTSTFIXTURE1234567890'};
 let calls=0;
 const provider={exchange:async()=>({user_id:seller,live_mode:false,access_token:'test-fixture-access',refresh_token:'test-fixture-refresh',scope:'read write',expires_in:3600}),order:async()=>{calls++;return remote},getOrder:async()=>({...remote,status:'processed',status_detail:'accredited',total_paid_amount:'1250.50',last_updated_date:'2027-01-02T00:01:00Z',transactions:{payments:[{status:'processed',status_detail:'accredited',amount:'1250.50'}]}})};
 const s=sandboxService({store,provider,config,key});
 await assert.rejects(()=>s.oauthStart(a,foreign));
 const {url}=await s.oauthStart(a,tenant),state=new URL(url).searchParams.get('state');
 await assert.rejects(()=>s.oauthComplete(b,tenant,{state,code:'fixture'}));
 await s.oauthComplete(a,tenant,{state,code:'fixture'});await assert.rejects(()=>s.oauthComplete(a,tenant,{state,code:'fixture'}));
 await assert.rejects(()=>s.start(b,tenant,intent.id));
 await Promise.all([s.start(a,tenant,intent.id),s.start(a,tenant,intent.id)]);assert.equal(calls,1);
 assert.equal((await s.read(a,tenant,intent.id)).state,'created');await assert.rejects(()=>s.read(staff,tenant,intent.id));
 const ts=Math.floor(Date.now()/1000).toString(),request='fixture-req',sig=createHmac('sha256',secret).update('id:'+remote.id.toLowerCase()+';request-id:'+request+';ts:'+ts+';').digest('hex');
 const args=['merchant',new URLSearchParams({'data.id':remote.id}),{'x-request-id':request,'x-signature':'ts='+ts+',v1='+sig},{type:'order',live_mode:false,user_id:seller,data:{id:remote.id}}];
 await s.webhook(...args);await s.webhook(...args);
 assert.equal((await s.read(a,tenant,intent.id)).status,'approved');
 const rows=await pool.query('select status from gc_private.payment_test_intents where id=$1',[intent.id]);assert.equal(rows.rows[0].status,'pending');
 const d=await pool.query("select count(*)::int n from gc_private.mp_sandbox_deliveries where circuit='merchant' and request_id=$1",[request]);assert.equal(d.rows[0].n,1);
 const token=await pool.query('select grant_ciphertext from gc_private.mp_test_sellers where tenant_id=$1',[tenant]);assert.ok(!token.rows[0].grant_ciphertext.includes('test-fixture-access'));
});

import {QA,SCENARIOS,qaConfig,qaFixtureProvider,connectQA,runQAScenario} from '../../testing/mp-qa-fixtures.mjs';
test('five requested QA payments on real local Supabase, isolated merchants and Billing',async t=>{
 const pool=new pg.Pool({connectionString:cfg.DB_URL,max:4});t.after(()=>pool.end());
 const users={staff:randomUUID(),a:randomUUID(),b:randomUUID()},tenants={},intents={},db=await pool.connect();
 try{
  await db.query('begin');
  for(const id of Object.values(users))await db.query('insert into auth.users(id,email) values($1,$2)',[id,id+'@example.invalid']);
  await db.query("insert into gc_private.platform_staff(user_id,role) values($1,'platform_admin')",[users.staff]);
  await db.query('set local role authenticated');
  const claims=async id=>db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:id,role:'authenticated',is_anonymous:false})]);
  await claims(users.staff);
  for(const k of ['a','b'])tenants[k]=(await db.query("select (public.gc_platform_save_workspace(null,null,$1,'retail','#0066FF',4,array['crm'])).tenant_id id",['QA Payments '+k])).rows[0].id;
  const plan='qa-payments-'+randomUUID().slice(0,8);
  await db.query("select public.gc_publish_commercial_plan($1,0,'Pack mensual QA','ARS',50000,4,array['crm'])",[plan]);
  await db.query("select public.gc_set_workspace_license($1,0,1,$2,1,'draft',50000,null)",[tenants.a,plan]);
  intents.subscription=(await db.query("select public.gc_payment_test_create($1,'platform','subscription',null,null,null,'2027-01-01',null) v",[tenants.a])).rows[0].v;
  await db.query('reset role');
  for(const k of ['a','b'])await db.query("insert into public.gc_memberships(tenant_id,user_id,role) values($1,$2,'admin')",[tenants[k],users[k]]);
  await db.query('set local role authenticated');
  for(const k of ['a','b']){
   await claims(users[k]);await db.query('select public.gc_payment_test_connect($1,true,0)',[tenants[k]]);
   for(const s of SCENARIOS.filter(s=>s.tenant===k&&s.circuit==='merchant'))
    intents[s.key]=(await db.query("select public.gc_payment_test_create($1,'merchant',$2,$3,$4,$5,null,null) v",[tenants[k],s.kind,'QA-'+s.key,s.concept,s.amount])).rows[0].v;
  }
  await db.query('commit');
 }catch(e){await db.query('rollback');throw e}finally{db.release()}
 const config=qaConfig(),fixture=qaFixtureProvider(config),service=sandboxService({store:sandboxStore(pool),provider:fixture.provider,config,key:randomBytes(32)});
 await connectQA(service,users.a,tenants.a,'a');await connectQA(service,users.b,tenants.b,'b');
 await assert.rejects(()=>service.start(users.a,tenants.b,intents.service.id));
 await assert.rejects(()=>service.start(users.a,tenants.a,intents.subscription.id));
 const results={};
 for(const scenario of SCENARIOS){
  const id=intents[scenario.key].id,tenant=tenants[scenario.tenant],actor=scenario.circuit==='platform'?users.staff:users[scenario.tenant];
  assert.equal(Number(intents[scenario.key].amount_minor),scenario.amount);
  results[scenario.key]=await runQAScenario({scenario,service,fixture,config,actor,tenant,intentId:id});
  if(scenario.circuit==='merchant'){
   const other=scenario.tenant==='a'?'b':'a';
   await assert.rejects(()=>service.read(users[other],tenant,id));
   const row=(await pool.query('select count(*)::int n from gc_private.mp_sandbox_deliveries where circuit=$1 and request_id=$2',['merchant',results[scenario.key].request])).rows[0];
   assert.equal(row.n,1);
  }
 }
 const payment=(await pool.query('select provider_status,intent_id from gc_private.mp_sandbox_recurring_payments where provider_id=$1',[results.subscription.paymentId])).rows[0];
 assert.equal(payment.provider_status,'approved');assert.equal(payment.intent_id,intents.subscription.id);
 const expected=new Map(SCENARIOS.map(s=>[intents[s.key].id,s]));
 const attempts=(await pool.query('select intent_id,circuit,seller_id,amount_minor,provider_status from gc_private.mp_sandbox_attempts where intent_id=any($1::uuid[])',[[...expected.keys()]])).rows;
 assert.equal(attempts.length,5);
 for(const row of attempts){const s=expected.get(row.intent_id);assert.equal(Number(row.amount_minor),s.amount);assert.equal(row.circuit,s.circuit);assert.equal(row.seller_id,s.circuit==='platform'?QA.billing:QA[s.tenant]);assert.equal(row.provider_status,results[s.key].status)}
 const ledger=(await pool.query('select status from gc_private.payment_test_intents where id=any($1::uuid[])',[[...expected.keys()]])).rows;
 assert.equal(ledger.length,5);assert.ok(ledger.every(r=>r.status==='pending'));
 const lic=(await pool.query('select status from gc_private.workspace_licenses where tenant_id=$1',[tenants.a])).rows[0];assert.equal(lic.status,'draft');
 assert.equal([...fixture.posts.values()].reduce((a,b)=>a+b,0),5);
});
