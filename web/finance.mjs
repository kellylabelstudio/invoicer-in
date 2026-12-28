import {escapeHtml as e} from './document.mjs';
import {checkPeriod} from './summary.mjs';

// All calculations are based on recorded integer paise. Cash receipts and
// expenses are dated independently of the invoice's issue date. TDS is
// informational, never cash, and outstanding invoices are not receipts.
const DAY=86400000;
const MIN_DAY='0001-01-01';
const dateISO=ms=>new Date(ms).toISOString().slice(0,10);
const monthIndex=day=>Number(day.slice(0,4))*12+Number(day.slice(5,7))-1;
const monthStart=index=>String(Math.floor(index/12)).padStart(4,'0')+'-'+String(index%12+1).padStart(2,'0')+'-01';
const monthLabel=index=>new Intl.DateTimeFormat('en-IN',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(monthStart(index)));
const dayLabel=day=>new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(day));

function paise(value) {
  if(!Number.isSafeInteger(value)||value<0)throw Error('An amount is invalid or too large. Review the recorded values.');
  return value;
}
const plus=(a,b)=>paise(paise(a)+paise(b));

export function financeMoney(value) {
  if(!Number.isSafeInteger(value))throw Error('An amount is invalid or too large.');
  const absolute=BigInt(value<0?-value:value);
  return (value<0?'−':'')+'₹'+(absolute/100n).toLocaleString('en-IN')+'.'+String(absolute%100n).padStart(2,'0');
}

export function financeDates(key, today) {
  checkPeriod(today,today);
  if(key==='six')return [monthStart(Math.max(12,monthIndex(today)-5)),today];
  if(key==='fy') {
    const fy=Number(today.slice(0,4))-(Number(today.slice(5,7))<4?1:0);
    return [fy>=1?String(fy).padStart(4,'0')+'-04-01':MIN_DAY,today];
  }
  if(key==='last') {
    const current=monthIndex(today);
    if(current===12)return [MIN_DAY,MIN_DAY];
    return [monthStart(current-1),dateISO(Date.parse(monthStart(current))-DAY)];
  }
  return [today.slice(0,7)+'-01',today];
}

export function priorFinancePeriod(from,to) {
  checkPeriod(from,to);
  const start=Date.parse(from),end=Date.parse(to);
  const previousEnd=start-DAY;
  const previousStart=previousEnd-(end-start);
  if(previousStart<Date.parse(MIN_DAY))return null;
  return [dateISO(previousStart),dateISO(previousEnd)];
}

function createBuckets(from,to) {
  const start=monthIndex(from),end=monthIndex(to);
  const step=Math.max(1,Math.ceil((end-start+1)/24));
  const buckets=[];
  for(let i=start;i<=end;i+=step) {
    const last=Math.min(i+step-1,end);
    buckets.push({label:i===last?monthLabel(i):monthLabel(i)+' – '+monthLabel(last),received:0,paidOut:0,net:0});
  }
  return {buckets,step,bucket:day=>buckets[Math.floor((monthIndex(day)-start)/step)]};
}

export function cashflowSnapshot(raw, expenses, from, to) {
  checkPeriod(from,to);
  if(!Array.isArray(raw?.invoices)||!Array.isArray(raw?.receipts)||!Array.isArray(expenses))
    throw Error('Financial records could not be loaded.');
  const inRange=day=>{checkPeriod(day,day);return day>=from&&day<=to};
  const {buckets,step,bucket}=createBuckets(from,to);
  const categories=new Map();
  let received=0,paidOut=0,billed=0,tds=0,receiptCount=0,expenseCount=0,invoiceCount=0;
  for(const item of raw.invoices) {
    if(!inRange(item.date))continue;
    billed=plus(billed,item.total);
    invoiceCount++;
  }
  for(const item of raw.receipts) {
    if(!inRange(item.date))continue;
    received=plus(received,item.paise);
    tds=plus(tds,item.tdsPaise??0);
    receiptCount++;
    const row=bucket(item.date);
    row.received=plus(row.received,item.paise);
  }
  for(const item of expenses) {
    if(!inRange(item.day))continue;
    paidOut=plus(paidOut,item.paise);
    expenseCount++;
    const row=bucket(item.day);
    row.paidOut=plus(row.paidOut,item.paise);
    const category=String(item.category??'').trim()||'Other';
    const old=categories.get(category)??{category,paidOut:0,count:0};
    categories.set(category,{category,paidOut:plus(old.paidOut,item.paise),count:old.count+1});
  }
  for(const row of buckets)row.net=row.received-row.paidOut;
  return {from,to,received,paidOut,net:received-paidOut,billed,tds,receiptCount,expenseCount,invoiceCount,
    buckets,step,categories:[...categories.values()].sort((a,b)=>b.paidOut-a.paidOut||a.category.localeCompare(b.category,'en-IN'))};
}

