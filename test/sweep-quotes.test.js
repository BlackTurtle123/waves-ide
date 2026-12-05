require('ts-node').register({transpileOnly:true});
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {checkAssetQuotes,visibleForQuoteFilter}=require('../src/sweep/quotes');
const {NoPuzzleRoute,json,PUZZLE_API}=require('../src/sweep/data');
const asset=id=>({id,name:id,balance:'100',decimals:8});
test('quote filtering hides confirmed no-route results and NFTs, preserving errors, unchecked assets and output holdings',async()=>{
 const results={};
 await checkAssetQuotes(['quoted','illiquid','offline'].map(asset),'WAVES',async a=>{
  if(a.id==='illiquid')throw new NoPuzzleRoute('No executable route');
  if(a.id==='offline')throw new Error('Service unavailable');
  return {expectedOut:'9223372036854775807'};
 },(a,r)=>results[a.id]=r,()=>false);
 assert.deepEqual(Object.values(results).map(r=>r.status),['quoted','no-route','error']);
 assert.equal(visibleForQuoteFilter(asset('illiquid'),results.illiquid,'WAVES'),false);
 for(const id of ['quoted','offline','unchecked','WAVES'])assert.equal(visibleForQuoteFilter(asset(id),results[id],'WAVES'),true);
 assert.equal(visibleForQuoteFilter({...asset('NFT'),nft:true},undefined,'WAVES'),false);
});
test('quote checks stop after cancellation and never reclassify service failures as no liquidity',async()=>{
 let stopped=false,calls=0,results=0;
 await checkAssetQuotes(['a','b'].map(asset),'WAVES',async()=>{calls++;stopped=true;throw Error('aborted');},()=>results++,()=>stopped);
 assert.equal(calls,1);assert.equal(results,0);
 const original=global.fetch;
 try {
  global.fetch=async()=>({ok:true,json:async()=>({error:'Routes not found, t0=a',routes:[],cleanOut:0})});
  await assert.rejects(json(PUZZLE_API+'/aggregator/calc?test'),NoPuzzleRoute);
  global.fetch=async()=>({ok:false,status:503,json:async()=>({error:'Routes not found, t0=a',routes:[],cleanOut:0})});
  await assert.rejects(json(PUZZLE_API+'/aggregator/calc?test'),e=>!(e instanceof NoPuzzleRoute));
 }finally{global.fetch=original;}
});

test('trade refresh retains unchanged quotes and hidden assets while removing stale balance estimates',()=>{
 const {quoteCacheKey,cachedQuoteChecks,changedQuoteAssets}=require('../src/sweep/quotes');
 const context={address:'wallet-a',output:'USDT',slippage:'1',reserve:'0.05',available:'100000000'};
 const before={context,assets:[asset('sold'),asset('unchanged'),asset('illiquid'),asset('USDT'),asset('WAVES')]};
 const cache={};for(const a of before.assets)cache[quoteCacheKey(a,context)]=a.id==='illiquid'?{status:'no-route',message:'No route'}:{status:'quoted',quote:{expectedOut:'100'}};
 const after={context:{...context,available:'99500000'},assets:before.assets.map(a=>({...a,balance:a.id==='sold'?'0':a.id==='USDT'?'200':a.balance})).concat([{...asset('new'),balance:'40'}])};
 const checks=cachedQuoteChecks(after,cache);
 assert.equal(checks.unchanged,cache[quoteCacheKey(asset('unchanged'),context)]);
 assert.equal(visibleForQuoteFilter(asset('illiquid'),checks.illiquid,'USDT'),false);
 assert.equal(checks.sold,undefined);assert.equal(checks.WAVES,undefined);assert.equal(checks.USDT,undefined);
 assert.deepEqual(changedQuoteAssets(before,after,cache).map(a=>a.id),['WAVES','new']);
 assert.deepEqual(changedQuoteAssets(after,{...after,assets:after.assets.map(a=>({...a}))},cache),[]);
});

test('cached quote checks are isolated by account, output, slippage and actual spendable input',()=>{
 const {quoteCacheKey,cachedQuoteChecks,changedQuoteAssets}=require('../src/sweep/quotes');
 const context={address:'wallet-a',output:'USDT',slippage:'1',reserve:'0.05',available:'100000000'};
 const before={context,assets:[asset('token'),asset('WAVES')]};
 const result={status:'no-route',message:'No route'},cache={};before.assets.forEach(a=>cache[quoteCacheKey(a,context)]=result);
 for(const change of [{address:'wallet-b'},{output:'WAVES'},{slippage:'2'}]){
  const next={...before,context:{...context,...change}};
  assert.deepEqual(cachedQuoteChecks(next,cache),{});assert.deepEqual(changedQuoteAssets(before,next,cache),[]);
 }
 const reserveChange={...before,context:{...context,reserve:'0.1'}};
 assert.deepEqual(cachedQuoteChecks(reserveChange,cache),{token:result});
 assert.deepEqual(changedQuoteAssets(before,reserveChange,cache),[]);
 assert.equal(cachedQuoteChecks(before,cache).token,result);
});

test('incremental checking requests only changed balances, keeps failures visible and can be stopped without losing cache',async()=>{
 const {quoteCacheKey,cachedQuoteChecks,changedQuoteAssets}=require('../src/sweep/quotes');
 const context={address:'wallet-a',output:'WAVES',slippage:'1',reserve:'0.05',available:'100000000'};
 const before={context,assets:[asset('partial'),asset('unchanged'),asset('illiquid')]};
 const cache={};before.assets.forEach(a=>cache[quoteCacheKey(a,context)]={status:'no-route',message:'No route'});
 const after={context,assets:before.assets.map(a=>({...a,balance:a.id==='partial'?'50':a.balance}))};
 const calls=[];
 await checkAssetQuotes(changedQuoteAssets(before,after,cache),context.output,async a=>{calls.push(a.id);throw Error('Offline');},(a,result)=>cache[quoteCacheKey(a,context)]=result,()=>false);
 assert.deepEqual(calls,['partial']);const checks=cachedQuoteChecks(after,cache);
 assert.equal(checks.partial.status,'error');assert.equal(checks.illiquid.status,'no-route');assert.equal(checks.unchanged.status,'no-route');
 assert.equal(visibleForQuoteFilter(after.assets[0],checks.partial,context.output),true);
});
