// Offline readiness: no network, no credentials read or displayed.
import {testEmail,seller} from './mp-sandbox.mjs';
import {pathToFileURL} from 'node:url';
const ids=v=>(v??'').split(',').map(x=>x.trim()).filter(Boolean);
export function qaPreflight(e){
 const buyer=testEmail(e.GC_MP_TEST_BUYER_EMAIL);
 const merchants=ids(e.GC_MP_TEST_MERCHANT_IDS),billing=ids(e.GC_MP_TEST_BILLING_IDS);
 const valid=a=>a.length>0&&a.every(seller)&&new Set(a).size===a.length;
 const separate=valid(merchants)&&valid(billing)&&billing.length===1&&!billing.some(id=>merchants.includes(id));
 const apps=seller(e.GC_MP_CONNECT_APP_ID)&&seller(e.GC_MP_BILLING_APP_ID)&&e.GC_MP_CONNECT_APP_ID!==e.GC_MP_BILLING_APP_ID;
 return {buyerEmailValid:buyer,merchantSellerConfigured:valid(merchants),billingSellerConfigured:valid(billing),separateCollectors:separate,appsDistinct:apps,
  twoMerchantFixtures:valid(merchants)&&merchants.length>=2,readyForAccountValidation:buyer&&separate&&apps&&merchants.length>=2,externalPaymentsEnabled:false};
}
// External transport must never initialize with a shared or incomplete collector set.
export function requireQaAccountIsolation(e){
 const result=qaPreflight(e);
 if(!result.readyForAccountValidation)throw Error('sandbox_account_isolation_required');
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)console.log(JSON.stringify(qaPreflight(process.env),null,2));
