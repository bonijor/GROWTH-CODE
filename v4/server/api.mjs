import { createServer } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { resolveActor } from '../core/session.mjs';
import { transition } from '../core/crm.mjs';
import { evaluateAgentAction } from '../core/arm.mjs';
import { can } from '../core/policy.mjs';
import { validApprovalParameters } from '../core/arm-payload.mjs';

class Failure extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function check(ok, status=400, code='invalid_request') {
  if (!ok) throw new Failure(status,code);
}
const uuid = x => typeof x==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const object = x => x && typeof x==='object' && !Array.isArray(x);
const fields = (body, names) => check(object(body) && Object.keys(body).every(k=>names.includes(k)));

async function json(req) {
  check(req.headers['content-type']?.split(';')[0]==='application/json',415);
  let size=0;
  const parts=[];
  for await (const chunk of req) {
    size+=chunk.length;
    check(size<=16384,413);
    parts.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(parts).toString()); }
  catch { throw new Failure(400,'invalid_json'); }
}

async function transact(pool, actor, write, operation) {
  const db=await pool.connect();
  let discard=false;
  try {
    await db.query('begin');
    await db.query('set local role gc_api');
    await db.query("set local statement_timeout='5s'");
    const {tenantId:t,id:u,role}=actor;
    const {rows:[permission]}=await db.query('select gc_private.lock_crm_permission($1,$2,$3) as allowed',[t,role,write]);
    check(permission.allowed,403,'denied');
    const {rows:[member]}=await db.query('select gc_private.lock_member($1,$2) as role',[t,u]);
    check(member.role===role,403,'denied');
    await db.query("select set_config('gc.tenant',$1,true),set_config('gc.actor',$2,true),set_config('gc.role',$3,true)",[t,u,role]);
    const result=await operation(db);
    await db.query('commit');
    return result;
  } catch(e) {
    try { await db.query('rollback'); } catch { discard=true; }
    throw e;
  } finally { db.release(discard); }
}

