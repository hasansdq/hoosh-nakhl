// Offline regression tests. No live API keys, gateway requests or production DB.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
let serial=0;
async function load(path, deps={}) {
  const key=`__regression${serial++}`;
  globalThis[key]=deps;
  const source=stripTypeScriptTypes(await readFile(new URL('../'+path,import.meta.url),'utf8'),{mode:'transform'}).replace(/^import[\s\S]*?;\s*$/gm,'');
  const prefix=`const {${Object.keys(deps).join(',')}}=globalThis[${JSON.stringify(key)}];\n`;
  return import('data:text/javascript;base64,'+Buffer.from(prefix+source+'\n//# sourceURL=regression-'+serial+'.js').toString('base64'));
}
const fa=await load('src/lib/fa.ts');
const parser=await load('src/lib/chat/parser.ts',fa);
// A rejected boundary at offset zero must terminate, even if a later
// candidate is also embedded. Keep ordinary whole-word matches unchanged.
assert.equal(parser.includesWord('دوغ و دوغ', 'دو'), false);
assert.equal(parser.includesWord('دو و دوغ', 'دو'), true);
const categories=[{id:'c',name:'کباب',items:[{id:'m',name:'کباب کوبیده',price:1000,isAvailable:true,isDrink:false}]}];
for(const text of ['قیمت کباب کوبیده چنده؟','کباب کوبیده چی داره؟','کباب کوبیده پیشنهاد میدی؟']) {
  assert.deepEqual(parser.deterministicParse(text,'ORDERING',categories,{items:[]}).actions,[],text);
}
assert.equal(parser.deterministicParse('۲ کباب کوبیده میخوام','ORDERING',categories,{items:[]}).actions[0].quantity,2);
console.log('PASS: menu questions do not order food; explicit quantity still works');

const NextResponse={json:(body,init)=>Response.json(body,init)};
let settings={enabled:true,requireKey:true,apiKey:''};
const user={id:'u',phone:'989123456789',firstName:'Customer',baranCustomerId:null};
const records=[1,2].map(n=>({id:'o'+n,user:{...user},baranFactorNumber:null,createdAt:new Date(),items:[],paymentStatus:'PAID',total:1000}));
Object.assign(records[0],{discount:100,aiDiscount:150,walletSpend:300,subtotal:1250});
let factor=1000, customer=500000;
const db={
  order:{
    findMany:async()=>records.map(o=>({...o,user:{...user}})),
    findUniqueOrThrow:async({where})=>records.find(o=>o.id===where.id),
    aggregate:async()=>({_max:{baranFactorNumber:factor}}),
    updateMany:async({where,data})=>{
      if('baranSentAt' in data) throw Error('storage unavailable');
      const o=records.find(o=>o.id===where.id); if(o.baranFactorNumber===null){o.baranFactorNumber=data.baranFactorNumber;factor=data.baranFactorNumber;}return {count:1};
    },
  },
  user:{findUniqueOrThrow:async()=>user,aggregate:async()=>({_max:{baranCustomerId:customer}}),updateMany:async({data})=>{user.baranCustomerId=data.baranCustomerId;customer=data.baranCustomerId;return {count:1};}},
  baranSyncLog:{create:async()=>{},deleteMany:async()=>{}},
  $transaction:async fn=>fn(db),
};
const baran=await load('src/lib/baran.ts',{db,NextResponse,getSettings:async()=>settings});
const req={headers:new Headers(),nextUrl:new URL('https://example.test')};
assert.equal((await baran.baranGuard(req)).status,503);
settings={...settings,apiKey:'configured'};
assert.equal((await baran.baranGuard(req)).status,401);
const response=await baran.handleGetOrders(req);
assert.equal(response.status,200);
const result=await response.json();
assert.equal(result.BaranStatus,1,JSON.stringify(result));
assert.equal(result.LstOrderModel.length,2);
assert.equal(result.LstOrderModel[0].DiscountAmount,100);
assert.equal(result.LstOrderModel[0].TotalDiscountAmount,150);
assert.equal(result.LstOrderModel[0].CustomerClubAmount,300);
assert.equal(result.LstOrderModel[0].FinalAmount,1000);
assert.equal(result.LstOrderModel[0].CustomerId,result.LstOrderModel[1].CustomerId);
assert.ok(result.LstOrderModel[0].CustomerId>500000);
assert.deepEqual((await (await baran.handleGetOrders(req)).json()).LstOrderModel.map(o=>o.FactorNumber),result.LstOrderModel.map(o=>o.FactorNumber));
assert.equal((await baran.handleClearOrders(req,{ItemType:2,ItemIds:'1001'})).status,503);
console.log('PASS: Baran refuses missing key, reuses customer/factor identities, and exposes acknowledgement failures');

