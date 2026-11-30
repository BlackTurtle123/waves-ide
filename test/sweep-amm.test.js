require('ts-node').register({transpileOnly:true});
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {libs,makeTxBytes}=require('@waves/waves-transactions');
const {inspectAmm,verifyAmmScripts}=require('../src/sweep/amm');
const {prepare}=require('../src/sweep/data');
const registry=require('../src/sweep/amm-registry.json');
const {scriptHash}=require('../src/sweep/protocols');
const publicKey=libs.crypto.publicKey('AMM tests only, never a wallet');
const user=libs.crypto.address({publicKey},87),pool=libs.crypto.address('AMM pool fixture',87);
const lp=libs.crypto.publicKey('AMM LP fixture'),script='base64:BgICCAIAAACM2Hc5';
const typedAddress=address=>({type:'Address',value:{bytes:{type:'ByteVector',value:address}}});
const baseRule={hash:scriptHash(script),sample:pool,pause:false,restricted:false,router:false,closed:false,puzzleRouterMode:'origin'};
async function fixture(options={},fn){
 const rule={...baseRule,...options.rule};registry.rules.push(rule);
 const oldRouterHash=registry.router.hash,oldPuzzleHash=registry.puzzleRouter.hash;registry.router.hash=rule.hash;registry.puzzleRouter.hash=rule.hash;
 const req=async(path,body)=>{
  if(options.controller && path.startsWith('/addresses/data/'+options.controller))return [{key:'is_shutdown',value:false},{key:'poolShutdown_'+pool,value:true}];
  if(path.startsWith('/addresses/data/'))return [{key:user+'_indexStaked',value:options.staked===undefined?'123456789':options.staked},
   {key:'global_poolToken_id',value:'base64:'+libs.crypto.base64Encode(libs.crypto.base58Decode(lp))},
   {key:'global_indexStaked',value:options.total||'1000000000'}];
  if(path.startsWith('/addresses/scriptInfo/'))return {script:path.endsWith(registry.puzzleRouter.address) && options.routerChanged?'base64:AQ==':options.script||script};
  if(path.startsWith('/assets/details/'))return {issuer:options.issuer||pool,decimals:8};
  if(path.startsWith('/utils/script/evaluate/')){
   if(body.expr==='isShutdown()')return {result:{type:'Boolean',value:path.endsWith(registry.puzzleRouter.address)?!!options.routerPaused:!!options.paused}};
   if(body.expr==='shutdownAddressStr')return {result:{type:'String',value:options.controller||''}};
   if(body.expr==='layer2Addresses')return {result:{type:'String',value:options.allowlist===undefined?registry.puzzleRouter.address:options.allowlist}};
   if(body.expr.startsWith('poolWhitelisted'))return {result:{type:'Boolean',value:options.whitelisted!==false}};
   if(body.expr==='getLayer2Account()')return {result:typedAddress(registry.router.address)};
   if(body.expr.startsWith('convertStringIntoAmm'))return {result:typedAddress(pool)};
   if(body.expr.startsWith('claimResult'))return {result:{type:'Array',value:[{type:'ScriptTransfer',value:{amount:{type:'Int',value:'100'}}}]}};
  }
  if(path==='/utils/time')return {NTP:Date.now()};
  if(path==='/transactions/calculateFee')return {feeAmount:500000};
  if(path.startsWith('/addresses/balance/'))return {available:'10000000'};
  throw Error(path);
 };
 try{await fn(await inspectAmm(user,options.wallet?[{id:lp,name:'LP',balance:options.wallet,decimals:8}]:[],req,undefined,[{address:pool,name:'Pool'}]),req);}
 finally{registry.rules.pop();registry.router.hash=oldRouterHash;registry.puzzleRouter.hash=oldPuzzleHash;}
}
test('staked and wallet LP are discovered without history; exact amounts generate atomic staked exit and wallet redemption',async()=>{
 await fixture({wallet:'9223372036854775807'},async(r,req)=>{
  assert.equal(r.notes.length,0);assert.equal(r.positions[0].staked,'123456789');assert.equal(r.actions.length,2);
  const redeem=r.actions.find(a=>a.id.endsWith(':redeem')),unstake=r.actions.find(a=>a.id.endsWith(':exit'));
  assert.deepEqual(unstake.tx.call.args,[{type:'integer',value:'123456789'},{type:'string',value:pool}]);assert.equal(unstake.tx.dApp,registry.puzzleRouter.address);assert.equal(unstake.tx.call.function,'unstakeAndRedeemIndex');assert.equal(unstake.checks.length,2);assert.deepEqual(unstake.tx.payment,[]);
  assert.deepEqual(redeem.tx.call.args,[{type:'boolean',value:true}]);assert.deepEqual(redeem.tx.payment,[{assetId:lp,amount:'9223372036854775807'}]);
  assert.equal(redeem.checks[0].hash,scriptHash(script));assert.equal(redeem.checks.length,1);
  const tx=await prepare({address:user,publicKey},redeem.tx,req,redeem.checks);assert(makeTxBytes(tx).length);assert.equal(tx.senderPublicKey,publicKey);
 });
 await fixture({staked:'0',wallet:'55'},async r=>{assert.equal(r.actions.length,1);assert.equal(r.actions[0].tx.call.function,'redeemIndex');});
});
test('Arkimals router exit uses pool first, exact amount second, and checks both scripts',async()=>{
 await fixture({rule:{router:true},staked:'9007199254740993',wallet:'50'},async r=>{
  assert.equal(r.notes.length,0);assert.equal(r.actions.length,1);
  assert.equal(r.actions[0].tx.dApp,registry.router.address);
  assert.deepEqual(r.actions[0].tx.call.args,[{type:'string',value:pool},{type:'integer',value:'9007199254740993'}]);
  assert.equal(r.actions[0].checks.length,2);assert.deepEqual(r.actions[0].tx.payment,[]);
 });
});
test('on-chain safeguard blocks the whole stake, while rewards remain claimable',async()=>{
 await fixture({rule:{restricted:true},staked:'101',total:'1000'},async r=>{
  assert.match(r.positions[0].status,/10%/);assert.equal(r.actions.length,1);assert.equal(r.actions[0].tx.call.function,'claimIndexRewards');
 });
 await fixture({rule:{restricted:true},staked:'100',total:'1000'},async r=>assert.equal(r.actions[0].tx.call.function,'unstakeAndRedeemIndex'));
});
test('paused, closed, unknown and mismatched-token pools never get unsafe redemption actions',async()=>{
 await fixture({rule:{pause:true},paused:true,wallet:'100'},async r=>{assert.equal(r.actions.length,0);assert.match(r.positions[0].status,/paused/);});
 await fixture({rule:{closed:true},wallet:'100'},async r=>{assert.equal(r.actions.length,1);assert.equal(r.actions[0].tx.call.function,'unstakeIndex');});
 await fixture({script:'base64:AQ==',wallet:'100'},async r=>{assert.equal(r.actions.length,0);assert.match(r.positions[0].status,/Unreviewed/);});
 await fixture({issuer:user},async r=>{assert.equal(r.actions.length,0);assert.match(r.notes[0],/identity/);});
 await assert.rejects(verifyAmmScripts([{address:pool,hash:'changed'}],async()=>({script})),/contract changed/);
});
test('cancellation prevents any pool request',async()=>{
 const controller=new AbortController();controller.abort();let count=0;
 await assert.rejects(inspectAmm(user,[],async()=>{count++;},controller.signal,[{address:pool,name:'Pool'}]),/stopped/);assert.equal(count,0);
});

