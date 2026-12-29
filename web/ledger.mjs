import {account} from './summary.mjs';

export function outstanding(invoices,today) {
  const customers=new Map(), ages=[0n,0n,0n,0n,0n];
  let total=0n,overdue=0n;
  for(const row of invoices){
    if(!(row.balance>0))continue;
    const party=account(row);
    const c=customers.get(party.key)??{...party,total:0n,late:0n,rows:[]};
    const value=BigInt(row.balance);
    const days=row.dueDate?(Date.parse(today)-Date.parse(row.dueDate))/86400000:0;
    total+=value;
    c.total+=value;
    c.rows.push(row);
    ages[days>90?4:days>60?3:days>30?2:days>0?1:0]+=value;
    if(days>0){overdue+=value;c.late+=value;}
    customers.set(party.key,c);
  }
  return {total,overdue,ages,customers:[...customers.values()].sort((a,b)=>a.total===b.total?
    a.name.localeCompare(b.name):a.total>b.total?-1:1)};
}

const normalize=s=>String(s??'').trim().toLowerCase().replace(/\s+/g,' ');
export function possibleDuplicate(rows,item) {
  return rows.find(r=>{
    if(item.id && r.id===item.id)return false;
    const sameParty=item.invoice?r.invoice===item.invoice:normalize(r.payee)===normalize(item.payee);
    const sameRef=item.reference?.trim()&&normalize(r.reference)===normalize(item.reference);
    return (sameRef&&(sameParty||item.invoice))||
      (sameParty&&(item.day||item.date)===(r.day||r.date)&&item.paise===r.paise);
  });
}

export function indexRecords(state,expenses,vendors,{receipts,lines}) {
  const entries=[];
  const byId=new Map(state.invoices.map(r=>[r.id,r]));
  const detail=new Map(lines.map(([id,...rest])=>[id,rest]));
  const push=(kind,label,go,id,row,day,paise,details=[])=>{
    const words=[kind,label,day,row.method,row.reference,row.notes,...details];
    if(paise!=null)words.push((paise/100).toFixed(2),(paise/100).toLocaleString('en-IN'));
    entries.push({kind,label,go,id,day,paise,match:normalize(words.join(' '))});
  };
  for(const r of state.invoices)push('Invoice',r.number+' · '+r.buyer,'edit-invoice',r.id,r,r.day,r.total,
    [r.gstin,r.address,r.address2,r.journey,r.container,r.origin,r.destination,r.order,r.dueDate,r.paymentStatus,
      r.balance/100,...(detail.get(r.id)||[])]);
  for(const r of receipts){
    const invoice=byId.get(r.invoice);
    if(invoice)push('Receipt',invoice.number+' · '+invoice.buyer,'payments',r.invoice,r,r.day,r.paise);
  }
  for(const r of expenses)push('Expense',r.payee+' · '+r.category,'expense',r.id,r,r.day,r.paise,
    (r.attachments??[]).map(f=>f.name));
  for(const r of state.customers)push('Customer',r.name,'edit-customer',r.id,r,null,null,
    [r.gstin,r.phone,r.email,...Object.values(r.billing||{}),...Object.values(r.shipping||{})]);
  for(const r of vendors)push('Vendor',r.name,'vendor',r.id,r,null,null,[r.contact,r.phone,r.email,r.address,r.gstin,r.category]);
  for(const r of state.services)push('Service',r.description,'edit-service',r.id,r,null,null,[r.code,r.hsn,r.unit]);
  return entries;
}
export function matches(entries,query) {
  const tokens=normalize(query).split(' ');
  return entries.filter(item=>tokens.every(t=>item.match.includes(t)));
}

export function calendarEvents(entries,invoices) {
  const events=new Map();
  function add(item){
    if(!item.day)return;
    if(!events.has(item.day))events.set(item.day,[]);
    events.get(item.day).push(item);
  }
  entries.forEach(add);
  for(const r of invoices)if(r.balance>0)add({kind:'Due',day:r.dueDate,label:r.number+' · '+r.buyer,
    paise:r.balance,go:'payments',id:r.id});
  return events;
}
