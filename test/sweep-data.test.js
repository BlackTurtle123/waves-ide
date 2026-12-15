require('ts-node').register({transpileOnly: true});
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {libs, makeTxBytes} = require('@waves/waves-transactions');
const {units, formatUnits, minus, pwrActions, puzzleUnstakeLimit, prepareTransfer, scanRange, validateRange,
    validateQuoteRoutes, quoteTemplate, getQuote} = require('../src/sweep/data');
const publicKey = libs.crypto.publicKey('sweep test fixture, not a wallet');
const address = libs.crypto.address({publicKey}, 87);
const recipient = libs.crypto.address('sweep destination fixture', 87);
const account = {address, publicKey, index: 0};

test('64-bit token amounts stay exact, and unsafe JSON numbers are rejected', () => {
    assert.equal(units('9223372036854775807'), '9223372036854775807');
    assert.equal(formatUnits('9223372036854775807', 8), '92233720368.54775807');
    assert.equal(minus('9223372036854775807', '100000'), '9223372036854675807');
    for (const value of [9223372036854775807, '9223372036854775808', '-1', '1.2', '1e4', null]) assert.throws(() => units(value));
    assert.throws(() => minus('99999', '100000'));
});
test('discovery crosses empty gaps, respects the requested inclusive range and stops on cancellation', async () => {
    const found = [], derived = [];
    const derive = async start => {derived.push(start); return Array.from({length: 10}, (_, n) => ({...account, index: start + n}));};
    await scanRange(0, 22, derive, async a => ({account: a, used: a.index === 22}), r => found.push(r), () => false);
    assert.deepEqual(derived, [0, 10, 20]); assert.equal(found.length, 23); assert.equal(found[22].used, true);
    let count = 0;
    await assert.rejects(scanRange(0, 99, derive, async a => ({account: a}), () => count++, () => count === 2), /stopped/);
    assert.equal(count, 2);
    await assert.rejects(scanRange(0, 2, async () => [], async a => ({account: a}), () => {}, () => false), /incomplete/);
    assert.throws(() => validateRange(0, 10000)); assert.throws(() => validateRange(-1, 10));
});
test('PWR claims and exits are separate and a blocked exit does not become actionable', () => {
    const config = {contract_staking: 'mother', contract_children: 'children', contract_withdrawal: 'withdrawal', contract_voting_power: 'vp'};
    const base = {name: 'Test', committed: 100, withdrawing: 0, claimable: 0, exitHeight: 200, status: 'Exit required'};
    const actions = pwrActions([{...base, dao: 'mother'}, {...base, dao: 'child'},
        {...base, dao: 'blocked', exitReason: 'paused'}, {...base, dao: 'claim', committed: 0, withdrawing: 50, claimable: 50}], config);
    assert.deepEqual(actions.map(a => [a.tx.dApp, a.tx.call.function]), [['vp', 'exit'], ['children', 'exitChild'], ['withdrawal', 'withdraw']]);
    assert.deepEqual(actions[1].tx.call.args, [{type: 'string', value: 'child'}]);
});
test('PUZZLE withdrawal caps reset exactly at the boundary and constrain both account and global usage', () => {
    const data = {[address + '_staked']: 90000000000, global_lastUnstakeHeight: 500, global_unstaked: 95000000000,
        [address + '_lastUnstakeHeight']: 500, [address + '_unstaked']: 10000000000};
    assert.equal(puzzleUnstakeLimit(data, address, 1499), '5000000000');
    assert.equal(puzzleUnstakeLimit(data, address, 1500), '70000000000');
    assert.equal(puzzleUnstakeLimit({...data, global_unstakeLimit: 0}, address, 1499), '60000000000');
    assert.equal(puzzleUnstakeLimit({...data, [address + '_unstake_limit']: 0}, address, 1500), '0');
    assert.equal(puzzleUnstakeLimit({...data, setup_shutdown: true}, address, 1500), '0');
});
test('WAVES transfer leaves both the actual fee and selected reserve; asset transfers use refreshed balances', async () => {
    const req = async (path, body) => {
        if (path === '/utils/time') return {NTP: Date.now()};
        if (path === '/transactions/calculateFee') {
            assert.equal(body.version, 2, 'calculate the fee for the Ledger-compatible transfer version');
            assert.deepEqual(Array.from(makeTxBytes(body).slice(0, 2)), [4, 2]);
            return {feeAmount: 500000, feeAssetId: null};
        }
        if (path.includes('/addresses/balance/')) return {available: '10000000'};
        if (path.includes('/assets/balance/')) return {balance: '9223372036854775807'};
        throw Error(path);
    };
    const report = {account};
    const tx = await prepareTransfer(report, {id: 'WAVES'}, recipient, '5000000', req);
    assert.equal(tx.amount, '4500000'); assert.equal(tx.fee, 500000); assert.equal(tx.chainId, 87); assert.deepEqual(tx.proofs, []);
    assert(makeTxBytes(tx).length > 0);
    const asset = await prepareTransfer(report, {id: publicKey}, recipient, '0', req);
    assert.equal(asset.amount, '9223372036854775807'); assert(makeTxBytes(asset).length > 0);
    await assert.rejects(prepareTransfer(report, {id: 'WAVES'}, address, '0', req), /different/);
    await assert.rejects(prepareTransfer(report, {id: 'WAVES'}, recipient, '10000000', req), /Not enough/);
});
test('reported WAVES transfer uses Ledger v2 bytes without changing reviewed fields when signed', async () => {
    const {binary} = require('@waves/marshall');
    const {signLedgerTransaction} = require('../src/utils/ledger.transaction');
    const sender = {address: '3PH3K5hyTYgM7Knt4vaXb9vbYZUABJQAFse',
        publicKey: '6TdaXEfhnjYquvPf3yV7MFxt2CbgFmaqsvGwkKfXtKi4', index: 0};
    const destination = '3PQBaz1evKJrQhQ2EDSfZj3GuYqeh2hGtYh';
    const req = async path => {
        if (path === '/utils/time') return {NTP: 1795973777001};
        if (path === '/transactions/calculateFee') return {feeAmount: 100000, feeAssetId: null};
        if (path === '/addresses/balance/details/' + sender.address) return {available: '1400923237818'};
        throw Error(path);
    };
    const tx = await prepareTransfer({account: sender}, {id: 'WAVES'}, destination, '5000000', req);
    const before = JSON.stringify(tx), bytes = makeTxBytes(tx);
    assert.deepEqual(binary.parseTx(bytes), {
        type: 4, version: 2, senderPublicKey: sender.publicKey, recipient: destination,
        amount: '1400918137818', fee: '100000', timestamp: '1795973777001',
        assetId: null, feeAssetId: null, attachment: ''
    });
    // Stop at the hardware boundary: this fixture cannot sign for the real wallet.
    const stopped = new Error('test device boundary');
    await assert.rejects(signLedgerTransaction(tx, {...sender, chainId: 87}, 87, 0, async data => {
        assert.equal(data.dataType, 4); assert.equal(data.dataVersion, 2);
        assert.equal(data.amountPrecision, 8); assert.equal(data.feePrecision, 8);
        assert.deepEqual(data.dataBuffer, bytes);
        throw stopped;
    }, async () => 8), error => error === stopped);
    assert.equal(JSON.stringify(tx), before);
    assert.deepEqual(tx.proofs, []);
});
test('quotes bind input, output, amount and route parameters, rejecting altered routes', async () => {
    const route = {in: 100, exchanges: [{pool: address, type: 'wx', from: publicKey, to: 'WAVES'}]};
    const q = {routes: [route], parameters: `100/${address},wx,${publicKey},WAVES`, cleanOut: '9223372036854775807', priceImpact: 0.01};
    validateQuoteRoutes(q, publicKey, 'WAVES', '100');
    assert.throws(() => validateQuoteRoutes({...q, parameters: q.parameters + 'x'}, publicKey, 'WAVES', '100'));
    assert.throws(() => validateQuoteRoutes(q, publicKey, 'WAVES', '101'));
    assert.throws(() => validateQuoteRoutes(q, publicKey, recipient, '100'));
    const original = global.fetch;
    global.fetch = async (_url, options) => {assert.equal(options.headers['Content-Type'], undefined); return {ok: true, json: async () => q};};
    try {
        const quote = await getQuote(publicKey, 'WAVES', '100', 100);
        assert.equal(quote.minOut, '9131138316486228048');
        const tx = quoteTemplate(quote);
        assert.equal(tx.call.args[1].value, quote.minOut); assert.equal(tx.payment[0].amount, '100');
        assert.throws(() => quoteTemplate(quote, quote.fetchedAt + 60001), /expired/);
        await assert.rejects(getQuote(publicKey, 'WAVES', '100', 501), /Slippage/);
    } finally {global.fetch = original;}
});
const {wxLock, evaluationValue, inspectProtocols, PROTOCOLS, scriptHash, verifyProtocol} = require('../src/sweep/protocols');
test('WX locks mature one block after their end, and typed results retain exact integers', () => {
    assert.deepEqual(wxLock('%d%d%d__0__100000000__200__50', 250), {amount:'100000000', unlockHeight:251, ready:false});
    assert.equal(wxLock('%d%d%d__0__100000000__200__50', 251).ready, true);
    assert.throws(() => wxLock('unrecognized', 0));
    assert.deepEqual(evaluationValue({type:'Tuple',value:{_1:{type:'Array',value:[]},_2:{type:'Int',value:'9223372036854775807'}}}), {_1:[],_2:'9223372036854775807'});
    assert.throws(() => evaluationValue({type:'Int',value:9223372036854775807}));
});
test('a protocol upgrade prevents preparation rather than trusting changed withdrawal semantics', async () => {
    await assert.rejects(verifyProtocol(PROTOCOLS[0].address, async () => ({script:'base64:BgICCAIAAACM2Hc5'})), /contract changed/);
});
test('NSBT exits expose commission, preserve the holder as signer, and respect governance release time', async () => {
    const protocol = PROTOCOLS.find(p => p.id === 'nsbt'), oldHash = protocol.hash;
    const script = 'base64:BgICCAIAAACM2Hc5'; protocol.hash = scriptHash(script);
    let release = 0;
    const typed = value => Array.isArray(value) ? {type:'Array',value:value.map(typed)} : typeof value === 'object' ? {type:'Tuple',value:Object.fromEntries(Object.entries(value).map(([k,v])=>[k,typed(v)]))} : {type:typeof value === 'string'?'String':'Int',value};
    const req = async (path, body) => {
        if (path.includes('/scriptInfo/')) return {script};
        if (path.startsWith('/addresses/data/' + recipient)) return [{key:'release',value:release}];
        if (path.startsWith('/addresses/data/')) return path.includes(protocol.address) ? [{key:'%s%s%s__paramByUser__'+address+'__amount',value:1000000}] : [];
        const expr = body.expr;
        if (expr === 'govContract') return {result:{type:'Address',value:{bytes:{type:'ByteVector',value:recipient}}}};
        if (expr === 'lastBlock.timestamp') return {result:typed(1000)};
        if (expr.startsWith('unclaimedRewardsREADONLY')) return {result:typed({_1:[],_2:'asset:10:0'})};
        if (expr.startsWith('nsbtUnstakingSYSREADONLY')) return {result:typed({_1:[],_2:[1000000,0,900000,100000]})};
        throw Error(expr);
    };
    try {
        const report = await inspectProtocols(address, 100, req);
        assert.equal(report.notes.length,0); assert.equal(report.actions.length,2);
        const action=report.actions.find(a=>a.id==='nsbt:unstake');
        assert.match(action.detail,/1 NSBT → 0.9 received · 0.1 NSBT/);
        assert.deepEqual(action.tx.call.args,[{type:'integer',value:'1000000'}]);
        assert.deepEqual(action.tx.payment,[]);
        release=1000;
        const blocked = await inspectProtocols(address,100,req);
        assert.equal(blocked.actions.some(a=>a.id==='nsbt:unstake'),false);
        assert.match(blocked.notes[0],/governance/);
    } finally {protocol.hash = oldHash;}
});

