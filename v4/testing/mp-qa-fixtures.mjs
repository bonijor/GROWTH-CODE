// Synthetic provider for tests only. The injected fetch never reaches the network.
import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {createTestProvider,fmt} from '../core/mp-sandbox.mjs';
export const QA = Object.freeze({a:'987650011',b:'987650012',billing:'987650013',connectApp:'9911',billingApp:'9912',email:'test_user_fixture@testuser.com'});
const callback='https://example.invalid/return';
export const qaConfig=()=>({mode:'test',payer:QA.email,merchantSellers:new Set([QA.a,QA.b]),billingSellers:new Set([QA.billing]),
 merchant:{clientId:QA.connectApp,clientSecret:'fixture',redirect:callback,webhookSecret:'fixture-connect'},
 platform:{clientId:QA.billingApp,backUrl:callback,webhookSecret:'fixture-billing'},
 billing:{seller:QA.billing,access:'TEST-fixture-billing',verifiedTest:true}});
export const SCENARIOS=Object.freeze([
 {key:'product',kind:'order',tenant:'a',amount:10000,circuit:'merchant',concept:'Producto QA'},
 {key:'service',kind:'service',tenant:'b',amount:25000,circuit:'merchant',concept:'Servicio QA'},
 {key:'subscription',kind:'subscription',tenant:'a',amount:50000,circuit:'platform',concept:'Pack mensual QA'},
 {key:'decline',kind:'order',tenant:'b',amount:15000,circuit:'merchant',concept:'Pago rechazado QA'},
 {key:'duplicate',kind:'order',tenant:'a',amount:10000,circuit:'merchant',concept:'Cobro único QA'}
]);
export function qaFixtureProvider(config=qaConfig()){
 const orders=new Map(),subscriptions=new Map(),payments=new Map(),posts=new Map();
 let seq=0;
 const mark=id=>posts.set(id,(posts.get(id)||0)+1);
 const stamp=i=>new Date(Date.UTC(2027,0,2,0,i)).toISOString();
 const provider=createTestProvider({enabled:true,fetchImpl:async(url,opts)=>{
  const u=new URL(url),body=opts.body?JSON.parse(opts.body):null,auth=opts.headers.authorization;
  assert.equal(u.origin,'https://api.mercadopago.com');assert.equal(opts.redirect,'error');
  let data;
  if(u.pathname==='/oauth/token'&&opts.method==='POST'){
   assert.equal(body.test_token,true);const seller=body.code==='qa-a'?QA.a:body.code==='qa-b'?QA.b:null;assert.ok(seller);
   data={user_id:seller,live_mode:false,access_token:'fixture-'+seller,refresh_token:'fixture-refresh-'+seller,scope:'read write',expires_in:3600};
  }else if(u.pathname==='/v1/orders'&&opts.method==='POST'){
   const seller=auth?.slice('Bearer fixture-'.length);assert.ok(config.merchantSellers.has(seller));
   assert.equal(body.payer.email,QA.email);assert.equal(opts.headers['x-idempotency-key'],body.external_reference);
   assert.equal(body.type,'online');assert.equal(body.processing_mode,'manual');mark(body.external_reference);
   const id='ORDTSTQA'+String(++seq).padStart(12,'0');
   data={id,external_reference:body.external_reference,user_id:seller,integration_data:{application_id:QA.connectApp},
    currency:'ARS',type:body.type,processing_mode:body.processing_mode,total_amount:body.total_amount,status:'created',
    last_updated_date:stamp(0),checkout_url:'https://www.mercadopago.com.ar/checkout/v1/redirect?order_id='+id};
   orders.set(id,data);
  }else if(u.pathname.startsWith('/v1/orders/')&&opts.method==='GET'){
   data=orders.get(u.pathname.split('/').pop());assert.ok(data);assert.equal(auth,'Bearer fixture-'+data.user_id);
  }else if(u.pathname==='/preapproval'&&opts.method==='POST'){
   assert.equal(auth,'Bearer TEST-fixture-billing');assert.equal(body.payer_email,QA.email);assert.equal(body.status,'pending');assert.ok(!('card_token_id' in body));
   mark(body.external_reference);const id='QA-PREAPP-'+(++seq);
   data={id,external_reference:body.external_reference,collector_id:QA.billing,application_id:QA.billingApp,
    auto_recurring:body.auto_recurring,status:'pending',last_modified:stamp(0),init_point:'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id='+id};
   subscriptions.set(id,data);
  }else if(u.pathname.startsWith('/preapproval/')&&opts.method==='GET'){
   assert.equal(auth,'Bearer TEST-fixture-billing');data=subscriptions.get(u.pathname.split('/').pop());
  }else if(u.pathname.startsWith('/v1/payments/')&&opts.method==='GET'){
   assert.equal(auth,'Bearer TEST-fixture-billing');data=payments.get(u.pathname.split('/').pop());
  }else throw Error('unexpected_fixture_route');
  assert.ok(data);return {ok:true,json:async()=>structuredClone(data)};
 }});
 function orderFor(ref){const row=[...orders.values()].find(r=>r.external_reference===ref);assert.ok(row);return row}
 function subFor(ref){const row=[...subscriptions.values()].find(r=>r.external_reference===ref);assert.ok(row);return row}
 function settleOrder(ref,approve){
  const row=orderFor(ref);Object.assign(row,approve?{status:'processed',status_detail:'accredited',total_paid_amount:row.total_amount,
   transactions:{payments:[{status:'processed',status_detail:'accredited',amount:row.total_amount}]}}:
   {status:'failed',status_detail:'rejected_by_issuer',total_paid_amount:'0.00',transactions:{payments:[{status:'failed',amount:row.total_amount}]}});
  row.last_updated_date=stamp(1);return row;
 }
 function authorizeSubscription(ref){const row=subFor(ref);row.status='authorized';row.last_modified=stamp(1);return row}
 function recurring(ref){const sub=subFor(ref),id=String(987600000+(++seq));const p={id,live_mode:false,collector_id:QA.billing,external_reference:ref,currency_id:'ARS',
  transaction_amount:sub.auto_recurring.transaction_amount,status:'approved',date_last_updated:stamp(2),metadata:{preapproval_id:sub.id}};payments.set(id,p);return p}
 return {provider,posts,orderFor,subFor,settleOrder,authorizeSubscription,recurring};
}
export async function notice(service,circuit,type,id,seller,secret,request='qa-'+randomBytes(8).toString('hex')){
 const ts=Math.floor(Date.now()/1000).toString(),sig=createHmac('sha256',secret).update('id:'+id.toLowerCase()+';request-id:'+request+';ts:'+ts+';').digest('hex');
 return service.webhook(circuit,new URLSearchParams({'data.id':id}),{'x-request-id':request,'x-signature':'ts='+ts+',v1='+sig},{type,live_mode:false,user_id:seller,data:{id}});
}
export async function connectQA(service,actor,tenant,key){
 const {url}=await service.oauthStart(actor,tenant);const state=new URL(url).searchParams.get('state');
 await service.oauthComplete(actor,tenant,{state,code:'qa-'+key});
}
export async function runQAScenario({scenario:s,service,fixture,config,actor,tenant,intentId}){
 const start=()=>service.start(actor,tenant,intentId);
 const first=s.key==='duplicate'?(await Promise.all([start(),start()]))[0]:await start();
 assert.ok(first);assert.equal((await service.read(actor,tenant,intentId)).state,'created');
 assert.equal(fixture.posts.get(intentId),1);
 if(s.circuit==='platform'){
  const sub=fixture.subFor(intentId);assert.equal(sub.auto_recurring.transaction_amount,s.amount/100);
  assert.equal((await service.read(actor,tenant,intentId)).status,'pending');
  fixture.authorizeSubscription(intentId);
  await notice(service,'platform','subscription_preapproval',sub.id,QA.billing,config.platform.webhookSecret);
  assert.equal((await service.read(actor,tenant,intentId)).status,'authorized');
  const payment=fixture.recurring(intentId);
  await notice(service,'platform','payment',payment.id,QA.billing,config.platform.webhookSecret);
  return {status:'authorized',paymentId:payment.id};
 }
 const row=fixture.settleOrder(intentId,s.key!=='decline');
 assert.equal(row.total_amount,fmt(s.amount));const seller=QA[s.tenant];assert.equal(row.user_id,seller);
 const request='qa-'+intentId;
 await assert.rejects(()=>notice(service,'merchant','order',row.id,seller===QA.a?QA.b:QA.a,config.merchant.webhookSecret));
 await notice(service,'merchant','order',row.id,seller,config.merchant.webhookSecret,request);
 await notice(service,'merchant','order',row.id,seller,config.merchant.webhookSecret,request);
 const actual=await service.read(actor,tenant,intentId);
 assert.equal(actual.status,s.key==='decline'?'failed':'approved');assert.equal(fixture.posts.get(intentId),1);
 return {status:actual.status,request};
}