const presets=[['month','This month'],['last','Last month'],['six','Last 6 months'],['fy','FY to date']];
const count=(n,label)=>n+' '+label+(n===1?'':'s');
const rangeLabel=([from,to])=>dayLabel(from)+' – '+dayLabel(to);
const money=financeMoney;
const pct=(value,max)=>max?Math.max(0,Math.min(100,value/max*100)):0;
function comparison(current,previous) {
  if(previous===undefined)return 'No preceding period available';
  if(current===previous)return 'Unchanged from prior period';
  // Deltas themselves may exceed safe integer limits (e.g. negative net to
  // positive net). Avoid floating rounding in the visible money figure.
  const delta=BigInt(current)-BigInt(previous), absolute=delta<0n?-delta:delta;
  const formatted='₹'+(absolute/100n).toLocaleString('en-IN')+'.'+String(absolute%100n).padStart(2,'0');
  return (delta>0n?'↑ +':'↓ −')+formatted+' vs prior period';
}

export function financeView(icon,today) {
  const [from,to]=financeDates('month',today);
  return `<section id="finance-dashboard" aria-label="Financial dashboard">
    <header class="finance-intro"><div><span class="finance-eyebrow">Workspace · Financial overview</span><h1>Cash flow</h1>
      <p>See the money received, expenses actually paid and the difference. Billed sales and TDS stay separate.</p></div>
      <div class="finance-links"><button type="button" data-action="nav" data-id="invoices">${icon('invoice')} Invoices</button>
      <button type="button" data-action="nav" data-id="expenses">${icon('wallet')} Expenses</button></div>
    </header>
    <form class="card finance-filters" aria-label="Cash flow period">
      <div class="finance-presets" role="group" aria-label="Date shortcuts">${presets.map(([key,label])=>`<button type="button" class="subtle" data-finance-preset="${key}" aria-pressed="${key==='month'}">${label}</button>`).join('')}</div>
      <label class="field"><span>From</span><input type="date" name="from" required min="0001-01-01" max="9999-12-31" value="${from}"></label>
      <label class="field"><span>To</span><input type="date" name="to" required min="0001-01-01" max="9999-12-31" value="${to}"></label>
      <button class="primary" type="submit">Apply</button>
    </form>
    <p class="finance-message" role="status" aria-live="polite">Loading financial records…</p>
    <p class="finance-error" role="alert"></p>
    <div id="finance-results"></div>
  </section>`;
}

function stat(icon,{label,value,sub,compare,kind,glyph}) {
  return `<article class="card finance-stat ${kind}"><div class="finance-stat-label"><span>${e(label)}</span>${icon(glyph)}</div>
    <strong class="finance-stat-value">${money(value)}</strong><p>${e(sub)}</p><small>${e(compare)}</small></article>`;
}

function monthlyChart(report) {
  const max=Math.max(0,...report.buckets.flatMap(row=>[row.received,row.paidOut]));
  const label=report.step===1?'Monthly cash flow':`Cash flow · ${report.step}-month intervals`;
  return `<article class="card finance-chart">
    <header><div><h2>${label}</h2><p>Grouped by payment and expense dates, not invoice issue dates.</p></div><div class="finance-legend">
      <span><i class="finance-swatch in"></i>Received</span><span><i class="finance-swatch out"></i>Paid out</span>
    </div></header>
    ${max===0?'<p class="finance-empty">No cash receipts or paid expenses in this period.</p>':`<div class="finance-hist" aria-hidden="true">${report.buckets.map(row=>`<div class="finance-month" title="${e(row.label+': received '+money(row.received)+', paid '+money(row.paidOut))}">
      <div class="finance-barplot"><i class="finance-bar in" style="--bar-height:${pct(row.received,max)}%"></i><i class="finance-bar out" style="--bar-height:${pct(row.paidOut,max)}%"></i></div>
      <small>${e(row.label)}</small></div>`).join('')}</div>`}
    <details class="finance-table-details"><summary>Show exact trend figures</summary><div class="table-wrap"><table aria-label="Cash flow by period">
      <thead><tr><th>Period</th><th>Received</th><th>Paid out</th><th>Net cash flow</th></tr></thead>
      <tbody>${report.buckets.map(row=>`<tr><td>${e(row.label)}</td><td>${money(row.received)}</td><td>${money(row.paidOut)}</td><td>${money(row.net)}</td></tr>`).join('')}</tbody>
    </table></div></details>
  </article>`;
}

