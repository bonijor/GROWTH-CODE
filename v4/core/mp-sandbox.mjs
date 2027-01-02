// Test-only Mercado Pago transport. No production credential path, card data or charge endpoint.
import {createCipheriv,createDecipheriv,randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {oauthTestChallenge} from './payments.mjs';
export const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
export const seller=v=>typeof v==='string'&&/^\d{1,20}$/.test(v);
export const testEmail=v=>typeof v==='string'&&/^test_user_[a-z0-9]+@testuser\.com$/i.test(v);
const money=n=>Number.isSafeInteger(n)&&n>0&&n<=1e12;
export const fmt=n=>{if(!money(n))throw Error('invalid_amount');return `${Math.floor(n/100)}.${String(n%100).padStart(2,'0')}`};
const sameAmount=(s,n)=>typeof s==='string'&&/^\d+(\.\d{1,2})?$/.test(s)&&Number(s)*100<=1e12+1&&Math.abs(Number(s)*100-n)<1e-5;
const https=s=>{const u=new URL(s);if(u.protocol!=='https:'||u.username||u.password||u.hash)throw Error('invalid_url');return u.href};
const providerId=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const testOrderId=v=>typeof v==='string'&&/^ORDTST[A-Z0-9]{10,64}$/.test(v);
export function orderPayload(intent,email){
 if(!uuid(intent.id)||intent.circuit!=='merchant'||!['order','service'].includes(intent.kind)||intent.currency!=='ARS'||!testEmail(email)
 ||typeof intent.concept!=='string'||!intent.concept.trim()||intent.concept.length>160)throw Error('invalid_order');
 const total=fmt(intent.amount_minor);
 return {type:'online',processing_mode:'manual',capture_mode:'automatic_async',total_amount:total,external_reference:intent.id,
  payer:{email},items:[{title:intent.concept,quantity:1,unit_price:total}],expiration_time:'P1D'};
}
export function subscriptionPayload(intent,email,backUrl){
 if(!uuid(intent.id)||intent.circuit!=='platform'||intent.kind!=='subscription'||intent.currency!=='ARS'||!testEmail(email)
 ||typeof intent.concept!=='string'||!intent.concept.trim()||intent.concept.length>160)throw Error('invalid_subscription');
 return {reason:intent.concept,external_reference:intent.id,payer_email:email,status:'pending',
  auto_recurring:{frequency:1,frequency_type:'months',transaction_amount:Number(fmt(intent.amount_minor)),currency_id:'ARS'},back_url:https(backUrl)};
}
export function oauthStart(clientId,redirect){
 if(!seller(clientId))throw Error('invalid_client');
 const {state,verifier,challenge}=oauthTestChallenge(),url=new URL('https://auth.mercadopago.com/authorization');
 for(const [k,v] of Object.entries({client_id:clientId,response_type:'code',platform_id:'mp',state,redirect_uri:https(redirect),
  code_challenge:challenge,code_challenge_method:'S256'}))url.searchParams.set(k,v);
 return {state,verifier,url:url.href};
}
export const stateHash=s=>createHash('sha256').update(s).digest('hex');
export function seal(key,value,aad){
 if(!Buffer.isBuffer(key)||key.length!==32)throw Error('invalid_key');
 const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(aad));
 const body=Buffer.concat([c.update(JSON.stringify(value)),c.final()]);
 return Buffer.concat([iv,c.getAuthTag(),body]).toString('base64url');
}
export function unseal(key,encoded,aad){
 const b=Buffer.from(encoded,'base64url');if(b.length<29)throw Error('invalid_ciphertext');
 const c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));c.setAAD(Buffer.from(aad));c.setAuthTag(b.subarray(12,28));
 return JSON.parse(Buffer.concat([c.update(b.subarray(28)),c.final()]));
}
export function testGrant(response,allowlist){
 const id=String(response?.user_id??'');
 if(response?.live_mode!==false||!seller(id)||!allowlist.has(id)||typeof response.access_token!=='string'||!response.access_token
 ||typeof response.refresh_token!=='string'||!response.refresh_token||!Number.isInteger(response.expires_in)||response.expires_in<=0
 ||typeof response.scope!=='string'||!response.scope.split(/\s+/).includes('write'))throw Error('non_test_or_invalid_grant');
 return {seller:id,access:response.access_token,refresh:response.refresh_token,expiresAt:Date.now()+response.expires_in*1000};
}
export function checkoutUrl(v){
 const u=new URL(v);if(u.protocol!=='https:'||u.username||u.password||u.port||
 !['www.mercadopago.com.ar','www.mercadopago.com','sandbox.mercadopago.com.ar','sandbox.mercadopago.com'].includes(u.hostname))throw Error('invalid_checkout_url');
 return u.href;
}
// Verify actual provider Order, not notification payload. Test ID and seller/application/amount are all bound.
export function inspectOrder(order,intent,collector,application){
 if(!testOrderId(order?.id)||order.external_reference!==intent.id||String(order.user_id)!==collector
 ||String(order.integration_data?.application_id)!==application||order.currency!=='ARS'||order.type!=='online'
 ||order.processing_mode!=='manual'||!sameAmount(order.total_amount,intent.amount_minor))throw Error('order_mismatch');
 const payments=order.transactions?.payments;
 let status='pending';
 if(order.status==='processed'&&order.status_detail==='accredited'&&sameAmount(order.total_paid_amount,intent.amount_minor)
 &&Array.isArray(payments)&&payments.length===1&&payments[0].status==='processed'&&payments[0].status_detail==='accredited'
 &&sameAmount(payments[0].amount,intent.amount_minor))status='approved';
 else if(['refunded','charged_back','canceled','expired','failed'].includes(order.status))status=order.status;
 else if(order.status==='processed')status='review';
 return {id:order.id,status,updatedAt:order.last_updated_date};
}
export function inspectSubscription(sub,intent,collector,application){
 if(!providerId(sub?.id)||sub.external_reference!==intent.id||String(sub.collector_id)!==collector
 ||String(sub.application_id)!==application||sub.auto_recurring?.currency_id!=='ARS'
 ||!sameAmount(String(sub.auto_recurring?.transaction_amount),intent.amount_minor)||sub.auto_recurring?.frequency!==1
 ||sub.auto_recurring?.frequency_type!=='months'||!['pending','authorized','paused','cancelled'].includes(sub.status))throw Error('subscription_mismatch');
 return {id:sub.id,status:sub.status,updatedAt:sub.last_modified};
}
export function inspectRecurringPayment(payment,intent,collector){
 if(payment?.live_mode!==false||!seller(String(payment.id))||String(payment.collector_id)!==collector||
 payment.external_reference!==intent.id||payment.currency_id!=='ARS'||!sameAmount(String(payment.transaction_amount),intent.amount_minor))
 throw Error('payment_mismatch');
 return {id:String(payment.id),status:['approved','pending','in_process','rejected','refunded','charged_back','cancelled'].includes(payment.status)?payment.status:'review',
  updatedAt:payment.date_last_updated};
}
export function verifyWebhook({query,headers,body,secret,now=Date.now()}){
 const ids=query.getAll('data.id'),id=ids[0],req=headers['x-request-id'],sig=headers['x-signature'];
 if(ids.length!==1||!providerId(id)||typeof req!=='string'||!/^[\w-]{1,128}$/.test(req)||typeof sig!=='string'||typeof secret!=='string'||!secret
 ||body?.live_mode!==false||String(body.data?.id)!==id||!seller(String(body.user_id)))throw Error('invalid_webhook');
 const pieces=sig.split(',').map(x=>x.trim().split('='));
 if(pieces.length!==2||new Set(pieces.map(p=>p[0])).size!==2||pieces.some(p=>p.length!==2))throw Error('invalid_webhook');
 const {ts,v1}=Object.fromEntries(pieces);
 if(!/^\d{10}$/.test(ts??'')||!(/^[a-f0-9]{64}$/i.test(v1??''))||Math.abs(now-Number(ts)*1000)>300000)throw Error('invalid_webhook');
 const h=createHmac('sha256',secret).update(`id:${id.toLowerCase()};request-id:${req};ts:${ts};`).digest();
 if(!timingSafeEqual(h,Buffer.from(v1,'hex')))throw Error('invalid_webhook');
 return {id,type:body.type,seller:String(body.user_id),requestId:req};
}
// Real remote transport is deliberately locked to an explicit sandbox deployment.
// App test tokens from the dashboard may be APP_USR; prefix alone is NOT proof.
// Merchant grants must pass testGrant; Billing is provided by a verified sandbox operator.
export function createTestProvider({enabled=false,fetchImpl=fetch}={}){
 async function request(method,path,{token,body,key}={}){
  if(!enabled)throw Error('sandbox_disabled');
  if(!/^\/(?:oauth\/token|v1\/orders(?:\/[A-Za-z0-9_-]+)?|preapproval(?:\/[A-Za-z0-9_-]+)?|authorized_payments\/[A-Za-z0-9_-]+|v1\/payments\/\d+)$/.test(path))throw Error('endpoint_not_allowed');
  const headers={'accept':'application/json','content-type':'application/json'};
  if(token)headers.authorization='Bearer '+token;
  if(key){if(!uuid(key))throw Error('invalid_idempotency_key');headers['x-idempotency-key']=key}
  const res=await fetchImpl('https://api.mercadopago.com'+path,{method,headers,
   ...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!res.ok)throw Error('provider_request_failed');
  return res.json();
 }
 return {
  exchange:(config,code,verifier)=>request('POST','/oauth/token',{body:{grant_type:'authorization_code',client_id:config.clientId,client_secret:config.clientSecret,
    code,code_verifier:verifier,redirect_uri:https(config.redirect),test_token:true}}),
  refresh:(config,refresh)=>request('POST','/oauth/token',{body:{grant_type:'refresh_token',client_id:config.clientId,client_secret:config.clientSecret,refresh_token:refresh,test_token:true}}),
  order:(intent,email,grant)=>request('POST','/v1/orders',{token:grant.access,body:orderPayload(intent,email),key:intent.id}),
  getOrder:(id,grant)=>{if(!testOrderId(id))throw Error('non_test_order');return request('GET','/v1/orders/'+id,{token:grant.access})},
  subscription:(intent,email,backUrl,grant)=>request('POST','/preapproval',{token:grant.access,body:subscriptionPayload(intent,email,backUrl)}),
  getSubscription:(id,grant)=>{if(!providerId(id))throw Error('invalid_id');return request('GET','/preapproval/'+id,{token:grant.access})},
  getAuthorized:(id,grant)=>{if(!providerId(id))throw Error('invalid_id');return request('GET','/authorized_payments/'+id,{token:grant.access})},
  getPayment:(id,grant)=>{if(!seller(id))throw Error('invalid_id');return request('GET','/v1/payments/'+id,{token:grant.access})}
 };
}
