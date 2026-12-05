require('ts-node').register({transpileOnly:true});
const {test}=require('node:test');const assert=require('node:assert/strict');
const {savedAccounts,loadAccounts,storeAccounts}=require('../src/sweep/accounts');
const a={index:4,chainId:87,address:'3PH3K5hyTYgM7Knt4vaXb9vbYZUABJQAFse',publicKey:'6TdaXEfhnjYquvPf3yV7MFxt2CbgFmaqsvGwkKfXtKi4'};
test('saved account list survives browser reload with only verified public identity fields',()=>{
 let text=null;global.localStorage={getItem:()=>text,setItem:(_,v)=>text=v};
 try{assert.equal(storeAccounts([{...a,unwanted:'not saved'}]),true);assert.deepEqual(loadAccounts(),[a]);assert.equal(text.includes('unwanted'),false);}finally{delete global.localStorage;}
});
test('saved accounts reject corrupt storage, wrong network, mismatched key and duplicate derivation indices',()=>{
 for(const text of ['broken','{}',JSON.stringify([{...a,chainId:84}]),JSON.stringify([{...a,address:'wrong'}]),JSON.stringify([a,a])])assert.deepEqual(savedAccounts(text),[]);
 assert.deepEqual(loadAccounts(),[]);assert.equal(storeAccounts([a]),false);
});
