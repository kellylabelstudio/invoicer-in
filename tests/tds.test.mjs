import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultRate,ratePoints,withholding,paymentPayload} from '../web/tds.mjs';

test('percentage uses actual receipt and rounds half up to paise',()=>{
  assert.equal(withholding('9800','2'),'196.00');
  assert.equal(withholding('10.20','2.5'),'0.26');
  assert.equal(withholding('1000000000000','99.99'),'999900000000.00');
  assert.equal(withholding('5','.1'),'0.01');
  assert.equal(withholding('5','0'),'0.00');
  assert.equal(withholding('5',''),'');
  for(const rate of ['-1','0.001','101','1e2','100.01','a','.'])assert.throws(()=>ratePoints(rate));
});
test('overrides and blank payments ignore inactive TDS fields',()=>{
  const p={mode:'percent',amount:'9800',tdsRate:'2',tds:'200'};
  assert.deepEqual(paymentPayload(p),{amount:'9800',tdsRate:'2',tds:'196.00'});
  assert.deepEqual(paymentPayload({...p,mode:'amount'}),{amount:'9800',tds:'200'});
  assert.deepEqual(paymentPayload({...p,tdsRate:''}),{amount:'9800',tds:''});
  assert.equal(p.tdsRate,'2');
});
test('defaults match saved identities and never guess by name alone',()=>{
  const buyer={name:'A',address:'Port'};
  const customers=[{id:'a',billing:buyer,tdsRate:'0'},{id:'b',billing:buyer,tdsRate:'2'}];
  assert.equal(defaultRate({buyer},customers),'');
  assert.equal(defaultRate({buyer,customerId:'b'},customers),'2');
  assert.equal(defaultRate({buyer,customerId:'a'},customers),'0');
  assert.equal(defaultRate({buyer:{name:'B'},customerId:'a'},customers),'');
  assert.equal(defaultRate({buyer:{name:'A'}},customers),'');
  customers[1].billing={...buyer,gstin:'GSTB'};
  assert.equal(defaultRate({buyer:{...buyer,gstin:'gstb'}},customers),'2');
  assert.equal(defaultRate({buyer:{...buyer,gstin:'GSTC'}},customers),'');
});

test('saving edits sends only the chosen TDS field, including explicit zero or removal',async()=>{
  const {editReceiptTds,tdsPatch}=await import('../web/tds.mjs');
  const p=editReceiptTds({id:'cash-1',paise:980000,tdsPaise:19600,tdsRate:'2'});
  assert.equal(p.amount,'9800.00');
  assert.equal(p.tds,'196.00');
  assert.deepEqual(tdsPatch(p),{tdsRate:'2'});
  assert.deepEqual(tdsPatch({...p,tdsRate:''}),{tds:''});
  assert.deepEqual(tdsPatch({...p,mode:'amount',tds:'125.30'}),{tds:'125.30'});
  assert.deepEqual(tdsPatch(editReceiptTds({paise:500,tdsPaise:0})),{tds:'0.00'});
  assert.deepEqual(tdsPatch(editReceiptTds({paise:500})),{tds:''});
});
