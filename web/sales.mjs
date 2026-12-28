import {escapeHtml as e} from './document.mjs';
import {shortDay} from './register.mjs';
import {checkPeriod, presetDates, rupees} from './summary.mjs';

const value = input => String(input ?? '');
const folded = input => value(input).trim().toLocaleLowerCase('en-IN');
const methodOf = row => value(row.method).trim() || 'Other';
const customerOf = row => value(row.buyer).trim() || 'Unnamed customer';

function safeAmount(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw Error('Check the recorded amounts or choose a shorter period.');
  return n;
}
function sum(rows, get) {
  return rows.reduce((total, row) => safeAmount(total + safeAmount(get(row))), 0);
}

// Receipt dates, not invoice dates, determine cash received. Issued invoice
// totals are a separate (invoice-date) view and never counted in cash twice.
export function salesPeriod(snapshot, from, to) {
  checkPeriod(from, to);
  if (!Array.isArray(snapshot?.invoices) || !Array.isArray(snapshot?.receipts))
    throw Error('The sales records could not be read.');
  const invoices = snapshot.invoices.filter(r => r.date >= from && r.date <= to);
  const receipts = snapshot.receipts.filter(r => r.date >= from && r.date <= to)
    .slice().sort((a,b) => b.date.localeCompare(a.date));
  const received = sum(receipts, row => row.paise);
  return {
    invoices, receipts, received,
    billed: sum(invoices, row => row.total),
    tds: sum(receipts, row => row.tdsPaise ?? 0),
    priorReceipts: sum(receipts.filter(r => r.invoiceDate < from), row => row.paise)
  };
}

export function filterReceipts(receipts, {customer='', method='', reference=''}={}) {
  customer=folded(customer);
  reference=folded(reference);
  method=value(method);
  const rows=receipts.filter(r =>
    (!customer || [r.buyer,r.gstin,r.address,r.address2].some(v => folded(v).includes(customer))) &&
    (!method || methodOf(r) === method) &&
    (!reference || [r.reference,r.number].some(v => folded(v).includes(reference))));
  return {rows, received:sum(rows,r=>r.paise), tds:sum(rows,r=>r.tdsPaise??0)};
}

