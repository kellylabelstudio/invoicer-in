import {validLogo} from './document.mjs';
import {shortDay} from './register.mjs';
import {rupees} from './summary.mjs';

const W=595.28,H=841.89,L=32,R=W-L,A=R-L,limit=H-60;
const ink='#112C39',mid='#486371',teal='#006D67',navy='#103946',mint='#E3F4F0',
      pale='#F3F7F8',line='#D9E5E7',white='#FFFFFF';
const clean=v=>String(v??'').replace(/[\u0000-\u001f\s]+/g,' ').trim();
const join=parts=>parts.filter(Boolean).join('  ·  ');
const date=d=>d?shortDay(d):'—';
const money=n=>'₹'+rupees(n);
const price=value=>{
  const [units,part='']=String(value||0).split('.');
  return Number(units||0).toLocaleString('en-IN')+'.'+part.padEnd(2,'0');
};
const label=(n,name)=>n+' '+name+(n===1?'':'s');
const taxName={split:'CGST + SGST',utgst:'CGST + UTGST',igst:'IGST'};

export async function summaryPdf({report:r,seller={},detailed=true,generated,sample=false,
  pdfLib=globalThis.PDFLib,fontkit=globalThis.fontkit,fontBytes}) {
  const pdf=await pdfLib.PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const regular=await pdf.embedFont(fontBytes,{subset:true});
  const bold=await pdf.embedFont(pdfLib.StandardFonts.HelveticaBold);
  const logo=seller.logo;
  let image;
  if(logo){
    try{
      if(!validLogo(logo))throw Error();
      image=await (logo.startsWith('data:image/png;')?pdf.embedPng(logo):pdf.embedJpg(logo));
    }catch{throw Error('Replace the unreadable logo in Settings → Supplier profile before exporting.');}
  }
  const company=clean(seller.name)||'Business profile';
  const range=date(r.from)+' – '+date(r.to);
  const s=r.sums;
  const title=r.customer?'Customer statement':'Invoice summary';
  pdf.setTitle((sample?'Sample • ':'')+[title,r.customer?.name,company,range].filter(Boolean).join(' | '));
  pdf.setProducer('Invoicer In');
  pdf.setAuthor(company);
  let page,y;
  const palette=new Map();
  function color(c) {
    if(!palette.has(c))palette.set(c,pdfLib.rgb(...c.slice(1).match(/../g).map(x=>parseInt(x,16)/255)));
    return palette.get(c);
  }
  const rect=(x,t,w,h,c)=>{if(w>0)page.drawRectangle({x,y:H-t-h,width:w,height:h,color:color(c)});};
  const face=(v,b)=>b&&/^[\x20-\x7e]+$/.test(v)?bold:regular;
  function put(v,x,top,size=9,c=ink,b=false,align='left',max=A) {
    v=clean(v);if(!v)return;
    const f=face(v,b);
    const width=f.widthOfTextAtSize(v,size);
    if(width>max)size*=max/width;
    const w=Math.min(max,width);
    page.drawText(v,{x:x-(align==='right'?w:0),y:H-top-size,font:f,size,color:color(c)});
  }
  // Split long references too. Never truncate a line item or silently omit values.
  function wrap(value,max,size) {
    const parts=[];
    let current='';
    const fits=t=>t.length<300 && regular.widthOfTextAtSize(t,size)<=max;
    for(const word of clean(value).split(' ')){
      const next=current?current+' '+word:word;
      if(fits(next)){current=next;continue;}
      if(current)parts.push(current);
      current='';
      let used=0;
      for(const ch of word){
        const width=regular.widthOfTextAtSize(ch,size);
        if(current&&used+width>max){parts.push(current);current='';used=0;}
        current+=ch;used+=width;
      }
    }
    if(current)parts.push(current);
    return parts;
  }
  function begin(first=false) {
    page=pdf.addPage([W,H]);rect(0,0,W,4,teal);
    const h=first?60:35,w=first?80:50;
    const x=image?L+w+10:L;
    if(image){
      const box=image.scaleToFit(w,h);
      page.drawImage(image,{x:L+(w-box.width)/2,y:H-23-(h+box.height)/2,...box});
    }
    put(company,x,first?25:23,first?16:12,ink,true,'left',R-x-190);
    put(seller.gstin?'GSTIN  '+seller.gstin:'Invoice register',x,first?48:41,8.4,mid,false,'left',R-x-190);
    put(sample?'SAMPLE   /   ILLUSTRATIVE DATA':'INVOICER IN   /   REPORTS',R,first?28:23,8.8,teal,true,'right');
    put(range,R,first?46:40,10,ink,false,'right');
    y=68;
    if(first){
      for(const part of wrap(join([seller.address,seller.address2,seller.state]),R-x,8).slice(0,2)){
        put(part,x,y,8,mid);y+=10;
      }
      y=Math.max(y+10,95);
    }
    rect(L,y,A,.8,line);y+=14;
    if(!first&&r.customer){
      put(join([title,r.customer.name,r.customer.gstin]),L,y,10,teal,true);y+=22;
    }
  }
  function section(title,subtitle) {
    put(title,L,y,15,ink,true,'left',A*.54);
    if(subtitle)put(subtitle,R,y+5,8.3,mid,false,'right',A*.44);
    y+=26;
  }
  function metric(title,value,x,w) {
    put(title,x,y+14,9,'#ACDDD6',true);
    put(money(value),x,y+32,16,white,false,'left',w-14);
  }
  function ledger(x,top,width,title,rows) {
    put(title,x,top,13,ink,true);
    let at=top+26;
    for(const [key,val,highlight] of rows){
      if(highlight)rect(x,at,width,29,mint);
      else rect(x,at+28,width,.5,line);
      put(key,x+7,at+8,9.1,highlight?teal:mid,!!highlight,'left',width*.5);
      put(val,x+width-7,at+8,9.4,highlight?teal:ink,false,'right',width*.46);
      at+=29;
    }
  }
  begin(true);
  if(r.customer){
    put(title,L,y,24,ink,true);
    put('All amounts in INR',R,y+11,9,mid,false,'right');y+=36;
    put(r.customer.name,L,y,15,teal,true);y+=22;
    const identity=join([r.customer.gstin&&'GSTIN  '+r.customer.gstin,r.customer.address]);
    if(identity){put(identity,L,y,9,mid);y+=18;}
    y+=6;
    rect(L,y,A,68,navy);
    metric('INVOICED',s.total,L+14,A/3);
    metric('INCLUDED TAX AND CESS',s.tax,L+14+A/3,A/3);
    metric('RECEIVED',r.received,L+14+2*A/3,A/3);
    y+=81;
    put('Invoices use the issue date. Receipts use the payment date and can include payments for earlier invoices.',L,y,9,mid);
    y+=30;
    const activity=r.activity.map(({date:day,bill:b,payment:p})=>b?
      {cells:[date(day),b.number,'Invoice',join([b.data.order,b.data.container])||'—',rupees(b.total),''],
       note:join([b.data.dueDate&&'Due '+date(b.data.dueDate),taxName[b.data.regime],b.data.reverseCharge&&'Reverse charge'])}:
      {cells:[date(day),p.number,'Payment',join([p.method,p.reference])||'—','',rupees(p.paise)]});
    table('Account activity',join([label(r.bills.length,'invoice'),label(r.payments.length,'payment')]),[
      ['Date',79],['Invoice',97],['Activity',60],['Order or reference',126],['Invoiced',84,true],['Received',84,true]
    ],[...activity,{total:true,cells:['Total','','','',rupees(s.total),rupees(r.received)]}]);
    if(detailed&&r.lines)drawItems(r,table);
  }else{
    put('Invoice summary',L,y,25,ink,true);
    put('All amounts in INR',R,y+11,9,mid,false,'right');
    y+=38;
    put(join([label(r.bills.length,'invoice'),label(r.customers.length,'customer'),
      label(r.lines,'line item'),label(r.open,'open invoice')]),L,y,10,mid);
    y+=28;
    rect(L,y,A,68,navy);
    metric('INVOICED',s.total,L+14,A/3);
    metric('PAID BY END DATE',s.paid,L+14+A/3,A/3);
    metric('BALANCE AT END DATE',s.balance,L+14+2*A/3,A/3);
    y+=68;
    const fraction=s.total?s.paid/s.total:0;
    rect(L,y,A,4,'#CFDEDE');rect(L,y,A*fraction,4,'#0AAB91');y+=15;
    put(s.total?(100*fraction).toFixed(1)+'% of this period’s invoices paid':'No billed amount in this period',L,y,9.2,teal);
    put(label(r.late,'overdue invoice')+'   /   '+money(r.overdue),R,y,9.2,mid,false,'right',A/2);
    y+=38;
    const half=(A-22)/2,methods=new Map(r.methods);
    ledger(L,y,half,'Tax breakdown',[
      ['Taxable value',rupees(s.taxable)],['CGST',rupees(s.cgst)],['SGST',rupees(s.sgst)],
      ['UTGST',rupees(s.utgst)],['IGST',rupees(s.igst)],['Cess',rupees(s.cess)],
      ['Total tax and cess',rupees(s.tax),true]
    ]);
    ledger(L+half+22,y,half,'Receipts by payment date',[
      ...['Bank transfer','UPI','Cash','Other'].map(k=>[k,rupees(methods.get(k)||0)]),
      ['Total received',rupees(r.received),true],['On period invoices',rupees(r.received-r.other)],
      ['On other invoices',rupees(r.other)]
    ]);
    y+=258;
    section('How to read the totals');
    const bullets=[
      'Sales include the latest saved version of every invoice dated within the range, including both dates. Drafts and earlier versions are excluded.',
      'Paid and balance refer only to those invoices, using payments recorded through '+date(r.to)+'. Overdue means a balance remained after its due date.',
      'Receipts include all payments dated in this period, even when the invoice was issued outside it. Do not add receipts to sales.',
      'Tax amounts follow the saved invoice lines. '+(r.reverse?'Invoices marked for reverse charge — '+r.reverse+'.':'No invoices are marked for reverse charge.')+' This report does not calculate tax payable.'
    ];
    for(const sentence of bullets){
      rect(L,y+4,3.5,3.5,teal);
      for(const part of wrap(sentence,A-15,9)){put(part,L+14,y,9,mid);y+=13;}
      y+=8;
    }
    if(sample)put('Illustrative figures for review only. No customer records are included.',L,y,9,teal);
    if(y>limit)throw Error('Summary layout exceeds the first page.');

  }

  // Table columns use relative widths. Numeric columns stay on one line.
  function table(title,subtitle,cols,rows,{newPage=false,context=false}={}) {
    if(!rows.length)return;
    const unit=A/cols.reduce((n,c)=>n+c[1],0);
    function head(continued=false){
      section(title+(continued?' (continued)':''),subtitle);
      rect(L,y,A,22,navy);
      let x=L;
      for(const [key,span,right] of cols){
        const w=span*unit;
        put(key,right?x+w-5:x+5,y+6,8,white,true,right?'right':'left',w-10);
        x+=w;
      }
      y+=22;
    }
    if(newPage||y+108>limit)begin();
    head();
    for(let index=0;index<rows.length;index++){
      const row=rows[index];
      const note=row.note?wrap(row.note,A-12,8.1):[];
      // Keep invoice IDs searchable as a single string in every table.
      const cells=cols.map(([key,span,right],i)=>
        right||key==='Invoice'?[row.cells[i]]:wrap(row.cells[i],span*unit-10,8.2));
      const count=Math.max(1,...cells.map(a=>a.length));
      const height=(note.length+count)*11+12;
      if(y+Math.min(height,limit-130)>limit){begin();head(true);}
      const fill=row.total?mint:index%2?pale:white;
      function space(n){
        if(y+n<=limit)return;
        begin();head(true);
        if(context&&row.cells[0]){put('Continued from '+row.cells[0],L+5,y+3,8,teal,false,'left',A-10);y+=18;}
      }
      space(23);rect(L,y,A,5,fill);y+=5;
      for(let n=0;n<count;n++){
        space(13);rect(L,y,A,11,fill);
        let x=L;
        cols.forEach(([,span,right],i)=>{
          const w=span*unit;
          put(cells[i][n],right?x+w-5:x+5,y,8.2,row.total||i===0?teal:ink,i===0&&!right,right?'right':'left',w-10);
          x+=w;
        });
        y+=11;
      }
      for(const part of note){
        space(13);rect(L,y,A,11,fill);put(part,L+5,y,8.1,mid);y+=11;
      }
      rect(L,y,A,6,fill);y+=6;rect(L,y,A,.5,line);y+=1;
    }
    y+=21;
  }
  if(detailed&&!r.customer)drawDetails(r,table);
  const pages=pdf.getPages();
  pages.forEach((p,i)=>{
    page=p;
    rect(L,H-43,A,.75,line);
    put((sample?'Sample report':'Invoicer In')+'   /   Generated '+date(generated),L,H-31,8,mid);
    put('INR     /     '+(i+1)+' of '+pages.length,R,H-31,8.4,teal,true,'right');
  });
  return pdf.save();
}