test('Puzzle Pepe withdrawal tags are accepted only on the quoted pool with unchanged assets', () => {
    const q = {routes: [{in: 100, exchanges: [{pool: address, type:'pepe', from: publicKey, to:'WAVES'}]}], parameters: `100/${address}-w,pepe,${publicKey},WAVES`};
    validateQuoteRoutes(q,publicKey,'WAVES','100');
    assert.throws(()=>validateQuoteRoutes({...q,parameters:q.parameters.replace('-w','-unknown')},publicKey,'WAVES','100'));
    assert.throws(()=>validateQuoteRoutes({...q,parameters:q.parameters.replace(address,recipient)},publicKey,'WAVES','100'));
});

test('node wire JSON preserves int64 values as number tokens while retaining string arguments', () => {
    const {wireJson} = require('../src/sweep/data');
    const tx = {type:16, payment:[{amount:'9223372036854775807',assetId:publicKey}], call:{args:[{type:'integer',value:'9223372036854775807'},{type:'string',value:'123'}]}};
    const json = wireJson(tx);
    assert(json.includes('"amount":9223372036854775807'));
    assert(json.includes('"type":"integer","value":9223372036854775807'));
    assert(json.includes('"type":"string","value":"123"'));
    assert.equal(wireJson({expr:'123'}),'{' + '"expr":"123"}');
    assert.throws(()=>wireJson({type:4,amount:9223372036854775807}));
});