async function route(db, actor, method, id, child, requestId, body) {
  const {tenantId:t,id:u}=actor;
  const all=async(sql,args)=>(await db.query(sql,args)).rows;
  const first=async(sql,args)=>(await all(sql,args))[0];
  const path=[t,id];
  const get=method==='GET';
  const required=value=>check(value,404,'not_found');
  const permit=value=>check(value,403,'denied');
  const event=(deal,from,reason)=>db.query(
    'insert into gc_private.deal_events(tenant_id,deal_id,version,actor_id,previous_stage,stage,reason) values($1,$2,$3,$4,$5,$6,$7)',
    [t,deal.id,deal.version,u,from,deal.stage,reason]);
  if (!id) {
    if (get) return all('select * from gc_private.deals where tenant_id=$1 order by created_at desc,id limit 100',[t]);
    fields(body,['title']);
    check(typeof body.title==='string' && body.title.trim() && body.title.length<=160);
    permit(can(actor,'write',{tenantId:t,ownerId:u}));
    const deal=await first('insert into gc_private.deals(tenant_id,owner_id,title) values($1,$2,$3) returning *',[t,u,body.title.trim()]);
    await event(deal,null,null);
    return deal;
  }
  const deal=await first('select * from gc_private.deals where tenant_id=$1 and id=$2'+(get?'':' for update'),path);
  required(deal);
  const record={id,tenantId:t,ownerId:deal.owner_id,stage:deal.stage};
  permit(can(actor,get?'read':'write',record));
  if (!child && get) return deal;
  if (child==='events' && get) return all('select * from gc_private.deal_events where tenant_id=$1 and deal_id=$2 order by version',path);
  if (child==='stage' && !get) {
    fields(body,['version','stage','reason']);
    check(Number.isInteger(body.version) && (body.reason===undefined || (typeof body.reason==='string' && body.reason.length<=500)));
    check(body.version===deal.version,409,'stale_version');
    const next=transition(actor,record,body.stage,body.reason);
    check(next.ok,422,next.reason);
    const result=await first('update gc_private.deals set stage=$3,version=version+1 where tenant_id=$1 and id=$2 returning *',[...path,next.deal.stage]);
    await event(result,deal.stage,next.event.reason);
    return result;
  }
  if (child!=='approvals') throw new Failure(405,'method_not_allowed');
  permit(actor.role!=='administrative');
  if (get) {
    check(!requestId);
    return all(`select r.*,d.reviewer,d.decided_at,coalesce(d.decision,
      case when r.expires_at<=now() then 'expired' when r.version<>$3 then 'stale' else 'pending' end) as status
      from gc_private.requests r left join gc_private.decisions d
      on d.tenant_id=r.tenant_id and d.request_id=r.id
      where r.tenant_id=$1 and r.deal_id=$2 and (r.requester=$4 or $5='admin')
      order by r.requested_at desc`,[...path,deal.version,u,actor.role]);
  }
  async function checkAgent(principal,agentId,action) {
    const agent=await first('select * from gc_private.lock_agent($1)',[agentId]);
    permit(agent && evaluateAgentAction(principal,{...agent,tenantId:t},record,action)==='approval_required');
  }
  if (!requestId) {
    fields(body,['agentId','action','parameters','version']);
    check(uuid(body.agentId) && object(body.parameters) && Object.keys(body.parameters).length && typeof body.action==='string');
    check(body.version===deal.version,409,'stale_version');
    await checkAgent(actor,body.agentId,body.action);
    check(validApprovalParameters(body.action,body.parameters),422,'invalid_parameters');
    return first(`insert into gc_private.requests(tenant_id,deal_id,version,agent_id,requester,action,parameters)
      values($1,$2,$3,$4,$5,$6,$7) returning *`,[...path,deal.version,body.agentId,u,body.action,body.parameters]);
  }
  permit(actor.role==='admin');
  fields(body,['decision']);
  check(['approved','rejected'].includes(body.decision));
  const r=await first(`select *,expires_at>clock_timestamp() as valid from gc_private.requests
    where tenant_id=$1 and deal_id=$2 and id=$3`,[...path,requestId]);
  required(r);
  permit(r.requester!==u);
  check(r.valid && r.version===deal.version,409,'expired_or_stale');
  if (body.decision==='approved') {
    check(validApprovalParameters(r.action,r.parameters),422,'invalid_parameters');
    const member=await first('select gc_private.lock_member($1,$2) as role',[t,r.requester]);
    const policy=await first('select gc_private.lock_crm_permission($1,$2,true) as allowed',[t,member.role]);
    permit(policy.allowed);
    await checkAgent({tenantId:t,id:r.requester,role:member.role,active:true},r.agent_id,r.action);
  }
  return first('insert into gc_private.decisions(tenant_id,request_id,reviewer,decision) values($1,$2,$3,$4) returning *',[t,requestId,u,body.decision]);
}

export function server({pool,url,key}) {
  return createServer(async(req,res)=>{
    const send=(status,data)=>{
      res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
      res.end(JSON.stringify(data));
    };
    try {
      const match=/^\/v4\/tenants\/([^/]+)\/deals(?:\/([^/]+)(?:\/(events|stage|approvals)(?:\/([^/]+)\/decision)?)?)?$/.exec(req.url);
      check(match,404,'not_found');
      const [,tenant,id,child,requestId]=match;
      check(uuid(tenant) && (!id || uuid(id)) && (!requestId || (child==='approvals' && uuid(requestId))));
      check(['GET','POST'].includes(req.method),405,'method_not_allowed');
      const token=/^Bearer ([^\s]+)$/i.exec(req.headers.authorization)?.[1];
      check(token,401,'unauthorized');
      const client=createClient(url,key,{global:{headers:{Authorization:'Bearer '+token}},
        auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
      const auth=await client.auth.getUser(token);
      if (auth.error) {
        if (auth.error.status>=500 || !auth.error.status) throw new Failure(503,'unavailable');
        throw new Failure(401,'unauthorized');
      }
      const identity=await resolveActor({auth:{getUser:async()=>auth},from:client.from.bind(client)},tenant);
      if (!identity.ok) throw new Failure(identity.reason==='denied'?403:503,identity.reason);
      const body=req.method==='POST'?await json(req):null;
      const data=await transact(pool,identity.actor,req.method==='POST',db=>route(db,identity.actor,req.method,id,child,requestId,body));
      send(req.method==='POST' && (!id || (child==='approvals' && !requestId))?201:200,data);
    } catch(e) {
      if (e instanceof Failure) return send(e.status,{error:e.message});
      if (e.code==='23505') return send(409,{error:'already_recorded'});
      if (e.code==='42501') return send(403,{error:'denied'});
      send(503,{error:'unavailable'});
    }
  });
}
