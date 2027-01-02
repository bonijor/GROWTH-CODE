import {createServer} from 'node:http';
import {uuid} from '../core/mp-sandbox.mjs';
async function body(req){
 if(req.headers['content-type']?.split(';')[0]!=='application/json')throw Error('invalid_content_type');
 let n=0;const chunks=[];
 for await(const chunk of req){n+=chunk.length;if(n>16384)throw Error('payload_too_large');chunks.push(chunk)}
 const b=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 if(!b||typeof b!=='object'||Array.isArray(b))throw Error('invalid_body');return b;
}
const exact=(value,keys)=>Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
export function sandboxHttp({service,resolveUser}){
 return createServer(async(req,res)=>{
  const send=(status,data)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'});res.end(JSON.stringify(data))};
  try{
   const url=new URL(req.url,'http://localhost'),webhook=/^\/v4\/payments-sandbox\/webhooks\/(platform|merchant)$/.exec(url.pathname);
   if(webhook&&req.method==='POST'){
    try{const b=await body(req);return send(200,await service.webhook(webhook[1],url.searchParams,req.headers,b))}
    catch(e){return send(e.message==='invalid_webhook'?401:503,{error:'webhook_not_processed'})}
   }
   const m=/^\/v4\/payments-sandbox\/tenants\/([^/]+)\/(oauth\/(start|complete|disconnect|refresh)|intents\/([^/]+)(\/start)?)$/.exec(url.pathname);
   if(!m||!uuid(m[1])||(m[4]&&!uuid(m[4]))||url.search)return send(404,{error:'not_found'});
   const [,tenant,,oauth,id,start]=m,token=/^Bearer ([^\s]+)$/i.exec(req.headers.authorization??'')?.[1];
   if(!token)return send(401,{error:'unauthorized'});
   const actor=await resolveUser(token);
   if(!uuid(actor))return send(401,{error:'unauthorized'});
   if(id&&!start&&req.method==='GET')return send(200,await service.read(actor,tenant,id));
   if(req.method!=='POST'||(id&&!start))return send(405,{error:'method_not_allowed'});
   const b=await body(req);
   if(!exact(b,oauth==='complete'?['state','code']:[]))return send(400,{error:'invalid_body'});
   if(oauth==='start')return send(200,await service.oauthStart(actor,tenant));
   if(oauth==='complete')return send(200,await service.oauthComplete(actor,tenant,b));
   if(oauth==='disconnect')return send(200,await service.disconnect(actor,tenant));
   if(oauth==='refresh')return send(200,await service.refresh(actor,tenant));
   return send(200,await service.start(actor,tenant,id));
  }catch(e){
   if(e.code==='42501')return send(403,{error:'denied'});
   if(e.code==='23505'||e.message==='sandbox_attempt_uncertain')return send(409,{error:'conflict_or_uncertain'});
   if(['invalid_state','invalid_oauth','invalid_body','invalid_content_type','payload_too_large'].includes(e.message)||e instanceof SyntaxError)return send(400,{error:'invalid_request'});
   // No provider payload, token, returned URL or PII in errors/logs.
   return send(503,{error:'sandbox_unavailable'});
  }
 });
}