test('all Ledger derivations precede network work, and an account timeout does not discard other results', async () => {
    const events=[],found=[],failed=[];
    await scanRange(0,11,async start=>{events.push('derive:'+start);return Array.from({length:10},(_,n)=>({...account,index:start+n}));},
      async a=>{events.push('inspect:'+a.index);if(a.index===3)throw Error('Request timed out');return {account:a};},
      r=>found.push(r.account.index),()=>false,(a,e)=>failed.push([a.index,e.message]));
    assert.deepEqual(events.slice(0,3),['derive:0','derive:10','inspect:0']);
    assert.equal(found.length,11);assert.equal(found.at(-1),11);assert.deepEqual(failed,[[3,'Request timed out']]);
});

test('fast token refresh reveals newly unstaked assets without querying protocol services and retains NFT inventory', async () => {
    const {refreshTokenBalances}=require('../src/sweep/data');const paths=[];
    const report={account,assets:[{id:'old',name:'Old',decimals:8,balance:'3'},{id:'nft',name:'NFT',decimals:0,balance:'1',nft:true}],issues:[],used:true};
    const fresh=await refreshTokenBalances(report,async path=>{
        paths.push(path);
        if(path==='/blocks/headers/last')return {generator:address,height:200};
        if(path.startsWith('/addresses/balance/'))return {regular:'1000000',available:'900000'};
        if(path.startsWith('/assets/balance/'))return {balances:[{assetId:publicKey,balance:'9223372036854775807',issueTransaction:{name:'Unstaked',decimals:8}}]};
        throw Error('Unexpected expensive scan: '+path);
    });
    assert.equal(paths.length,3);assert.equal(fresh.assets.find(a=>a.id===publicKey).balance,'9223372036854775807');
    assert.equal(fresh.assets.some(a=>a.id==='old'),false);assert.equal(fresh.assets.find(a=>a.nft).id,'nft');
    assert.equal(fresh.available,'900000');assert.equal(fresh.height,200);assert(fresh.balancesAt>0);
    assert.equal(report.assets.length,2);
});

