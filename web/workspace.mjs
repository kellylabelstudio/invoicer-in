import {escapeHtml as e} from './document.mjs';
import {inr,shiftMonth} from './finance.mjs';
import {shortDay} from './register.mjs';
import {indexRecords,matches,outstanding,calendarEvents} from './ledger.mjs';
import {utilities,useModel} from './utilities.mjs';
import {suggestFields,pdfText,assistPdf} from './importer.mjs';

const tool=(id,title,glyph='')=>`<button type="button" data-tool="${id}">${glyph}${title}</button>`;
const go=(id,title,target='',glyph='')=>`<button type="button" data-go="${id}" data-target="${e(target)}">${glyph}${title}</button>`;
const empty=message=>`<p class="tool-empty">${e(message)}</p>`;
const titles={quick:'Quick actions',search:'Search everything',calendar:'Calendar',alerts:'Notifications',
  balances:'Customer outstanding',history:'Activity history',bin:'Recycle bin',tour:'Guided tour',pdf:'Read a PDF',share:'WhatsApp draft'};

export function toolbar(icon){
  return `<div class="toolstrip">
    <button type="button" data-tool="search" title="Search everything (Ctrl + K)" aria-label="Search everything">${icon('search')}<span>Search everything</span><kbd>Ctrl K</kbd></button>
    <button type="button" data-tool="quick" title="Quick actions" aria-label="Quick actions">${icon('plus')}</button>
    <button type="button" data-tool="alerts" title="Notifications" aria-label="Notifications">${icon('bell')}</button>
  </div>`;
}
// A blurred top bar creates its own containing block for fixed descendants.
// Keep the divider beside the sidebar so scrolling never adds the bar's offset.
export const sidebarGrip=`<div id="rail-grip" tabindex="0" role="separator" aria-controls="sidebar" aria-label="Resize sidebar" aria-orientation="vertical" title="Drag to resize · Double-click to reset"></div>`;
export function sidebarToggle(icon) {
  return `<button type="button" id="rail-toggle" aria-controls="sidebar" aria-label="Collapse sidebar" title="Collapse sidebar">${icon('rail')}</button>`;
}
function sidebar(){
  const html=document.documentElement,bar=document.querySelector('#rail-grip'),toggle=document.querySelector('#rail-toggle');
  let drag=null;
  function resize(width){
    const compact=width===0;
    const max=Math.max(196,Math.min(348,html.clientWidth-815));
    html.toggleAttribute('data-compact-rail',compact);
    if(width==null||window.innerWidth<1024)html.style.removeProperty('--side');
    else html.style.setProperty('--side',(compact?72:Math.max(196,Math.min(max,width)))+'px');
    bar.setAttribute('aria-valuemin','72');
    bar.setAttribute('aria-valuemax',String(max));
    bar.setAttribute('aria-valuenow',parseFloat(getComputedStyle(html).getPropertyValue('--side')));
    toggle.title=compact?'Expand sidebar':'Collapse sidebar';
    toggle.setAttribute('aria-label',toggle.title);
  }
  function read(){
    const width=Number(localStorage.getItem('rail-width'));
    resize(localStorage.getItem('rail-collapsed')==='yes'?0:width||null);
  }
  function set(width) {
    localStorage.setItem('rail-collapsed',width===0?'yes':'no');
    if(width)localStorage.setItem('rail-width',String(width));
    read();
  }
  toggle.onclick=()=>set(html.hasAttribute('data-compact-rail')?null:0);
  bar.onpointerdown=ev=>{
    if(ev.button!==0||drag)return;
    const rect=bar.getBoundingClientRect();
    bar.setPointerCapture(ev.pointerId);
    drag={id:ev.pointerId,offset:ev.clientX-(rect.left+rect.right)/2};
    ev.preventDefault();
  };
  bar.onpointermove=ev=>{
    if(ev.pointerId!==drag?.id)return;
    // Both pointer and divider are in viewport CSS pixels, even with a scrollbar.
    const x=ev.clientX-drag.offset;
    set(x<135?0:Math.min(348,Math.round(x)));
  };
  bar.onlostpointercapture=ev=>{if(ev.pointerId===drag?.id)drag=null;};
  bar.ondblclick=()=>{localStorage.removeItem('rail-width');set(null);};
  bar.onkeydown=ev=>{
    if(ev.key==='Enter')toggle.click();
    if(!['ArrowLeft','ArrowRight'].includes(ev.key))return;
    ev.preventDefault();
    const w=parseFloat(getComputedStyle(html).getPropertyValue('--side'));
    set(ev.key==='ArrowLeft'?(w<=196?0:w-16):Math.min(348,Math.max(196,w+16)));
  };
  window.onresize=read;
  read();
}

