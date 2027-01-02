import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,createHash} from 'node:crypto';
import {checkoutPreference,pendingSubscription,matchesTestPayment,verifyTestSignature,oauthTestChallenge} from './payments.mjs';
const intent={id:'10000000-0000-4000-8000-000000000001',mode:'simulation',circuit:'merchant',kind:'order',currency:'ARS',amount_minor:125050,concept:'Pedido ejemplo'};
const options={backUrl:'https://example.invalid/return',notificationUrl:'https://example.invalid/webhook',payerEmail:'buyer@example.invalid'};
test('checkout contract uses immutable integer cents and no fee or secrets',()=>{
 const p=checkoutPreference(intent,options);assert.equal(p.items[0].unit_price,1250.5);assert.equal(p.external_reference,intent.id);assert.equal(p.items[0].currency_id,'ARS');assert.ok(!('marketplace_fee' in p));
});
test('rejects live, invalid currency, unsafe amount and http callback',()=>{
 for(const bad of [{mode:'production'},{currency:'USD'},{amount_minor:1.5},{amount_minor:0},{kind:'subscription'}])assert.throws(()=>checkoutPreference({...intent,...bad},options));
 assert.throws(()=>checkoutPreference(intent,{...options,backUrl:'http://example.invalid'}));
});
test('monthly subscription starts pending and is platform only',()=>{
 const sub={...intent,circuit:'platform',kind:'subscription'};const p=pendingSubscription(sub,options);
 assert.equal(p.status,'pending');assert.equal(p.auto_recurring.frequency,1);assert.equal(p.auto_recurring.frequency_type,'months');assert.ok(!('card_token_id' in p));
 assert.throws(()=>pendingSubscription({...sub,circuit:'merchant'},options));
});
test('verified provider result must match reference, collector, amount, currency and test approval',()=>{
 const p={id:123,live_mode:false,collector_id:42,external_reference:intent.id,currency_id:'ARS',transaction_amount:1250.5,status:'approved'};
 assert.ok(matchesTestPayment(intent,p,'42'));
 for(const bad of [{collector_id:43},{external_reference:'other'},{transaction_amount:1250.51},{currency_id:'USD'},{live_mode:true},{status:'pending'},{id:null}])assert.equal(matchesTestPayment(intent,{...p,...bad},'42'),false);
});
test('signature fixture rejects modification, stale timestamps and malformed digest',()=>{
 const ts='1760000000',secret='fixture-secret',dataId='ABC',requestId='req-123',now=Number(ts)*1000;
 const sig=createHmac('sha256',secret).update('id:abc;request-id:req-123;ts:'+ts+';').digest('hex');
 const fixture={dataId,requestId,signature:'ts='+ts+',v1='+sig,secret,now};
 assert.ok(verifyTestSignature(fixture));
 for(const bad of [{dataId:'ABD'},{requestId:'other'},{now:now+301000},{signature:'ts='+ts+',v1=bad'}])assert.equal(verifyTestSignature({...fixture,...bad}),false);
});
test('PKCE challenge is S256 and random per attempt',()=>{
 const a=oauthTestChallenge(),b=oauthTestChallenge();assert.notEqual(a.state,b.state);assert.notEqual(a.verifier,b.verifier);assert.equal(a.challenge,createHash('sha256').update(a.verifier).digest('base64url'));assert.equal(a.method,'S256');
});