test('balances are published before a stalled NFT/protocol scan and survive its cancellation',async()=>{
 const {inspectAccount}=require('../src/sweep/data');const controller=new AbortController(),snapshots=[];
 const req=async path=>{
  if(path==='/blocks/headers/last')return {generator:address,height:100};
  if(path.startsWith('/addresses/balance/'))return {available:'500000',regular:'500000'};
  if(path.startsWith('/assets/balance/'))return {balances:[{assetId:publicKey,balance:'123',issueTransaction:{name:'New unstaked token',decimals:8}}]};
  if(path.startsWith('/addresses/scriptInfo/'))return {script:null};
  if(path.startsWith('/assets/nft/')){assert(snapshots.length>0);controller.abort();throw Error('stalled scan stopped');}
  throw Error(path);
 };
 await assert.rejects(inspectAccount(account,controller.signal,req,20,r=>snapshots.push(r)),/stopped/);
 assert.equal(snapshots[0].assets.find(a=>a.id===publicKey).balance,'123');
 assert.equal(snapshots[0].used,true);
});

test('Puzzle split rounding pays only the exact routed amount and rejects excess or material underspending',async()=>{
 const original=global.fetch;
 const routes=[{in:55,exchanges:[{pool:address,type:'wx',from:publicKey,to:'WAVES'}]},{in:45,exchanges:[{pool:recipient,type:'wx',from:publicKey,to:'WAVES'}]}];
 const response={routes,parameters:`55/${address},wx,${publicKey},WAVES|45/${recipient},wx,${publicKey},WAVES`,cleanOut:100000,priceImpact:0};
 global.fetch=async()=>({ok:true,json:async()=>response});
 try{
  const quote=await getQuote(publicKey,'WAVES','101',100);
  assert.equal(quote.amountIn,'100');assert.equal(quote.roundingDust,'1');assert.equal(quoteTemplate(quote).payment[0].amount,'100');
  await assert.rejects(getQuote(publicKey,'WAVES','102',100),/requested amount/);
  await assert.rejects(getQuote(publicKey,'WAVES','99',100),/requested amount/);
  assert.throws(()=>validateQuoteRoutes(response,publicKey,'WAVES','101'),/requested amount/);
 }finally{global.fetch=original;}
});