function entry(item) {
  return go(item.go,`<span><strong>${e(item.label)}</strong><small>${e(item.kind)}${item.day?' · '+e(shortDay(item.day)):''}</small></span>
    <b>${item.paise!=null?inr(item.paise):'→'}</b>`,item.id);
}
function balances(rows,today) {
  const {total,overdue,customers}=outstanding(rows,today);
  return `<div class="tool-total"><span>Open balance <strong>${inr(total)}</strong></span><span>Overdue <strong>${inr(overdue)}</strong></span></div>
    <p>All open invoices · ${e(shortDay(today))} · Select a customer to review invoices and receipts.</p>
    <div class="results">${customers.map(c=>`<details><summary>${e(c.name)} · ${inr(c.total)}
    <small>${e(c.gstin||c.address||c.number)} · ${c.rows.length} open · ${inr(c.late)} overdue</small></summary>
    ${c.rows.map(r=>entry({label:r.number,kind:r.dueDate?'Due':'Issued',day:r.dueDate||r.day,paise:r.balance,go:'payments',id:r.id})).join('')}
    </details>`).join('')||empty('No open balances.')}</div>`;
}

function calendar(body,events,day) {
  const month=day.slice(0,7),first=Date.parse(month+'-01');
  const start=first-((new Date(first).getUTCDay()+6)%7)*86400000;
  const agenda=events.get(day)||[];
  body.innerHTML=`<div class="cal-heading"><button data-month-shift="-1" aria-label="Previous month">‹</button>
    <input type="date" aria-label="Agenda date" value="${day}"><button data-month-shift="1" aria-label="Next month">›</button></div>
    <div class="cal-grid">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=>'<small>'+d+'</small>').join('')}
    ${Array.from({length:42},(_,i)=>{
      const date=new Date(start+i*86400000).toISOString().slice(0,10);
      const types=[...new Set((events.get(date)||[]).map(v=>v.kind))];
      return `<button data-agenda="${date}" aria-label="${date} ${types.join(' ')}" aria-pressed="${date===day}" class="${date.startsWith(month)?'':'dim'}">${Number(date.slice(-2))}
        <span>${types.map(t=>' <i class="day-'+t+'"></i>').join('')}</span></button>`;
    }).join('')}</div><div class="cal-key">${['Invoice','Due','Receipt','Expense'].map(t=>`<span><i class="day-${t}"></i>${t}</span>`).join('')}</div>
    <div class="results">${agenda.map(entry).join('')||empty('No entries on '+shortDay(day)+'.')}</div>`;
  for(const b of body.querySelectorAll('[data-agenda]'))b.onclick=()=>calendar(body,events,b.dataset.agenda);
  for(const b of body.querySelectorAll('[data-month-shift]'))b.onclick=()=>{
    const next=shiftMonth(month,Number(b.dataset.monthShift));
    if(/^\d{4}-\d\d$/.test(next)&&next>'0000-12')calendar(body,events,next+'-01');
  };
  const input=body.querySelector('input');
  input.onchange=()=>{if(input.value.length===10)calendar(body,events,input.value);};
}

