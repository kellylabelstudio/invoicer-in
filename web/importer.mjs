// No remote PDF or model requests. Only suggest text that appears in the source.
function parsedDay(raw) {
  const parts=raw?.match(/\b(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})\b/);
  if(!parts)return '';
  let [,a,m,b]=parts;
  if(a.length===4)[a,b]=[b,a];
  if(b.length!==4)return '';
  const value=[b,m.padStart(2,'0'),a.padStart(2,'0')].join('-');
  return Number.isFinite(Date.parse(value))&&new Date(value).toISOString().startsWith(value)?value:'';
}
function money(value) {
  const raw=value?.replace(/^(?:INR|₹|Rs\.?)\s*/i,'').trim();
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/.test(raw||''))return '';
  const v=raw.replaceAll(',','');
  return Number(v)>0&&v.split('.')[0].length<=12?v:'';
}
export function suggestFields(text,assisted={}) {
  const lines=text.split(/\r?\n/).map(s=>s.trim().replace(/\s+/g,' ')).filter(Boolean);
  function get(re) {
    for(let i=0;i<lines.length;i++){
      const match=lines[i].match(re);
      if(match){
        const value=lines[i].slice(match[0].length).replace(/^[\s:#–-]+/,'')||lines[i+1]||'';
        return value.split(/\s+(?:GSTIN|Invoice (?:No|Date)|Dated|PAN|State code)\b/i)[0].slice(0,120);
      }
    }
    return '';
  }
  const assist=key=>{
    const s=assisted?.[key];
    return typeof s==='string'&&s.length<=120&&s.trim()&&text.includes(s.trim())?s.trim():'';
  };
  // Freight prints multiple fields on one baseline. The standard template
  // separates the number, date and place of supply with vertical bars.
  const standard=text.match(/^Invoice ([^\n|]{1,100}?)\s*\|\s*(\d{2}\/\d{2}\/\d{4})\s*\| Place of supply/im);
  const freight=/Sender Details:/i.test(text)&&/Total Invoice Value:/i.test(text);
  const seller=freight||standard?lines[0]?.slice(0,120):'';
  const inlineDate=text.match(/\b(?:invoice|bill|receipt) date\s*[:–-]?\s*([\d./-]+)/i)?.[1];
  const supplier=get(/^(?:supplier|seller|vendor|payee|from)\b(?: name)?(?=\s*[:–-]|$)/i)||seller||assist('supplier');
  const customer=get(/^(?:bill(?:ed)? to|consignee|customer|name of buyer|buyer|recipient)\b(?: name)?/i);
  const aiCustomer=assist('customer');
  return {
    supplier,
    customer:customer||(aiCustomer.toLowerCase()===supplier.toLowerCase()?'':aiCustomer),
    reference:standard?.[1]||(get(/^(?:tax )?(?:invoice|receipt|bill)\s*(?:no\.?\b|number\b|#)\.?/i)||assist('reference')).split(/\s/)[0],
    day:parsedDay(inlineDate||standard?.[2]||get(/^(?:(?:invoice|bill|receipt) )?date(?:d)?\b/i)||assist('date')),
    total:money(get(/^(?:grand total|invoice total|total invoice value|total payable|net payable|total amount|amount due)\b/i))||
      money(get(/^total(?=\s*[:₹\d])/i))||money(assist('total')),
    taxable:money(get(/^total taxable (?:amount|value)\b/i))||
      money(get(/^taxable (?:amount|value)\b/i))||money(assist('taxable')),
    description:get(/^(?:service|item )?description\s*:/i)||assist('description')
  };
}

export async function pdfText(file) {
  if(!file.size||file.size>5*1024*1024||!/\.pdf$/i.test(file.name))
    throw Error('Choose a text PDF up to 5 MB.');
  const pdf=await import('./vendor/pdf.mjs');
  pdf.GlobalWorkerOptions.workerSrc=new URL('./vendor/pdf.worker.mjs',import.meta.url).href;
  const task=pdf.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,
    standardFontDataUrl:new URL('./vendor/standard_fonts/',import.meta.url).href,
    useWasm:false,disableFontFace:true,stopAtErrors:true,useWorkerFetch:false});
  const timer=setTimeout(()=>task.destroy().catch(()=>{}),30000);
  try {
    const doc=await task.promise;
    if(doc.numPages>12)throw Error('Choose a shorter PDF of up to 12 pages.');
    let text='';
    for(let n=1;n<=doc.numPages;n++){
      const page=await doc.getPage(n);
      const {items}=await page.getTextContent();
      let y;
      for(const item of items) {
        if(typeof item.str!=='string')continue;
        if(y!=null&&Math.abs(item.transform[5]-y)>3)text+='\n';
        text+=item.str+(item.hasEOL?'\n':' ');
        y=item.transform[5];
        if(text.length>100000)throw Error('This document is too long. Select a smaller invoice.');
      }
      page.cleanup();
      text+='\n';
    }
    if(!text.trim())throw Error('No selectable text found. Enter this scan manually or use a searchable PDF.');
    return text.trim().replace(/[ \t]+/g,' ').replace(/\s*\n\s*/g,'\n');
  } finally {
    clearTimeout(timer);
    await task.destroy().catch(()=>{});
  }
}

export async function assistPdf(text,invoke,signal) {
  const {size}=await invoke('local_model',{action:'info'});
  if(!size||size>512*1024*1024)throw Error('Select a model in Settings.');
  const chunks=[];
  for(let offset=0;offset<size;){
    signal.throwIfAborted();
    const block=await invoke('model_block',{offset});
    if(!block?.byteLength)throw Error('Model data unavailable.');
    chunks.push(block);
    offset+=block.byteLength;
  }
  signal.throwIfAborted();
  const model=new Blob(chunks);
  chunks.length=0;
  return new Promise((resolve,reject)=>{
    // Isolate the runtime so cancel and timeouts also release the WASM heap.
    const worker=new Worker(new URL('./inference.mjs',import.meta.url),{type:'module'});
    function cancel(){
      worker.terminate();
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      reject(Error('Local assistant unavailable. Review the text suggestions.'));
    }
    const timer=setTimeout(cancel,90000);
    signal.addEventListener('abort',cancel,{once:true});
    worker.onmessage=({data})=>{if(data)resolve(data);cancel();};
    worker.onerror=cancel;
    worker.postMessage({model,text:text.length<=1400?text:text.slice(0,950)+'\n'+text.slice(-440)});
  });
}
