import {checkPeriod} from './summary.mjs';
import {shortDay} from './register.mjs';
import {validLogo} from './document.mjs';

// Use BigInt for aggregate totals, because a legal set of individual amounts
// can exceed Number.MAX_SAFE_INTEGER even though all records are safe integers.
export function expenseMoney(paise) {
  const n=BigInt(paise);
  const negative=n<0n, absolute=negative?-n:n;
  return (negative?'−':'')+'₹'+(absolute/100n).toLocaleString('en-IN')+'.'+
    String(absolute%100n).padStart(2,'0');
}
const clean=value=>String(value??'').replace(/[\u0000-\u001f\s]+/g,' ').trim();
const dateLabel=day=>day?shortDay(day):'';
const dayCheck=day=>checkPeriod(day,day);
const compare=(a,b)=>a.paise===b.paise?a.name.localeCompare(b.name,'en-IN'):a.paise>b.paise?-1:1;
function summaryGroups(records,key) {
  const groups=new Map();
  for(const row of records) {
    const name=clean(row[key])||'Other';
    const group=groups.get(name)??{name,count:0,paise:0n};
    group.count++;group.paise+=BigInt(row.paise);
    groups.set(name,group);
  }
  return [...groups.values()].sort(compare);
}

// Pass the exact rows of the currently filtered expense register. Dates and
// category are additionally enforced; search is the register's own matching
// logic and its text is retained here solely to identify the report scope.
export function buildExpenseReport(rows,{from='',to='',category='',search=''}={}) {
  if(from)dayCheck(from);
  if(to)dayCheck(to);
  if(from&&to)checkPeriod(from,to);
  if(!Array.isArray(rows))throw Error('Expense records are unavailable.');
  const records=rows.filter(row=>{
    dayCheck(row.day);
    return (!from||row.day>=from)&&(!to||row.day<=to)&&(!category||row.category===category);
  }).map(row=>{
    if(!Number.isSafeInteger(row.paise)||row.paise<1||row.paise>100_000_000_000_000)
      throw Error('Check the recorded expense amounts before exporting.');
    return {...row};
  });
  const total=records.reduce((sum,row)=>sum+BigInt(row.paise),0n);
  return {from,to,category,search:clean(search),records,count:records.length,total,
    categories:summaryGroups(records,'category'),methods:summaryGroups(records,'method')};
}

const W=595.28,H=841.89,L=34,R=W-L,A=R-L,limit=H-60;
const ink='#112C39',mid='#486371',teal='#006D67',navy='#103946',mint='#E3F4F0',
      pale='#F3F7F8',line='#D9E5E7',white='#FFFFFF';

