require('ts-node').register({transpileOnly:true});
const {test}=require('node:test');const assert=require('node:assert/strict');
const {inspectEvm,emptyReport,parseSummary,parseTokens,parsePositions,repaymentMatches,mergeAccount,loadEvm,saveEvm}=require('../src/evm/data');
const {evmPaths,encodePath,decodeAddress}=require('../src/evm/ledger');
const {importMetaMask}=require('../src/evm/metamask');
const address='0x160907900E2dceE547c8e119aF053808e8276325';
const summary={total_usd_value:10,chain_list:[{id:'eth',community_id:1,name:'Ethereum',usd_value:10},{id:'base',community_id:8453,name:'Base',usd_value:0}]};
const token=(chain='eth',id='0xabc')=>({chain,id,symbol:'USDT',amount:10,price:1,is_verified:true});
test('index all three standard paths and never use an empty account as a stopping condition',()=>{
 const paths=evmPaths(0,49,['live','bip44','legacy']);assert.equal(paths.length,149);assert.ok(paths.includes("44'/60'/49'/0/0"));assert.ok(paths.includes("44'/60'/0'/0/49"));assert.ok(paths.includes("44'/60'/0'/49"));
 assert.equal(encodePath("44'/60'/1'/0/0").toString('hex'),'058000002c8000003c800000010000000000000000');
 assert.throws(()=>evmPaths(0,1000,['live']));assert.throws(()=>evmPaths(0,49,[]));assert.throws(()=>encodePath("44'/60'/2147483648'"));
});
test('Ledger public-address response must match the Ethereum public key',()=>{
 // Public secp256k1 generator point; no signing or private-key operation.
 const pub=Buffer.from('0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8','hex');
 const result=Buffer.concat([Buffer.from([65]),pub,Buffer.from([40]),Buffer.from('7e5f4552091a69125d5dfcb7b8c2659029395bdf'),Buffer.from('9000','hex')]);
 assert.equal(decodeAddress(result,"44'/60'/0'/0/0").address,'0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');result[67]=48;assert.throws(()=>decodeAddress(result,'path'),/does not match/);assert.throws(()=>decodeAddress(Buffer.alloc(2),'path'),/Unexpected/);
});
test('fast scan returns chain-wide totals and protocols; deep scan also checks zero-value chains',async()=>{
 const calls=[];const req=async(endpoint,_,chain)=>{calls.push([endpoint,chain]);return endpoint==='total_balance'?summary:endpoint==='complex_protocol_list'?[]:[token(chain)];};
 const updates=[];const r=await inspectEvm(address,req,v=>updates.push(v));assert.equal(r.total,10);assert.deepEqual(r.checkedChains,['eth']);assert.equal(r.complete,true);assert.ok(updates.length>=4);assert.equal(updates[0].tokens.length,0);
 calls.length=0;const deep=await inspectEvm(address,req,()=>{},undefined,true);assert.deepEqual(deep.checkedChains,['eth','base']);assert.equal(deep.tokens.length,2);
});
test('failed protocol and token reads are partial coverage, not empty completed balances',async()=>{
 const r=await inspectEvm(address,async(endpoint)=>{if(endpoint==='total_balance')return summary;throw Error('rate limited');},()=>{});
 assert.equal(r.complete,false);assert.equal(r.total,10);assert.equal(r.issues.length,2);assert.equal(r.checkedChains.length,0);
 assert.throws(()=>parseSummary({error:'failed'}));assert.throws(()=>parseTokens({message:'rate limited'}));assert.throws(()=>parseTokens([token('base')],'eth'));
});
test('stop retains completed partial reads and does not request later chains',async()=>{
 const controller=new AbortController();let requests=0,last;
 await assert.rejects(inspectEvm(address,async()=>{requests++;controller.abort();return summary;},v=>last=v,controller.signal),/stopped/);
 assert.equal(requests,1);assert.equal(last.total,10);assert.equal(last.complete,false);
});
test('repayment budgets require matching chain and contract, exclude collateral, and keep debt separate',()=>{
 const p=parsePositions([{name:'Loan',chain:'eth',portfolio_item_list:[{name:'Lending',stats:{asset_usd_value:100,debt_usd_value:60,net_usd_value:40},asset_token_list:[token()],detail:{borrow_token_list:[token()],health_rate:1.2}}]}])[0];
 const r={...emptyReport(address),positions:[p],tokens:parseTokens([token(),token('base'),token('eth','0xdef')])};
 const matches=repaymentMatches([r],p.debts[0]);assert.equal(matches.length,1);assert.equal(matches[0].amount,10);assert.equal(p.net,40);assert.equal(p.debt,60);
});
test('saved accounts, exact paths, and labelled report snapshots survive reload without Ledger',()=>{
 let contents=null;global.localStorage={getItem:()=>contents,setItem:(_,s)=>contents=s};
 try{let accounts=mergeAccount([],{address,paths:["44'/60'/0'/0/0"]});accounts=mergeAccount(accounts,{address:address.toLowerCase(),paths:["44'/60'/0'/0/0","44'/60'/0'/0"]});assert.equal(accounts.length,1);assert.equal(accounts[0].paths.length,2);const report=emptyReport(accounts[0].address);assert.equal(saveEvm(accounts,[report]),true);assert.deepEqual(loadEvm(),{accounts,reports:[report]});}finally{delete global.localStorage;}
});
test('MetaMask imports all granted accounts, requests no signature, and preserves rejection',async()=>{
 const methods=[];const accounts=await importMetaMask({request:async r=>{methods.push(r.method);return r.method==='eth_accounts'?[address]:[{parentCapability:'eth_accounts',caveats:[{type:'restrictReturnedAccounts',value:[address,address.toLowerCase(),'0x0000000000000000000000000000000000000001']}]}];}});
 assert.equal(accounts.length,2);assert.deepEqual(methods,['wallet_requestPermissions','wallet_getPermissions','eth_accounts']);
 const denied=Object.assign(Error('rejected'),{code:4001});await assert.rejects(importMetaMask({request:async()=>{throw denied}}),/rejected/);
});

test('MetaMask keeps mobile compatibility when permission methods are unsupported',async()=>{
 const methods=[];const accounts=await importMetaMask({request:async r=>{methods.push(r.method);if(r.method.startsWith('wallet_'))throw Object.assign(Error('unsupported'),{code:4200});return [address];}});
 assert.equal(accounts.length,1);assert.deepEqual(methods,['wallet_requestPermissions','eth_requestAccounts','wallet_getPermissions','eth_accounts']);
});