function tour(body,step=0){
  const pages=[
    ['Your business','Choose a profile in the bottom left. In Settings, review your supplier name, address, GST details and payment information before issuing an invoice.','Settings','settings'],
    ['Your first invoice','Add a customer, then choose Create invoice. Review the preview, dates and tax amounts. Close a draft to come back later.','Customers','customers'],
    ['Money in and money out','Open Payments & TDS from the invoice menu to record an actual receipt. Record money paid to suppliers under Expenses. Reference TDS leaves balances unchanged.','Expenses','expenses'],
    ['Find your way around','Press Ctrl + K to search. Drag the sidebar edge to resize it. Use the plus above to open the calendar, customer balances and recycle bin.','Dashboard','dashboard'],
    ['Protect your records','Choose a private backup folder under Settings. Check the latest verified copy and confirm off-PC sync with your storage app.','Backup settings','folder-settings']
  ];
  const [title,description,action,target]=pages[step];
  body.innerHTML=`<div class="tour-steps">${pages.map((p,i)=>`<button aria-label="${p[0]}" data-step="${i}" aria-pressed="${i===step}"></button>`).join('')}</div>
    <div class="tour-copy"><small>STEP ${step+1} OF ${pages.length}</small><h2>${title}</h2><p>${description}</p>${go('nav',action,target)}</div>
    <div class="actions">${step?`<button data-step="${step-1}">Back</button>`:''}
    ${step===pages.length-1?tool('quick','Finish'):`<button class="primary" data-step="${step+1}">Next</button>`}</div>`;
  for(const b of body.querySelectorAll('[data-step]'))b.onclick=()=>tour(body,Number(b.dataset.step));
}

function readPdf(body,invoke,openImported,signal) {
  body.innerHTML=`<p>Choose one searchable PDF up to 5 MB and 12 pages. The file stays on this PC. Check every field before continuing.</p>
    <label class="field">Choose PDF<input type="file" accept=".pdf,application/pdf"></label>
    <p role="status"></p><div id="pdf-review"></div>`;
  const input=body.querySelector('input'),review=body.querySelector('#pdf-review'),status=body.querySelector('[role=status]');
  input.onchange=async()=>{
    const file=input.files[0];
    if(!file)return;
    input.disabled=true;
    review.innerHTML='';
    status.textContent='Reading text locally…';
    try {
      const text=await pdfText(file);
      if(signal.aborted)return;
      const fields=suggestFields(text);
      status.textContent='Check suggestions against the original. A bill alone does not confirm payment.';
      review.innerHTML=`<details><summary>Source text</summary><pre>${e(text)}</pre></details>
        ${useModel()?'<button data-ai>Suggest missing fields with local AI</button>':''}
        <form><label class="field">Use for<select name="destination"><option value="expense">Expense · already paid</option>
        <option value="draft">New sales invoice draft</option></select></label>
        <div class="review-grid">${Object.entries({supplier:'Supplier / payee',customer:'Customer',reference:'Source invoice no.',day:'Invoice date',
        total:'Bill total (₹)',taxable:'Taxable value (₹)',description:'Description'}).map(([name,title])=>
          `<label class="field"><span>${title}</span><input maxlength="120" type="${name==='day'?'date':'text'}" name="${name}" value="${e(fields[name])}"></label>`).join('')}</div>
        <label class="check-label"><input type="checkbox" name="attach" checked> Attach original to expense</label>
        <p class="muted"></p><button type="submit" class="primary">Review in editor</button></form>`;
      const form=review.querySelector('form'),f=form.elements;
      const change=()=>{
        const expense=f.destination.value==='expense';
        for(const key of ['customer','taxable','supplier','total'])f[key].parentElement.hidden=(['customer','taxable'].includes(key))===expense;
        f.attach.parentElement.hidden=!expense;
        f.day.parentElement.querySelector('span').textContent=expense?'Payment date · verify':'Invoice date';
        form.querySelector('p').textContent=expense?'Confirm the payment date and actual amount paid in the expense editor. Nothing is recorded until you save.':
          'Creates an autosaved draft with a new number. The source number stays in the notes. Check items, GST and the final total before issuing.';
      };
      f.destination.onchange=change;
      change();
      const ai=review.querySelector('[data-ai]');
      if(ai)ai.onclick=async()=>{
        ai.disabled=input.disabled=true;
        status.textContent='Running locally… Close this panel to stop.';
        try{
          const extra=suggestFields(text,await assistPdf(text,invoke,signal));
          let count=0;
          for(const [name,value] of Object.entries(extra)){
            if(value&&!f[name].value&&!fields[name]){f[name].value=value;count++;}
          }
          status.textContent=count?count+' additional suggestions. Verify each value.':'No extra source matches. Review the text suggestions.';
        }catch(err){status.textContent=err.message??String(err);}
        finally{input.disabled=ai.disabled=false;}
      };
      form.onsubmit=async ev=>{
        ev.preventDefault();
        const values=Object.fromEntries(new FormData(form));
        const submit=form.querySelector('[type=submit]');
        submit.disabled=true;
        try{
          const value=values.destination==='expense'?values.total:values.taxable;
          if(value&&(!/^\d{1,12}(\.\d{1,2})?$/.test(value)||Number(value)<=0))throw Error('Enter a positive rupee value with up to two decimals, or leave it blank.');
          await openImported(values,values.attach?file:null);
        }catch(err){status.textContent=err.message??String(err);status.scrollIntoView({block:'nearest'});}
        finally{submit.disabled=false;}
      };
    }catch(err){status.textContent=err.message??String(err);}
    finally{input.disabled=false;}
  };
}