export async function expensePdf({report,seller={},generated,fontBytes,
    pdfLib=globalThis.PDFLib,fontkit=globalThis.fontkit}) {
  const pdf=await pdfLib.PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const regular=await pdf.embedFont(fontBytes,{subset:true});
  const bold=await pdf.embedFont(pdfLib.StandardFonts.HelveticaBold);
  let image;
  if(seller.logo)try{
    if(!validLogo(seller.logo))throw Error();
    image=await(seller.logo.startsWith('data:image/png;')?pdf.embedPng(seller.logo):pdf.embedJpg(seller.logo));
  }catch{throw Error('Replace the unreadable logo in Settings → Supplier profile before exporting.');}
  const company=clean(seller.name)||'Business profile';
  const range=report.from&&report.to?dateLabel(report.from)+' – '+dateLabel(report.to):
    report.from?'From '+dateLabel(report.from):report.to?'Through '+dateLabel(report.to):'All dates';
  pdf.setTitle('Expense report | '+company+' | '+range);
  pdf.setProducer('Invoicer In');
  pdf.setAuthor(company);
  let page,y;
  const palette=new Map();
  function color(hex) {
    if(!palette.has(hex))palette.set(hex,pdfLib.rgb(...hex.slice(1).match(/../g).map(c=>parseInt(c,16)/255)));
    return palette.get(hex);
  }
  const rect=(x,t,w,h,c)=>{if(w>0&&h>0)page.drawRectangle({x,y:H-t-h,width:w,height:h,color:color(c)});};
  function put(value,x,t,size=9,c=ink,strong=false,align='left',max=A) {
    const v=clean(value);if(!v)return;
    const f=strong&&/^[\x20-\x7e]+$/.test(v)?bold:regular;
    const initial=f.widthOfTextAtSize(v,size);
    if(initial>max)size*=max/initial;
    const width=f.widthOfTextAtSize(v,size);
    page.drawText(v,{x:x-(align==='right'?width:0),y:H-t-size,size,font:f,color:color(c)});
  }
  // Long words (e.g. references) wrap per character rather than disappearing.
  function wrap(value,max,size=8.8) {
    const result=[];let buf='';
    const fits=v=>regular.widthOfTextAtSize(v,size)<=max;
    for(const word of clean(value).split(' ')){
      const next=buf?buf+' '+word:word;
      if(fits(next)){buf=next;continue;}
      if(buf)result.push(buf);
      buf='';
      for(const char of word){
        if(buf&&!fits(buf+char)){result.push(buf);buf='';}
        buf+=char;
      }
    }
    if(buf)result.push(buf);
    return result;
  }
  function begin(first=false) {
    page=pdf.addPage([W,H]);rect(0,0,W,4,teal);
    const x=image?L+69:L;
    if(image){const box=image.scaleToFit(56,38);
      page.drawImage(image,{x:L+(56-box.width)/2,y:H-19-box.height,...box});}
    put(company,x,22,first?15:12,ink,true,'left',R-x-180);
    put(seller.gstin?'GSTIN '+seller.gstin:'Business expense register',x,43,8.4,mid,false,'left',R-x-180);
    put('INVOICER IN  /  REPORTS',R,23,8.4,teal,true,'right');
    put(range,R,42,9,ink,false,'right',170);
    y=68;rect(L,y,A,.75,line);y+=13;
    if(!first){put('Expense report',L,y,12,teal,true);y+=22;}
  }
  begin(true);
  put('Expense report',L,y,23,ink,true);
  put('All amounts in INR',R,y+10,9,mid,false,'right');y+=34;
  rect(L,y,A,76,navy);
  put('ACTUAL MONEY PAID OUT',L+14,y+13,9,'#ACDDD6',true);
  put(expenseMoney(report.total),L+14,y+30,22,white,false,'left',A-28);
  put(report.count+' recorded expense'+(report.count===1?'':'s'),L+14,y+58,8.4,white);y+=87;
  const scope=[
    report.category?'Category: '+report.category:'',
    report.search?'Register search: '+report.search:'',
  ].filter(Boolean).join('  ·  ')||'All categories · No register search';
  const notes=[scope,'Based on payment dates and money recorded as paid. Separate from invoice sales and receipts.',
    'This register is not a GST input-tax-credit calculation or proof of bank reconciliation.'];
  for(const note of notes)for(const part of wrap(note,A,8.6)){
    if(y+12>limit)begin();
    put(part,L,y,8.6,mid);y+=12;
  }
  y+=14;

  // Every table repeats its column labels after a page break. Long notes
  // continue with context, rather than silently truncating at the page end.
  function table(title,subtitle,cols,rows) {
    if(!rows.length)return;
    const unit=A/cols.reduce((sum,col)=>sum+col[1],0);
    function head(continued=false){
      put(title+(continued?' (continued)':''),L,y,14,ink,true,'left',A*.58);
      put(subtitle,R,y+4,8.1,mid,false,'right',A*.42);
      y+=24;rect(L,y,A,22,navy);
      let x=L;
      for(const [key,span,right] of cols){
        const w=span*unit;
        put(key,right?x+w-5:x+5,y+6,8,white,true,right?'right':'left',w-10);x+=w;
      }
      y+=22;
    }
    if(y+72>limit)begin();
    head();
    for(const [index,row] of rows.entries()){
      const cells=cols.map(([,span,right],i)=>right?[row.cells[i]]:wrap(row.cells[i],span*unit-10));
      const note=wrap(row.note,A-12,8.3);
      const count=Math.max(1,...cells.map(a=>a.length));
      const height=(count+note.length)*12+10;
      const fill=row.total?mint:index%2?pale:white;
      // Keep ordinary rows intact if possible. Splits are only needed when
      // an exceptionally long detail is larger than a fresh page.
      if(y+Math.min(height,limit-190)>limit){begin();head(true);}
      function space(needed){
        if(y+needed<=limit)return;
        begin();head(true);
        if(row.context){put('Continued: '+row.context,L+5,y+4,8,teal,false,'left',A-10);y+=18;}
      }
      space(17);rect(L,y,A,4,fill);y+=4;
      for(let n=0;n<count;n++){
        space(12);rect(L,y,A,12,fill);
        let x=L;
        cols.forEach(([,span,right],i)=>{
          const w=span*unit;
          put(cells[i][n],right?x+w-5:x+5,y+1,8.8,row.total?teal:ink,row.total,right?'right':'left',w-10);
          x+=w;
        });
        y+=12;
      }
      for(const part of note){space(12);rect(L,y,A,12,fill);put(part,L+6,y+1,8.3,mid);y+=12;}
      rect(L,y,A,5,fill);y+=5;rect(L,y,A,.5,line);y+=1;
    }
    y+=18;
  }
  const totalRow={total:true,cells:['Total',report.count,expenseMoney(report.total)]};
  for(const [title,groups] of [['Expenses by category',report.categories],['Payment methods',report.methods]]){
    table(title,'Recorded payments',[['Group',250],['Count',55,true],['Amount',140,true]],[
      ...groups.map(g=>({cells:[g.name,g.count,expenseMoney(g.paise)]})),totalRow]);
  }
  if(report.records.length){
    table('Expense register',report.count+' recorded payment'+(report.count===1?'':'s'),
      [['Paid on',84],['Paid to',137],['Category',110],['Method',77],['Amount',120,true]],[
      ...report.records.map(row=>({cells:[dateLabel(row.day),row.payee,row.category,row.method,expenseMoney(row.paise)],
        note:[row.reference&&'Reference: '+clean(row.reference),row.notes&&'Notes: '+clean(row.notes)].filter(Boolean).join('  ·  '),
        context:dateLabel(row.day)+' · '+clean(row.payee)})),
      {total:true,cells:['Total','','','',expenseMoney(report.total)]}
    ]);
  }else{
    put('No recorded expenses match this report.',L,y,11,mid,true);y+=16;
  }
  const pages=pdf.getPages();
  pages.forEach((p,i)=>{
    page=p;rect(L,H-43,A,.75,line);
    put('Invoicer In  /  Generated '+dateLabel(generated),L,H-31,8,mid);
    put('INR  /  '+(i+1)+' of '+pages.length,R,H-31,8.4,teal,true,'right');
  });
  return pdf.save();
}
