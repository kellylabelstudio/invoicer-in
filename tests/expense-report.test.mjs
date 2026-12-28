import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {buildExpenseReport,expenseMoney,expensePdf} from '../web/expense-report.mjs';

const rows=[
  {day:'2026-04-01',payee:'Example garage',category:'Repairs',method:'Cash',paise:10000,reference:'BILL-A',notes:''},
  {day:'2026-03-31',payee:'Example fuel',category:'Fuel',method:'UPI',paise:10001,reference:'BILL-B',notes:'Trip 42'},
  {day:'2026-03-30',payee:'Example fuel',category:'Fuel',method:'Card',paise:515,reference:'',notes:'Trip 39'}
];

test('expense report filters inclusive dates and category with exact category and method totals',()=>{
  const result=buildExpenseReport(rows,{from:'2026-03-30',to:'2026-03-31',category:'Fuel',search:'Example'});
  assert.equal(result.count,2);assert.equal(result.total,10516n);
  assert.deepEqual(result.categories,[{name:'Fuel',count:2,paise:10516n}]);
  assert.deepEqual(result.methods,[{name:'UPI',count:1,paise:10001n},{name:'Card',count:1,paise:515n}]);
  assert.equal(result.search,'Example');
  assert.equal(buildExpenseReport(rows,{from:'2026-04-01'}).total,10000n);
  assert.equal(buildExpenseReport(rows,{to:'2026-03-31'}).total,10516n);
  assert.throws(()=>buildExpenseReport(rows,{from:'2026-04-01',to:'2026-03-31'}));
  assert.throws(()=>buildExpenseReport(rows,{from:'2026-02-31'}));
  assert.throws(()=>buildExpenseReport([{...rows[0],paise:1.1}]));
  assert.equal(buildExpenseReport([]).total,0n);
});

test('INR grouping and aggregation remain exact even above safe JS integers',()=>{
  const amounts=Array(100).fill({...rows[0],paise:100_000_000_000_000});
  amounts.push({...rows[1],paise:1});
  const r=buildExpenseReport(amounts);
  assert.equal(expenseMoney(r.total),'₹10,00,00,00,00,00,000.01');
  assert.equal(expenseMoney(1n),'₹0.01');
  assert.equal(expenseMoney(12345678n),'₹1,23,456.78');
  assert.equal(expenseMoney(0n),'₹0.00');
});

test('PDF works offline, includes exact totals and paginates expense details without dropping notes',async()=>{
  const require=createRequire(import.meta.url),pdfLib=require('pdf-lib');
  const fontkit=require('@pdf-lib/fontkit');
  const fontBytes=await readFile(new URL('../web/assets/DejaVuSans.ttf',import.meta.url));
  const generated='2026-04-01',options={generated,fontBytes,pdfLib,fontkit};
  const empty=await pdfLib.PDFDocument.load(await expensePdf({...options,report:buildExpenseReport([])}));
  assert.equal(empty.getPageCount(),1);
  const sample=Array.from({length:36},(_,i)=>({...rows[i%3],reference:'Reference-'+i+'X'.repeat(110),notes:'Trip-note '.repeat(49)+'END-'+i}));
  const report=buildExpenseReport(sample);
  const labels=[];
  const recordingLib={...pdfLib,PDFDocument:{async create(){
    const pdf=await pdfLib.PDFDocument.create();
    const add=pdf.addPage.bind(pdf);
    pdf.addPage=size=>{
      const page=add(size),draw=page.drawText.bind(page);
      page.drawText=(str,opts)=>{labels.push(str);draw(str,opts);};
      return page;
    };
    return pdf;
  }}};
  const bytes=await expensePdf({...options,report,pdfLib:recordingLib,seller:{name:'Example Business'}});
  const document=await pdfLib.PDFDocument.load(bytes);
  assert.ok(document.getPageCount()>=4);
  assert.match(document.getTitle(),/Expense report \| Example Business/);
  assert.ok(labels.includes(expenseMoney(report.total)));
  assert.ok(labels.some(s=>s.includes('END-35')));
  assert.ok(labels.some(s=>s.includes('continued')));
  await assert.rejects(expensePdf({...options,report:buildExpenseReport([]),seller:{logo:'bad'}}),/logo/);
});
