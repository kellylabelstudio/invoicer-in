import test from 'node:test';
import assert from 'node:assert/strict';
import {inPeriod,invoicePeriods,registerRows,numberProblem} from '../web/register.mjs';
import {csvRegister} from '../web/document.mjs';

const rows=[
  {id:'a',number:'INV-0042',day:'2026-04-01',buyer:'Harbour Freight',paymentStatus:'Partially paid',paid:1500,balance:3000,total:4500},
  {id:'b',number:'INV-0043',day:'2026-04-02',buyer:'Atlas',paymentStatus:'Paid',balance:0,total:1500},
  {id:'c',number:'INV-0044',day:'2026-03-27',buyer:'Harbour Freight',paymentStatus:'Overdue',balance:6900,total:6900},
  {id:'d',number:'INV-0045',day:'2026-03-26',buyer:'West',paymentStatus:'Issued',balance:300,total:300}
];

test('invoice date filters cover all months and seven calendar days across month boundaries',()=>{
  assert.deepEqual([...invoicePeriods(rows).keys()],['all','week','2026-04','2026-03']);
  assert.deepEqual(inPeriod(rows,'week','2026-04-02'),rows.slice(0,3));
  assert.deepEqual(inPeriod(rows,'2026-04','2026-04-02'),rows.slice(0,2));
  assert.deepEqual(inPeriod(rows,'all','2026-04-02'),rows);
});

test('partial status, displayed dates and outstanding balances work with sorting and CSV',()=>{
  assert.deepEqual(registerRows(rows,'Partial','harbour','number',-1),[rows[0]]);
  assert.deepEqual(registerRows(rows,'All','01 Apr 2026','day',1),[rows[0]]);
  const unpaid=registerRows(rows,'Outstanding','','total',1);
  assert.deepEqual(unpaid.map(x=>x.id),['d','a','c']);
  const csv=csvRegister(unpaid);
  assert.doesNotMatch(csv,/INV-0043/);
  assert.ok(csv.indexOf('INV-0045')<csv.indexOf('INV-0042'));
  assert.equal(rows[0].id,'a');
});

test('invoice number corrections reject duplicates but allow own number and prior years',()=>{
  const edit={number:'inv-0042',editRecord:{id:'a'},date:'2026-04-01'};
  assert.equal(numberProblem(edit,rows),'');
  assert.match(numberProblem({...edit,number:'inv-0043'},rows),/Already used/);
  assert.equal(numberProblem({...edit,number:'INV-0044'},rows),'');
  assert.match(numberProblem({...edit,number:'INV-0044',date:'2026-03-31'},rows),/Already used/);
  assert.match(numberProblem({...edit,number:'INVALID SPACE'},rows),/1–16/);
  assert.equal(numberProblem({...edit,number:'SSKT/26-01'},rows),'');
});