test('lease withdrawal refreshes live leases without history and rejects a cancelled lease',async()=>{
 const {refreshExitAction}=require('../src/sweep/data');
 const action={id:'lease:lease1',tx:{type:9,leaseId:'lease1'}};
 const report={account,assets:[],actions:[action],positions:[],ammPositions:[],locked:[],issues:[],used:true};
 let leases=[{id:'lease1',sender:address,amount:'12345'}];const paths=[];
 const req=async path=>{paths.push(path);
  if(path==='/blocks/headers/last')return {height:100,generator:address};
  if(path.startsWith('/addresses/balance/'))return {regular:'1000000',available:'900000'};
  if(path.startsWith('/assets/balance/'))return {balances:[]};
  if(path.startsWith('/leasing/active/'))return leases;
  throw Error('Unexpected scan: '+path);
 };
 const fresh=await refreshExitAction(report,action,undefined,req);assert.equal(fresh.action.tx.leaseId,'lease1');assert.equal(paths.length,4);
 leases=[];await assert.rejects(refreshExitAction(report,action,undefined,req),/no longer available/);
});
test('a selected staking protocol does not scan unrelated protocols or transaction history',async()=>{
 const {refreshExitAction}=require('../src/sweep/data');const {PROTOCOLS}=require('../src/sweep/protocols');const selected=PROTOCOLS.find(p=>p.id==='wx');const paths=[];
 const report={account,assets:[],actions:[],positions:[],ammPositions:[],locked:[],issues:[],used:true};
 await assert.rejects(refreshExitAction(report,{id:'wx:unlock:1',tx:{}},undefined,async path=>{
  paths.push(path);
  if(path==='/blocks/headers/last')return {height:100,generator:address};
  if(path.startsWith('/addresses/balance/'))return {regular:'1000000',available:'900000'};
  if(path.startsWith('/assets/balance/'))return {balances:[]};
  if(path.startsWith('/addresses/data/'+selected.address))return [];
  throw Error('Unexpected scan: '+path);
 }),/no longer available/);
 assert.equal(paths.length,4);
});