const inr = paise => '₹' + rupees(safeAmount(paise));
function decimal(paise) {
  const raw = String(safeAmount(paise)).padStart(3, '0');
  return raw.slice(0,-2) + '.' + raw.slice(-2);
}
// Spreadsheet imports may execute cells starting with common formula
// operators (even after whitespace). Quote all text and neutralize them.
function csvText(input) {
  let s = value(input);
  if (/^[\t\r\n]|^\s*[=+@\-＝＋＠－]/u.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"','""') + '"';
}
export function salesReceiptCsv(rows) {
  const header = ['Receipt date','Invoice number','Invoice date','Customer','GSTIN','Method','Reference','Amount received (INR)','TDS (INR, informational)'];
  const body = rows.map(row => [
    row.date,row.number,row.invoiceDate,value(row.buyer).trim()?row.buyer:customerOf(row),row.gstin,methodOf(row),row.reference
  ].map(csvText).concat(decimal(row.paise),decimal(row.tdsPaise??0)).join(','));
  return '\uFEFF'+[header.map(csvText).join(','),...body].join('\r\n')+'\r\n';
}

function metric(id, label, caption, sym, icon, classes='') {
  return `<article class="card sales-metric ${classes}"><span class="sales-metric-label">${icon(sym)}${label}</span>
    <strong id="sales-${id}">—</strong><small id="sales-${id}-note">${caption}</small></article>`;
}

export function salesView(icon, now) {
  const [from,to] = presetDates('month',now);
  return `<section id="sales" aria-label="Sales and receipts">
    <header class="sales-heading">
      <div><span class="eyebrow">Cash received</span><h1>Sales &amp; receipts</h1>
      <p>Track money actually received against issued sales invoices, including payments for earlier invoices.</p></div>
      <div class="actions"><button type="button" data-action="nav" data-id="invoices">${icon('invoice')} Invoice register</button>
      <button type="button" data-action="new" class="primary">${icon('plus')}Create invoice</button></div>
    </header>
    <section class="card sales-period card-pad" aria-label="Sales reporting period">
      <div class="sales-presets" role="group" aria-label="Date presets">
        <button type="button" data-sales-period="month" aria-pressed="true">This month</button>
        <button type="button" data-sales-period="last" aria-pressed="false">Last month</button>
        <button type="button" data-sales-period="fy" aria-pressed="false">Financial year</button>
      </div>
      <div class="sales-dates"><label class="field"><span>From</span><input id="sales-from" type="date" min="0001-01-01" max="9999-12-31" value="${e(from)}"></label>
        <label class="field"><span>To</span><input id="sales-to" type="date" min="0001-01-01" max="9999-12-31" value="${e(to)}"></label>
        <button type="button" id="sales-refresh" title="Reload sales records" aria-label="Refresh sales records">${icon('date')} Refresh</button></div>
    </section>
    <div class="sales-metrics" aria-label="Period totals" aria-live="polite">
      ${metric('received','Cash received','Recorded receipts · payment date','wallet',icon,'sales-highlight')}
      ${metric('billed','Gross invoiced','Issued invoices · invoice date','invoice',icon)}
      ${metric('tds','TDS recorded','Informational · not cash','coins',icon)}
      ${metric('prior','From earlier invoices','Included in cash received','time',icon)}
    </div>
    <section class="card register-card sales-register">
      <div class="regtop"><div class="regname"><h2>Payment receipts</h2><span id="sales-count" class="numcount" aria-live="polite">—</span></div>
        <button type="button" id="sales-export" disabled>${icon('load')}Export CSV</button></div>
      <p class="sales-help">Use the date of payment, not the invoice issue date. To record or correct an individual receipt, open its invoice’s Payments &amp; TDS.</p>
      <div class="sales-filters" aria-label="Filter receipts">
        <label class="field"><span>Customer</span><input id="sales-customer" type="search" placeholder="Name, GSTIN or address" autocomplete="off"></label>
        <label class="field"><span>Payment method</span><select id="sales-method"><option value="">All methods</option></select></label>
        <label class="field"><span>Reference or invoice</span><input id="sales-reference" type="search" placeholder="UTR, cheque or invoice no." autocomplete="off"></label>
        <button type="button" id="sales-clear" class="subtle">Clear filters</button>
      </div>
      <p id="sales-status" class="sales-status" role="status">Loading saved receipts…</p>
      <div id="sales-rows" aria-label="Receipts list"></div>
      <div id="sales-filter-total" class="sales-filter-total" aria-live="polite" hidden></div>
    </section>
  </section>`;
}
function receiptRows(rows, icon) {
  return `<div class="table-wrap sales-table"><table aria-label="Actual customer payment receipts">
    <thead><tr><th scope="col">Received on</th><th scope="col">Invoice</th><th scope="col">Customer</th>
    <th scope="col">Method &amp; reference</th><th scope="col" class="sales-money">Cash received</th>
    <th scope="col" class="sales-money">TDS (info)</th><th scope="col">Actions</th></tr></thead>
    <tbody>${rows.map(row => `<tr>
      <td><strong>${e(shortDay(row.date))}</strong></td>
      <td><button type="button" class="sales-invoice-link" data-action="edit-invoice" data-id="${e(row.invoiceId)}" aria-label="Open invoice ${e(row.number)}" ${row.invoiceId?'':'disabled'}>${icon('invoice')}${e(row.number)}</button><small>Issued ${e(shortDay(row.invoiceDate))}</small></td>
      <td><strong>${e(customerOf(row))}</strong>${row.gstin?`<small>${e(row.gstin)}</small>`:''}</td>
      <td>${e(methodOf(row))}${row.reference?`<small>${e(row.reference)}</small>`:''}</td>
      <td class="sales-money"><strong>${inr(row.paise)}</strong></td>
      <td class="sales-money">${inr(row.tdsPaise??0)}</td>
      <td><button type="button" data-action="payments" data-id="${e(row.invoiceId)}" aria-label="Payments and TDS for invoice ${e(row.number)}" ${row.invoiceId?'':'disabled'}>${icon('coins')}Payments</button></td>
    </tr>`).join('')}</tbody></table></div>`;
}

export function bindSales(page,{invoke,today,notify,state,icon}) {
  const find = s => page.querySelector(s);
  // Renderer can pass the existing SVG helper. Fallback is a local symbol use
  // so this module remains standalone when mounted directly for tests.
  icon = icon || (name=>`<svg class="ico" aria-hidden="true"><use href="#i-${name}"></use></svg>`);
  const from = find('#sales-from'), to = find('#sales-to');
  const customer = find('#sales-customer'), method = find('#sales-method'), reference = find('#sales-reference');
  const status=find('#sales-status'), table=find('#sales-rows'), count=find('#sales-count');
  const exportButton=find('#sales-export'), total=find('#sales-filter-total'), clear=find('#sales-clear');
  const notes = {
    received:'Recorded receipts · payment date', billed:'Issued invoices · invoice date',
    tds:'Informational · not cash', prior:'Included in cash received'
  };
  let snapshot=null, filtered=null, generation=0, timer;
  function invalidate(message='Loading saved receipts…') {
    snapshot=null; filtered=null;
    exportButton.disabled=true; table.replaceChildren();
    count.textContent='—'; total.hidden=true; status.textContent=message;
    status.classList.remove('sales-error');
    for(const [id,label] of Object.entries(notes)){
      find('#sales-'+id).textContent='—';
      find('#sales-'+id+'-note').textContent=label;
    }
  }
  function paint(){
    if (!snapshot || !page.isConnected) return;
    const result=filterReceipts(snapshot.receipts,{customer:customer.value,method:method.value,reference:reference.value});
    filtered=result.rows;
    const n=filtered.length;
    const filteredActive=Boolean(customer.value.trim()||method.value||reference.value.trim());
    clear.disabled=!filteredActive;
    count.textContent=new Intl.NumberFormat('en-IN').format(n);
    total.hidden=false;
    total.textContent=`Matching receipts: ${n} of ${snapshot.receipts.length} · Cash received ${inr(result.received)} · TDS (info) ${inr(result.tds)}`;
    exportButton.disabled=!n;
    status.textContent= n ? '' : (snapshot.receipts.length ? 'No receipts match these filters.' : 'No customer payments were recorded in this period.');
    table.innerHTML=n?receiptRows(filtered,icon):'';
  }
  async function load(current){
    if(!page.isConnected||current!==generation)return;
    const start=from.value,end=to.value;
    try{
      if(!from.validity.valid || !to.validity.valid)throw Error('Choose valid start and end dates.');
      checkPeriod(start,end);
      const raw=await invoke('finance_data',{from:start,to:end});
      if(!page.isConnected||current!==generation)return;
      snapshot=salesPeriod(raw,start,end);
      const chosen=method.value;
      const methods=[...new Set(snapshot.receipts.map(methodOf))].sort((a,b)=>a.localeCompare(b));
      method.replaceChildren(new Option('All methods',''));
      for(const name of methods)method.add(new Option(name,name));
      if(methods.includes(chosen))method.value=chosen;
      find('#sales-received').textContent=inr(snapshot.received);
      find('#sales-received-note').textContent=`${snapshot.receipts.length} receipt${snapshot.receipts.length===1?'':'s'} · payment date`;
      find('#sales-billed').textContent=inr(snapshot.billed);
      find('#sales-billed-note').textContent=`${snapshot.invoices.length} issued invoice${snapshot.invoices.length===1?'':'s'} · invoice date`;
      find('#sales-tds').textContent=inr(snapshot.tds);
      find('#sales-prior').textContent=inr(snapshot.priorReceipts);
      paint();
    }catch(err){
      if(!page.isConnected||current!==generation)return;
      invalidate(value(err?.message||err));
      status.classList.add('sales-error');
    }
  }
  function refresh(delay=0){
    clearTimeout(timer);
    invalidate();
    const current=++generation;
    for(const b of page.querySelectorAll('[data-sales-period]')){
      const [a,z]=presetDates(b.dataset.salesPeriod,today());
      b.setAttribute('aria-pressed',String(from.value===a&&to.value===z));
    }
    timer=setTimeout(()=>load(current),delay);
  }
  for(const b of page.querySelectorAll('[data-sales-period]'))b.onclick=()=>{
    [from.value,to.value]=presetDates(b.dataset.salesPeriod,today());
    refresh();
  };
  from.oninput=to.oninput=()=>refresh(250);
  find('#sales-refresh').onclick=()=>refresh();
  customer.oninput=reference.oninput=method.onchange=paint;
  clear.onclick=()=>{customer.value=reference.value=method.value='';paint();customer.focus();};
  exportButton.onclick=async()=>{
    if(state.locked||!filtered?.length)return;
    state.locked=true;
    exportButton.disabled=true;
    try{
      if(await invoke('export_sales_register',{csv:salesReceiptCsv(filtered)}))notify('Sales receipts saved.');
    }catch(err){notify(value(err?.message||err),true);}
    finally{state.locked=false;if(page.isConnected)exportButton.disabled=!filtered?.length;}
  };
  refresh();
}
