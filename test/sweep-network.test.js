require('ts-node').register({transpileOnly:true});
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {request}=require('../src/sweep/data');
const success=value=>({ok:true,json:async()=>value});
async function mock(fetcher,work){const original=global.fetch;global.fetch=fetcher;try{await work();}finally{global.fetch=original;}}

test('a failed browser fetch falls back and keeps the working node for subsequent reads',async()=>{
 const urls=[];
 await mock(async(url,options)=>{urls.push(url);assert.match(options.headers.Accept,/large-significand/);if(urls.length===1)throw new TypeError('Failed to fetch');return success({balance:'9007199254740993'});},async()=>{
  const req=request();assert.equal((await req('/assets/balance/account/token')).balance,'9007199254740993');await req('/blocks/height');
 });
 assert.equal(new URL(urls[0]).host,'nodes.wavesnodes.com');assert.equal(new URL(urls[1]).host,'nodes.wx.network');assert.equal(new URL(urls[2]).host,'nodes.wx.network');
});
test('HTML gateway failures and rate limits retry, but permanent errors and broadcasts do not',async()=>{
 for(const status of [429,503]){
  let calls=0;await mock(async()=>++calls===1?{ok:false,status,json:async()=>{throw new SyntaxError('HTML');}}:success({height:1}),async()=>assert.equal((await request()('/blocks/height')).height,1));assert.equal(calls,2);
 }
 for(const [path,body,error] of [['/missing',undefined,{ok:false,status:404}],['/transactions/broadcast',{type:4,amount:'1'},new TypeError('Failed to fetch')],['/debug/validate',{type:4,amount:'1'},{ok:false,status:503}]]){
  let calls=0;await mock(async()=>{calls++;if(error instanceof Error)throw error;return error;},async()=>assert.rejects(request()(path,body)));assert.equal(calls,1);
 }
});
test('persistent network failures stop after three attempts with the affected endpoint',async()=>{
 let calls=0;await mock(async()=>{calls++;throw new TypeError('Failed to fetch');},async()=>assert.rejects(request()('/assets/balance/account'),/assets\/balance\/account.*after 3 attempts/));assert.equal(calls,3);
});
test('read-only evaluation POST retries with the same exact body',async()=>{
 const bodies=[];await mock(async(url,options)=>{bodies.push(options.body);if(bodies.length===1)throw new TypeError('Failed to fetch');return success({result:{type:'Int',value:'1'}});},async()=>await request()('/utils/script/evaluate/account',{expr:'getStake()'}));assert.deepEqual(bodies,['{"expr":"getStake()"}','{"expr":"getStake()"}']);
});
test('cancellation interrupts retry backoff and sends no subsequent requests',async()=>{
 const controller=new AbortController();let calls=0;
 await mock(async()=>{calls++;setTimeout(()=>controller.abort(),30);throw new TypeError('Failed to fetch');},async()=>assert.rejects(request(controller.signal)('/blocks/height'),{name:'AbortError'}));assert.equal(calls,1);
});
test('concurrent node readers are bounded and queued cancellation does not fetch',async()=>{
 let active=0,peak=0,calls=0;
 await mock(async()=>{calls++;active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,450));active--;return success({height:1});},async()=>{
  const req=request();const reads=Array.from({length:8},()=>req('/blocks/height'));
  const controller=new AbortController();const stopped=request(controller.signal)('/blocks/height');controller.abort();
  await assert.rejects(stopped,{name:'AbortError'});await Promise.all(reads);
 });assert(peak<=4);assert.equal(calls,8);
});
