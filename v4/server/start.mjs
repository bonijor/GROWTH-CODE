import pg from 'pg';
import {server} from './api.mjs';
const {SUPABASE_URL:url,SUPABASE_ANON_KEY:key,GC_DATABASE_URL:connectionString}=process.env;
if (!url || !key || !connectionString) throw Error('Missing Supabase or database configuration');
const pool=new pg.Pool({connectionString,max:8,connectionTimeoutMillis:5000});
server({pool,url,key}).listen(Number(process.env.PORT||3000),'127.0.0.1');