const cash=(totals,...keys)=>keys.map(k=>rupees(totals[k]));
function drawItems({bills,sums:s,customer},table) {
  const items=[];
  for(const b of bills)for(const {item:i,line:t} of b.items){
    const rates=join([i.gstRate?i.gstRate+'% GST':'0% GST',(i.cessRate||0)+'% cess']);
    items.push({cells:[b.number,i.description,i.hsn,join([i.quantity,i.unit]),price(i.unitPrice),price(i.discount),
      ...cash(t,'taxable','tax','total')],note:join([date(b.date),rates,taxName[b.data.regime],
      customer&&[b.data.origin,b.data.destination].filter(Boolean).join(' → '),customer&&b.data.container])});
  }
  table('Line items','Discounts are deducted before tax',[
    ['Invoice',103],['Description',112],['HSN / SAC',57],['Qty / unit',53],['Unit price',62,true],
    ['Discount',56,true],['Taxable',69,true],['Tax + cess',64,true],['Total',70,true]
  ],[...items,{total:true,cells:['Total','','','','','',...cash(s,'taxable','tax','total')]}],{context:true});
}

function drawDetails(r,table) {
  const {sums:s,bills,payments}=r;
  const sales=t=>cash(t,'taxable','tax','total','paid','balance');
  const taxes=t=>cash(t,'taxable','cgst','sgst','utgst','igst','cess');
  const taxColumns=[['Taxable',84,true],['CGST',58,true],['SGST',58,true],['UTGST',58,true],['IGST',58,true],['Cess',52,true]];
  if(bills.length) {
    table('Customer totals','By billing name and GSTIN',[
      ['Customer',149],['Bills',32,true],['Taxable',74,true],['Tax + cess',69,true],['Invoiced',74,true],['Paid',68,true],['Balance',74,true]
    ],[
      ...r.customers.map(c=>({cells:[join([c.buyer,c.gstin]),c.count,...sales(c.sums)]})),
      {total:true,cells:['Total',bills.length,...sales(s)]}
    ],{newPage:true});
    table('HSN / SAC and rates','Grouped by code, rate and tax treatment',[
      ['Code',64],['GST / Cess',100],...taxColumns
    ],[
      ...r.codes.map(c=>({cells:[c.code,c.gst+'% / '+c.cess+'%',...taxes(c.sums)],
        note:join([taxName[c.regime],label(c.count,'line'),c.reverse?'Reverse charge':''])})),
      {total:true,cells:['Total','',...taxes(s)]}
    ]);
    table('Invoice register','Balances at '+date(r.to),[
      ['Invoice',100],['Customer',104],['Status',53],['Taxable',74,true],['Tax + cess',69,true],
      ['Invoiced',74,true],['Paid',68,true],['Balance',74,true]
    ],[
      ...bills.map(b=>({cells:[b.number,b.buyer,b.status,...sales(b.sums)],note:join([
        date(b.date),b.data.dueDate?'Due '+date(b.data.dueDate):'',b.gstin,
        b.revision?'Version '+(b.revision+1):'',b.legacy?'Imported':'',b.data.reverseCharge?'Reverse charge':''
      ])})),{total:true,cells:['Total','','',...sales(s)]}
    ],{context:true});
    table('Tax by invoice','Place of supply and tax treatment',[
      ['Invoice',91],['Supply',85],...taxColumns
    ],[
      ...bills.map(b=>({cells:[b.number,join([b.data.placeOfSupplyCode,b.data.placeOfSupply]),...taxes(b.sums)],
        note:join([date(b.date),taxName[b.data.regime],b.supplierGstin?'Supplier '+b.supplierGstin:'',
          b.data.reverseCharge?'Reverse charge':'',b.data.irn?'IRN '+b.data.irn:''])})),
      {total:true,cells:['Total','',...taxes(s)]}
    ],{context:true});
    drawItems(r,table);
    const refs=bills.map(({data:d,number,date:day,buyer})=>{
      const note=join([d.order&&'Order '+d.order,d.orderDate&&date(d.orderDate),d.journey&&'Journey '+d.journey,
        d.insurance&&'Insurance '+d.insurance,d.transactionType,d.ship?.name&&'Ship to '+d.ship.name,
        d.ship?.address,d.ship?.address2,d.ship?.state,d.ship?.gstin,d.paymentTerms&&'Terms '+d.paymentTerms,
        d.notes&&'Notes '+d.notes]);
      const route=[d.origin,d.destination].filter(Boolean).join(' → ');
      const container=join([d.container,d.containerSize&&d.containerSize+' ft',d.containerType,d.containerStatus]);
      return note||route||container?{cells:[number,buyer,route||'—',container||'—'],note:join([date(day),note])}:null;
    }).filter(Boolean);
    table('Shipment details','Invoices with shipment details or notes',[
      ['Invoice',92],['Customer',131],['Route',169],['Container',140]
    ],refs,{context:true});
  }
  if(payments.length)table('Payments received','By payment date, including other invoice periods',[
    ['Received',73],['Invoice',97],['Billed',74],['Customer',99],['Method',75],['Reference',80],['Amount',78,true]
  ],[
    ...payments.map(p=>({cells:[date(p.date),p.number,date(p.invoiceDate),p.buyer,p.method,p.reference||'—',rupees(p.paise)]})),
    {total:true,cells:['Total','','','','','',rupees(r.received)]}
  ],{newPage:!bills.length});
}
