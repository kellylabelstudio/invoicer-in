// Both rates and amounts have two decimal places. Round once to the nearest paise.
export function ratePoints(input) {
  const text=String(input??'').trim();
  if(!text)return null;
  if(!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)||Number(text)>100)
    throw Error('Enter a TDS rate from 0 to 100 with up to two decimal places.');
  return Math.round(Number(text)*100);
}

export function withholding(amount,rate) {
  const points=ratePoints(rate);
  if(points===null)return '';
  const text=String(amount??'').trim();
  if(!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)||Number(text)<=0||Number(text)>1e12)
    throw Error('Enter a valid amount received.');
  const [whole,fraction='']=text.split('.');
  const paise=BigInt(whole+fraction.padEnd(2,'0'));
  const tds=(paise*BigInt(points)+5000n)/10000n;
  return String(tds/100n)+'.'+String(tds%100n).padStart(2,'0');
}

export function defaultRate(invoice,customers){
  const buyer=invoice.buyer??{};
  const norm=v=>String(v??'').trim().toLowerCase().replace(/\s+/g,' ');
  const gst=norm(buyer.gstin);
  const matches=customers.filter(c=>{
    const billing=c.billing??{};
    if(gst)return gst===norm(billing.gstin);
    return !billing.gstin&&!!norm(buyer.name)&&norm(buyer.name)===norm(billing.name||c.name)&&
      (invoice.customerId?invoice.customerId===c.id:
        !!norm(buyer.address)&&norm(buyer.address)===norm(billing.address)&&norm(buyer.address2)===norm(billing.address2));
  });
  const customer=matches.find(c=>c.id===invoice.customerId)??(matches.length===1?matches[0]:null);
  return String(customer?.tdsRate??'');
}

export function paymentPayload(form){
  const {mode,tdsRate,tds,...payment}=form;
  if(mode==='percent'&&ratePoints(tdsRate)!==null)
    return {...payment,tdsRate:tdsRate.trim(),tds:withholding(payment.amount,tdsRate)};
  return {...payment,tds:mode==='amount'?tds:''};
}

// Reopen a saved receipt using its actual paise, never the invoice balance.
export function editReceiptTds(receipt) {
  const decimal=paise=>String(Math.floor(paise/100))+'.'+String(paise%100).padStart(2,'0');
  const tdsRate=String(receipt.tdsRate??'');
  return {id:receipt.id,amount:decimal(receipt.paise),tdsRate,mode:tdsRate?'percent':'amount',
    tds:receipt.tdsPaise==null?'':decimal(receipt.tdsPaise)};
}

export function tdsPatch(form) {
  const {tdsRate,tds}=paymentPayload(form);
  return tdsRate?{tdsRate}:{tds};
}
