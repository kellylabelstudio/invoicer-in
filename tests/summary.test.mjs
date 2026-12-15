import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {checkPeriod,presetDates,rupees,summarize} from '../web/summary.mjs';
import {summaryPdf} from '../web/summary-pdf.mjs';

const from='2026-03-31',to='2026-04-01';
function bill(date,regime='split') {
  const amounts={taxable:10001,cgst:900,sgst:900,igst:0,cess:100,total:11901};
  if(regime==='igst')Object.assign(amounts,{cgst:0,sgst:0,igst:1800});
  return {number:'INV-0001',date,paid:2000,total:amounts.total,quote:{lines:[amounts],totals:amounts},
    data:{regime,dueDate:date,items:[{description:'Freight',hsn:'996511',gstRate:'18',cessRate:'1',unitPrice:'100.01'}],
      buyer:{name:'Example customer',gstin:'Test'}}};
}
const receipts=[
  {date:from,invoiceDate:'2025-12-23',paise:5000,method:'UPI'},
  {date:to,invoiceDate:from,paise:2000,method:'Bank transfer'},
  {date:'2026-04-02',invoiceDate:to,paise:6600,method:'Cash'}
];

test('calendar dates are inclusive and presets handle leap days, year and FY boundaries',()=>{
  assert.deepEqual(presetDates('last','2024-03-01'),['2024-02-01','2024-02-29']);
  assert.deepEqual(presetDates('last','2026-01-01'),['2025-12-01','2025-12-31']);
  assert.deepEqual(presetDates('fy',from),['2025-04-01',from]);
  assert.deepEqual(presetDates('fy',to),[to,to]);
  assert.deepEqual(presetDates('week',to),['2026-03-26',to]);
  assert.deepEqual(presetDates('2025-11',to),['2025-11-01','2025-11-30']);
  for(const bad of ['','2025-02-29','2026-04-31','2026-1-02','0000-02-01'])assert.throws(()=>checkPeriod(bad,to));
  assert.throws(()=>checkPeriod(to,from));
  const r=summarize({invoices:[bill(from),bill(to)],receipts},to,to);
  assert.equal(r.bills.length,1);assert.equal(r.late,0);assert.equal(r.other,2000);
});
test('tax components, receipts and customer balances stay separate across the financial year',()=>{
  const invoices=[bill('2026-03-30'),bill(from),bill(to,'utgst'),bill(to,'igst'),bill('2026-04-02')];
  const r=summarize({invoices,receipts},from,to);
  assert.deepEqual(r.sums,{taxable:30003,cgst:1800,sgst:900,utgst:900,igst:1800,cess:300,tax:5700,total:35703,paid:6000,balance:29703});
  assert.equal(r.codes.length,3);
  assert.equal(r.customers.length,1);
  assert.deepEqual(r.customers[0].sums,r.sums);
  assert.equal(r.overdue,9901);assert.equal(r.late,1);
  assert.equal(r.received,7000);assert.equal(r.other,5000);
  assert.equal(rupees(10000001),'1,00,000.01');
  assert.equal(rupees(5),'0.05');
});
test('empty and receipts-only reports work, invalid and unsafe totals fail closed',()=>{
  const r=summarize({invoices:[],receipts},from,to);
  assert.equal(r.sums.total,0);assert.equal(r.received,7000);
  assert.equal(summarize({invoices:[],receipts:[]},from,to).payments.length,0);
  const b=bill(from);
  for(const patch of [{paid:11902},{total:1},{paid:1.5},{paid:NaN}])
    assert.throws(()=>summarize({invoices:[{...b,...patch}],receipts},from,to));
  assert.throws(()=>summarize({invoices:[],receipts:[...receipts,{date:to,paise:Number.MAX_SAFE_INTEGER}]},from,to));
});
test('offline one-page PDF and detailed multipage PDF handle long references and a missing logo',async()=>{
  const require=createRequire(import.meta.url);
  const pdfLib=require('pdf-lib'),fontkit=require('@pdf-lib/fontkit');
  const fontBytes=await readFile(new URL('../web/assets/DejaVuSans.ttf',import.meta.url));
  const b=bill(from);
  b.data.items[0].description='Freight '.repeat(250);
  b.data.notes='reference'.repeat(400);
  const report=summarize({invoices:[b],receipts},from,to);
  const options={report,generated:to,fontBytes,pdfLib,fontkit};
  const one=await pdfLib.PDFDocument.load(await summaryPdf({...options,detailed:false}));
  assert.equal(one.getPageCount(),1);
  const full=await pdfLib.PDFDocument.load(await summaryPdf(options));
  assert.ok(full.getPageCount()>=3);
  assert.match(full.getTitle(),/Invoice summary/);
  await assert.rejects(summaryPdf({...options,seller:{logo:'bad'}}),/logo/);
});
test('long invoice numbers stay together across tables and do not repeat in overview totals',async()=>{
  const require=createRequire(import.meta.url),pdfLib=require('pdf-lib');
  const fontBytes=await readFile(new URL('../web/assets/DejaVuSans.ttf',import.meta.url));
  const b=bill(from);
  b.number='SSKT-TEST/000011';
  b.data.journey='J-01';
  const report=summarize({invoices:[b],receipts:[{...receipts[1],number:b.number}]},from,to);
  const labels=[];
  const recordingLib={...pdfLib,PDFDocument:{async create(){
    const pdf=await pdfLib.PDFDocument.create();
    const add=pdf.addPage.bind(pdf);
    pdf.addPage=size=>{
      const page=add(size),draw=page.drawText.bind(page);
      page.drawText=(str,options)=>{labels.push(str);draw(str,options);};
      return page;
    };
    return pdf;
  }}};
  await summaryPdf({report,generated:to,fontBytes,pdfLib:recordingLib,fontkit:require('@pdf-lib/fontkit')});
  assert.equal(labels.filter(text=>text===b.number).length,5);
  assert.equal(report.sums.total,b.total);
});
