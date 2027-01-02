import {uuid,seller,oauthStart,stateHash,seal,unseal,testGrant,checkoutUrl,inspectOrder,inspectSubscription,inspectRecurringPayment,verifyWebhook,orderPayload,subscriptionPayload} from '../core/mp-sandbox.mjs';
const ensure=(ok,code)=>{if(!ok)throw Error(code)};
const aad=(tenant,id)=>'mp-sandbox:'+tenant+':'+id;
const safe=row=>({mode:'sandbox',id:row.intent_id,state:row.attempt_state,status:row.provider_status,checkoutUrl:row.checkout_url});
const normalized=row=>({id:row.intent_id,circuit:row.circuit,kind:row.kind,amount_minor:Number(row.amount_minor),currency:row.currency,concept:row.concept});
export function sandboxService({store,provider,config,key}){
 ensure(Buffer.isBuffer(key)&&key.length===32,'invalid_key');
 ensure(config.mode==='test'&&config.payer?.endsWith('@testuser.com')&&seller(config.platform.clientId)&&seller(config.merchant.clientId)&&config.platform.clientId!==config.merchant.clientId,'invalid_sandbox_config');
 // Direct Billing credential comes only from test dashboard, configured manually by
 // operator in restricted environment. For external calls we additionally require
 // a verified sandbox grant; legacy TEST prefix is acceptable, APP_USR alone is not.
 const billing=()=>{
  const b=config.billing;
  ensure(b&&config.billingSellers.has(b.seller)&&b.verifiedTest===true&&typeof b.access==='string'&&
    (b.access.startsWith('TEST-')||b.verifiedOAuthTest===true),'billing_test_grant_unavailable');
  return b;
 };
 const merchant=(tenant,row)=>{
  ensure(row&&config.merchantSellers.has(row.seller_id),'test_seller_unavailable');
  const g=unseal(key,row.grant_ciphertext,aad(tenant,row.seller_id));
  ensure(g.seller===row.seller_id&&g.expiresAt>Date.now()+60000,'expired_test_grant');
  return g;
 };
 async function attemptGrant(attempt){
  return attempt.circuit==='platform'?billing():merchant(attempt.tenant_id,await store.sellerAccount(attempt.tenant_id));
 }
 return {
  async oauthStart(actor,tenant){
   const start=oauthStart(config.merchant.clientId,config.merchant.redirect),h=stateHash(start.state);
   await store.startOAuth(actor,tenant,h,seal(key,{verifier:start.verifier},aad(tenant,actor+':'+h)));
   return {url:start.url,mode:'sandbox'};
  },
  async oauthComplete(actor,tenant,{state,code}){
   ensure(typeof state==='string'&&/^[A-Za-z0-9_-]{43}$/.test(state)&&typeof code==='string'&&/^[A-Za-z0-9_-]{1,512}$/.test(code),'invalid_oauth');
   const h=stateHash(state),row=await store.consumeOAuth(actor,tenant,h);
   ensure(row,'invalid_state');
   const {verifier}=unseal(key,row.verifier_ciphertext,aad(tenant,actor+':'+h));
   const grant=testGrant(await provider.exchange(config.merchant,code,verifier),config.merchantSellers);
   await store.connect(actor,tenant,grant,seal(key,grant,aad(tenant,grant.seller)));
   return {connected:true,mode:'sandbox'};
  },
  async disconnect(actor,tenant){await store.disconnect(actor,tenant);return {connected:false,mode:'sandbox'}},
  async refresh(actor,tenant){
   // The store holds a row lock during exchange to prevent parallel rotation.
   await store.rotate(actor,tenant,async row=>{
    ensure(config.merchantSellers.has(row.seller_id),'test_seller_unavailable');
    const old=unseal(key,row.grant_ciphertext,aad(tenant,row.seller_id));
    const grant=testGrant(await provider.refresh(config.merchant,old.refresh),config.merchantSellers);
    ensure(grant.seller===row.seller_id,'seller_conflict');
    return {grant,cipher:seal(key,grant,aad(tenant,grant.seller))};
   });return {connected:true,mode:'sandbox'};
  },
  async start(actor,tenant,id){
   // Read-only configuration check happens before any HTTP; credential never supplied by the browser.
   const context=await store.reserve(actor,tenant,id,config);
   const {attempt,account}=context,intent=normalized(attempt);
   if(!context.fresh)return safe(attempt);
   try{
    let r,verified,url;
    if(intent.circuit==='platform'){
     const g=billing();subscriptionPayload(intent,config.payer,config.platform.backUrl);
     r=await provider.subscription(intent,config.payer,config.platform.backUrl,g);
     verified=inspectSubscription(r,intent,attempt.seller_id,attempt.application_id);
     ensure(verified.status==='pending','unexpected_subscription_status');
     url=checkoutUrl(r.init_point);
    }else{
     const g=merchant(tenant,account);orderPayload(intent,config.payer);
     r=await provider.order(intent,config.payer,g);
     verified=inspectOrder(r,intent,attempt.seller_id,attempt.application_id);
     ensure(r.status==='created'&&verified.status==='pending','unexpected_order_status');
     url=checkoutUrl(r.checkout_url);
    }
    const row=await store.created(id,verified,url);
    ensure(row,'creation_conflict');return safe(row);
   }catch{await store.uncertain(id);throw Error('sandbox_attempt_uncertain')}
  },
  async read(actor,tenant,id){return safe(await store.read(actor,tenant,id))},
  async webhook(circuit,query,headers,body){
   ensure(['merchant','platform'].includes(circuit),'invalid_webhook');
   const evt=verifyWebhook({query,headers,body,secret:config[circuit].webhookSecret});
   let attempt,result,recurring=false;
   if(circuit==='merchant'){
    ensure(evt.type==='order','invalid_topic');
    attempt=await store.lookup(circuit,evt.id);
    ensure(attempt&&attempt.seller_id===evt.seller,'unknown_resource');
    result=inspectOrder(await provider.getOrder(evt.id,await attemptGrant(attempt)),normalized(attempt),attempt.seller_id,attempt.application_id);
   }else if(evt.type==='subscription_preapproval'){
    attempt=await store.lookup(circuit,evt.id);
    ensure(attempt&&attempt.seller_id===evt.seller,'unknown_resource');
    result=inspectSubscription(await provider.getSubscription(evt.id,billing()),normalized(attempt),attempt.seller_id,attempt.application_id);
   }else if(evt.type==='payment'||evt.type==='subscription_authorized_payment'){
    const g=billing();ensure(g.seller===evt.seller,'unknown_resource');
    let charge=null,paymentId=evt.id;
    if(evt.type==='subscription_authorized_payment'){
     charge=await provider.getAuthorized(evt.id,g);
     ensure(String(charge?.id)===evt.id&&charge.preapproval_id&&charge.payment?.id,'unverified_authorized_payment');
     paymentId=String(charge.payment.id);
    }
    const payment=await provider.getPayment(paymentId,g);
    ensure(String(payment?.id)===paymentId&&uuid(payment.external_reference),'unverified_payment');
    attempt=await store.lookupIntent(circuit,payment.external_reference);
    ensure(attempt&&attempt.seller_id===evt.seller&&(!charge||charge.preapproval_id===attempt.provider_id),'unknown_resource');
    // Direct payment notifications require a provider link to the subscription.
    // If MP does not include it, defer until authorized_payment can prove linkage.
    ensure(charge||payment.metadata?.preapproval_id===attempt.provider_id,'unverified_subscription_link');
    result=inspectRecurringPayment(payment,normalized(attempt),attempt.seller_id);recurring=true;
   }else throw Error('invalid_topic');
   ensure(recurring||result.id===evt.id,'resource_mismatch');
   await store.webhook(evt,attempt,result,recurring);
   return {received:true};
  }
 };
}
