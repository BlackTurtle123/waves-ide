require('ts-node').register({transpileOnly:true});
const {test}=require('node:test');const assert=require('node:assert/strict');
const {bridgeAmounts,relayerUnits,bridgeTemplate,validateBridge,BRIDGE,ETH_RECIPIENT,USDT_ETH_PPT}=require('../src/sweep/bridge');
const binding='3PCGugkWPi1izhEcKvaRki8pLAtkYuFkgjS__0xdAC17F958D2ee523a2206206994597C13D831ec7__5000000__1000000__10000000000__1500__1000__1';
test('USDT bridge matches deployed fee rules and user example without reusing its timestamp or id',()=>{
 const q=bridgeAmounts('254172102',binding,'703584');assert.equal(q.protocolFee,'1381258');assert.equal(q.received,'252087260');
 const tx=bridgeTemplate(q);assert.equal(tx.dApp,BRIDGE.address);assert.equal(tx.version,2);assert.equal(tx.call.args[1].value,ETH_RECIPIENT);assert.equal(tx.call.args[3].value,'703584');assert.equal(tx.payment[0].assetId,USDT_ETH_PPT);assert.equal(tx.id,undefined);assert.equal(tx.timestamp,undefined);
 assert.equal(bridgeAmounts('10000000000',binding,'1').protocolFee,'16000000');
 assert.equal(bridgeAmounts('10000000001',binding,'1').protocolFee,'11000000');
 assert.equal(bridgeAmounts('9223372036854775807',binding,'1').protocolFee,'9223372037854775');
});
test('bridge rejects unsupported destination bindings, disabled routes, small balances and excessive fees',()=>{
 assert.throws(()=>bridgeAmounts('4999999',binding,'1'),/minimum/);
 assert.throws(()=>bridgeAmounts('5000000',binding,'5000000'),/fees exceed/);
 assert.throws(()=>bridgeAmounts('5000000',binding.replace(/1$/,'0'),'1'),/unavailable/);
 assert.throws(()=>bridgeAmounts('5000000',binding.replace('0xdAC','0xABC'),'1'),/unavailable/);
 assert.throws(()=>bridgeTemplate({...bridgeAmounts('5000000',binding,'1'),fetchedAt:Date.now()-300001}),/expired/);
 for(const value of [[],[{fee:'0'}],[{fee:'-1'}],[{fee:'0.1234567'}],[{fee:0.5}],[{fee:'1e2'}]])assert.throws(()=>relayerUnits(value));
 assert.equal(relayerUnits([{fee:'0.627109'}]),'627109');
});
test('bridge validation refuses a modified recipient before contacting the node',async()=>{
 const q=bridgeAmounts('5000000',binding,'1'),tx=bridgeTemplate(q);tx.call.args[1].value='another address';
 await assert.rejects(validateBridge(q,tx,()=>{throw Error('node must not be called')},async()=>'1'),/differs/);
});
test('bridge revalidates configuration, fresh fee and balance, then simulates without broadcasting',async()=>{
 const {scriptHash}=require('../src/sweep/protocols');const oldHash=BRIDGE.hash;BRIDGE.hash=scriptHash('base64:AQID');
 const q=bridgeAmounts('254172102',binding,'703584'),tx={...bridgeTemplate(q),sender:'wallet',senderPublicKey:'key'};
 let paused=false,changed=false,balance=q.amount,simulated=0;
 const req=async(path,body)=>{
  if(path.startsWith('/addresses/scriptInfo/'))return {script:'base64:AQID'};
  if(path.startsWith('/addresses/data/'))return [{key:'INIT',type:'boolean',value:true},{key:'PAUSED',type:'boolean',value:paused},{key:'CHAIN__2',type:'boolean',value:true},{key:'BINDING__2__'+USDT_ETH_PPT,type:'string',value:changed?binding.replace('__1000000__','__2000000__'):binding}];
  if(path.startsWith('/assets/balance/'))return {balance};
  if(path.startsWith('/utils/script/evaluate/')){simulated++;assert.equal(body.sender,'wallet');assert.equal(body.call.function,'burnTokensV2');return {result:{type:'Unit'}};}
  throw Error('Unexpected request '+path);
 };
 try {
  await validateBridge(q,tx,req,async()=>'703584');assert.equal(simulated,1);
  await assert.rejects(validateBridge(q,tx,req,async()=>'703585'),/fees changed/);
  paused=true;await assert.rejects(validateBridge(q,tx,req,async()=>'1'),/paused/);paused=false;
  changed=true;await assert.rejects(validateBridge(q,tx,req,async()=>'1'),/fees changed/);changed=false;
  balance='1';await assert.rejects(validateBridge(q,tx,req,async()=>'1'),/balance changed/);
  assert.equal(simulated,1);
 }finally{BRIDGE.hash=oldHash;}
});
