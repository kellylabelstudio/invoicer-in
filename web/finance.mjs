import {checkPeriod} from './summary.mjs';
import {shortDay} from './register.mjs';
import {escapeHtml as e} from './document.mjs';
import {outstanding} from './ledger.mjs';
import {harbour} from './harbour.mjs';

export function inr(paise) {
  const n = BigInt(paise);
  const abs = n < 0n ? -n : n;
  return (n < 0n ? '−' : '') + '₹' + (abs / 100n).toLocaleString('en-IN') + '.' +
    String(abs % 100n).padStart(2,'0');
}

function validPaise(row) {
  if (!Number.isSafeInteger(row.paise) || row.paise <= 0)
    throw Error('Check the saved payment amount.');
  return BigInt(row.paise);
}

function grouped(rows, key) {
  const buckets = new Map();
  for (const row of rows) {
    const name = row[key] || 'Unspecified';
    const bucket = buckets.get(name) ?? {name, count:0, total:0n};
    bucket.total += validPaise(row);
    bucket.count++;
    buckets.set(name, bucket);
  }
  return [...buckets.values()].sort((a,b) => a.total === b.total
    ? a.name.localeCompare(b.name, 'en-IN') : a.total > b.total ? -1 : 1);
}

export function expenseSummary(records, from, to, category = '') {
  checkPeriod(from,to);
  const rows = records.filter(r => r.day >= from && r.day <= to && (!category || r.category === category))
    .map(({day,payee,category,method,paise,reference,notes}) => ({day,payee,category,method,paise,reference,notes}))
    .sort((a,b) => a.day.localeCompare(b.day));
  return {kind:'expenses', rows, from, to, category, categories:grouped(rows,'category'),
    methods:grouped(rows,'method'), total:rows.reduce((n,r) => n+validPaise(r),0n)};
}