function share(body,r,invoke,seller) {
  const message=`Hello ${r.buyer},\nInvoice ${r.number} dated ${shortDay(r.day)} · ${inr(r.total)}\nBalance · ${inr(r.balance)}${r.dueDate&&r.balance>0?' · Due '+shortDay(r.dueDate):''}\nThank you,\n${seller||''}`;
  body.innerHTML=`<label class="field">Phone with country code · optional<input type="tel" autocomplete="off" placeholder="Leave blank to choose a chat"></label>
    <label class="field">Message<textarea rows="6" maxlength="1200">${e(message)}</textarea></label>
    ${r.driveStatus==='Uploaded'&&r.driveId?'<label class="check-label"><input type="checkbox"> Include existing Drive link · access stays unchanged</label>':''}
    <p>Open WhatsApp passes the draft to WhatsApp in a link. Review the recipient and press Send yourself. To include a PDF file, save a copy and attach it there.</p>
    <div class="actions">${r.hasPdf?go('export','Save PDF',r.id):''}<button data-copy>Copy draft</button><button class="primary" data-wa>Open WhatsApp</button></div><p role="status"></p>`;
  const text=body.querySelector('textarea'),status=body.querySelector('[role=status]');
  const messageText=()=>text.value.trim()+(body.querySelector('[type=checkbox]')?.checked?
    '\nhttps://drive.google.com/file/d/'+encodeURIComponent(r.driveId)+'/view':'');
  for(const button of body.querySelectorAll('[data-copy],[data-wa]'))button.onclick=async()=>{
    try {
      if(button.hasAttribute('data-copy')){await navigator.clipboard.writeText(messageText());status.textContent='Draft copied.';}
      else {
        const phone=body.querySelector('[type=tel]').value.replace(/[ +()-]/g,'');
        await invoke('whatsapp_draft',{message:messageText(),phone});
        status.textContent='Draft opened. Check it in WhatsApp.';
      }
    }catch(err){status.textContent=err.message??String(err);}
  };
}

