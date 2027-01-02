import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {sandboxService} from '../server/mp-sandbox-service.mjs';
import {seal} from './mp-sandbox.mjs';
import {QA,SCENARIOS,qaConfig,qaFixtureProvider,runQAScenario} from '../testing/mp-qa-fixtures.mjs';

// Local in-memory persistence fixture. The independent CI test uses real SQL.
for(const scenario of SCENARIOS)test('QA simulated '+scenario.key+' ARS '+scenario.amount/100,async()=>{
 const config=qaConfig(),fixture=qaFixtureProvider(config),key=randomBytes(32),intentId=randomUUID(),tenant=randomUUID(),actor=randomUUID();
 let row, recurringCount=0;const deliveries=new Set();
 const seller=scenario.circuit==='merchant'?QA[scenario.tenant]:QA.billing;
 const account=scenario.circuit==='merchant'?{seller_id:seller,grant_ciphertext:seal(key,{seller,access:'fixture-'+seller,expiresAt:Date.now()+3600000},'mp-sandbox:'+tenant+':'+seller)}:config.billing;
 const store={
  reserve:async()=>{if(row)return {attempt:row,account,fresh:false};row={intent_id:intentId,tenant_id:tenant,circuit:scenario.circuit,kind:scenario.kind,amount_minor:scenario.amount,currency:'ARS',concept:scenario.concept,seller_id:seller,application_id:config[scenario.circuit].clientId,attempt_state:'sending'};return {attempt:row,account,fresh:true}},
  created:async(_,res,url)=>row={...row,attempt_state:'created',provider_id:res.id,provider_status:res.status,checkout_url:url},
  uncertain:async()=>{throw Error('unexpected_uncertain')},read:async()=>row,
  lookup:async(c,id)=>c===row.circuit&&id===row.provider_id?row:null,
  lookupIntent:async(c,id)=>c===row.circuit&&id===intentId?row:null,
  sellerAccount:async()=>account,
  webhook:async(evt,attempt,res,recurring)=>{if(deliveries.has(evt.requestId))return false;deliveries.add(evt.requestId);if(recurring)recurringCount++;else row={...row,provider_status:res.status};return true}
 };
 const service=sandboxService({store,provider:fixture.provider,config,key});
 await runQAScenario({scenario,service,fixture,config,actor,tenant,intentId});
 assert.equal(recurringCount,scenario.circuit==='platform'?1:0);assert.equal(deliveries.size,scenario.circuit==='platform'?2:1);
});
