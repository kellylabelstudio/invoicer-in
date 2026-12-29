import {displayDate} from './document.mjs';

const mediumDate = new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric'});
export function shortDay(day) {
  const date = new Date(day+'T00:00:00');
  return Number.isNaN(date.getTime()) ? day : mediumDate.format(date);
}

export function invoicePeriods(invoices) {
  const months=[...new Set(invoices.map(row=>row.day.slice(0,7)).filter(m=>/^\d{4}-(0[1-9]|1[012])$/.test(m)))].sort().reverse();
  return new Map([['all','All dates'],['week','Last 7 days'],...months.map(m=>[
    m,new Date(m+'-01T12:00:00').toLocaleDateString('en-IN',{month:'long',year:'numeric'})
  ])]);
}

export function inPeriod(rows,period,today) {
  if(period==='all')return rows;
  if(period==='week'){
    const from=new Date(today+'T00:00:00Z');
    from.setUTCDate(from.getUTCDate()-6);
    const start=from.toISOString().slice(0,10);
    return rows.filter(r=>r.day>=start && r.day<=today);
  }
  return rows.filter(row=>row.day.slice(0,7)===period);
}

export const statusLabel=row=>row.paymentStatus==='Partially paid'?'Partial':row.paymentStatus||'Issued';

export function registerRows(rows,filterBy,query,sortKey,direction) {
  const needle=query.trim().toLowerCase();
  return rows.filter(row=>
    (filterBy==='All'||(filterBy==='Outstanding' && row.balance>0)||statusLabel(row)===filterBy) &&
    (!needle||[row.number,row.buyer,row.day,shortDay(row.day),displayDate(row.day),row.driveStatus,row.paymentStatus]
      .some(value=>value?.toLowerCase().includes(needle)))
  ).sort((a,b)=>direction*(sortKey==='total'?a.total-b.total:
    String(a[sortKey]??'').localeCompare(String(b[sortKey]??''),'en',{numeric:true})));
}

const fy=day=>Number(day.slice(0,4))-(day.slice(5,7)<'04'?1:0);
export function numberProblem(d,rows) {
  if(!/^[a-z0-9/-]{1,16}$/i.test(d.number??''))return 'Use 1–16 letters, numbers, hyphens or slashes.';
  if(d.date&&rows.some(r=>r.id!==d.editRecord?.id && r.number.toLowerCase()===d.number.toLowerCase() && fy(r.day)===fy(d.date)))
    return 'Already used in this financial year. Choose another number.';
  return '';
}
