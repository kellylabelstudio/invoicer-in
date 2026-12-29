// All money in this module is integer paise. The desktop invoice engine owns
// GST rounding and returns its exact per-line results from the saved snapshot.
export function checkPeriod(from,to) {
  for(const date of [from,to]) {
    if(!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) || date.startsWith('0000') ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date)
      throw Error('Choose a valid start and end date.');
  }
  if(from>to)throw Error('The end date must be on or after the start date.');
}

export function presetDates(period,today) {
  const year=Number(today.slice(0,4)), month=Number(today.slice(5,7));
  const day=d=>d.toISOString().slice(0,10);
  if(period==='fy')return [String(year-(month<4?1:0))+'-04-01',today];
  if(period==='week')return [day(new Date(Date.parse(today)-6*86400000)),today];
  if(period==='last')return [day(new Date(Date.UTC(year,month-2,1))),day(new Date(Date.UTC(year,month-1,0)))];
  if(/^\d{4}-\d{2}$/.test(period))
    return [period+'-01',day(new Date(Date.UTC(+period.slice(0,4),+period.slice(5),0)))];
  return [today.slice(0,7)+'-01',today];
}

export function rupees(paise) {
  const cash=String(paise).padStart(3,'0');
  return Number(cash.slice(0,-2)).toLocaleString('en-IN')+'.'+cash.slice(-2);
}

function money(value) {
  if(!Number.isSafeInteger(value)||value<0)throw Error('Check the recorded amounts or choose a shorter period.');
  return value;
}

const totals=()=>({taxable:0,cgst:0,sgst:0,utgst:0,igst:0,cess:0,gst:0,total:0,paid:0,tds:0,balance:0});
const add=(sum,line)=>{
  for(const key in sum)sum[key]=money(sum[key]+money(line[key]??0));
};
function split(line,regime) {
  const {taxable,cgst,sgst,igst,cess,total}=line;
  const gst=money(money(cgst)+money(sgst)+money(igst));
  if(money(taxable)+gst+money(cess)!==money(total))throw Error('The tax breakdown does not match the saved amount.');
  return {taxable,cgst,sgst:regime==='utgst'?0:sgst,utgst:regime==='utgst'?sgst:0,igst,cess,gst,total};
}
function group(rows,key,info,amounts) {
  if(!rows.has(key))rows.set(key,{...info,count:0,sums:totals()});
  const row=rows.get(key);
  row.count++;
  add(row.sums,amounts);
}

export function summarize({invoices,receipts},from,to) {
  checkPeriod(from,to);
  const customers=new Map(), codes=new Map(), sums=totals(), methods=new Map();
  const bills=[], payments=[];
  let received=0,tds=0,other=0,overdue=0,open=0,late=0,reverse=0,lines=0;
  for(const row of invoices) {
    if(row.date<from||row.date>to)continue;
    const {data:d,quote,number,date,paid,total}=row;
    const amounts=split(quote.totals,d.regime);
    const balance=money(total-money(paid));
    const pastDue=!!(balance&&d.dueDate&&d.dueDate<to);
    if(balance)open++;
    if(pastDue){overdue+=balance;late++;}
    if(d.reverseCharge)reverse++;
    const buyer=d.buyer?.name||'Unnamed customer',gstin=d.buyer?.gstin||'';
    const check=totals();
    if(!d.items?.length||d.items.length!==quote.lines.length)throw Error('Review line items for '+number+'.');
    const items=d.items.map((item,index)=>{
      const line=split(quote.lines[index],d.regime);
      const code=item.hsn||'—', gst=Number(item.gstRate||0), cess=Number(item.cessRate||0);
      const key=JSON.stringify([code,gst,cess,d.regime,!!d.reverseCharge]);
      group(codes,key,{code,gst,cess,regime:d.regime,reverse:!!d.reverseCharge},line);
      add(check,line);lines++;
      return {item,line};
    });
    if(total!==amounts.total||Object.keys(amounts).some(k=>amounts[k]!==check[k]))
      throw Error('Review the saved totals for '+number+'.');
    amounts.paid=paid;amounts.balance=balance;
    // This is the invoice-date view through the end date. Receipt totals below
    // use payment dates and can include TDS relating to earlier invoices.
    amounts.tds=money(row.tdsPaise??0);
    add(sums,amounts);
    group(customers,account(row).key,{buyer,gstin},amounts);
    bills.push({...row,buyer,gstin,items,sums:amounts,
      status:!balance?'Paid':pastDue?'Overdue':paid?'Partial':'Unpaid'});
  }
  for(const p of receipts) {
    if(p.date<from||p.date>to)continue;
    const value=money(p.paise),method=p.method||'Other';
    received=money(received+value);
    tds=money(tds+money(p.tdsPaise??0));
    if(p.invoiceDate<from||p.invoiceDate>to)other+=value;
    methods.set(method,(methods.get(method)||0)+value);
    payments.push(p);
  }
  return {from,to,sums,bills,payments,methods:[...methods],received,tds,other,open,overdue,late,reverse,lines,
    customers:[...customers.values()].sort((a,b)=>b.sums.total-a.sums.total),codes:[...codes.values()]};
}

// Work from the saved billing snapshot, including on receipts for older invoices.
// Avoid a name-only join when unrelated companies have the same display name.
export function account(row) {
  const party=row.data?.buyer??{...row,name:row.buyer};
  const clean=value=>String(value??'').trim().replace(/\s+/g,' ');
  const name=clean(party.name),gstin=clean(party.gstin).toUpperCase();
  const address=[party.address,party.address2].map(clean).filter(Boolean).join(', ');
  const id=row.data?.customerId||row.customerId;
  const key=JSON.stringify(gstin?['gst',gstin]:
    id?['saved',id,name.toLowerCase()]:
    name&&address?['billing',name.toLowerCase(),address.toLowerCase()]:
    ['invoice',row.invoiceId||row.id||row.number]);
  return {key,name:name||'Unnamed customer',gstin,address,number:row.number};
}

export function statementCustomers(raw,from,to){
  checkPeriod(from,to);
  const accounts=new Map();
  for(const row of [...raw.invoices,...raw.receipts]){
    if(row.date<from||row.date>to)continue;
    const customer=account(row);
    if(!accounts.has(customer.key))accounts.set(customer.key,customer);
  }
  return [...accounts.values()].sort((a,b)=>a.name.localeCompare(b.name));
}

export function customerStatement(raw,from,to,key){
  const customer=statementCustomers(raw,from,to).find(c=>c.key===key);
  if(!customer)throw Error('Choose a customer with activity in this period.');
  const matches=row=>row.date>=from&&row.date<=to&&account(row).key===key;
  const report=summarize({
    invoices:raw.invoices.filter(matches),receipts:raw.receipts.filter(matches)
  },from,to);
  const activity=[
    ...report.bills.map(bill=>({date:bill.date,bill})),
    ...report.payments.map(payment=>({date:payment.date,payment}))
  ].sort((a,b)=>a.date.localeCompare(b.date));
  return {...report,customer,activity};
}