const payment=await load('src/lib/payment/zarinpal.ts');
process.env.ZARINPAL_FORCE_REAL='1';
assert.equal(payment.zarinpalBaseUrl({sandbox:true}),'https://payment.zarinpal.com');
console.log('PASS: force-real excludes sandbox');

let paidTransitions=0, logs=0, coupon=0, popularity=0;
const order={id:'order',orderNumber:'NK-TEST',paymentStatus:'PENDING',status:'PENDING_PAYMENT',paymentAuthority:'new-authority',couponCode:'C',total:1000,user:{phone:'09'}};
const payDb={
 paymentAttempt:{findUnique:async()=>({orderId:'order',merchantId:'merchant',sandbox:false,amountToman:1000})},
 order:{findFirst:async()=>({...order}),findUniqueOrThrow:async()=>({...order,items:[],statusLogs:[]}),updateMany:async({where,data})=>{
   if(where.paymentStatus?.not==='PAID' && order.paymentStatus==='PAID') return {count:0};
   if(where.paymentStatus==='PENDING' && (order.paymentStatus!=='PENDING'||order.paymentAuthority!==where.paymentAuthority)) return {count:0};
   Object.assign(order,data);if(data.paymentStatus==='PAID')paidTransitions++;return {count:1};
 }},
 orderStatusLog:{create:async()=>logs++}, orderItem:{findMany:async()=>[{menuItemId:'m',quantity:2}]},
 menuItem:{updateMany:async()=>popularity++},coupon:{updateMany:async()=>coupon++},
};
// Serialize mock transactions like SQLite's single writer.
let tail=Promise.resolve();payDb.$transaction=fn=>{const p=tail.then(()=>fn(payDb));tail=p.catch(()=>{});return p;};
const callback=await load('src/app/api/payment/callback/route.ts',{
 db:payDb,getSettings:async()=>({}),zarinpalVerify:async()=>({success:true,refId:123}),
 grantOrderCashback:async()=>({amount:0,balance:0}),refundWalletSpendForOrder:async()=>false,
 notifyAdmins:async()=>{throw Error('notification offline');},notifyCustomer:async()=>{},notifyChatPaymentSuccess:async()=>{},notifyChatPaymentFailed:async()=>{},
 publicUrl:(_req,path)=>'https://example.test'+path,
});
const requests=await Promise.all([1,2].map(()=>callback.GET({url:'https://example.test/api/payment/callback?Authority=old-authority&Status=OK'})));
for(const response of requests) assert.match(response.headers.get('location'),/payment=success/);
assert.equal(paidTransitions,1);assert.equal(logs,1);assert.equal(coupon,1);assert.equal(popularity,1);
await callback.GET({url:'https://example.test/api/payment/callback?Authority=new-authority&Status=NOK'});
assert.equal(order.paymentStatus,'PAID');
console.log('PASS: old-authority callback resolves, concurrent callbacks account once, failed notifications/cancellation do not downgrade paid orders');

let attempt,verified=[],verifiedSuccess=true;
const split={...order,id:'split',total:100000,walletSpend:30000,paymentStatus:'PENDING',status:'PENDING_PAYMENT',
  paymentAuthority:null,verifyAuthority:null,couponCode:null};
const splitDb={...payDb,paymentAttempt:{
  create:async({data})=>{attempt=data},findUnique:async()=>attempt
},order:{
  findFirst:async()=>({...split}),findUniqueOrThrow:async()=>({...split,items:[],statusLogs:[]}),
  updateMany:async({where,data})=>{
    if(where.OR && split.verifyAuthority) return {count:0};
    for (const [k,v] of Object.entries(where)){
      if (k==='OR') continue;
      if (v && typeof v==='object' ? split[k]===v.not : split[k]!==v) return {count:0};
    }
    Object.assign(split,data);
    return {count:1};
  }
}};
const attempts=await load('src/lib/payment/attempts.ts',{db:splitDb});
await attempts.recordPaymentAttempt('split','authority-2',{merchantId:'merchant',sandbox:false},70000,30000);
assert.equal(attempt.amountToman,70000);
const cb=await load('src/app/api/payment/callback/route.ts',{
 db:splitDb,getSettings:async()=>({}),zarinpalVerify:async(_,params)=>{
   verified.push(params.amountToman); return {success:verifiedSuccess,refId:123};
 },
 grantOrderCashback:async()=>null,notifyAdmins:async()=>{},notifyCustomer:async()=>{},
 notifyChatPaymentSuccess:async()=>{},notifyChatPaymentFailed:async()=>{},
 publicUrl:(_req,path)=>'https://example.test'+path,
});
const send=(a='authority-2',s='OK')=>cb.GET({url:'https://example.test/api/payment/callback?Authority='+a+'&Status='+s});
await send('old-authority');
assert.equal(verified.length,0);
split.status='CANCELED';
await send();
assert.equal(verified.length,0);
split.status='PENDING_PAYMENT';
await Promise.all([send(),send()]);
assert.deepEqual(verified,[70000]);
assert.equal(split.paymentStatus,'PAID');
Object.assign(split,{paymentStatus:'PENDING',status:'PENDING_PAYMENT',verifyAuthority:null});
verifiedSuccess=false;
await send();
await send('authority-2','NOK');
assert.equal(split.paymentStatus,'PENDING');
assert.equal(split.verifyAuthority,'authority-2');
assert.equal((await cb.POST({headers:new Headers()})).status,403);
console.log('PASS: split amount, stale and canceled attempts, duplicate callback and uncertain verification');
const wallet=await load('src/lib/wallet.ts');
const base=wallet.computeCashbackBase({subtotal:100000,discount:10000,aiDiscount:10000},
 [{menuItemId:'m1',lineTotal:60000},{menuItemId:'m2',lineTotal:40000}],new Map([['m2','x']]),['x']);
