// Mercado Pago request contract helpers: strictly offline, no credentials or HTTP transport.
import { createHmac, timingSafeEqual, randomBytes, createHash } from 'node:crypto';
const uuid = v => typeof v==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const money = v => Number.isSafeInteger(v)&&v>0&&v<=1e12;
const fail = message => { throw new Error(message); };
function validate(intent) {
  if (!intent || intent.mode!=='simulation' || !uuid(intent.id) || intent.currency!=='ARS'
      || !money(intent.amount_minor) || !['platform','merchant'].includes(intent.circuit)
      || typeof intent.concept!=='string' || !intent.concept.trim() || intent.concept.length>160)
    fail('invalid_test_intent');
}
function https(url) {
  const parsed=new URL(url);
  if(parsed.protocol!=='https:' || parsed.username || parsed.password) fail('invalid_callback');
  return parsed.href;
}
export function checkoutPreference(intent,{backUrl,notificationUrl}) {
  validate(intent);
  if(!['service','order'].includes(intent.kind)) fail('not_one_time');
  return {external_reference:intent.id,items:[{id:intent.id,title:intent.concept,quantity:1,
    currency_id:'ARS',unit_price:intent.amount_minor/100}],
    back_urls:{success:https(backUrl),pending:https(backUrl),failure:https(backUrl)},
    notification_url:https(notificationUrl)};
}
export function pendingSubscription(intent,{payerEmail,backUrl}) {
  validate(intent);
  if(intent.kind!=='subscription'||intent.circuit!=='platform'||typeof payerEmail!=='string'
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail)) fail('invalid_subscription');
  return {reason:intent.concept,external_reference:intent.id,payer_email:payerEmail,status:'pending',
    auto_recurring:{frequency:1,frequency_type:'months',transaction_amount:intent.amount_minor/100,currency_id:'ARS'},
    back_url:https(backUrl)};
}
// Only verified server-fetched, test-mode payment data may match a local intent.
// This helper neither fetches provider records nor updates the ledger.
export function matchesTestPayment(intent, payment, expectedCollector) {
  try{validate(intent)}catch{return false}
  return payment?.live_mode===false && typeof expectedCollector==='string' && /^\d+$/.test(expectedCollector)
    && String(payment.collector_id)===expectedCollector && payment.external_reference===intent.id
    && payment.currency_id==='ARS' && typeof payment.transaction_amount==='number'
    && Number.isFinite(payment.transaction_amount)
    && Math.abs(payment.transaction_amount*100-intent.amount_minor)<1e-6
    && payment.status==='approved' && /^\d+$/.test(String(payment.id));
}
// Signed webhook fixture validation. Header/query extraction, replay persistence and
// network verification are intentionally not exposed as routes in this iteration.
export function verifyTestSignature({dataId,requestId,signature,secret,now=Date.now()}) {
  if(typeof dataId!=='string'||!/^[a-z0-9_-]+$/i.test(dataId)||typeof requestId!=='string'
    || !/^[a-z0-9_-]+$/i.test(requestId)||typeof secret!=='string'||!secret||typeof signature!=='string')return false;
  const m=/^ts=(\d{10}),\s*v1=([a-f0-9]{64})$/i.exec(signature);
  if(!m||Math.abs(now-Number(m[1])*1000)>300000)return false;
  const manifest='id:'+dataId.toLowerCase()+';request-id:'+requestId+';ts:'+m[1]+';';
  const digest=createHmac('sha256',secret).update(manifest).digest();
  return timingSafeEqual(digest,Buffer.from(m[2],'hex'));
}
export function oauthTestChallenge(){
  const verifier=randomBytes(32).toString('base64url');
  return {state:randomBytes(32).toString('base64url'),verifier,
    challenge:createHash('sha256').update(verifier).digest('base64url'),method:'S256'};
}
