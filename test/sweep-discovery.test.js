require('ts-node').register({transpileOnly:true});
const {test}=require('node:test'),assert=require('node:assert/strict');
const {discoveredIndexedPositions}=require('../src/sweep/reconcile');
test('union inventory retains indexed locked balances, synthetic loans and missing holdings without duplicate wallet assets',()=>{
 const rows=discoveredIndexedPositions({assets:[{id:'wallet',balance:'100'}],indexedBalances:[
  {assetId:'wallet',assetName:'Wallet',amount:1,leased:0},
  {assetId:'locked',assetName:'Locked',amount:12,leased:10},
  {assetId:'loan',assetName:'Loan',wassetId:-1001,amount:30,leased:0},
  {assetId:'invalid',amount:'invalid'}
 ]});
 assert.equal(rows.length,3);assert.deepEqual(rows.map(r=>r.amount),['10','2','30']);
 assert.equal(rows.some(r=>r.name==='Wallet'),false);
});