test('349 PUZZLE quote supports a limit-order hop without treating its order list as a pool address', async()=>{
 const q=require('./fixtures/puzzle-349-quote.json'),puzzle='HEB8Qaw9xrWpWs8tHsiATYGBWDBtP2S7kcPALrMu43AS';
 validateQuoteRoutes(q,puzzle,'WAVES','34900000000');
 const {verifyQuoteLimitOrders,PUZZLE_LIMIT_ORDERS}=require('../src/sweep/data');
 const exchange=q.routes[0].exchanges[1];
 const entries=(status='active',from=exchange.from)=>[
  {key:'order_15818_token0',value:'WAVES'},{key:'order_15818_token1',value:from},{key:'order_15818_status',value:status}
 ];
 await verifyQuoteLimitOrders(q,async path=>{assert(path.includes(PUZZLE_LIMIT_ORDERS));return entries();});
 await assert.rejects(verifyQuoteLimitOrders(q,async()=>entries('cancelled')),/limit order changed/);
 await assert.rejects(verifyQuoteLimitOrders(q,async()=>entries('active',puzzle)),/quoted assets/);
 const original=global.fetch;
 global.fetch=async url=>({ok:true,json:async()=>url.includes('/aggregator/calc?')?q:entries()});
 try{
  const quote=await getQuote(puzzle,'WAVES','34900000000',100);
  const tx=quoteTemplate(quote);assert.equal(tx.payment[0].amount,'34900000000');assert.equal(tx.call.args[0].value,q.parameters);
 }finally{global.fetch=original;}
 for(const encoded of ['15818>1','15818>2606544515609:15818>1','15818>0','15818>-1','15818>9223372036854775808','15818>1>2','other>2606544515609']){
  assert.throws(()=>validateQuoteRoutes({...q,parameters:q.parameters.replace('15818>2606544515609',encoded)},puzzle,'WAVES','34900000000'));
 }
 const changed=JSON.parse(JSON.stringify(q));changed.routes[0].exchanges[1].pool='unrelated';
 assert.throws(()=>validateQuoteRoutes(changed,puzzle,'WAVES','34900000000'));
});
test('multiple limit orders must exactly total the displayed input and preserve the requested pair',()=>{
 const q={routes:[{in:'100',exchanges:[{pool:publicKey+'-WAVES',type:'limit',from:publicKey,to:'WAVES',amountIn:'100'}]}],parameters:`12>60:34>40,limit,${publicKey},WAVES`};
 q.parameters='100/'+q.parameters;
 validateQuoteRoutes(q,publicKey,'WAVES','100');
 assert.throws(()=>validateQuoteRoutes({...q,parameters:q.parameters.replace('34>40','34>41')},publicKey,'WAVES','100'));
 assert.throws(()=>validateQuoteRoutes({...q,parameters:q.parameters.replace(',limit,',',wx,')},publicKey,'WAVES','100'));
 assert.throws(()=>validateQuoteRoutes({...q,parameters:q.parameters.replace(',WAVES',','+recipient)},publicKey,'WAVES','100'));
});

test('480 Arkimals Egg quote accepts a reverse market label while binding limit-order direction and amount', async () => {
    const q = require('./fixtures/puzzle-480-egg-usdt-quote.json');
    const egg = '59muEkmqg3qLUkrwSD7L7ZYhVuoDuqkeono4FvDFHv84';
    const usdt = '9wc3LXNA4TEBsXyKtoLE9mrbDD7WMHXvXrCjZvabLAsi';
    const {verifyQuoteLimitOrders, PUZZLE_LIMIT_ORDERS} = require('../src/sweep/data');
    const entries = [
        {key: 'order_16220_token0', value: usdt},
        {key: 'order_16220_token1', value: 'WAVES'},
        {key: 'order_16220_status', value: 'active'}
    ];
    validateQuoteRoutes(q, egg, usdt, '48000000000');
    await verifyQuoteLimitOrders(q, async path => {
        assert(path.startsWith('/addresses/data/' + PUZZLE_LIMIT_ORDERS + '?matches='));
        return entries;
    });
    const original = global.fetch;
    global.fetch = async url => ({ok: true, json: async () => url.includes('/aggregator/calc?') ? q : entries});
    try {
        const quote = await getQuote(egg, usdt, '48000000000', 100);
        const tx = quoteTemplate(quote);
        assert.deepEqual(tx.payment, [{assetId: egg, amount: '48000000000'}]);
        assert.equal(tx.call.args[0].value, q.parameters);
        assert.equal(tx.call.args[1].value, '155219901');
    } finally {global.fetch = original;}
    for (const pool of ['unrelated', egg + '-WAVES', usdt + '-' + egg]) {
        const changed = JSON.parse(JSON.stringify(q));
        changed.routes[2].exchanges[1].pool = pool;
        assert.throws(() => validateQuoteRoutes(changed, egg, usdt, '48000000000'), /displayed route/);
    }
    for (const replacement of ['16220>39982679305', '16220>39982679307']) {
        assert.throws(() => validateQuoteRoutes({...q, parameters: q.parameters.replace('16220>39982679306', replacement)}, egg, usdt, '48000000000'));
    }
    assert.throws(() => validateQuoteRoutes({...q, parameters: q.parameters.replace(',limit,WAVES,' + usdt, ',limit,' + usdt + ',WAVES')}, egg, usdt, '48000000000'));
    await assert.rejects(verifyQuoteLimitOrders(q, async () => [
        {key: 'order_16220_token0', value: 'WAVES'},
        {key: 'order_16220_token1', value: usdt}, entries[2]
    ]), /quoted assets/);
    await assert.rejects(verifyQuoteLimitOrders(q, async () => [entries[0], entries[1],
        {key: 'order_16220_status', value: 'cancelled'}]), /limit order changed/);
});
