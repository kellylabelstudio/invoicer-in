import test from 'node:test';
import assert from 'node:assert/strict';
import {vendorTotals} from '../web/vendors.mjs';
test('linked vendor history is exact, retains historical expense records and excludes unlinked rows',()=>{
 const a={vendorId:'v1',paise:100,payee:'Old name'}, b={vendorId:'v1',paise:100000000000000,payee:'Current vendor'}, c={vendorId:'v2',paise:700};
 const groups=vendorTotals([a,b,c,{vendorId:null,paise:9999}]);
 assert.equal(groups.get('v1').total,100000000000100n);
 assert.deepEqual(groups.get('v1').rows,[a,b]);
 assert.equal(groups.get('v2').total,700n);
 assert.equal(groups.size,2);
 assert.throws(()=>vendorTotals([{vendorId:'v',paise:NaN}]));
});
