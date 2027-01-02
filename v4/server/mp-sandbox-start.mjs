// Separate, deliberately opt-in process. Never add this to the production start script.
import pg from 'pg';
import {createClient} from '@supabase/supabase-js';
import {createTestProvider} from '../core/mp-sandbox.mjs';
import {requireQaAccountIsolation} from '../core/mp-qa-preflight.mjs';
import {sandboxStore} from './mp-sandbox-store.mjs';
import {sandboxService} from './mp-sandbox-service.mjs';
import {sandboxHttp} from './mp-sandbox-http.mjs';
const e=process.env;
if(e.GC_MP_SANDBOX_ENABLED!=='true'||e.NODE_ENV==='production')throw Error('Sandbox disabled');
requireQaAccountIsolation(e);
for(const k of ['GC_MP_SANDBOX_DB_URL','SUPABASE_URL','SUPABASE_ANON_KEY','GC_MP_ENCRYPTION_KEY','GC_MP_TEST_BUYER_EMAIL','GC_MP_CONNECT_APP_ID','GC_MP_CONNECT_CLIENT_SECRET','GC_MP_CONNECT_REDIRECT','GC_MP_CONNECT_WEBHOOK_SECRET','GC_MP_BILLING_APP_ID','GC_MP_BILLING_BACK_URL','GC_MP_BILLING_WEBHOOK_SECRET','GC_MP_TEST_MERCHANT_IDS','GC_MP_TEST_BILLING_IDS'])if(!e[k])throw Error('Missing sandbox configuration: '+k);
const list=s=>new Set(s.split(',').map(x=>x.trim()).filter(Boolean));
const config={mode:'test',payer:e.GC_MP_TEST_BUYER_EMAIL,merchantSellers:list(e.GC_MP_TEST_MERCHANT_IDS),billingSellers:list(e.GC_MP_TEST_BILLING_IDS),
 merchant:{clientId:e.GC_MP_CONNECT_APP_ID,clientSecret:e.GC_MP_CONNECT_CLIENT_SECRET,redirect:e.GC_MP_CONNECT_REDIRECT,webhookSecret:e.GC_MP_CONNECT_WEBHOOK_SECRET},
 platform:{clientId:e.GC_MP_BILLING_APP_ID,backUrl:e.GC_MP_BILLING_BACK_URL,webhookSecret:e.GC_MP_BILLING_WEBHOOK_SECRET},
 // Legacy TEST token only here. The dashboard's APP_USR tokens require a verified
 // test-grant provisioning flow before Billing external calls are enabled.
 billing:e.GC_MP_BILLING_TEST_TOKEN?.startsWith('TEST-')?{seller:e.GC_MP_BILLING_TEST_SELLER_ID,access:e.GC_MP_BILLING_TEST_TOKEN,verifiedTest:true}:null};
const db=new URL(e.GC_MP_SANDBOX_DB_URL),authUrl=new URL(e.SUPABASE_URL);
// Deliberately only disposable local Supabase; external staging deployment requires separate review.
if(!['localhost','127.0.0.1'].includes(db.hostname)||!['localhost','127.0.0.1'].includes(authUrl.hostname))throw Error('Local disposable Supabase required');
const pool=new pg.Pool({connectionString:e.GC_MP_SANDBOX_DB_URL,max:4,connectionTimeoutMillis:5000});
const client=createClient(e.SUPABASE_URL,e.SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const service=sandboxService({store:sandboxStore(pool),provider:createTestProvider({enabled:true}),config,key:Buffer.from(e.GC_MP_ENCRYPTION_KEY,'base64')});
sandboxHttp({service,resolveUser:async token=>{const a=await client.auth.getUser(token);return !a.error&&a.data?.user?.is_anonymous===false?a.data.user.id:null}}).listen(Number(e.GC_MP_SANDBOX_PORT||3001),'127.0.0.1');
