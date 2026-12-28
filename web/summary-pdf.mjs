import {validLogo} from './document.mjs';
import {shortDay} from './register.mjs';
import {rupees} from './summary.mjs';
import {inr} from './finance.mjs';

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
  const spending=r.kind==='expenses';
  const title=spending?'Expense report':r.customer?'Customer statement':'Invoice summary';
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
    put(seller.gstin?'GSTIN  '+seller.gstin:spending?'Expense register':'Invoice register',x,first?48:41,8.4,mid,false,'left',R-x-190);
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
    put(title,x,y+13,8.4,'#ACDDD6',true);
    put(money(value),x,y+27,15,white,false,'left',w-14);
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
  put(title,L,y,23,ink,true);
  put('All amounts in INR',R,y+10,9,mid,false,'right');y+=33;
  if(spending) {
    put(join([r.category||'All categories','Based on date paid']),L,y,9.5,mid);y+=19;
    rect(L,y,A,62,navy);
    const stats=[['TOTAL PAID OUT',inr(r.total)],['EXPENSES',String(r.rows.length)],['CATEGORIES',String(r.categories.length)]];
    stats.forEach(([name,value],i)=>{
      const x=L+12+[0,.5,.75][i]*A;
      put(name,x,y+13,8.4,'#ACDDD6',true);
      put(value,x,y+27,15,white,false,'left',A*(i ? .25 : .5)-24);
    });
    y+=73;
    const amount=n=>inr(n).slice(1);
    const breakdown=(name,groups,key)=>table(name,label(r.rows.length,'expense'),[
      [key,290],['Count',70,true],['Amount paid',145,true]
    ],[
      ...groups.map(g=>({cells:[g.name,String(g.count),amount(g.total)]})),
      {total:true,cells:['Total',String(r.rows.length),amount(r.total)]}
    ]);
    breakdown('Spending by category',r.categories,'Category');
    breakdown('Payment methods',r.methods,'Method');
    if(detailed)table('Expense register','In order of payment date',[
      ['Paid on',68],['Paid to',113],['Category',94],['Method',75],['Reference',83],['Paid out',98,true]
    ],[
      ...r.rows.map(v=>({cells:[date(v.day),v.payee,v.category,v.method,v.reference||'—',amount(v.paise)],note:v.notes})),
      {total:true,cells:['Total','','','','',amount(r.total)]}
    ]);
  } else drawSales();

  function drawSales() {
    if(r.customer){
      put(r.customer.name,L,y,14,teal,true);y+=20;
      const identity=join([r.customer.gstin&&'GSTIN  '+r.customer.gstin,r.customer.address]);
      if(identity)for(const part of wrap(identity,A,8.6)){put(part,L,y,8.6,mid);y+=12;}
      y+=9;
    }else{
      put(join([label(r.bills.length,'invoice'),label(r.customers.length,'customer'),
        label(r.payments.length,'receipt'),label(r.open,'open invoice')]),L,y,9.5,mid);
      y+=24;
    }
    rect(L,y,A,62,navy);
    metric('TOTAL TAXABLE AMOUNT',s.taxable,L+12,A*.345);
    metric('GST',s.gst,L+12+A*.345,A*.305);
    metric('TOTAL INVOICED',s.total,L+12+A*.65,A*.35);
    y+=62;
    const components=[['CGST',s.cgst],['SGST',s.sgst],['IGST',s.igst],['UTGST',s.utgst]];
    if(s.cess)components.push(['Cess',s.cess]);
    rect(L,y,A,39,mint);
    components.forEach(([label,v],i)=>{
      const w=A/components.length,x=L+12+i*w;
      put(label,x,y+6,7.6,teal,true);
      put(rupees(v),x,y+17,10,ink,false,'left',w-18);
    });
    y+=55;
    const half=(A-18)/2;
    ledger(L,y,half,'Invoices in this period',[
      ['Paid by end date',rupees(s.paid)],
      ['Balance at end date',rupees(s.balance),true],
      ['Of which overdue',rupees(r.overdue)]
    ]);
    ledger(L+half+18,y,half,'Receipts in this period',[
      ['On period invoices',rupees(r.received-r.other)],
      ['On other invoices',rupees(r.other)],
      ['Total received',rupees(r.received),true]
    ]);
    y+=122;
    rect(L,y,A,26,pale);
    put('TDS on period receipts',L+8,y+7,9,teal,true);
    put('For reference only. Balances use money received.',L+143,y+7,8.2,mid);
    put(money(r.tds),R-8,y+6,10,ink,false,'right',116);
    y+=36;
    put('Invoices use issue dates. Receipts use payment dates and can include payments on earlier invoices.',L,y,8.5,mid);
    y+=24;
    if(r.customer){
      const activity=r.activity.map(({date:day,bill:b,payment:p})=>b?
        {cells:[date(day),b.number,'Invoice',join([b.data.order,b.data.container])||'—',rupees(b.total),'',''],
         note:join([b.data.dueDate&&'Due '+date(b.data.dueDate),taxName[b.data.regime],
           'Taxable '+rupees(b.sums.taxable),'GST '+rupees(b.sums.gst),b.sums.cess&&'Cess '+rupees(b.sums.cess),
           'Balance '+rupees(b.sums.balance),b.data.reverseCharge&&'Reverse charge'])}:
        {cells:[date(day),p.number,'Receipt',join([p.method,p.reference])||'—','',rupees(p.paise),tdsValue(p)],
         note:join(['Invoice date '+date(p.invoiceDate),tdsRate(p)])});
      table('Account activity',join([label(r.bills.length,'invoice'),label(r.payments.length,'receipt')]),[
        ['Date',75],['Invoice',95],['Activity',52],['Order or reference',105],['Invoiced',78,true],['Received',78,true],['TDS',67,true]
      ],[...activity,{total:true,cells:['Total','','','',rupees(s.total),rupees(r.received),rupees(r.tds)]}]);
      if(detailed&&r.lines){drawTaxes(r,table);drawItems(r,table);}
    }else{
      drawRegister(r,table);
      drawPayments(r,table);
      if(detailed)drawDetails(r,table);
    }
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
    const firstHeight=row=>Math.max(1,...cols.map(([key,span,right],i)=>
      right||key==='Invoice'?1:wrap(row.cells[i],span*unit-10,8.2).length))*11+
      wrap(row.note,A-12,8.1).length*11+12;
    const reserved=48+firstHeight(rows[0])+(rows.length===2?firstHeight(rows[1]):0);
    if(newPage||y+reserved>limit)begin();
    head();
    for(let index=0;index<rows.length;index++){
      const row=rows[index];
      const note=row.note?wrap(row.note,A-12,8.1):[];
      // Keep invoice IDs searchable as a single string in every table.
      const cells=cols.map(([key,span,right],i)=>
        right||key==='Invoice'?[row.cells[i]]:wrap(row.cells[i],span*unit-10,8.2));
      const count=Math.max(1,...cells.map(a=>a.length));
      const height=(note.length+count)*11+12;
      const keep=rows[index+1]?.total?firstHeight(rows[index+1]):0;
      if(index>0&&y+Math.min(height+keep,limit-130)>limit){begin();head(true);}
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
    y+=spending?10:21;
  }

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
function tdsValue(p){return p.tdsPaise==null?'—':rupees(p.tdsPaise);}
function tdsRate(p){return p.tdsRate?'TDS '+p.tdsRate+'% of amount received':'';}
function salesColumns(s){
  return [['Taxable',67,true],['GST',60,true],...(s.cess?[['Cess',48,true]]:[]),
    ['Invoiced',70,true],['Received',68,true],['TDS',56,true],['Balance',68,true]];
}
function sales(t,s){
  return cash(t,'taxable','gst',...(s.cess?['cess']:[]),'total','paid','tds','balance');
}
function drawRegister({bills,sums:s,to},table) {
  if(!bills.length)return;
  table('Invoice register','Received, TDS and balance through '+date(to),[
    ['Invoice',86],['Customer',112],...salesColumns(s)
  ],[
    ...bills.map(b=>({cells:[b.number,b.buyer,...sales(b.sums,s)],note:join([
      date(b.date),b.status,b.data.dueDate?'Due '+date(b.data.dueDate):'',b.gstin&&'GSTIN '+b.gstin,
      b.revision?'Version '+(b.revision+1):'',b.legacy?'Imported':'',b.data.reverseCharge?'Reverse charge':''
    ])})),{total:true,cells:['Total','',...sales(s,s)]}
  ],{context:true});
}
function drawPayments(r,table){
  if(!r.payments.length)return;
  table('Payments received','TDS is shown separately from each receipt',[
    ['Received on',74],['Invoice',92],['Customer',107],['Method',76],['Reference',84],['Received',71,true],['TDS',61,true]
  ],[
    ...r.payments.map(p=>({cells:[date(p.date),p.number,p.buyer,p.method,p.reference||'—',rupees(p.paise),tdsValue(p)],
      note:join(['Invoice date '+date(p.invoiceDate),p.gstin,tdsRate(p)])})),
    {total:true,cells:['Total','','','','',rupees(r.received),rupees(r.tds)],
      note:join(r.methods.map(([m,v])=>m+' '+rupees(v)))}
  ]);
}
function taxColumns(s) {
  return [['Taxable',80,true],['CGST',58,true],['SGST',58,true],['UTGST',58,true],
    ['IGST',58,true],['GST',64,true],...(s.cess?[['Cess',52,true]]:[])];
}
function taxes(t,s){return cash(t,'taxable','cgst','sgst','utgst','igst','gst',...(s.cess?['cess']:[]));}
function drawTaxes({bills,sums:s},table){
  table('GST by invoice','Place of supply and GST treatment',[
    ['Invoice',94],['Supply',90],...taxColumns(s)
  ],[
    ...bills.map(b=>({cells:[b.number,join([b.data.placeOfSupplyCode,b.data.placeOfSupply]),...taxes(b.sums,s)],
      note:join([date(b.date),taxName[b.data.regime],b.supplierGstin?'Supplier '+b.supplierGstin:'',
        b.data.reverseCharge?'Reverse charge':'',b.data.irn?'IRN '+b.data.irn:''])})),
    {total:true,cells:['Total','',...taxes(s,s)]}
  ],{context:true});
}
function drawItems({bills,sums:s,customer},table) {
  const items=[];
  const values=t=>cash(t,'taxable','gst',...(s.cess?['cess']:[]),'total');
  for(const b of bills)for(const {item:i,line:t} of b.items){
    const rates=join([(i.gstRate||0)+'% GST',t.cess&&i.cessRate+'% cess']);
    items.push({cells:[b.number,i.description,i.hsn,join([i.quantity,i.unit]),price(i.unitPrice),price(i.discount),
      ...values(t)],note:join([date(b.date),rates,taxName[b.data.regime],
      customer&&[b.data.origin,b.data.destination].filter(Boolean).join(' → '),customer&&b.data.container])});
  }
  table('Line items','Discounts are deducted before GST',[
    ['Invoice',99],['Description',110],['HSN / SAC',57],['Qty / unit',55],['Unit price',62,true],
    ['Discount',55,true],['Taxable',69,true],['GST',60,true],...(s.cess?[['Cess',50,true]]:[]),['Total',70,true]
  ],[...items,{total:true,cells:['Total','','','','','',...values(s)]}],{context:true});
}

function drawDetails(r,table) {
  const {sums:s,bills}=r;
  if(bills.length) {
    table('Customer totals','Invoices issued in the selected period',[
      ['Customer',143],['Bills',34,true],...salesColumns(s)
    ],[
      ...r.customers.map(c=>({cells:[join([c.buyer,c.gstin]),c.count,...sales(c.sums,s)]})),
      {total:true,cells:['Total',bills.length,...sales(s,s)]}
    ]);
    table('HSN / SAC and rates','Grouped by code, rate and GST treatment',[
      ['Code',74],['Rate',68],...taxColumns(s)
    ],[
      ...r.codes.map(c=>({cells:[c.code,c.gst+'%',...taxes(c.sums,s)],
        note:join([taxName[c.regime],label(c.count,'line'),c.reverse?'Reverse charge':'',c.sums.cess&&c.cess+'% cess'])})),
      {total:true,cells:['Total','',...taxes(s,s)]}
    ]);
    drawTaxes(r,table);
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
}
