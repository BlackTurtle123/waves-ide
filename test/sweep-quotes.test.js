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
