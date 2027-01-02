// All calls enter the dedicated non-Data-API role. No client-supplied actor.
export function sandboxStore(pool){
 async function tx(fn){
  const db=await pool.connect();let broken=false;
  try{await db.query('begin');await db.query('set local role gc_payment_sandbox_api');await db.query("set local statement_timeout='5s'");
   const one=async(q,p)=>(await db.query(q,p)).rows[0];const r=await fn(one);await db.query('commit');return r;
  }catch(e){try{await db.query('rollback')}catch{broken=true}throw e}finally{db.release(broken)}
 }
 const authorize=(one,actor,tenant,circuit)=>one('select gc_private.mp_sandbox_authorize($1,$2,$3)',[actor,tenant,circuit]);
 return {
  startOAuth:(actor,tenant,h,cipher)=>tx(async one=>{await authorize(one,actor,tenant,'merchant');
   await one("insert into gc_private.mp_oauth_states(state_hash,tenant_id,actor_id,verifier_ciphertext,expires_at) values($1,$2,$3,$4,clock_timestamp()+interval '10 minutes')",[h,tenant,actor,cipher]);}),
  consumeOAuth:(actor,tenant,h)=>tx(async one=>{await authorize(one,actor,tenant,'merchant');
   return one("update gc_private.mp_oauth_states set consumed_at=clock_timestamp() where state_hash=$1 and tenant_id=$2 and actor_id=$3 and consumed_at is null and expires_at>clock_timestamp() returning verifier_ciphertext",[h,tenant,actor]);}),
  connect:(actor,tenant,grant,cipher)=>tx(async one=>{await authorize(one,actor,tenant,'merchant');
   // A previously assigned tenant/collector pair may not change implicitly.
   const row=await one("insert into gc_private.mp_test_sellers(tenant_id,seller_id,grant_ciphertext,expires_at,connected_by) values($1,$2,$3,$4,$5) on conflict(tenant_id) do update set grant_ciphertext=excluded.grant_ciphertext,expires_at=excluded.expires_at,active=true,updated_at=clock_timestamp() where mp_test_sellers.seller_id=excluded.seller_id returning seller_id",[tenant,grant.seller,cipher,new Date(grant.expiresAt),actor]);
   if(!row)throw Error('seller_conflict');}),
  disconnect:(actor,tenant)=>tx(async one=>{await authorize(one,actor,tenant,'merchant');await one("update gc_private.mp_test_sellers set active=false,updated_at=clock_timestamp() where tenant_id=$1",[tenant]);}),
  reserve:(actor,tenant,id,config)=>tx(async one=>{
   const {intent}=await one('select gc_private.mp_sandbox_intent($1,$2,$3) as intent',[actor,tenant,id]);
   const circuit=intent.circuit;
   const account=circuit==='merchant'?await one('select * from gc_private.mp_test_sellers where tenant_id=$1 and active and expires_at>clock_timestamp()+interval \'60 seconds\'',[tenant]):config.billing;
   if(!account)throw Error('test_account_unavailable');
   const seller=account.seller_id??account.seller,app=config[circuit].clientId;
   if(circuit==='platform'&&intent.kind!=='subscription')throw Error('unsupported_billing_kind');
   if(circuit==='platform'&&(!config.billingSellers.has(seller)||account.verifiedTest!==true||!(account.access?.startsWith('TEST-')||account.verifiedOAuthTest===true)))throw Error('billing_test_grant_unavailable');
   const prior=await one('select * from gc_private.mp_sandbox_attempts where intent_id=$1',[id]);
   if(prior){if(prior.seller_id!==seller||prior.application_id!==app)throw Error('seller_conflict');return {intent,account,attempt:prior,fresh:false}}
   const attempt=await one("insert into gc_private.mp_sandbox_attempts(intent_id,tenant_id,circuit,seller_id,application_id,kind,amount_minor,currency,concept,payer_email,attempt_state,actor_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'sending',$11) returning *",
     [id,tenant,circuit,seller,app,intent.kind,intent.amount_minor,intent.currency,intent.concept,config.payer,actor]);
   return {intent,account,attempt,fresh:true};
  }),
  created:(id,result,url)=>tx(async one=>one("update gc_private.mp_sandbox_attempts set attempt_state='created',provider_id=$2,provider_status=$3,provider_updated_at=$4,checkout_url=$5 where intent_id=$1 and attempt_state='sending' returning *",[id,result.id,result.status,result.updatedAt||null,url])),
  uncertain:id=>tx(one=>one("update gc_private.mp_sandbox_attempts set attempt_state='uncertain' where intent_id=$1 and attempt_state='sending'",[id])),
  lookup:(circuit,id)=>tx(one=>one("select * from gc_private.mp_sandbox_attempts where circuit=$1 and provider_id=$2 and attempt_state='created'",[circuit,id])),
  lookupIntent:(circuit,id)=>tx(one=>one("select * from gc_private.mp_sandbox_attempts where circuit=$1 and intent_id=$2 and attempt_state='created'",[circuit,id])),
  sellerAccount:tenant=>tx(one=>one("select * from gc_private.mp_test_sellers where tenant_id=$1 and expires_at>clock_timestamp()+interval '60 seconds'",[tenant])),
  rotate:(actor,tenant,exchange)=>tx(async one=>{
   await authorize(one,actor,tenant,'merchant');
   const row=await one('select * from gc_private.mp_test_sellers where tenant_id=$1 and active for update',[tenant]);
   if(!row)throw Error('test_account_unavailable');
   const {grant,cipher}=await exchange(row);
   await one('update gc_private.mp_test_sellers set grant_ciphertext=$2,expires_at=$3,updated_at=clock_timestamp() where tenant_id=$1',[tenant,cipher,new Date(grant.expiresAt)]);
  }),
  read:(actor,tenant,id)=>tx(async one=>{const row=await one('select * from gc_private.mp_sandbox_attempts where tenant_id=$1 and intent_id=$2',[tenant,id]);if(!row)throw Error('not_found');await authorize(one,actor,tenant,row.circuit);return row}),
  webhook:(evt,attempt,result,recurring)=>tx(async one=>{
   const seen=await one('insert into gc_private.mp_sandbox_deliveries(circuit,request_id,resource_id,topic) values($1,$2,$3,$4) on conflict do nothing returning request_id',[attempt.circuit,evt.requestId,evt.id,evt.type]);
   if(!seen)return false;
   if(!result.updatedAt||!Number.isFinite(Date.parse(result.updatedAt)))throw Error('invalid_provider_timestamp');
   if(recurring){
    const row=await one("insert into gc_private.mp_sandbox_recurring_payments as p(provider_id,intent_id,provider_status,provider_updated_at) values($1,$2,$3,$4) on conflict(provider_id) do update set provider_status=excluded.provider_status,provider_updated_at=excluded.provider_updated_at where p.intent_id=excluded.intent_id and p.provider_updated_at<excluded.provider_updated_at returning provider_id",[result.id,attempt.intent_id,result.status,result.updatedAt]);
    if(!row){const existing=await one('select intent_id from gc_private.mp_sandbox_recurring_payments where provider_id=$1',[result.id]);if(existing?.intent_id!==attempt.intent_id)throw Error('payment_conflict')}
   }else await one('update gc_private.mp_sandbox_attempts set provider_status=$2,provider_updated_at=$3 where intent_id=$1 and provider_id=$4 and (provider_updated_at is null or provider_updated_at<$3)',[attempt.intent_id,result.status,result.updatedAt,result.id]);
   return true;
  })
 };
}