test('one AMM request indexes all 50 accounts, while each account receives only its own stake keys',async()=>{
 const {ammScanRequest}=require('../src/sweep/amm');const users=Array.from({length:50},(_,i)=>libs.crypto.address('AMM scan fixture '+i,87));let calls=0;
 const req=ammScanRequest(users,async path=>{calls++;assert(decodeURIComponent(path).includes(users[49]));return users.map((u,i)=>({key:u+'_indexStaked',value:i})).concat([{key:'global_indexStaked',value:1225}]);});
 const path=u=>'/addresses/data/'+pool+'?matches='+encodeURIComponent(`^(${u}_indexStaked|global_(poolToken_id|indexStaked)|static_poolDomain)$`);
 for(let i=0;i<50;i++){const result=await req(path(users[i]));assert.equal(result.length,2);assert.equal(result[0].value,i);}
 assert.equal(calls,1);
});

test('a failed batched pool lookup can recover for the next account',async()=>{
 const {ammScanRequest}=require('../src/sweep/amm');let calls=0;
 const req=ammScanRequest([user],async()=>{if(++calls===1)throw Error('Temporary outage');return [{key:user+'_indexStaked',value:'7'}];});
 const path='/addresses/data/'+pool+'?matches='+encodeURIComponent(`^(${user}_indexStaked|global_(poolToken_id|indexStaked)|static_poolDomain)$`);
 await assert.rejects(req(path),/outage/);assert.equal((await req(path))[0].value,'7');assert.equal(calls,2);
});
test('preparing an AMM exit refreshes only balances and the selected pool',async()=>{
 const {refreshExitAction}=require('../src/sweep/data');
 await fixture({},async(r,req)=>{
  const paths=[],action=r.actions[0];
  const report={account:{address:user,publicKey},assets:[],issues:[],used:true,actions:r.actions,ammPositions:r.positions,positions:[],locked:[]};
  const fresh=await refreshExitAction(report,action,undefined,async(path,body)=>{
   paths.push(path);
   if(path==='/blocks/headers/last')return {height:100,generator:user};
   if(path.startsWith('/addresses/balance/'))return {regular:'10000000',available:'10000000'};
   if(path.startsWith('/assets/balance/'))return {balances:[]};
   return req(path,body);
  });
  assert.equal(fresh.action.tx.call.args[0].value,'123456789');assert.equal(fresh.report.locked[0].amount,'123456789');
  assert(paths.every(p=>!p.includes('/transactions/address/')&&!p.includes('/assets/nft/')));
  assert(paths.filter(p=>p.startsWith('/addresses/data/')).every(p=>p.includes(pool)));
 });
});