assert.equal(base,48000);
assert.equal(wallet.computeCashbackAmount(base,{percent:10,maxPerOrder:4000}),4000);
console.log('PASS: cashback exclusions, stacked discounts, cap');

const engine=await load('src/lib/chat/engine.ts');
for(const channel of ['cart/checkout','payment/request','retry']){
 for(const available of [0,30000,120000]){
  const isAi=channel==='payment/request';
  const total=isAi?90000:100000;
  const expectedWallet=Math.min(total,available);
  const draft={deliveryMethod:'PICKUP',items:[{itemId:'m',quantity:1,price:100000,name:'meal'}]};
  const create={id:'u',phone:'09',walletBalance:available};
  let active={id:'x',orderNumber:'NK',walletSpend:0,paymentAuthority:null,verifyAuthority:null,
   paymentStatus:'FAILED',status:'PAYMENT_FAILED',items:[],total,user:create,userId:'u'};
  let sent,stored,paid=0;
  const mock={
   user:{findUnique:async()=>create},
   menuItem:{findMany:async()=>[{id:'m',price:100000,name:'meal',isAvailable:true,category:{dinnerOnly:false}}]},
   orderItem:{createMany:async()=>({count:1}),findMany:async()=>[]},
   orderStatusLog:{create:async()=>{}},
   chatSession:{findFirst:async()=>({id:'s',orderId:'x',draft:JSON.stringify(draft)}),updateMany:async()=>({count:1})},
   paymentAttempt:{create:async({data})=>{stored=data}},
   order:{
    create:async({data})=>Object.assign(active,data),
    findFirst:async()=>({...active}),findUniqueOrThrow:async()=>({...active,statusLogs:[]}),
    findUnique:async()=>({...active}),
    updateMany:async({data})=>{Object.assign(active,data);if(data.paymentStatus==='PAID')paid++;return {count:1}}
   }
  };
  const full=await load('src/lib/payment/wallet-paid.ts',{db:mock,grantOrderCashback:async()=>null,notifyAdmins:async()=>{},notifyCustomer:async()=>{},notifyChatPaymentSuccess:async()=>{}});
  const route=await load('src/app/api/'+(channel==='retry'?'payment/request':channel)+'/route.ts',{
   db:mock,requireUser:async()=>create,rateLimit:()=>({ok:true}),isOpenNow:()=>true,isDinnerShiftNow:()=>true,
   getSettings:async()=>({taxPercent:0,minOrderAmount:0,deliveryFee:0,aiDiscountEnabled:true,
     aiDiscountPercent:10,aiDiscountMinOrder:0,walletEnabled:true,merchantId:'test'}),
   getPublicOrigin:()=> 'https://example.test',logAudit:async()=>{},notifyChatPaymentPending:async()=>{},
   parseDraft:engine.parseDraft,computePricing:engine.computePricing,computeAiDiscount:engine.computeAiDiscount,
   ...(await load('src/lib/payment/attempts.ts',{db:mock})),...full,
   spendWalletForOrder:(await load('src/lib/wallet.ts',{db:mock})).spendWalletForOrder,
   zarinpalRequest:async(_,args)=>{sent=args.amountToman;return {success:true,authority:'example'}},
   ok:data=>({...data,success:true}),fail:error=>({success:false,error})
  });
  const reply=await route.POST({json:async()=>({...draft,retry:channel==='retry',orderNumber:'NK',expectedTotal:total,
    expectedWallet,useWallet:available>0})});
  assert.ok(reply.success,channel+': '+reply.error);
  if(expectedWallet===total){
    assert.equal(paid,1);assert.equal(reply.walletPaid,true);assert.equal(sent,undefined);
  }else{
    assert.equal(sent,total-expectedWallet);assert.equal(stored.amountToman,sent);assert.equal(stored.walletPart,expectedWallet);
  }
 }
}
console.log('PASS: 9 checkout paths (cart, AI discount, retry × bank, split, full wallet)');
