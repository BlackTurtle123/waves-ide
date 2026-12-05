const {test}=require('node:test');const assert=require('node:assert/strict');
const address='0x160907900E2dceE547c8e119aF053808e8276325';
test('portfolio proxy allows only discovery reads and leaves unrelated application routes intact',()=>{
 const config=require('../webpack.config')('dev');const proxy=config.devServer.proxy['/evm-api/v1/user/'];
 assert.equal(proxy.target,'https://api.rabby.io');
 for(const url of ['/evm-sweep','/sweep','/app.js','/sweep-bridge/relayer_fee']) assert.equal(proxy.bypass({url,method:'GET'},{}),undefined);
 for(const endpoint of ['total_balance','complex_protocol_list','token_list']) assert.equal(proxy.bypass({url:'/evm-api/v1/user/'+endpoint+'?id='+address,method:'GET'},{}),undefined);
 assert.equal(proxy.bypass({url:'/evm-api/v1/user/token_list?id='+address,method:'POST'},{}),false);
 assert.equal(proxy.bypass({url:'/evm-api/v1/user/sign?id='+address,method:'GET'},{}),false);
});