export function shiftMonth(month, by) {
  const d = new Date(month+'-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth()+by);
  return d.toISOString().slice(0,7);
}

const monthLabel = (month, format = 'long') =>
  new Date(month+'-01T12:00:00Z').toLocaleDateString('en-IN',{month:format, year:'numeric',timeZone:'UTC'});
const endOf = month => new Date(Date.parse(shiftMonth(month,1)+'-01')-86400000).toISOString().slice(0,10);

export function flowPeriod(month, today,span=6) {
  if(![1,3,6,12].includes(span))throw Error('Choose a supported range.');
  if (!/^\d{4}-(0[1-9]|1[012])$/.test(month) || month < '0002-01' || month > today.slice(0,7))
    throw Error('Choose the current month or an earlier month.');
  const last = endOf(month);
  const partial = today < last;
  const prior = shiftMonth(month,-1);
  const priorLast = endOf(prior);
  return {month, start:shiftMonth(month,1-Math.max(2,span))+'-01', from:month+'-01', to:partial?today:last, partial,
    priorTo:partial && today.slice(-2)<priorLast.slice(-2) ? prior+today.slice(-3) : priorLast};
}

export function cashSummary(rows, period,span=6) {
  const {month,start,from,to,priorTo} = period;
  const months = Array.from({length:Math.max(2,span)},(_,i)=>({
    month:shiftMonth(month,i+1-Math.max(2,span)), received:0n, spent:0n, net:0n, receipts:0, expenses:0
  }));
  const byMonth = new Map(months.map(m=>[m.month,m]));
  const prior = {...months.at(-2)};
  const spending = [];
  function count(bucket, row) {
    const value = validPaise(row);
    if (row.incoming) { bucket.received+=value; bucket.receipts++; }
    else { bucket.spent+=value; bucket.expenses++; }
    bucket.net = bucket.received-bucket.spent;
  }
  for (const row of rows) {
    if (row.day<start || row.day>to) continue;
    const bucket = byMonth.get(row.day.slice(0,7));
    if (!bucket || typeof row.incoming!=='boolean') throw Error('Check the saved payment details.');
    count(bucket,row);
    if (bucket.month===prior.month && row.day<=priorTo) count(prior,row);
    if (!row.incoming && row.day>=from) spending.push(row);
  }
  return {months:months.slice(-span), now:months.at(-1), prior, categories:grouped(spending,'category')};
}

const fraction = (n,d) => d > 0n ? Number(n*10000n/d)/100 : 0;
const plural = (n, noun) => n+' '+noun+(n===1?'':'s');

export function dashboardView(icon,today) {
  const month=today.slice(0,7);
  return `<section id="dashboard">
    <header class="book-heading">
      <div><h1>Cash flow</h1><p>Recorded receipts and expenses by payment date</p></div>
      <div class="month-choice">
        <button type="button" data-shift="-1" aria-label="Previous month">${icon('chevron')}</button>
        <input type="month" aria-label="Cash flow month" value="${month}" min="0002-01" max="${month}">
        <button type="button" data-shift="1" aria-label="Next month">${icon('chevron')}</button>
        <button type="button" data-shift="0">This month</button>
      </div>
    </header>
    <div id="cash-content" aria-live="polite">Loading cash flow…</div>
  </section>`;
}

const cards={flow:'Money in and out',spend:'Spending categories',trend:'Net cash trend',age:'Open invoices',customers:'Top balances'};
const hidden=key=>localStorage.getItem('dashboard-hide-'+key)==='yes';
const visibility=key=>hidden(key)?'hidden':'';
function insights(months,open,today){
  const max=months.reduce((a,m)=>m.net>a?m.net:a,0n);
  const min=months.reduce((a,m)=>m.net<a?m.net:a,0n);
  const y=value=>max===min?66:12+fraction(max-value,max-min);
  const points=months.map((m,i)=>({...m,x:months.length>1?16+i*468/(months.length-1):250,y:y(m.net)}));
  const path=points.map(p=>[p.x,p.y].join(',')).join(' ');
  const net=months.reduce((acc,m)=>acc+m.net,0n);
  const band=(v,total)=>`<div class="spend-track"><i style="width:${fraction(v,total)}%"></i></div>`;
  const ageColors=['var(--aero)','#9b95f5','#d69954','#d86d53','#c44568'];
  let offset=0n;
  const stops=open.ages.map((value,i)=>{
    const from=fraction(offset,open.total);
    offset+=value;
    return `${ageColors[i]} ${from}% ${fraction(offset,open.total)}%`;
  });
  const dates=monthLabel(months[0].month,'short')+(months.length>1?' – '+monthLabel(months.at(-1).month,'short'):'');
  return `<section class="card trend-panel" data-panel="trend" ${visibility('trend')}>
    <div class="flow-title"><h2>Net cash flow</h2><span>${dates}</span></div>
    <strong>${inr(net)}</strong>
    <svg viewBox="0 0 500 126" role="img" aria-label="Monthly net cash flow">
      <line x1="0" x2="500" y1="${y(0n)}" y2="${y(0n)}" stroke="currentColor" opacity=".34" stroke-dasharray="4,5"/>
      <polyline points="${path}" fill="none" stroke="var(--aero)" stroke-width="3" stroke-linejoin="round"/>
      ${points.map(p=>`<circle cx="${p.x}" cy="${p.y}" r="5" fill="var(--aero)" stroke="var(--surface)" stroke-width="2"><title>${monthLabel(p.month)} · ${inr(p.net)}</title></circle>`).join('')}
    </svg><div class="flow-title"><span>${monthLabel(months[0].month,'short')}</span><span>${months.length>1?monthLabel(months.at(-1).month,'short'):''}</span></div>
    <small>Recorded receipts less expenses across the selected range</small></section>
    <section class="card aging" data-panel="age" ${visibility('age')}>
    <div class="flow-title"><h2>Outstanding today</h2><span>${shortDay(today)}</span></div>
    <strong>${inr(open.total)}</strong>
    <div class="aging-content"><div class="ring" style="background:conic-gradient(${open.total?stops.join(','):'var(--border) 0 100%'})"><span>${fraction(open.overdue,open.total).toFixed(0)}%<small>overdue</small></span></div>
      <div>${['Current / undated','1–30 days','31–60 days','61–90 days','Over 90 days'].map((label,i)=>`<div><i style="background:${ageColors[i]}"></i>${label}<b>${inr(open.ages[i])}</b></div>`).join('')}</div>
    </div></section>
    <section class="card" data-panel="customers" ${visibility('customers')}>
    <div class="flow-title"><h2>Top balances today</h2><button data-tool="balances">View all →</button></div>
    <div class="spend-list">${open.customers.slice(0,5).map(c=>`<div class="spend-item"><div><span>${e(c.name)} · ${e(c.gstin||c.number)}</span><b>${inr(c.total)}</b></div>${band(c.total,open.total)}</div>`).join('')||'<p class="muted">No outstanding invoices.</p>'}</div></section>`;
}

function overview(result, period, icon,open,today) {
  const {now,prior,months,categories}=result;
  const peak=months.reduce((max,m)=>[m.received,m.spent,max].reduce((a,b)=>a>b?a:b),0n);
  const comparison=period.partial ? '1–'+Number(period.priorTo.slice(-2))+' '+monthLabel(prior.month,'short') :
    monthLabel(prior.month,'short');
  function figure(key,title,glyph,caption) {
    const change=now[key]-prior[key];
    const delta=change===0n?'No change':(change>0n?'+':'')+inr(change);
    return `<div class="cash-figure"><span>${icon(glyph)}${title}</span>
      <strong>${inr(now[key])}</strong><small>${caption}</small>
      <small title="Previous period · ${inr(prior[key])}">${delta} vs ${e(comparison)}</small></div>`;
  }
  const bar=(value,type)=>`<span class="${type}" style="height:${value?Math.max(1,fraction(value,peak)):0}%"></span>`;
  const chart=months.map(m=>{
    const full=monthLabel(m.month);
    const description=`${full} · In ${inr(m.received)} · Out ${inr(m.spent)} · Net ${inr(m.net)}`;
    return `<button type="button" data-month="${m.month}" title="${description}" aria-label="${description}" aria-pressed="${m===now}">
      <span class="bar-pair">${bar(m.received,'flow-in')}${bar(m.spent,'flow-out')}</span>
      <span>${monthLabel(m.month,'short').replace(/20(\d\d)$/,"’$1")}</span>
    </button>`;
  }).join('');
  return `<div class="numbers flow-banner">${harbour}
    ${figure('net','Net cash flow','activity','Received less paid out')}
    ${figure('received','Received','wallet',plural(now.receipts,'receipt'))}
    ${figure('spent','Paid out','expense',plural(now.expenses,'expense'))}
  </div>
  <div class="cash-period">
    <span>${icon('date')}${shortDay(period.from)} – ${shortDay(period.to)}${period.partial?' · Month to date':''}</span>
    <div class="actions">
      <button type="button" data-cash="report">${icon('report')}Expense report</button>
      <button type="button" data-cash="add" class="primary">${icon('plus')}Record expense</button>
    </div>
  </div>
  <div class="chart-tools">
      <span>Chart range</span>${[1,3,6,12].map(n=>`<button type="button" data-span="${n}" aria-label="${n} month${n>1?'s':''}" aria-pressed="${months.length===n}">${n}M</button>`).join('')}
      <button type="button" data-personalize aria-expanded="false">${icon('settings')}Customize</button>
  </div>
  <div class="card dash-options" hidden>${Object.entries(cards).map(([key,name])=>`<label class="check-label"><input type="checkbox" data-card="${key}" ${hidden(key)?'':'checked'}>${name}</label>`).join('')}</div>
  <div class="cash-panels">
    <section class="card flow-chart" data-panel="flow" ${visibility("flow")}>
      <div class="flow-title"><h2>Monthly overview</h2><div class="chart-key">
        <span><i class="flow-in"></i>Received</span><span><i class="flow-out"></i>Paid out</span></div></div>
      <div class="bar-chart" style="grid-template-columns:repeat(${months.length},minmax(0,1fr))" data-length="${months.length}">${chart}</div>
      <div class="chart-readout"></div>
      <small>${peak?'Choose a month to see its figures.':'No payments or expenses recorded in this range.'}
      ${period.partial?'The last month is in progress.':''}</small>
    </section>
    <section class="card spend-panel" data-panel="spend" ${visibility("spend")}>
      <div class="flow-title"><h2>Spending by category</h2><span>${monthLabel(now.month,'short')}</span></div>
      <div class="spend-list">${categories.map(c=>`<div class="spend-item">
        <div><span>${e(c.name)}</span><b>${inr(c.total)}</b></div>
        <div class="spend-track" title="${fraction(c.total,now.spent)}% of spending"><i style="width:${fraction(c.total,now.spent)}%"></i></div>
      </div>`).join('')||`<div class="flow-empty">${icon('wallet')}<strong>No expenses this month</strong>
        <span>Recorded payments to vendors and other payees appear here.</span></div>`}</div>
    </section>
    ${insights(months,open,today)}
  </div>
  <p class="cash-foot">Cash flow uses recorded payment dates and excludes reference TDS. Open balances show unpaid amounts as of today, across all months.</p>`;
}

export function bindDashboard(page,{today,invoke,icon,openExpense,openReport,invoices=[]}) {
  const picker=page.querySelector('input');
  const output=page.querySelector('#cash-content');
  let version=0,span=Number(localStorage.getItem('dashboard-span'));
  if(![1,3,6,12].includes(span))span=6;
  async function show(month) {
    const n=++version;
    output.textContent='Loading cash flow…';
    try {
      const period=flowPeriod(month,today(),span);
      picker.value=month;
      page.querySelector('[data-shift="1"]').disabled=month===picker.max;
      page.querySelector('[data-shift="-1"]').disabled=month===picker.min;
      const data=await invoke('cash_flow',{from:period.start,to:period.to});
      if (n!==version || !page.isConnected) return;
      const result=cashSummary(data,period,span);
      output.innerHTML=overview(result,period,icon,outstanding(invoices,today()),today());
      for(const b of output.querySelectorAll('[data-span]'))b.onclick=()=>{
        span=Number(b.dataset.span);localStorage.setItem('dashboard-span',String(span));show(month);
      };
      const options=output.querySelector('.dash-options'),personal=output.querySelector('[data-personalize]');
      personal.onclick=()=>{options.hidden=!options.hidden;personal.setAttribute('aria-expanded',String(!options.hidden));};
      for(const checkbox of options.querySelectorAll('[data-card]'))checkbox.onchange=()=>{
        const key=checkbox.dataset.card;
        localStorage.setItem('dashboard-hide-'+key,checkbox.checked?'no':'yes');
        output.querySelector('[data-panel='+key+']').hidden=!checkbox.checked;
      };
      const describe=m=>{
        output.querySelector('.chart-readout').textContent =
          monthLabel(m.month,'short')+' · In '+inr(m.received)+' · Out '+inr(m.spent)+' · Net '+inr(m.net);
      };
      describe(result.now);
      for(const button of output.querySelectorAll('[data-month]')) {
        const m=result.months.find(item=>item.month===button.dataset.month);
        button.onmouseenter=button.onfocus=()=>describe(m);
        button.onmouseleave=button.onblur=()=>describe(result.now);
        button.onclick=()=>show(m.month);
      }
      output.querySelector('[data-cash=report]').onclick=()=>openReport(period.from,period.to);
      output.querySelector('[data-cash=add]').onclick=()=>openExpense();
    } catch(err) { if(n===version) output.textContent=err.message??String(err); }
  }
  picker.onchange=()=>show(picker.value);
  for (const button of page.querySelectorAll('[data-shift]')) {
    const shift=Number(button.dataset.shift);
    button.onclick=()=>show(shift && picker.value ? shiftMonth(picker.value,shift):picker.max);
  }
  show(picker.value);
}
