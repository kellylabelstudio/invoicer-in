import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {cashSummary, flowPeriod, expenseSummary, inr} from '../web/finance.mjs';
import {vendorTotals} from '../web/vendors.mjs';
import {validateFiles} from '../web/receipts.mjs';
import {summaryPdf} from '../web/summary-pdf.mjs';

const from='2025-03-01',to='2025-03-31';
const example={day:from,category:'Fuel',method:'Card',paise:10005,payee:'Example station',
  reference:'Test 01',notes:'Example trip',attachments:[{name:'secret.pdf'}],vendorId:'demo-id'};

test('monthly cash comparison covers matching days while the chart keeps complete months',()=>{
  const period=flowPeriod('2025-01','2025-01-09');
  assert.deepEqual(period,{start:'2024-08-01',month:'2025-01',from:'2025-01-01',to:'2025-01-09',
    partial:true,priorTo:'2024-12-09'});
  const report=cashSummary([
    {day:'2024-07-31',paise:33,incoming:true},
    {day:'2024-12-09',paise:301,incoming:true},
    {day:'2024-12-10',paise:500,incoming:true},
    {day:'2025-01-01',paise:10001,incoming:true,tdsPaise:1000},
    {day:'2025-01-09',paise:25005,incoming:false,category:'Fuel'},
    {day:'2025-01-10',paise:104,incoming:false,category:'Fuel'}
  ],period);
  assert.equal(report.prior.net,301n);
  assert.deepEqual(report.months.map(r=>r.net),[0n,0n,0n,0n,801n,-15004n]);
  assert.equal(inr(report.now.net),'−₹150.04');
  assert.deepEqual(report.categories,[{name:'Fuel',total:25005n,count:1}]);
  assert.equal(report.now.receipts,1);
  assert.equal(report.now.expenses,1);
});

test('February and previous full months use actual calendar limits',()=>{
  assert.equal(flowPeriod('2024-03','2024-03-30').priorTo,'2024-02-29');
  assert.equal(flowPeriod('2025-02','2025-02-28').priorTo,'2025-01-31');
  assert.equal(flowPeriod('2024-02',to).to,'2024-02-29');
  assert.throws(()=>flowPeriod('2025-04',to));
  assert.throws(()=>flowPeriod('2024-00',to));
  assert.throws(()=>cashSummary([{...example,incoming:true,paise:0}],flowPeriod('2025-03',to)));
});

test('expense PDF data is inclusive, ordered, grouped and excludes file and directory details',()=>{
  const rows=[{...example,day:to,method:'Cash'},example,{...example,day:'2025-02-28'},
    {...example,day:'2025-03-20',paise:99,category:'Toll'}, {...example,day:'2025-04-01'}];
  const r=expenseSummary(rows,from,to);
  assert.equal(r.total,20109n);
  assert.deepEqual(r.rows.map(v=>v.day),[from,'2025-03-20',to]);
  assert.deepEqual(r.categories,[{name:'Fuel',total:20010n,count:2},{name:'Toll',total:99n,count:1}]);
  assert.deepEqual(r.methods,[{name:'Card',total:10104n,count:2},{name:'Cash',total:10005n,count:1}]);
  assert.ok(!JSON.stringify(r.rows).includes('secret.pdf'));
  assert.ok(!JSON.stringify(r.rows).includes('demo-id'));
  assert.equal(expenseSummary(rows,from,to,'Fuel').total,20010n);
  assert.equal(expenseSummary(rows,from,to,'Unrecorded').total,0n);
  assert.throws(()=>expenseSummary(rows,to,from));
  assert.throws(()=>expenseSummary([{...example,paise:1.1}],from,to));
});

test('vendor history uses the saved link, including after a rename, and retains exact paise',()=>{
  const rows=Array(100).fill({...example,paise:100_000_000_000_000});
  rows.push({...example,payee:'New name'},{...example,vendorId:null},{...example,vendorId:'different'});
  const links=vendorTotals(rows);
  assert.equal(links.size,2);
  assert.equal(links.get('demo-id').rows.length,101);
  assert.equal(links.get('demo-id').total,10000000000010005n);
  assert.equal(links.get('different').total,10005n);
  assert.equal(expenseSummary(rows,from,to).total,10000000000030015n);
});

test('receipt limits cover retained and new files together',()=>{
  const a={name:'test.PDF',size:5*1024*1024};
  validateFiles([a,{...a,name:'test.JpEg'}]);
  const b={name:'test.png',size:1};
  for(const files of [[a,a,b],Array(6).fill(b),[{...b,name:'bill.pdf.exe'}],[{...b,size:0}],[{...a,size:a.size+1}]])
    assert.throws(()=>validateFiles(files));
});

test('expense PDF has summary-only and paginated detailed outputs with a supplier logo',async()=>{
  const require=createRequire(import.meta.url),pdfLib=require('pdf-lib');
  const fontBytes=await readFile(new URL('../web/assets/DejaVuSans.ttf',import.meta.url));
  const logo='data:image/png;base64,'+(await readFile(new URL('../src-tauri/icons/icon.png',import.meta.url))).toString('base64');
  const report=expenseSummary(Array.from({length:35},(_,i)=>({...example,reference:'A'.repeat(120),notes:'Trip '+i})),from,to);
  const opts={report,seller:{name:'Fictional carrier',logo},generated:to,fontBytes,pdfLib,fontkit:require('@pdf-lib/fontkit')};
  const brief=await pdfLib.PDFDocument.load(await summaryPdf({...opts,detailed:false}));
  const detailed=await pdfLib.PDFDocument.load(await summaryPdf(opts));
  assert.equal(brief.getPageCount(),1);
  assert.match(brief.getTitle(),/Expense report.*Fictional carrier/);
  assert.ok(detailed.getPageCount()>=3);
});
