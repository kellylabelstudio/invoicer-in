import test from 'node:test';
import assert from 'node:assert/strict';
import {salesPeriod,filterReceipts,salesReceiptCsv,salesView} from '../web/sales.mjs';

const snapshot = {
  invoices:[
    {date:'2026-11-29',total:100000},
    {date:'2026-12-05',total:200001},
    {date:'2026-12-31',total:100001},
    {date:'2027-01-01',total:400000}
  ],
  receipts:[
    {date:'2026-11-29',invoiceDate:'2026-11-29',paise:50000,tdsPaise:200},
    {date:'2026-12-01',invoiceDate:'2026-11-29',paise:30001,tdsPaise:300,number:'NOV-01',buyer:'Atlas',method:'UPI',reference:'UTR-123',gstin:'27AAAA'},
    {date:'2026-12-31',invoiceDate:'2026-12-05',paise:50002,tdsPaise:null,number:'DEC-01',buyer:'Harbour Freight',method:'Bank transfer',reference:'NEFT-333'},
    {date:'2027-01-01',invoiceDate:'2026-12-31',paise:40001,tdsPaise:400}
  ]
};

test('date ranges split cash receipts from invoiced sales and include late payments for earlier invoices without counting TDS as cash',()=>{
  const r=salesPeriod(snapshot,'2026-12-01','2026-12-31');
  assert.equal(r.received,80003);
  assert.equal(r.billed,300002);
  assert.equal(r.priorReceipts,30001);
  assert.equal(r.tds,300);
  assert.equal(r.receipts[0].number,'DEC-01');
  assert.equal(snapshot.receipts[0].date,'2026-11-29');
});

test('filters are case insensitive and combine customer GSTIN, method, reference or invoice number; exact totals follow filtered rows',()=>{
  const {receipts}=salesPeriod(snapshot,'2026-12-01','2026-12-31');
  assert.deepEqual(filterReceipts(receipts,{customer:'  27aaaa ',method:'UPI',reference:'nov-01'}),{rows:[receipts[1]],received:30001,tds:300});
  assert.equal(filterReceipts(receipts,{reference:'neft-333'}).received,50002);
  assert.equal(filterReceipts(receipts,{customer:'atlas',method:'Bank transfer'}).received,0);
  assert.equal(filterReceipts(receipts,{}).received,80003);
});

test('invalid dates, unsafe money and missing data are rejected rather than showing a misleading zero or imprecise sum',()=>{
  assert.throws(()=>salesPeriod(snapshot,'2026-02-30','2026-03-01'),/valid/);
  assert.throws(()=>salesPeriod(snapshot,'2026-12-31','2026-12-01'),/end date/);
  assert.throws(()=>salesPeriod(null,'2026-12-01','2026-12-31'),/could not be read/);
  assert.throws(()=>filterReceipts([{paise:1.2}],{}),/recorded amounts/);
  assert.throws(()=>filterReceipts([{paise:Number.MAX_SAFE_INTEGER},{paise:1}],{}),/recorded amounts/);
});

test('CSV protects spreadsheet formulas, quotes multiline and comma-containing values, and expresses money with exact decimals',()=>{
  const csv=salesReceiptCsv([{date:'2026-12-01',invoiceDate:'2026-11-29',paise:30001,tdsPaise:0,number:'=HYPERLINK("x")',buyer:'  +SUM(2,3)',method:'UPI',reference:'\t@SUM(1)',gstin:'text,"quote"\nline'}]);
  assert.ok(csv.startsWith('\uFEFF"Receipt date"'));
  assert.ok(csv.includes('"\'=HYPERLINK(""x"")"'));
  assert.ok(csv.includes('"\'  +SUM(2,3)"'));
  assert.ok(csv.includes('"\'\t@SUM(1)"'));
  assert.ok(csv.includes('"text,""quote""\nline"'));
  assert.ok(csv.endsWith(',300.01,0.00\r\n'));
});

test('sales view labels period and cash/TDS meaning and renders accessible date controls',()=>{
  const html=salesView(n=>'<i>'+n+'</i>','2026-12-27');
  assert.match(html,/value="2026-12-01"/);
  assert.match(html,/value="2026-12-27"/);
  assert.match(html,/TDS recorded/);
  assert.match(html,/Informational · not cash/);
  assert.match(html,/Gross invoiced/);
  assert.match(html,/id="sales-export" disabled/);
});