function expenseMix(report) {
  return `<article class="card finance-mix">
    <header><div><h2>Expense breakdown</h2><p>Paid expenditure by category</p></div><strong>${money(report.paidOut)}</strong></header>
    ${!report.paidOut?'<p class="finance-empty">No expenses paid in this period.</p>':`<ul>${report.categories.map(row=>`<li>
        <div><b>${e(row.category)}</b><span>${money(row.paidOut)}</span></div>
        <div class="finance-mix-bar" aria-hidden="true"><i style="width:${pct(row.paidOut,report.paidOut)}%"></i></div>
        <small>${count(row.count,'expense')} · ${pct(row.paidOut,report.paidOut).toFixed(1)}%</small></li>`).join('')}</ul>`}
  </article>`;
}

export function financeResults(report,previous,icon) {
  const stats=[
    {label:'Cash received',value:report.received,sub:count(report.receiptCount,'receipt')+' recorded',kind:'cash-in',glyph:'paid',compare:comparison(report.received,previous?.received)},
    {label:'Cash paid out',value:report.paidOut,sub:count(report.expenseCount,'expense')+' recorded',kind:'cash-out',glyph:'wallet',compare:comparison(report.paidOut,previous?.paidOut)},
    {label:'Net cash flow',value:report.net,sub:'Received less paid expenses',kind:'cash-net '+(report.net<0?'negative':''),glyph:'coins',compare:comparison(report.net,previous?.net)},
    {label:'Billed sales',value:report.billed,sub:count(report.invoiceCount,'issued invoice')+' · incl. tax',kind:'cash-billed',glyph:'invoice',compare:comparison(report.billed,previous?.billed)}
  ];
  return `<p class="finance-period"><b>${e(rangeLabel([report.from,report.to]))}</b>
      ${previous?' · Comparison: '+e(rangeLabel([previous.from,previous.to]))+' (preceding equal-length period)':''}</p>
    <div class="finance-stats">${stats.map(s=>stat(icon,s)).join('')}</div>
    <div class="finance-grid">${monthlyChart(report)}${expenseMix(report)}</div>
    <aside class="card finance-note">${icon('info')}<div><b>Cash flow is not profit or bank balance.</b>
      <p>Only recorded customer receipts and payments of expenses are included. Billed sales are invoice totals including tax, not cash collected. TDS on this period’s receipts: <strong>${money(report.tds)}</strong> (reference only, not added to cash).</p></div></aside>`;
}

export function bindFinance(page,{invoke,today,icon = ()=>''}) {
  if(!page)return;
  const form=page.querySelector('form'), fields=form.elements;
  const result=page.querySelector('#finance-results');
  const message=page.querySelector('.finance-message'),error=page.querySelector('.finance-error');
  const buttons=[...page.querySelectorAll('[data-finance-preset]')];
  let version=0;
  function paintPresets(){
    for(const button of buttons) {
      const [a,b]=financeDates(button.dataset.financePreset,today());
      button.setAttribute('aria-pressed',String(fields.from.value===a&&fields.to.value===b));
    }
  }
  function pending(){
    version++;paintPresets();result.replaceChildren();error.textContent='';
    message.textContent='Date range changed. Apply to refresh.';
  }
  async function load(){
    const current=++version, from=fields.from.value,to=fields.to.value;
    paintPresets();result.replaceChildren();error.textContent='';
    message.textContent='Loading financial records…';
    try {
      checkPeriod(from,to);
      const prior=priorFinancePeriod(from,to);
      const raw=await invoke('finance_data',{from:prior?.[0]??from,to});
      const expenses=raw.expenses;
      if(current!==version||!page.isConnected)return;
      const snapshot=cashflowSnapshot(raw,expenses,from,to);
      const previous=prior?cashflowSnapshot(raw,expenses,...prior):null;
      result.innerHTML=financeResults(snapshot,previous,icon);
      message.textContent='';
    } catch(err) {
      if(current!==version||!page.isConnected)return;
      message.textContent='';
      error.textContent='Unable to load financial totals. '+(err.message??String(err));
    }
  }
  for(const button of buttons)button.onclick=()=>{
    [fields.from.value,fields.to.value]=financeDates(button.dataset.financePreset,today());
    load();
  };
  form.oninput=ev=>{if(ev.target.type==='date')pending()};
  form.onsubmit=ev=>{ev.preventDefault();load()};
  load();
}
