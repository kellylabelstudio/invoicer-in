import test from 'node:test';
import assert from 'node:assert/strict';
import {flowPeriod,cashSummary} from '../web/finance.mjs';
import {indexRecords,matches,outstanding,calendarEvents,possibleDuplicate} from '../web/ledger.mjs';
import {suggestFields} from '../web/importer.mjs';
import {harbourTokens,contrastRatio} from '../web/colors.mjs';
import {harbour} from '../web/harbour.mjs';

const invoice={id:'a',number:'A-1',buyer:'Fictional Transport',gstin:'27ABCDE1234F1Z5',day:'2025-11-02',
  dueDate:'2026-02-26',total:22000,balance:12000,container:'XZ-88',paymentStatus:'Partial'};
const receipt={id:'p',invoice:'a',day:'2026-03-04',reference:'UTR-001',paise:10000};

test('outstanding uses exact paise, separate billing identities, open amounts and overdue days',()=>{
  const balances=outstanding([invoice,{...invoice,id:'b',balance:50,dueDate:''},
    {...invoice,id:'c',balance:42,gstin:'another',dueDate:'2026-03-04'},{...invoice,balance:0}],
    '2026-03-04');
  assert.equal(balances.total,12092n);
  assert.equal(balances.overdue,12000n);
  assert.deepEqual(balances.ages,[92n,12000n,0n,0n,0n]);
  assert.deepEqual(balances.customers.map(c=>c.total),[12050n,42n]);
});
test('search covers line details, receipt references, vendors and files without pulling file bytes',()=>{
  const entries=indexRecords({invoices:[invoice],customers:[{name:'Ada',billing:{phone:'100099'}}],services:[{description:'Loading',hsn:'9965'}]},
    [{payee:'Port',attachments:[{name:'waybill.pdf',data:'not-indexed'}]}],[{name:'Rail',contact:'Person'}],
    {receipts:[receipt],lines:[['a','Ocean freight','note']]});
  for(const [query,kind] of [['freight XZ-88','Invoice'],['utr-001','Receipt'],['100099','Customer'],
    ['9965','Service'],['waybill','Expense'],['Person','Vendor']])assert.equal(matches(entries,query)[0].kind,kind);
  assert.equal(matches(entries,'not-indexed').length,0);
  const events=calendarEvents(entries,[invoice,{...invoice,balance:0}]);
  assert.deepEqual(events.get(invoice.dueDate).map(r=>r.kind),['Due']);
  assert.equal(events.get(receipt.day)[0].go,'payments');
});
test('duplicates warn on reference reuse and same-payee same-day amounts, excluding edits',()=>{
  assert(!possibleDuplicate([receipt],receipt));
  assert(possibleDuplicate([receipt],{...receipt,id:'x',invoice:'b',reference:' utr-001 '}));
  assert(!possibleDuplicate([receipt],{...receipt,id:'x',invoice:'b',reference:''}));
  const exp={id:'2',payee:'Port',paise:25,day:'2025-11-11'};
  assert(possibleDuplicate([exp],{...exp,id:'3',payee:'Port '}));
  assert(!possibleDuplicate([exp],{...exp,id:'4',payee:'Other'}));
});
test('all dashboard spans retain the immediately preceding comparable period',()=>{
  for(const span of [1,3,6,12]){
    const period=flowPeriod('2026-01','2026-01-12',span);
    const result=cashSummary([{day:'2025-12-05',incoming:true,paise:50},{day:'2026-01-12',incoming:false,paise:65}],period,span);
    assert.equal(result.months.length,span);
    assert.equal(result.now.net,-65n);
    assert.equal(result.prior.net,50n);
    assert.equal(result.months.at(-1).month,'2026-01');
  }
});
test('Harbour crops proportionally and custom bright and dark hues retain white text contrast',()=>{
  assert.match(harbour,/preserveAspectRatio="xMidYMid slice"/);
  assert.deepEqual(harbourTokens('#086e66','light'),{});
  for(const c of ['#ffffff','#ffcc00','#ff33cc','#010102']){
    const palette=harbourTokens(c,'light');
    assert.ok(contrastRatio(palette['--back-mid'],'#ffffff')>=4.5);
    assert.notEqual(palette['--sea'],palette['--water']);
  }
});
test('PDF review respects labeled parties and rejects AI inventions and invalid dates',()=>{
  const source='Supplier: River Freight\nBill to: Fictional Transport\nInvoice No: ABC-55\nInvoice Date: 28/10/2026\nTaxable value: 1,23,000.00\nGrand Total: INR 145140.00';
  assert.deepEqual(suggestFields(source,{customer:'River Freight',description:'Invented airline'}),
    {supplier:'River Freight',customer:'Fictional Transport',reference:'ABC-55',day:'2026-10-28',
      total:'145140.00',taxable:'123000.00',description:''});
  assert.equal(suggestFields('Invoice Date: 31/02/2027').day,'');
  assert.equal(suggestFields('River Freight',{supplier:'River Freight'}).supplier,'River Freight');
});

test('both built-in layouts read back parties, reference, date and totals even with split headers',()=>{
  const freight='Fictional Freight\nORIGINAL FOR RECIPIENT TAX INVOICE Sender Details:\nInvoice No: INV-0042 Invoice Date: 04/11/2026 Order No: PO-102\nName Of Buyer: Harbour Demo Works\nTaxable Value\n(Rs.)\nTotal Taxable Value: 1,500.00\nTotal Invoice Value: 1,770.00';
  const standard='Fictional Freight\nInvoice details\nInvoice INV-0042 | 04/11/2026 | Place of supply: Maharashtra (27)\nBill to\nHarbour Demo Works\nTaxable value: ₹1,500.00\nInvoice total: ₹1,770.00';
  for(const text of [freight,standard])assert.deepEqual(suggestFields(text),{
    supplier:'Fictional Freight',customer:'Harbour Demo Works',reference:'INV-0042',day:'2026-11-04',
    total:'1770.00',taxable:'1500.00',description:''});
  assert.equal(suggestFields('Invoice total: 1,7,7').total,'');
  assert.equal(suggestFields('Supplier: Demo',{customer:'Demo'}).customer,'');
});
