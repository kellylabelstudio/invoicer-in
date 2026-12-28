import test from 'node:test';
import assert from 'node:assert/strict';
import {cashflowSnapshot, financeDates, financeMoney, priorFinancePeriod, financeResults, financeView} from '../web/finance.mjs';

test('cash flow follows receipt and expense dates, not invoice dates; excludes TDS and unpaid sales',()=>{
  const raw={
    invoices:[{date:'2026-11-15',total:60000},{date:'2026-12-01',total:200000}],
    receipts:[
      {date:'2026-12-04',invoiceDate:'2026-11-15',paise:60000,tdsPaise:2000},
      {date:'2026-12-30',invoiceDate:'2026-12-01',paise:20000},
      {date:'2027-01-01',paise:99999}
    ]};
  const expenses=[{day:'2026-12-01',paise:35000,category:'Fuel'},{day:'2026-12-31',paise:10000,category:'Fuel'},{day:'2026-12-28',paise:1000,category:'Tolls'},{day:'2026-11-30',paise:100000,category:'Food'}];
  const s=cashflowSnapshot(raw,expenses,'2026-12-01','2026-12-31');
  assert.equal(s.received,80000);assert.equal(s.paidOut,46000);assert.equal(s.net,34000);
  assert.equal(s.billed,200000);assert.equal(s.tds,2000);assert.equal(s.invoiceCount,1);
  assert.equal(s.receiptCount,2);assert.equal(s.expenseCount,3);
  assert.deepEqual(s.categories,[{category:'Fuel',paidOut:45000,count:2},{category:'Tolls',paidOut:1000,count:1}]);
  assert.deepEqual(s.buckets.map(row=>row.net),[34000]);
});

test('month buckets fill gaps and correctly show negative net',()=>{
  const s=cashflowSnapshot({invoices:[],receipts:[{date:'2026-01-31',paise:5000},{date:'2026-03-01',paise:3000}]},
    [{day:'2026-03-02',paise:7000,category:'Fuel'}],'2026-01-09','2026-03-03');
  assert.equal(s.buckets.length,3);
  assert.deepEqual(s.buckets.map(({received,paidOut,net})=>[received,paidOut,net]),[[5000,0,5000],[0,0,0],[3000,7000,-4000]]);
  assert.equal(s.net,1000);
});

test('long intervals are grouped without dropping any recorded months',()=>{
  const s=cashflowSnapshot({invoices:[],receipts:[{date:'2024-01-01',paise:500},{date:'2026-12-31',paise:600}]},[],
    '2024-01-01','2026-12-31');
  assert.equal(s.step,2);assert.equal(s.buckets.length,18);
  assert.equal(s.buckets[0].received,500);assert.equal(s.buckets.at(-1).received,600);
});

test('inclusive equal-length comparison and fiscal year/six-month presets cross year boundaries',()=>{
  assert.deepEqual(priorFinancePeriod('2026-03-01','2026-03-31'),['2026-01-29','2026-02-28']);
  assert.deepEqual(priorFinancePeriod('2024-03-01','2024-03-01'),['2024-02-29','2024-02-29']);
  assert.equal(priorFinancePeriod('0001-01-01','0001-01-02'),null);
  assert.deepEqual(financeDates('six','2026-02-08'),['2025-09-01','2026-02-08']);
  assert.deepEqual(financeDates('fy','2026-02-08'),['2025-04-01','2026-02-08']);
  assert.deepEqual(financeDates('last','2024-03-01'),['2024-02-01','2024-02-29']);
  assert.deepEqual(financeDates('last','0001-02-05'),['0001-01-01','0001-01-31']);
});

test('exact signed paise formatting and safe-integer validation',()=>{
  assert.equal(financeMoney(-1),'−₹0.01');assert.equal(financeMoney(123456789),'₹12,34,567.89');
  assert.equal(financeMoney(Number.MAX_SAFE_INTEGER),'₹9,00,71,99,25,47,409.91');
  assert.throws(()=>cashflowSnapshot({invoices:[],receipts:[{date:'2026-01-01',paise:1.25}]},[],'2026-01-01','2026-01-31'),/invalid/);
  assert.throws(()=>cashflowSnapshot({invoices:[],receipts:[{date:'2026-01-01',paise:Number.MAX_SAFE_INTEGER},{date:'2026-01-02',paise:1}]},[],'2026-01-01','2026-01-31'),/invalid/);
  assert.throws(()=>cashflowSnapshot({invoices:[],receipts:[]},[],'2026-02-29','2026-03-01'),/valid/);
});

test('markup escapes categories and conveys actual figures and accounting caveats',()=>{
  const s=cashflowSnapshot({invoices:[],receipts:[]},[{day:'2026-12-01',paise:250,category:'<script>x</script>'}],'2026-12-01','2026-12-31');
  const html=financeResults(s,null,()=>'');
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.match(html,/Net cash flow/);assert.match(html,/−₹2.50/);assert.match(html,/Cash flow is not profit or bank balance/);
  assert.match(html,/Show exact trend figures/);assert.match(financeView(()=>'', '2026-12-05'),/value="2026-12-05"/);
  const empty=financeResults(cashflowSnapshot({invoices:[],receipts:[]},[],'2026-12-01','2026-12-31'),null,()=>'');
  assert.match(empty,/No cash receipts or paid expenses/);assert.match(empty,/No expenses paid/);
});
