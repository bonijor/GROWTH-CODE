import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {orderPayload,subscriptionPayload,oauthStart,stateHash,seal,unseal,testGrant,inspectOrder,inspectSubscription,inspectRecurringPayment,verifyWebhook,createTestProvider,checkoutUrl} from './mp-sandbox.mjs';
import {sandboxService} from '../server/mp-sandbox-service.mjs';
import {sandboxHttp} from '../server/mp-sandbox-http.mjs';
const id='10000000-0000-4000-8000-000000000001',tenant='20000000-0000-4000-8000-000000000001',actor='30000000-0000-4000-8000-000000000001';
const intent={id,circuit:'merchant',kind:'order',currency:'ARS',concept:'QA',amount_minor:125050};
const sub={...intent,circuit:'platform',kind:'subscription'};
const email='test_user_fixture@testuser.com',buyer='https://example.invalid/return',seller='42',app='99';
const now='2027-01-02T00:00:00.000Z';
const order={id:'ORDTSTFIXTURE1234567890',external_reference:id,user_id:seller,integration_data:{application_id:app},currency:'ARS',type:'online',processing_mode:'manual',total_amount:'1250.50',status:'created',last_updated_date:now,checkout_url:'https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=ORDTSTFIXTURE1234567890'};
const approval={...order,status:'processed',status_detail:'accredited',total_paid_amount:'1250.50',transactions:{payments:[{status:'processed',status_detail:'accredited',amount:'1250.50'}]}};
const grant={user_id:42,live_mode:false,access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600,scope:'read write offline_access'};
const cfg={mode:'test',payer:email,merchantSellers:new Set([seller]),billingSellers:new Set(['43']),merchant:{clientId:app,clientSecret:'fixture-secret',redirect:buyer,webhookSecret:'fixture-webhook'},platform:{clientId:'100',backUrl:buyer,webhookSecret:'fixture-billing'},billing:{seller:'43',access:'TEST-fixture',verifiedTest:true}};
test('Orders API payload uses exact decimal strings, manual and no fee or card fields',()=>{
 const p=orderPayload(intent,email);assert.deepEqual(p,{type:'online',processing_mode:'manual',capture_mode:'automatic_async',total_amount:'1250.50',external_reference:id,payer:{email},items:[{title:'QA',quantity:1,unit_price:'1250.50'}],expiration_time:'P1D'});
 assert.throws(()=>orderPayload({...intent,currency:'USD'},email));assert.throws(()=>orderPayload(intent,'real@example.com'));assert.throws(()=>orderPayload(sub,email));
});
test('pending subscription cannot charge a card directly',()=>{
 const p=subscriptionPayload(sub,email,buyer);assert.equal(p.status,'pending');assert.equal(p.auto_recurring.transaction_amount,1250.5);assert.ok(!('card_token_id'in p));assert.throws(()=>subscriptionPayload(intent,email,buyer));
});
test('OAuth state is random and verifier encrypted with tenant/actor AAD',()=>{
 const a=oauthStart(app,buyer),b=oauthStart(app,buyer),key=randomBytes(32);assert.notEqual(a.state,b.state);assert.match(a.url,/code_challenge_method=S256/);assert.equal(stateHash(a.state).length,64);
 const cipher=seal(key,{verifier:a.verifier},tenant+actor);assert.equal(unseal(key,cipher,tenant+actor).verifier,a.verifier);assert.throws(()=>unseal(key,cipher,'other'));
});
test('OAuth rejects live grant, wrong seller, missing write or invalid expiry',()=>{
 assert.equal(testGrant(grant,new Set([seller])).seller,seller);
 for(const patch of [{live_mode:true},{live_mode:undefined},{user_id:43},{scope:'read'},{expires_in:0}])assert.throws(()=>testGrant({...grant,...patch},new Set([seller])));
});
test('order must be sandbox, same tenant recipient, app and amount; accredited requires matching transaction',()=>{
 assert.equal(inspectOrder(order,intent,seller,app).status,'pending');assert.equal(inspectOrder(approval,intent,seller,app).status,'approved');
 for(const patch of [{id:'ORDLIVE1234567890'},{user_id:'43'},{integration_data:{application_id:'98'}},{external_reference:'other'},{currency:'USD'},{total_amount:'1250.51'}])assert.throws(()=>inspectOrder({...approval,...patch},intent,seller,app));
 assert.equal(inspectOrder({...approval,total_paid_amount:'10'},intent,seller,app).status,'review');
 assert.equal(inspectOrder({...approval,status:'charged_back'},intent,seller,app).status,'charged_back');
});
test('subscription authorization and recurring payment are distinct',()=>{
 const s={id:'PREAPP-1',external_reference:id,collector_id:43,application_id:100,status:'authorized',auto_recurring:{currency_id:'ARS',transaction_amount:1250.5,frequency:1,frequency_type:'months'},last_modified:now};
 assert.equal(inspectSubscription(s,sub,'43','100').status,'authorized');assert.throws(()=>inspectSubscription({...s,collector_id:42},sub,'43','100'));
 const p={id:123,live_mode:false,collector_id:43,external_reference:id,currency_id:'ARS',transaction_amount:1250.5,status:'approved',date_last_updated:now};
 assert.equal(inspectRecurringPayment(p,sub,'43').status,'approved');assert.throws(()=>inspectRecurringPayment({...p,live_mode:true},sub,'43'));
});
function event({resource=order.id,type='order',user=seller,secret=cfg.merchant.webhookSecret,live=false,request='req-1'}={}){
 const ts=Math.floor(Date.now()/1000).toString(),v=createHmac('sha256',secret).update('id:'+resource.toLowerCase()+';request-id:'+request+';ts:'+ts+';').digest('hex');
 return {query:new URLSearchParams({'data.id':resource}),headers:{'x-request-id':request,'x-signature':'ts='+ts+',v1='+v},body:{type,live_mode:live,user_id:user,data:{id:resource}},secret};
}
test('webhook verifies signature, query ID, test mode, replay timestamp and duplicate query keys',()=>{
 const x=event();assert.equal(verifyWebhook(x).id,order.id);
 assert.throws(()=>verifyWebhook({...x,body:{...x.body,live_mode:true}}));
 assert.throws(()=>verifyWebhook({...x,now:Date.now()+360000}));
 assert.throws(()=>verifyWebhook({...x,query:new URLSearchParams('data.id=A&data.id=B')}));
 assert.throws(()=>verifyWebhook({...x,headers:{...x.headers,'x-request-id':'modified'}}));
});
test('transport is opt-in, no redirects, Orders idempotency and OAuth test_token',async()=>{
 let calls=[];const fetchImpl=async(url,opts)=>{calls.push({url,opts});return {ok:true,json:async()=>order}};
 const off=createTestProvider({fetchImpl});await assert.rejects(()=>off.order(intent,email,{access:'fixture'}));assert.equal(calls.length,0);
 const p=createTestProvider({enabled:true,fetchImpl});await p.order(intent,email,{access:'fixture'});
 assert.equal(calls[0].url,'https://api.mercadopago.com/v1/orders');assert.equal(calls[0].opts.headers['x-idempotency-key'],id);assert.equal(calls[0].opts.redirect,'error');
 await p.exchange(cfg.merchant,'code','verifier');assert.equal(JSON.parse(calls[1].opts.body).test_token,true);
 assert.throws(()=>p.getOrder('ORDLIVE1234567890',{access:'fixture'}));assert.throws(()=>checkoutUrl('https://mercadopago.com.ar.evil.test/'));
});
test('service creates once, rejects cross-account webhook, never writes simulation ledger',async()=>{
 const key=randomBytes(32),g=testGrant(grant,cfg.merchantSellers),account={seller_id:seller,grant_ciphertext:seal(key,g,'mp-sandbox:'+tenant+':'+seller)};
 let row={intent_id:id,tenant_id:tenant,circuit:'merchant',kind:'order',amount_minor:125050,currency:'ARS',concept:'QA',seller_id:seller,application_id:app,attempt_state:'sending'},fresh=true,calls=0,notifications=0;
 const store={reserve:async()=>{const f=fresh;fresh=false;return {attempt:row,account,fresh:f}},
  created:async(_,r,url)=>row={...row,attempt_state:'created',provider_id:r.id,provider_status:r.status,checkout_url:url},uncertain:async()=>{},lookup:async()=>row,sellerAccount:async()=>account,webhook:async()=>{notifications++}};
 const provider={order:async()=>{calls++;return order},getOrder:async()=>approval};
 const svc=sandboxService({store,provider,config:cfg,key});assert.equal((await svc.start(actor,tenant,id)).state,'created');await svc.start(actor,tenant,id);assert.equal(calls,1);
 let x=event({user:'43'});await assert.rejects(()=>svc.webhook('merchant',x.query,x.headers,x.body));assert.equal(notifications,0);
 x=event();await svc.webhook('merchant',x.query,x.headers,x.body);assert.equal(notifications,1);
});
test('OAuth consumes state before exchange and never returns tokens',async()=>{
 const states=new Map(),key=randomBytes(32);let connected;
 const store={startOAuth:async(a,t,h,c)=>states.set(h,{a,t,verifier_ciphertext:c}),consumeOAuth:async(a,t,h)=>{const s=states.get(h);if(!s||s.a!==a||s.t!==t)return;states.delete(h);return s},connect:async(a,t,g,c)=>{connected=c}};
 const svc=sandboxService({store,provider:{exchange:async()=>grant},config:cfg,key});
 const {url}=await svc.oauthStart(actor,tenant),state=new URL(url).searchParams.get('state');
 await assert.rejects(()=>svc.oauthComplete(actor,'other',{state,code:'test'}));
 assert.deepEqual(await svc.oauthComplete(actor,tenant,{state,code:'test'}),{connected:true,mode:'sandbox'});assert.ok(connected&&!connected.includes('fixture-access'));
 await assert.rejects(()=>svc.oauthComplete(actor,tenant,{state,code:'test'}));
});
test('HTTP requires bearer, rejects caller-supplied actor and never leaks provider error',async t=>{
 const s=sandboxHttp({resolveUser:async tok=>tok==='valid'?actor:null,service:{start:async()=>{throw Error('secret-not-for-client')},oauthStart:async()=>({mode:'sandbox'})}});
 await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>s.close(r)));
 const root='http://127.0.0.1:'+s.address().port+'/v4/payments-sandbox/tenants/'+tenant;
 const post=(path,b,token)=>fetch(root+path,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(b)});
 assert.equal((await post('/oauth/start',{})).status,401);assert.equal((await post('/oauth/start',{actor},'valid')).status,400);
 assert.equal((await post('/oauth/start',{},'valid')).status,200);const r=await post('/intents/'+id+'/start',{},'valid');assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'sandbox_unavailable'});
});