export function workspace(api) {
  const {invoke,state,today,icon,confirm,launch,refresh,notify,render}=api;
  const dialog=document.querySelector('#workbench');
  const service=utilities(api);
  let session;
  async function open(id,target) {
    if(!Object.hasOwn(titles,id)||state.locked)return;
    session?.abort();
    session=new AbortController();
    const {signal}=session;
    dialog.innerHTML=`<header class="tool-head">${id!=='quick'?tool('quick','',icon('back')):''}<h2 id="tool-title">${titles[id]}</h2>
      <button data-close aria-label="Close panel">${icon('close')}</button></header><div class="tool-body"></div><div class="tool-error" role="alert"></div>`;
    const body=dialog.querySelector('.tool-body');
    dialog.querySelector('[data-tool=quick]')?.setAttribute('aria-label','All quick actions');
    if(!dialog.open)dialog.showModal();
    body.innerHTML=empty('Loading…');
    try{
      if(id==='quick') {
        body.innerHTML=`<div class="quick-grid">${go('new',state.draft?'Open draft':'Create invoice','',icon('invoice'))}
          ${go('expense','Record expense','',icon('wallet'))}${tool('pdf','Read a PDF',icon('load'))}
          ${go('new-customer','New customer','',icon('people'))}${tool('balances','Customer outstanding',icon('coins'))}
          ${go('nav','Report','report',icon('report'))}
          ${[['search','search'],['calendar','date'],['alerts','bell'],['history','activity'],['bin','bin'],['tour','help']].map(([t,g])=>tool(t,titles[t],icon(g))).join('')}</div>`;
      }
      if(id==='balances')body.innerHTML=balances(state.invoices,today());
      if(id==='tour')tour(body);
      if(id==='share')share(body,state.invoices.find(r=>r.id===target),invoke,state.settings.seller?.name);
      if(id==='pdf')readPdf(body,invoke,(data,file)=>leave('import-pdf','',{data,file}),signal);
      if(id==='alerts'){
        const {folder,latest}=service.alerts();
        const notices=[];
        if(folder)notices.push(go('nav','Backup needs attention · '+e(folder),'folder-settings'));
        if(latest)notices.push(go('nav','Update available · '+e(latest),'update-settings'));
        for(const r of state.invoices){
          if(r.balance>0&&r.dueDate&&r.dueDate<=today())notices.push(entry({label:r.number+' · '+r.buyer,go:'payments',id:r.id,day:r.dueDate,
            kind:r.dueDate===today()?'Due today':'Overdue',paise:r.balance}));
          if(['Failed','Paused','Outdated'].includes(r.driveStatus))notices.push(go('nav',e(r.number)+' · Drive '+e(r.driveStatus),'drive-settings'));
        }
        body.innerHTML=`<div class="results">${notices.join('')||empty('All clear. No due invoices, upload alerts or pending updates.')}</div>`;
      }
      if(['bin','history'].includes(id)){
        const bin=id==='bin';
        body.innerHTML=`<p>${bin?'Restore customers, services, expenses with files, and receipts removed since this upgrade. Archived vendors are available in Vendors.':'Saved changes since this upgrade · times shown on this PC.'}</p><div class="results"></div><button data-older>Show earlier</button>`;
        const more=body.querySelector('[data-older]'),list=body.querySelector('.results');
        let before=null;
        const load=async()=>{
          more.disabled=true;
          try{
            const rows=await invoke('activity',{bin,before});
            list.insertAdjacentHTML('beforeend',rows.map(r=>`<div class="activity-line"><span><strong>${e(r.label)}</strong>
              <small>${e(r.verb)} · ${e(r.kind)} · ${e(new Date(r.stamp.replace(' ','T')+'Z').toLocaleString('en-IN'))}${r.files?' · '+r.files+' attached':''}</small></span>
              <b>${r.amount!=null?inr(r.amount):''}</b>${bin?`<button data-recover="${r.seq}" data-kind="${e(r.kind)}">Restore</button>`:''}</div>`).join('')||
              (before?'':empty(bin?'Recycle bin is empty.':'No activity yet.')));
            more.hidden=rows.length<100;
            before=rows.at(-1)?.seq;
          }catch(err){if(!signal.aborted)fail(err);}
          finally{more.disabled=false;}
        };
        more.onclick=load;
        await load();
      }
      if(id==='search'||id==='calendar'){
        body.innerHTML=id==='calendar'?empty('Loading calendar…'):`<input type="search" aria-label="Global search" placeholder="Invoices, references, expenses, people, services…"><p aria-live="polite"></p><div class="results"></div>`;
        const search=body.querySelector('input');
        search?.focus();
        const data=await Promise.all([invoke('list_expenses'),invoke('list_vendors'),invoke('search_data')]);
        if(signal.aborted)return;
        const items=indexRecords(state,...data);
        if(id==='calendar')return calendar(body,calendarEvents(items,state.invoices),today());
        let count=60;
        const paint=()=>{
          const found=matches(items,search.value);
          body.querySelector('p').textContent=found.length+' records in this business';
          body.querySelector('.results').innerHTML=found.slice(0,count).map(entry).join('')+
            (found.length>count?'<button data-next>Show more</button>':'');
          const more=body.querySelector('[data-next]');
          if(more)more.onclick=()=>{count+=60;paint();};
        };
        search.oninput=()=>{count=60;paint();};
        search.onkeydown=ev=>{if(ev.key==='Enter')body.querySelector('[data-go]')?.click();};
        paint();
      }
    }catch(err){if(!signal.aborted)fail(err);}
  }
  function fail(err){dialog.querySelector('.tool-error').textContent=err.message??String(err);}
  function safe(){
    return !['settings','contact','service','payments','layout','report'].includes(state.view)||
      confirm('Leave the current page?','Unsaved changes on this page will be lost.','Continue');
  }
  async function leave(cmd,target,options) {
    if(cmd==='export'){await invoke('export_invoice',{id:target});return;}
    if(cmd==='import-pdf'&&options.data.destination==='draft'&&state.draft)
      throw Error('Finish or discard your current draft before importing a sales invoice.');
    if(cmd==='import-pdf'&&options.data.destination==='draft'&&options.data.reference.trim()){
      const existing=state.invoices.find(r=>r.number.toLowerCase()===options.data.reference.trim().toLowerCase());
      if(existing&&!await confirm('Invoice number already recorded',
        existing.number+' for '+existing.buyer+' is already in the register. Only continue for a separate new invoice.','Create separate draft'))return;
    }
    if(!await safe())return;
    if(state.view==='draft')await api.persistDraft();
    if(state.view==='settings')state.settings=await invoke('get_settings');
    await launch(cmd,target,options);
    dialog.close();
  }
  return {
    render(){sidebar();service.render();},
    open,
    start(){
      service.start();
      dialog.onclose=()=>{session?.abort();dialog.replaceChildren();};
      document.addEventListener('click',async ev=>{
        const b=ev.target.closest('button');
        if(!b||state.locked||b.disabled)return;
        const {tool,go,target,recover,kind}=b.dataset;
        if(tool)return open(tool,b.dataset.id);
        if(b.hasAttribute('data-close')&&dialog.contains(b))return dialog.close();
        if(!go&&!recover)return;
        b.disabled=true;
        try{
          if(go)return await leave(go,target);
          if(!await safe()||!await confirm('Restore '+kind.toLowerCase()+'?',kind==='Receipt'?
            'Restoring this receipt changes the invoice balance. Verify the payment first.':'Return this entry to the current business?', 'Restore'))return;
          await invoke('recover_record',{seq:Number(recover)});
          await refresh();
          if(state.view==='payments')state.view='invoices';
          render();
          await open('bin');
          dialog.querySelector('.tool-body p').textContent='Restored. The entry is back in your records.';
        }catch(err){if(dialog.open)fail(err);else notify(err.message??err,true);}
        finally{b.disabled=false;}
      });
    }
  };
}