test('atomic Puzzle exits preserve exact amounts and enforce pool and router permissions',async()=>{
 await fixture({rule:{puzzleRouterMode:'allowlist'},staked:'9007199254740993'},async r=>{
  assert.equal(r.actions.length,1);assert.deepEqual(r.actions[0].tx.call.args,[{type:'integer',value:'9007199254740993'},{type:'string',value:pool}]);
  assert.deepEqual(r.actions[0].tx.payment,[]);assert.equal(r.actions[0].checks.length,2);
 });
 for(const options of [{routerChanged:true},{routerPaused:true},{whitelisted:false},{rule:{puzzleRouterMode:'allowlist'},allowlist:user},{rule:{puzzleRouterMode:'none'}}]){
  await fixture({...options,wallet:'123'},async r=>{
   assert.equal(r.actions.length,1);assert.equal(r.actions[0].tx.call.function,'redeemIndex');assert.equal(r.actions[0].checks.length,1);
   assert.match(r.positions[0].status,/cannot currently be redeemed in one transaction/);
  });
 }
});
test('a pool-specific controller pause is shown accurately and blocks all exits',async()=>{
 await fixture({rule:{pause:true},paused:true,controller:user,wallet:'100'},async r=>{
  assert.equal(r.actions.length,0);assert.equal(r.positions[0].pauseController,user);assert.match(r.positions[0].status,/paused this specific pool/);
 });
});
test('refreshing a redeemed pool updates underlying assets and removes its stale positions and actions without history',async()=>{
 const {refreshAmmPosition}=require('../src/sweep/data');
 await fixture({staked:'0'},async(r,req)=>{
  const paths=[],otherPool=registry.router.address;
  const report={account:{address:user,publicKey},assets:[],issues:[],used:true,actions:[{id:'amm:'+pool+':exit'},{id:'amm:'+otherPool+':exit'}],ammPositions:[{address:pool},{address:otherPool}],positions:[],locked:[{protocol:pool},{protocol:otherPool}]};
  const fresh=await refreshAmmPosition(report,{address:pool,name:'Pool'},undefined,async(path,body)=>{
   paths.push(path);
   if(path==='/blocks/headers/last')return {height:100,generator:user};
   if(path.startsWith('/addresses/balance/'))return {regular:'15000000',available:'15000000'};
   if(path.startsWith('/assets/balance/'))return {balances:[{assetId:lp,balance:70,issueTransaction:{name:'Underlying token',decimals:8}}]};
   // This fixture represents a fully redeemed LP; the returned token above is an underlying asset.
   if(path.startsWith('/addresses/data/'))return [];
   return req(path,body);
  });
  assert.equal(fresh.actions.length,1);assert.equal(fresh.ammPositions.length,1);assert.equal(fresh.locked.length,1);
  assert(fresh.assets.some(a=>a.id===lp && a.balance==='70'));
  assert(paths.every(p=>!p.includes('/transactions/address/')&&!p.includes('/assets/nft/')));
 });
});
