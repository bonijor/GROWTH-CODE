import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {server} from '../../server/api.mjs';

export async function testRoutes({t,db,config,one,two,guest,a,b}) {
  // Generated credentials exist only on the disposable runner.
  const runtime=new URL(config.DB_URL);
  runtime.username='gc_test_runtime';
  runtime.password=randomUUID();
  await db.query("create role gc_test_runtime login noinherit nobypassrls password '"+runtime.password+"'");
  await db.query('grant gc_api to gc_test_runtime');
  const pool=new pg.Pool({connectionString:runtime.href,max:2});
  const app=server({pool,url:config.API_URL,key:config.ANON_KEY});
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  t.after(async()=>{app.close(); await pool.end();});
  const root='/v4/tenants/'+a+'/deals';
  const call=async(user,path,status,body)=>{
    const headers={'Content-Type':'application/json'};
    if(user) headers.Authorization='Bearer '+(user.client?(await user.client.auth.getSession()).data.session.access_token:user);
    const res=await fetch('http://127.0.0.1:'+app.address().port+path,{
      headers,method:body?'POST':'GET',body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,path+' '+(data.error||res.status));
    assert.equal(res.headers.get('cache-control'),'no-store');
    return data;
  };
  const agentId=randomUUID();
  await db.query("insert into gc_private.agents(tenant_id,id,active,mode,actions) values ($1,$2,true,'auto',array['send_message'])",[a,agentId]);
  await call(null,root,401);
  await call('invalid',root,401);
  await call(guest,root,403);
  await call(one,root.replace(a,b),403);
  await call(one,root,400,{title:'Test',owner_id:two.id});
  const deal=await call(one,root,201,{title:'New opportunity'});
  const url=root+'/'+deal.id;
  assert.equal((await call(one,url,200)).owner_id,one.id);
  await call(two,url.replace(a,b),404);
  const other=await call(two,root,201,{title:'Team'});
  await call(one,root+'/'+other.id,404);
  assert.equal((await call(one,root,200)).length,1);
  await call(one,url+'/stage',422,{stage:'lost',version:1});
  const move=()=>fetch('http://127.0.0.1:'+app.address().port+url+'/stage',{
    method:'POST',headers:{Authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({stage:'qualified',version:1})}).then(r=>r.status);
  const token=(await one.client.auth.getSession()).data.session.access_token;
  assert.deepEqual((await Promise.all([move(),move()])).sort(),[200,409]);
  const history=await call(one,url+'/events',200);
  assert.deepEqual(history.map(h=>h.stage),['new','qualified']);
  // A forced event failure must roll back the update as well.
  await db.query("alter table gc_private.deal_events add constraint test_failure check (stage <> 'quoted')");
  try {
    await call(one,url+'/stage',503,{version:2,stage:'quoted'});
    assert.equal((await call(one,url,200)).version,2);
    assert.equal((await call(one,url+'/events',200)).length,2);
  } finally {
    await db.query('alter table gc_private.deal_events drop constraint test_failure');
  }
  const requests=url+'/approvals';
  const ask={agentId,version:2,action:'send_message',parameters:{text:'Synthetic'}};
  await call(one,requests,403,{...ask,action:'change_budget'});
  await call(one,requests,422,{...ask,parameters:{text:' ' }});
  await call(one,requests,422,{...ask,parameters:{text:'Synthetic',recipient:'other'}});
  assert.equal((await call(one,requests,200)).length,0);
  const request=await call(one,requests,201,ask);
  const decide=(user,r,status,decision='approved')=>call(user,requests+'/'+r.id+'/decision',status,{decision});
  await decide(two,request,403);
  await db.query("update public.gc_memberships set role='administrative' where user_id=$1 and tenant_id=$2",[two.id,a]);
  await call(two,url,200);
  await call(two,root,403,{title:'Denied'});
  await call(two,url+'/stage',403,{version:2,stage:'quoted'});
  await call(two,requests,403);
  await db.query("update public.gc_memberships set role='admin' where user_id=$1 and tenant_id=$2",[two.id,a]);
  try {
    const own=await call(two,requests,201,ask);
    await decide(two,own,403);
    // Old invalid payloads may be rejected but must never be approved.
    const legacy=await call(one,requests,201,ask);
    await db.query("update gc_private.requests set parameters=$2 where id=$1",
      [legacy.id,{text:'Synthetic',recipient:'other'}]);
    await decide(two,legacy,422);
    await decide(two,legacy,200,'rejected');
    await decide(two,request,200);
    await decide(two,request,409,'rejected');
    const log=await call(one,requests,200);
    assert.equal(log.length,2);
    const approved=log.find(r=>r.id===request.id);
    assert.equal(approved.reviewer,two.id);
    assert.equal(approved.status,'approved');
    assert.deepEqual(approved.parameters,ask.parameters);
    await decide(two,await call(one,requests,201,ask),200,'rejected');
    // Configured tenant: role restrictions and module enablement must gate
    // both HTTP routes and the PostgREST contacts Data API.
    await db.query("insert into public.gc_workspace_settings(tenant_id,business_type,brand_color,max_users,modules) values($1,'retail','#0066FF',10,array['crm','tasks'])",[a]);
    const pending=await call(one,requests,201,ask);
    const profile=(user,role,read,write,version)=>user.client.rpc('gc_set_workspace_profile',
      {p_tenant:a,p_role:role,p_read:read,p_write:write,p_version:version});
    assert.equal((await profile(one,'advisor',true,false,0)).error?.code,'42501');
    assert.equal((await profile(two,'administrative',true,true,0)).error?.code,'22023');
    assert.equal((await profile(two,'advisor',true,false,0)).error?.message,undefined);
    const conflict=await profile(two,'advisor',true,true,0);
    assert.equal(conflict.status,409,JSON.stringify(conflict.error));
    assert.equal(conflict.error?.code,'PT409');
    await call(one,url,200);
    await call(one,root,403,{title:'Denied by profile'});
    await call(one,requests,403,ask);
    await decide(two,pending,403);
    const contactWrite=await one.client.from('gc_contacts').insert({tenant_id:a,owner_id:one.id,name:'Denied by profile'});
    assert.equal(contactWrite.error?.code,'42501');
    assert.equal((await one.client.from('gc_contacts').select('name').eq('tenant_id',a)).data.length,1);
    assert.equal((await profile(two,'advisor',false,false,1)).error?.message,undefined);
    await call(one,url,403);
    assert.deepEqual((await one.client.from('gc_contacts').select('name').eq('tenant_id',a)).data,[]);
    assert.equal((await profile(two,'advisor',true,true,2)).error?.message,undefined);
    await call(one,url,200);
    await db.query("update public.gc_workspace_settings set modules=array['tasks'] where tenant_id=$1",[a]);
    await call(one,url,403);
    await call(two,root,403,{title:'Disabled module'});
    assert.deepEqual((await two.client.from('gc_contacts').select('name').eq('tenant_id',a)).data,[]);
    await db.query("update public.gc_workspace_settings set modules=array['crm','tasks'] where tenant_id=$1",[a]);
    await call(one,url,200);
    const expired=await call(one,requests,201,ask);
    await db.query("update gc_private.requests set expires_at=now()-interval '1 hour' where id=$1",[expired.id]);
    await decide(two,expired,409);
    const disabled=await call(one,requests,201,ask);
    await db.query('update gc_private.agents set active=false where id=$1',[agentId]);
    await decide(two,disabled,403);
    await call(one,requests,403,ask);
    await db.query('update gc_private.agents set active=true where id=$1',[agentId]);
    const stale=await call(one,requests,201,ask);
    await call(one,url+'/stage',200,{stage:'lost',version:2,reason:'Declined'});
    await decide(two,stale,409);
    await call(one,url+'/stage',422,{stage:'new',version:3});
    await db.query("update public.gc_memberships set active=false where user_id=$1 and tenant_id=$2",[one.id,a]);
    await call(one,url,403);
  } finally {
    await db.query("update public.gc_memberships set active=true where user_id=$1 and tenant_id=$2",[one.id,a]);
    await db.query("update public.gc_memberships set role='supervisor' where user_id=$1 and tenant_id=$2",[two.id,a]);
  }
}
