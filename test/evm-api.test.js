require('ts-node').register({transpileOnly:true});
const {test}=require('node:test');const assert=require('node:assert/strict');
const {api}=require('../src/evm/data');
test('portfolio reads use the fixed portfolio read proxy, encode parameters and permit cancellation',async()=>{
 const old=global.fetch;const controller=new AbortController();let seen;
 global.fetch=async(url,options)=>{seen={url,options};return {ok:true,status:200,json:async()=>[]};};
 try {assert.deepEqual(await api(controller.signal)('token_list','0xabc','eth'),[]);assert.equal(seen.url,'/evm-api/v1/user/token_list?id=0xabc&chain_id=eth&is_all=true');assert.equal(seen.options.cache,'no-store');controller.abort();await assert.rejects(api(controller.signal)('total_balance','0xabc'),/stopped/);}
 finally {global.fetch=old;controller.abort();}
});
test('authenticated provider keeps its key server-side and maps the all-chain protocol endpoint',()=>{
 const make=require('../scripts/evm-proxy');const publicApi=make(),pro=make('test-key');
 assert.equal(publicApi.target,'https://api.rabby.io');assert.deepEqual(publicApi.headers,{});
 assert.equal(pro.target,'https://pro-openapi.debank.com');assert.deepEqual(pro.headers,{AccessKey:'test-key'});
 assert.equal(pro.pathRewrite('/evm-api/v1/user/complex_protocol_list?id=0xabc'),'/v1/user/all_complex_protocol_list?id=0xabc');
 assert.equal(publicApi.pathRewrite('/evm-api/v1/user/complex_protocol_list?id=0xabc'),'/v1/user/complex_protocol_list?id=0xabc');
 for(const url of ['/evm-sweep','/sweep','/app.js','/sweep-bridge/relayer_fee']) assert.equal(pro.bypass({url,method:'GET'}),undefined);
 assert.equal(pro.bypass({url:'/evm-api/v1/user/token_list?id=0xabc',method:'POST'}),false);
 assert.equal(pro.bypass({url:'/evm-api/v1/user/sign?id=0xabc',method:'GET'}),false);
});
