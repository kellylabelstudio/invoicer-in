import {ratePoints,withholding,defaultRate,paymentPayload,editReceiptTds,tdsPatch} from './tds.mjs';
import {route,windowControls,connectTitlebar,paintWindowButton} from './window.mjs';
import {harbour} from './harbour.mjs';
import {workspace,toolbar,sidebarGrip,sidebarToggle} from './workspace.mjs';
import {utilitySettings} from './utilities.mjs';
import {possibleDuplicate} from './ledger.mjs';
import {expensesView, bindExpenses, expensePaise} from './expenses.mjs';
import {vendorsView, bindVendors} from './vendors.mjs';
import {dashboardView, bindDashboard, expenseSummary, inr} from './finance.mjs';
import {checkPeriod,customerStatement,statementCustomers,presetDates,rupees,summarize} from './summary.mjs';
import {summaryPdf} from './summary-pdf.mjs';
import { inPeriod, invoicePeriods, registerRows, shortDay, statusLabel, numberProblem } from './register.mjs';
import { amount, checkTemplate, clone, csvRegister, defaultTemplate, displayDate, documentPages, escapeHtml as e,
  freightTemplate, makePdf, paymentQrPayload, qrPayload, resizePaper, templateSections, toSvg, validLogo } from './document.mjs';
import { freightColumns } from './freight.mjs';
import { accentColor, accentPresets, appearanceMode, appearanceModes, displayReady, interfaceSize, interfaceSizeLabel, interfaceSizes, paintColorControls, paintDisplayControls, resetAccentColor, setAccentColor, setAppearance, setInterfaceSize, visualMode, setVisualMode, density, setDensity } from './appearance.mjs';
import { gstStates } from './gst-states.mjs';

const root = document.querySelector('#app');
const toastNode = document.querySelector('#toast');
const modal = document.querySelector('#modal');
let switching=false, pendingCommands=0;
async function invoke(command,args={}) {
  if(switching)throw Error('Switching profiles…');
  pendingCommands++;
  try {return await globalThis.__TAURI__.core.invoke(command,args)}
  finally {pendingCommands--}
}
const state = {
  view:'invoices', panel:'form', settings:{seller:{},irp:'review',driveAuto:false}, drive:{}, invoices:[], customers:[],
  filter:'', customerFilter:'', draft:null, customer:null, fromDraft:false, selected:'items', layout:null,
  page:0, zoom:false, latestPreview:0, locked:false, note:'', editorTab:'details',
  services:[], service:null, serviceFilter:'', draftServiceFilter:'', serviceFromDraft:false, payments:[], paymentInvoice:'', paymentForm:null,
  info:{}, fieldErrors:{}, issueError:'', draftRevision:0, draftSaveStatus:'saved', savedAt:null,
  splitView:localStorage.getItem('invoicer-preview-mode')!=='form', layoutUndo:[], layoutRedo:[], snap:false, layoutZoom:false
};
const emptyAmounts = () => ({lines:[],totals:{taxable:0,cgst:0,sgst:0,igst:0,cess:0,total:0}});
const emptyLine = () => ({description:'',hsn:'',quantity:'1',unit:'NOS',unitPrice:'',discount:'',gstRate:'18',cessRate:'0'});
const partyFields = [['name','Name'],['address','Address'],['address2','Address line 2'],['pan','PAN'],['gstin','GSTIN'],['state','State or UT'],['stateCode','State code'],['email','Email'],['phone','Phone']];
const text = (value) => String(value ?? '');
const search = (filter, values) => values.some(value => text(value).toLowerCase().includes(filter.trim().toLowerCase()));
const icon = name => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
const btn = (action,label,classes='',attrs='',glyph='') =>
  `<button type="button" data-action="${action}" class="${classes}" ${attrs}>${glyph ? icon(glyph) : ''}${e(label)}</button>`;
const toggle = (name,label,value) => `<label class="toggle"><input type="checkbox" name="${name}" ${value?'checked':''}><span>${e(label)}</span></label>`;
const field = (name,label,value='',type='text',attrs='') => `<label class="field ${type==='textarea'?'full':''}"><span>${e(label)}</span>${
  type==='textarea' ? `<textarea aria-label="${e(label)}" name="${name}" maxlength="5000" ${attrs} aria-invalid="${Boolean(state.fieldErrors[name])}">${e(value)}</textarea>` :
    `<input aria-label="${e(label)}" type="${type}" name="${name}" value="${e(value)}" ${attrs} aria-invalid="${Boolean(state.fieldErrors[name])}">`}${state.fieldErrors[name]?`<small class="field-error" role="alert">${e(state.fieldErrors[name])}</small>`:''}</label>`;
const select = (name,label,value,options) => `<label class="field"><span>${e(label)}</span><select aria-label="${e(label)}" name="${name}" aria-invalid="${Boolean(state.fieldErrors[name])}">${options
  .map(([key, title])=>`<option value="${e(key)}" ${value===key?'selected':''}>${e(title)}</option>`).join('')}</select>${state.fieldErrors[name]?`<small class="field-error" role="alert">${e(state.fieldErrors[name])}</small>`:''}</label>`;
const section = (title,body,actions='',id='') => `<section class="card card-pad" ${id?`id="${id}"`:''}><div class="cardhead"><h2>${title}</h2><div class="actions">${actions}</div></div>${body}</section>`;
const searchBox = (name, value, placeholder) => `<label class="search">${icon('search')}<input type="search" name="${name}" aria-label="${e(placeholder)}" placeholder="${e(placeholder)}" value="${e(value)}"></label>`;
const setByPath = (target, path, value) => {
  const names = path.split('.');
  for (const name of names.slice(0,-1)) target = target[name] ??= {};
  target[names.at(-1)] = value;
};
function notify(message, error=false) {
  toastNode.textContent = text(message);
  toastNode.classList.toggle('error',error);
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { toastNode.textContent=''; }, error?11000:4700);
}
function confirm(title, content, label='Continue') {
  modal.querySelector('h2').textContent=title;
  modal.querySelector('p').textContent=content;
  modal.querySelector('[value=confirm]').textContent=label;
  modal.returnValue='cancel';
  modal.showModal();
  return new Promise(resolve => modal.addEventListener('close',() => resolve(modal.returnValue==='confirm'),{once:true}));
}
function today() {
  const now = new Date();
  return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
}
function activeTemplate() { return state.settings.template ?? freightTemplate; }
const paymentFields = [['holder','Account holder'],['bank','Bank name'],['account','Account number'],['ifsc','IFSC'],['branch','Branch (optional)']];
function invoiceSnapshot() {
  const d=clone(state.draft);
  const editing=Boolean(d.editRecord);
  delete d.editRecord;
  if(!d.includeDriveQr)delete d.driveQrLink;
  if(!editing || !d.seller) d.seller=clone(state.settings.seller);
  d.printDate=today();
  if(d.includePayment) {
    const method=d.paymentMethod??'bank';
    const details=editing && d.payment?.method===method ? d.payment : state.settings.payment;
    d.payment={...clone(details??{}),method};
  } else delete d.payment;
  return d;
}
function rememberLayout(previous = state.layout) {
  state.layoutUndo.push(clone(previous));
  if(state.layoutUndo.length>35)state.layoutUndo.shift();
  state.layoutRedo=[];
}
function loadLayout(template) {
  rememberLayout();
  state.layout=clone(template);
  if(!state.layout.blocks[state.selected]) state.selected='items';
  render();
}
function heading(title,subtitle,actions='',eyebrow='Workspace') {
  const header=title===panelTitle() && !['draft','payments'].includes(state.view)?'':
    `<span class="eyebrow">${eyebrow}</span><h1>${title}</h1>`;
  return `<header class="pagehead"><div>${header}<p>${subtitle}</p></div><div class="actions">${actions}</div></header>`;
}
function panelTitle() {
  return {dashboard:'Dashboard',vendors:'Vendors',invoices:'Invoices',expenses:'Expenses',draft:'Invoice editor',customers:'Customers',contact:'Customer details',layout:'Layout editor',settings:'Settings',services:'Services',service:'Service details',payments:'Payments',report:'Report',help:'Help & about'}[state.view];
}
function appearanceControls(compact=false) {
  return `<div class="theme-switch ${compact?'compact':''}" role="group" aria-label="Appearance">${appearanceModes.map(([mode,label,glyph])=>
    `<button type="button" data-action="appearance" data-appearance="${mode}" aria-label="${label}" title="${label}" aria-pressed="${mode===appearanceMode()}">${icon(glyph)}${compact?'':`<span>${label}</span>`}</button>`).join('')}</div>`;
}
function accentControls(theme) {
  const name=theme==='light'?'Light':'Dark';
  return `<section class="accent-card"><div class="accent-title">${icon(theme==='light'?'sun':'moon')}<h3>${name} mode accent</h3>${btn('accent-reset','Reset','subtle',`data-id="${theme}" aria-label="Reset ${name.toLowerCase()} accent"`)}</div>
    <div class="accent-preview ${theme}" data-accent-preview="${theme}"><span class="mini-invoice">${icon('invoice')}</span><span><strong>Invoice workspace</strong><small>${name} theme preview</small></span><span class="mini-action">New invoice</span></div>
    <div class="accent-swatches" role="group" aria-label="${name} accent presets">${accentPresets.map(([label,light,dark])=>{
      const color=theme==='light'?light:dark;
      return `<button type="button" data-action="accent-preset" data-theme="${theme}" data-accent-preset="${color}" aria-label="${name} ${label.toLowerCase()} accent" title="${label}" aria-pressed="${accentColor(theme)===color}" style="--swatch:${color}">${icon('check')}</button>`;
    }).join('')}</div>
    <div class="custom-color"><label class="color-picker"><input type="color" data-accent-control="${theme}" name="accentColor.${theme}" aria-label="${name} accent color" value="${accentColor(theme)}"><span>Custom color</span></label><label class="field"><span>Hex</span><input type="text" data-accent-control="${theme}" name="accentHex.${theme}" aria-label="${name} accent hex" value="${accentColor(theme)}" maxlength="7" spellcheck="false" autocomplete="off"></label></div></section>`;
}
const doc=document, q=(s,base=doc)=>base.querySelector(s), businessPanel=q('#businessPanel'), menu=q('#floatmenu');
let filterBy='All', sortKey='day', direction=-1, period='all', popOwner=null;
const currency=n=>n%100?amount(n):'₹'+(n/100).toLocaleString('en-IN');
const initial=name=>e(name.trim().split(/\s+/).map(s=>s[0]||'').slice(0,2).join('').toUpperCase());
const currentBook=()=>({name:state.settings.seller?.name?.trim()||'Your business',avatar:state.settings.profilePicture});
const businessPortrait=book=>validLogo(book.avatar)||!validLogo(state.settings.seller?.logo)?photo(book):
  '<span class="portrait supplier"><img alt="" src="'+state.settings.seller.logo+'"></span>';
const photo=book=>'<span class="portrait">'+(validLogo(book.avatar)?'<img src="'+book.avatar+'" alt="">':initial(book.name))+'</span>';
const act=(cmd,txt,glyph='',cls='',attrs='')=>'<button type="button" class="'+cls+'" data-ui="'+cmd+'" '+attrs+'>'+(glyph?icon(glyph):'')+txt+'</button>';
const labeled=(name,txt,sym,extra='')=>'<button type="button" data-action="'+name+'" aria-label="'+e(txt)+'" title="'+e(txt)+'" '+extra+'>'+icon(sym)+'</button>';
function frame(content){
 const book=currentBook(), connected=state.drive.connected;
 const nav=[['dashboard','Dashboard','dashboard'],['invoices','Invoices','invoice'],['expenses','Expenses','wallet'],['vendors','Vendors','vendor'],['customers','Customers','people'],['services','Services','box'],['report','Report','report'],['layout','Layout editor','layout'],['settings','Settings','settings'],['help','Help & about','help']];
 const navItem=([id,label,sym])=>{
    const current=state.view===id||id==='invoices'&&['draft','payments'].includes(state.view)||id==='customers'&&state.view==='contact'||id==='services'&&state.view==='service';
    return '<button type="button" data-action="nav" data-id="'+id+'" title="'+label+'" aria-label="'+label+'" '+(current?'aria-current="page"':'')+'>'+icon(sym)+'<span class="label">'+label+'</span></button>';
 };
 const main=state.view==='invoices';
 const upper= nav.some(([id])=>state.view===id)?'<h1 data-tauri-drag-region>'+panelTitle()+'</h1>':('<button class="backlink" data-action="nav" data-id="invoices">Invoices</button>'+icon('chevron')+'<strong>'+panelTitle()+'</strong>');
 const draft=state.draft&&!state.draft.editRecord;
 return '<div class="ambient" aria-hidden="true"></div><div class="shell" data-view="'+state.view+'"><aside class="sidebar" id="sidebar"><div class="brand" data-tauri-drag-region><img width="39" height="39" src="./assets/app-icon.png" alt=""><div class="brand-text"><strong>Invoicer In</strong><span>Kelly Label Studio</span></div></div>'+
 btn('new',draft?'Open draft':'Create invoice','primary sidebar-create','aria-label="'+(draft?'Open draft':'Create invoice')+'"',draft?'invoice':'plus')+
 '<nav class="nav" aria-label="Main">'+nav.slice(0,-2).map(navItem).join('')+'</nav>'+route+'<div class="lower"><nav class="nav" aria-label="Support">'+nav.slice(-2).map(navItem).join('')+'</nav><button class="profile" data-ui="profile" aria-haspopup="menu" aria-label="Switch profile · '+e(book.name)+'">'+businessPortrait(book)+'<span class="company">'+e(book.name)+'</span>'+icon('double')+'</button></div></aside>'+sidebarGrip+
 '<main class="workspace"><div class="topbar" data-tauri-drag-region>'+sidebarToggle(icon)+'<div class="trail" data-tauri-drag-region><div class="context" data-tauri-drag-region><span class="mini-title" data-tauri-drag-region>Invoicer In</span><div class="crumb-line" data-tauri-drag-region>'+upper+'</div></div>'+(main?act('dates','<span>'+e(invoicePeriods(state.invoices).get(period)||'All dates')+'</span>'+icon('down'),'date','dates'):'')+'</div>'+
 toolbar(icon)+'<div class="topbar-actions">'+act('drive',connected?'Drive connected':'Local only',connected?'okcloud':'lock','cloudstatus '+(connected?'online':''))+
 '<div class="mats"><button type="button" class="glass-toggle" data-action="toggle-glass" data-glass-toggle aria-label="Glass appearance">'+icon('sparkles')+'<span data-glass-label>Glass</span></button><button type="button" class="display-size-button" data-action="display-settings" aria-label="Adjust display size" title="Adjust display size">'+icon('scale')+'<span data-display-size></span></button></div>'+appearanceControls(true)+windowControls+'</div></div><div class="page-body">'+content+'</div></main></div>';
}
const periodRows=()=>inPeriod(state.invoices,period,today());
function filteredInvoices(){
  return registerRows(periodRows(),filterBy,state.filter,sortKey,direction);
}
function waves(){
 return '<svg preserveAspectRatio="none" viewBox="0 0 268 145" aria-hidden="true" class="waves">'+Array.from({length:34},(_,i)=>'<path d="M 34 '+(167+i*1.1)+' C 131 '+(161-i*2.6)+' 157 '+(28+i*4.1)+' 207 '+(55+i*2.4)+' S 263 '+(20+i*3.4)+' 295 '+(-40+i*2.8)+'" stroke="currentColor" stroke-width=".78" fill="none" opacity="'+(.42-i*.008)+'"/>').join('')+'</svg>';
}
function metric(type,label,sym,value,foot,decoration=''){
 return act('metric','<span class="mlabel">'+icon(sym)+label+'</span><strong class="'+(value.length>11?'wide':'')+'">'+value+'</strong><span class="mfooter">'+foot+'</span>'+decoration,'','metric '+type,'data-target="'+type+'"');
}
function invoicesView(){
 const rows=periodRows(), count=rows.length, sum=a=>a.reduce((acc,r)=>acc+r.balance,0), total=rows.reduce((a,r)=>a+r.total,0),open=rows.filter(r=>r.balance>0), late=rows.filter(r=>r.paymentStatus==='Overdue');
 const due=sum(open),pct=total?Math.round(100*(total-due)/total):0;
 const metrics=metric('billed','Total invoiced','invoice',currency(total),count+' invoice'+(count===1?'':'s')+' issued')+
 metric('received','Received','wallet',currency(total-due),'<span class="progress"><i style="width:'+pct+'%"></i></span>'+pct+'% collected')+
 metric('outstanding','Outstanding','time',currency(due),open.length+' open invoice'+(open.length===1?'':'s'))+
 metric('overdue','Overdue','flag',currency(sum(late)),late.length+' past due');
 const tabs=['All','Issued','Partial','Overdue','Paid'];
 if(filterBy==='Outstanding')tabs.splice(1,0,'Outstanding');
 return setupChecklist()+'<div class="numbers">'+harbour+waves()+metrics+'</div><section class="card register-card"><div class="regtop"><div class="regname"><h2>Invoice register</h2><span class="numcount">'+count+'</span></div><div class="query">'+searchBox('invoiceSearch',state.filter,'Search invoices')+btn('nav','Report','report-button','data-id="report"','report')+btn('register','Export CSV','export','title="Export CSV" aria-label="Export CSV"','load')+act('regmenu','','dots','quietbtn','aria-label="Register options"')+'</div></div><div class="tabrow"><nav class="tabs">'+tabs.map(id=>act('status',(id==='All'?'All invoices':id)+(id==='Overdue'?' <span class="redcount">'+late.length+'</span>':''),'','filterbutton','data-value="'+id+'" aria-pressed="'+(id===filterBy)+'"')).join('')+'</nav><button class="hint" data-action="nav" data-id="customers">'+icon('people')+state.customers.length+' saved customer'+(state.customers.length===1?'':'s')+'</button></div><div id="invoice-rows">'+invoiceRows()+'</div></section>';
}
function invoiceRows(){
  const rows=filteredInvoices();
  if(!rows.length)return '<div class="empty">'+icon('invoice')+'<h2>'+(state.invoices.length?'No matching invoices':'Your first invoice')+'</h2>'+(state.invoices.length?act('clear','Clear filters'):'<p>Start an invoice or import existing records.</p><div class="actions">'+btn('new',state.draft?'Open draft':'Create invoice','primary','','plus')+btn('import','Import from Python')+'</div>')+'</div>';
  const th=(key,label,cls='')=>'<th class="'+cls+'" '+(sortKey===key?'aria-sort="'+(direction<0?'descending':'ascending')+'"':'')+'>'+act('sort',label+(key===sortKey?icon('sort'):''),'','sorter '+(direction>0?'up':''),'data-value="'+key+'"')+'</th>';
  const customerIndex=new Map(state.customers.map((c,i)=>[c.name,i]));
  return '<div class="table-wrap"><table><thead><tr>'+th('number','Invoice')+th('buyer','Customer')+th('day','Date')+th('total','Amount','money')+th('paymentStatus','Status')+'<th class="drivecol">Drive</th><th class="qa">Actions</th></tr></thead><tbody>'+rows.map(r=>{
    const attr='data-id="'+e(r.id)+'"',cid=customerIndex.get(r.buyer)??0;
    const drive=r.driveStatus==='Uploaded'?'okcloud':!r.driveStatus?'lock':['Failed','Outdated','Paused'].includes(r.driveStatus)?'flag':'time';
    const status=statusLabel(r);
    const driveTitle=e([r.driveStatus||'Local only',r.driveMessage].filter(Boolean).join(' · '));
    return `<tr data-row="${e(r.id)}">
      <td>${btn('edit-invoice',r.number,'invoice-link',attr+' aria-label="Edit '+e(r.number)+'"','bill')}${r.legacy?'<small class="import-label">Imported</small>':''}</td>
      <td><div class="buyer"><span class="avatar c${cid%6}">${initial(r.buyer)}</span><span title="${e(r.buyer)}">${e(r.buyer)||'—'}</span></div></td>
      <td class="day">${e(shortDay(r.day))}</td>
      <td class="money">${currency(r.total)}${r.paid>0&&r.balance>0?'<small>'+currency(r.balance)+' due</small>':''}</td>
      <td><button class="paymentTag ${e(status)}" data-action="payments" ${attr} aria-label="${e(status)} · Record or review payments for ${e(r.number)}" title="Record or review payments · ${currency(r.balance)} outstanding"> ${icon(({Issued:'issued',Partial:'partial',Overdue:'overdue',Paid:'paid'})[status]||'time')}${e(status)}${icon('down')}</button></td>
      <td class="drivecol"><span class="driveicon ${drive}" title="${driveTitle}" aria-label="${driveTitle}">${r.driveStatus==='Uploaded'&&r.driveMessage?.startsWith('PDF QR ready')?'<small class="qr-ready">QR ready</small>':icon(drive)}</span></td>
      <td class="qa"><div class="rowtools">${labeled('edit-invoice','Edit '+r.number,'edit',attr)}${r.hasPdf?labeled('export','Export PDF '+r.number,'invoice',attr):''}${act('more','','dots','','aria-label="More actions for '+e(r.number)+'" '+attr)}</div></td></tr>`;
  }).join('')+'</tbody></table></div><div class="tfoot">'+rows.length+' of '+periodRows().length+' invoices<span>Total '+currency(rows.reduce((a,r)=>a+r.total,0))+'</span></div>';
}

function hidePopup(){
  if(popOwner)popOwner.setAttribute('aria-expanded','false');
  popOwner=null;menu.hidden=true;menu.replaceChildren();
}
function popup(button,content,above=false){
  if(popOwner===button){hidePopup();return}
  hidePopup();
  if(!button.isConnected)return;
  popOwner=button;button.setAttribute('aria-expanded','true');
  menu.innerHTML=content;menu.hidden=false;
  const r=button.getBoundingClientRect(),w=menu.offsetWidth,h=menu.offsetHeight;
  const top=(above&&r.top>h+8)||r.bottom+h+16>innerHeight?r.top-h-7:r.bottom+7;
  menu.style.left=Math.max(6,Math.min(innerWidth-w-7,above?r.left:r.right-w))+'px';
  menu.style.top=Math.max(6,top)+'px';
  if(button.matches(':focus-visible'))q('button',menu)?.focus({preventScroll:true});
}
function panel(title,html){
  hidePopup();
  businessPanel.innerHTML='<div class="paneltop"><h2 id="panel-title">'+e(title)+'</h2>'+act('close','','close','quietbtn','aria-label="Close"')+'</div>'+html;
  businessPanel.showModal();
}
function reportView(){
  const seller=state.settings.seller??{};
  const [from,to]=presetDates(period,today());
  return `<header class="report-heading"><p>Choose a period and preview the figures before saving a PDF.</p></header>
  <form class="card" id="summary-form">
    <div class="report-controls">
      <div class="report-format" role="radiogroup" aria-label="Report type">
        <h3>Report type</h3>
        <label class="report-pick"><input type="radio" name="kind" value="summary" checked><span><b>Invoice summary</b><small>GST, TDS, payments and balances for all customers</small></span>${icon('report')}</label>
        <label class="report-pick"><input type="radio" name="kind" value="statement"><span><b>Customer statement</b><small>Invoices and payments for one customer</small></span>${icon('people')}</label>
        <label class="report-pick"><input type="radio" name="kind" value="expenses"><span><b>Expense report</b><small>Paid out by category and payment method</small></span>${icon('wallet')}</label>
      </div>
      <div>
        <h3>Date range</h3>
        <div class="report-shortcuts">${[['month','This month'],['last','Last month'],['fy','FY to date']].map(([v,label])=>
          '<button type="button" class="subtle" data-preset="'+v+'">'+label+'</button>').join('')}</div>
        <div class="report-period">${field('from','From',from,'date','required')+field('to','To',to,'date','required')}</div>
        <small id="report-date-hint"></small>
      </div>
      <div id="statement-customer" hidden>${select('account','Customer with activity in this period','',[])}</div>
      <div id="report-category" hidden>${select('spendCategory','Expense category','',[])}</div>
      <label class="report-detail"><input type="checkbox" name="detailed" checked><span>Include details<small id="report-detail-note"></small></span></label>
      <div id="report-message" role="alert"></div>
      <button class="primary" type="submit" disabled>${icon('load')}Save PDF</button>
    </div>
    <aside class="report-side">
      <div class="sheet">
        <div class="report-profile">${validLogo(seller.logo)?'<img alt="" src="'+seller.logo+'">':''}<div><strong>${e(currentBook().name)}</strong>
          <small>${validLogo(seller.logo)?e(seller.gstin||''):'Add a logo in Settings → Supplier profile.'}</small></div></div>
        <div id="report-preview" aria-live="polite"></div>
      </div>
      <div class="report-caption">${icon('report')}Totals preview</div>
    </aside>
  </form>`;
}
function bindReport(expensePeriod){
  const now=today(),seller=state.settings.seller??{};
  const form=q('#summary-form'),fields=form.elements,preview=q('#report-preview'),message=q('#report-message');
  const save=q('[type=submit]',form),picker=fields.account;
  const category=fields.spendCategory;
  if(expensePeriod){
    fields.kind.value='expenses';
    fields.from.value=expensePeriod.from;fields.to.value=expensePeriod.to;
    if(expensePeriod.category)category.add(new Option(expensePeriod.category,expensePeriod.category));
  }
  let report=null,version=0,timer,raw=null;
  function update(){
    report=null;save.disabled=true;
    const single=fields.kind.value==='statement', spending=fields.kind.value==='expenses';
    q('#report-category').hidden=!spending;
    q('#report-date-hint').textContent=spending?'Both dates are included. Uses the date paid and the selected category. Text search is excluded.':
      'Both dates are included. Payments use the date received, even for earlier invoices.';
    q('#statement-customer').hidden=!single;
    q('#report-detail-note').textContent=spending?'Add payees, dates, references and notes. Receipt files stay out of the PDF.':single?'Add line items and GST by invoice to the transaction list.':
      'Add customer totals, GST by HSN / SAC, line items and shipment details.';
    if(!raw)return;
    message.textContent='';
    const start=fields.from.value,end=fields.to.value;
    if(spending){
      try{
        const result=expenseSummary(raw,start,end,category.value);
        if(!result.rows.length){
          preview.textContent='No expenses for these dates and category. Try a different selection.';return;
        }
        const lines=groups=>groups.map(g=>`<div class="report-line"><span>${e(g.name)} · ${g.count}</span><b>${inr(g.total)}</b></div>`).join('');
        preview.innerHTML=`<div class="sheet-title">Expense report</div>
          <div class="sheet-dates">${e(shortDay(start))} – ${e(shortDay(end))}</div>
          <div class="sheet-figure"><small>Total paid out</small><strong>${inr(result.total)}</strong>
          <small>${result.rows.length} expense${result.rows.length===1?'':'s'}</small></div>
          <div class="sheet-count">By category</div>${lines(result.categories)}
          <div class="sheet-count">By payment method</div>${lines(result.methods)}`;
        report=result;save.disabled=false;
      }catch(err){preview.replaceChildren();message.textContent=text(err.message??err);}
      return;
    }
    if(!raw.invoices.length&&!raw.receipts.length){
      preview.textContent='No saved invoices or payments in these dates. Try a wider range.';return;
    }
    if(single&&!picker.value){
      preview.textContent='Select a customer to preview their statement.';return;
    }
    try{
      const result=single?customerStatement(raw,start,end,picker.value):summarize(raw,start,end);
      const {sums:s,bills,payments,received,customer}=result;
      const pc=s.total?Math.round(100*s.paid/s.total):0;
      const stats=(key,value,emph='')=>'<div class="report-line '+emph+'"><span>'+key+'</span><b>₹'+rupees(value)+'</b></div>';
      preview.innerHTML=`<div class="sheet-title">${single?'Customer statement':'Invoice summary'}</div>
        ${single?'<div class="sheet-customer">'+e(customer.name)+'</div>':''}
        <div class="sheet-dates">${e(shortDay(start))} – ${e(shortDay(end))}</div>
        <div class="sheet-figure"><small>Total invoiced</small><strong>₹${rupees(s.total)}</strong>
        ${single?'':'<div class="sheet-progress"><div style="width:'+pc+'%"></div></div><small>'+pc+'% collected by end date</small>'}</div>
        ${stats('Total taxable amount',s.taxable)}${stats('GST',s.gst)}
        ${s.cess?stats('Cess',s.cess):''}
        ${single?'':stats('Paid by end date',s.paid)+stats('Balance at end date',s.balance,'emph')}
        ${stats('Received in period',received,'receipts emph')}
        ${stats('TDS on period receipts',result.tds)}
        <small class="report-tds-note">TDS is for reference. Only receipts reduce the balance.</small>
        <div class="sheet-count">${bills.length} invoice${bills.length===1?'':'s'} · ${payments.length} payment${payments.length===1?'':'s'}</div>
        ${single?result.activity.slice(0,3).map(({bill,payment})=>stats((bill?'Invoice ':'Payment · ')+e((bill??payment).number),bill?.total??payment.paise)).join(''):''}`;
      report=result;save.disabled=false;
    }catch(err){preview.replaceChildren();message.textContent=text(err.message??err);}
  }
  function review(delay=0){
    const current=++version,start=fields.from.value,end=fields.to.value;
    clearTimeout(timer);
    for(const b of form.querySelectorAll('[data-preset]')){
      const pair=presetDates(b.dataset.preset,now);
      b.setAttribute('aria-pressed',String(start===pair[0]&&end===pair[1]));
    }
    raw=null;picker.disabled=true;message.textContent='';preview.replaceChildren();update();
    try{checkPeriod(start,end);}catch(err){message.textContent=err.message;return;}
    const spending=fields.kind.value==='expenses';
    category.disabled=true;
    preview.textContent=spending?'Checking expenses…':'Checking invoices and payments…';
    timer=setTimeout(async()=>{
      if(!form.isConnected)return;
      try{
        if(spending){
          const rows=await invoke('list_expenses');
          if(version!==current||!form.isConnected)return;
          const currentCategory=category.value;
          const names=[...new Set(rows.map(r=>r.category))].sort((a,b)=>a.localeCompare(b,'en-IN'));
          category.replaceChildren(new Option('All categories',''));
          for(const name of names)category.add(new Option(name,name));
          if(names.includes(currentCategory))category.value=currentCategory;
          category.disabled=false;
          raw=rows;update();return;
        }
        const snapshot=await invoke('report_data',{from:start,to:end});
        if(version!==current||!form.isConnected)return;
        const customers=statementCustomers(snapshot,start,end);
        const previous=picker.value;
        picker.replaceChildren(new Option(customers.length?'Select a customer':'No customers in this period',''));
        for(const c of customers){
          const detail=c.gstin||[c.address,c.number].filter(Boolean).join(' · ');
          picker.add(new Option([c.name,detail].filter(Boolean).join(' · '),c.key));
        }
        if(customers.some(c=>c.key===previous))picker.value=previous;
        picker.disabled=!customers.length;
        raw=snapshot;update();
      }catch(err){
        if(version===current){preview.replaceChildren();message.textContent=text(err.message??err);}
      }
    },delay);
  }
  for(const button of form.querySelectorAll('[data-preset]')){
    button.onclick=()=>{
      [fields.from.value,fields.to.value]=presetDates(button.dataset.preset,now);
      review();
    };
  }
  form.oninput=ev=>{if(ev.target.type==='date')review(225);};
  form.onchange=ev=>{
    if(ev.target.name==='kind')review();
    else if(['account','spendCategory'].includes(ev.target.name))update();
  };
  form.onsubmit=async ev=>{
    ev.preventDefault();
    if(!report||state.locked)return;
    if(report.from!==fields.from.value||report.to!==fields.to.value){review();return;}
    if((fields.kind.value==='expenses')!==(report.kind==='expenses')){review();return;}
    if((report.kind==='expenses'&&category.value!==report.category)||
       (fields.kind.value==='statement')!==!!report.customer||
       (report.customer&&report.customer.key!==picker.value)){update();return;}
    state.locked=true;form.inert=true;
    const original=save.innerHTML;
    save.textContent='Preparing PDF…';message.textContent='';
    try{
      const bytes=await summaryPdf({report,seller,detailed:fields.detailed.checked,generated:today(),fontBytes:await fontBytes()});
      const customer=report.customer?[report.customer.name,report.customer.gstin||report.customer.number].filter(Boolean).join('-'):null;
      if(await invoke('export_report',{from:report.from,to:report.to,customer,expenses:report.kind==='expenses',pdf:asBase64(bytes)})){
        notify(report.kind==='expenses'?'Expense report saved.':report.customer?'Customer statement saved.':'Invoice summary saved.');
      }
    }catch(err){message.textContent=text(err.message??err);}
    finally{
      state.locked=false;form.inert=false;save.innerHTML=original;save.focus();
    }
  };
  review();
}


function filterInvoices(status) {
  filterBy=status;
  render();
}
async function switchBusiness(id,name){
  if(state.locked||switching)return;
  if(!['draft','invoices','dashboard','vendors','expenses','customers','services','help'].includes(state.view) &&
      !await confirm('Switch business?','Unsaved form changes on this page will be lost. Save them first if needed.','Switch business'))return;
  state.locked=true;
  root.inert=true;
  hidePopup();
  try {
    if(state.draft)await persistDraft();
    if(pendingCommands)throw Error('Wait for the current operation to finish, then switch profiles.');
    switching=true;
    await globalThis.__TAURI__.core.invoke('switch_profile',{id,name});
    // Recreate all in-memory state, timers and editor caches for this business.
    location.reload();
  } catch(error) {
    state.locked=false;switching=false;root.inert=false;
    notify(error.message??error,true);
  }
}

async function updatePicture(picture){
  await invoke('save_picture',{picture});
  state.settings.profilePicture=picture;
  q('.profile .portrait').outerHTML=photo(currentBook());
  businessPanel.close();
}
function picturePanel(){
  panel('Profile picture','<div class="photobox">'+photo(currentBook())+'<b>'+e(currentBook().name)+'</b></div><p>Choose a PNG or JPEG for this sidebar. Your printed invoice logo stays the same.</p><input type="file" aria-label="Profile picture" id="photoInput" accept="image/png,image/jpeg"><p id="photoError" role="alert"></p>'+act('initials','Use initials'));
  q('#photoInput').onchange=async event=>{
    const file=event.target.files[0];if(!file)return;
    try {
      if(!['image/jpeg','image/png'].includes(file.type)||file.size>5000000)throw Error('Choose a PNG or JPEG smaller than 5 MB.');
      const img=await createImageBitmap(file);
      const canvas=document.createElement('canvas');canvas.width=canvas.height=180;
      const c=canvas.getContext('2d'),side=Math.min(img.width,img.height);
      c.fillStyle='#ffffff';c.fillRect(0,0,180,180);
      c.drawImage(img,(img.width-side)/2,(img.height-side)/2,side,side,0,0,180,180);img.close();
      if(businessPanel.open&&event.target.isConnected)await updatePicture(canvas.toDataURL('image/jpeg',.88));
    } catch(error){if(q('#photoError'))q('#photoError').textContent=error.message??String(error)}
  };
}
function addBusiness(){
  panel('Add a business','<p>This profile starts with its own invoices, customers, numbering and Drive connection. Back up each profile separately.</p><form id="addProfile"><label class="field">Business name<input name="org" maxlength="100" required autocomplete="off"></label><button class="primary">Create and switch</button></form>');
  q('[name=org]').focus();
  q('#addProfile').onsubmit=event=>{
    event.preventDefault();
    const name=q('[name=org]').value.trim();if(!name)return;
    businessPanel.close();switchBusiness(null,name).catch(error=>notify(error.message??error,true));
  };
}

async function uiClick(ev){
  const button=ev.target.closest('button'),cmd=button?.dataset.ui,value=button?.dataset.value,id=button?.dataset.id;
  if(!menu.hidden&&!menu.contains(ev.target)&&!popOwner?.contains(ev.target))hidePopup();
  if(state.locked||switching)return;
  if(!button){
    const row=ev.target.closest('tr[data-row]');
    if(row&&!window.getSelection().toString())q('.invoice-link',row).click();
    return;
  }
  if(!cmd)return;
  if(cmd==='close'){businessPanel.close();return}
  if(cmd==='profile'){
    const {active,items}=await invoke('list_profiles');
    popup(button,'<strong class="menuhead">Business profiles</strong>'+items.map(p=>
      act('switch',photo(p.id===active?currentBook():p)+'<span>'+e(p.name)+'</span>'+(p.id===active?icon('check'):''),'','pickprofile','data-id="'+e(p.id)+'" title="'+e(p.name)+'" '+(p.id===active?'aria-current="true"':''))).join('')+'<hr>'+act('add','Add profile','plus')+act('photo','Change picture','edit'),true);
  } else if(cmd==='photo')picturePanel();
  else if(cmd==='initials')await updatePicture(null);
  else if(cmd==='switch'){
    if(button.hasAttribute('aria-current'))return hidePopup();
    await switchBusiness(id,null);
  } else if(cmd==='add')addBusiness();
  else if(cmd==='status')filterInvoices(value);
  else if(cmd==='metric'){
    if(button.dataset.target==='received'){
      const payments=periodRows().filter(r=>r.paid>0);
      panel('Payments received','<p>Payments against invoices in the selected period, including partial payments.</p><div class="steps">'+(payments.map(r=>'<p class="payline">'+e(r.number)+' · '+e(r.buyer)+' <strong>'+currency(r.paid)+'</strong></p>').join('')||'<p>No payments recorded yet.</p>')+'</div>');
    } else {
      state.filter='';
      filterInvoices(({billed:'All',outstanding:'Outstanding',overdue:'Overdue'})[button.dataset.target]);
    }
  } else if(cmd==='clear'){state.filter='';period='all';filterInvoices('All')}
  else if(cmd==='dates'){
    popup(button,'<strong class="menuhead">Invoice date</strong>'+[...invoicePeriods(state.invoices)].map(([key,label])=>act('period',e(label),key===period?'check':'date','','data-value="'+e(key)+'"')).join(''));
  } else if(cmd==='period'){period=value;render()}
  else if(cmd==='sort'){
    direction=sortKey===value?-direction:1;sortKey=value;
    q('#invoice-rows').innerHTML=invoiceRows();
    q('.sorter[data-value="'+value+'"]')?.focus({preventScroll:true});
  } else if(cmd==='drive'){
    const rows=state.invoices;
    popup(button,'<strong class="menuhead">Google Drive</strong><p>'+(state.drive.connected?rows.filter(r=>r.driveStatus==='Uploaded').length+' uploaded · '+rows.filter(r=>['Queued','Uploading','Retrying'].includes(r.driveStatus)).length+' pending':'Keep issued invoice PDFs in your Google Drive.')+'</p>'+(state.drive.connected?'':btn('connect','Connect Google Drive','primary','','cloud'))+btn('nav','Settings','', 'data-id="settings"','settings'));
  } else if(cmd==='regmenu'){
    popup(button,btn('nav','Saved customers','','data-id="customers"','people')+btn('nav','Saved services','','data-id="services"','box')+btn('nav','Layout editor','','data-id="layout"','layout')+'<hr>'+btn('import','Import from Python','','','load'));
  } else if(cmd==='more'){
    const attr='data-id="'+e(id)+'"',r=state.invoices.find(row=>row.id===id);
    if(!r)return;
    const status=r.driveStatus;
    const driveActions=status==='Uploaded'?btn('copy-link','Drive link','',attr,'cloud')+btn('share-link','Share','',attr,'people'):
      ['Failed','Retrying','Paused','Outdated'].includes(status)?btn('retry',status==='Outdated'?'Update Drive PDF':'Retry upload','',attr,'cloud'):'';
    popup(button,btn('edit-invoice','Edit invoice','',attr,'edit')+btn('payments','Payments & TDS','',attr,'coins')+
      (r.hasPdf?btn('export','Export PDF','',attr,'load'):'')+btn('duplicate','Duplicate','',attr,'copy')+btn('whatsapp','WhatsApp…','',attr,'people')+
      (status?'<hr><p>'+e(status)+(r.driveMessage?' · '+e(r.driveMessage):'')+'</p>'+driveActions:''));
  }
}
doc.addEventListener('click',ev=>uiClick(ev).catch(err=>notify(err.message??err,true)));
doc.addEventListener('keydown',ev=>{
  if(ev.key==='Escape'&&!menu.hidden){const owner=popOwner;hidePopup();owner?.focus()}
});
window.addEventListener('resize',hidePopup);
doc.addEventListener('scroll',ev=>{if(!menu.contains(ev.target))hidePopup()},true);

function placeOfSupply(draft) {
  const code = draft.placeOfSupplyCode ?? '';
  const options = [['','Select state or union territory'], ...[...gstStates].map(([id,name])=>[id,`${name} · ${id}`])];
  if(code && !gstStates.has(code)) options.push([code, `${draft.placeOfSupply || 'Saved place of supply'} · ${code}`]);
  return select('placeOfSupplyCode','Place of supply',code,options);
}
function partyGrid(prefix,data={}) {
  return `<div class="grid">${partyFields.map(([key,label]) => field(`${prefix}.${key}`,label,data[key],key==='address'?'textarea':key==='email'?'email':key==='phone'?'tel':'text',key==='stateCode'?'maxlength="2" inputmode="numeric"':'maxlength="250"')).join('')}</div>`;
}
function lines(d) {
  const columns = [['code','Item code'],['description','Description','double'],['hsn','HSN / SAC','double'],['quantity','Quantity'],['unit','Unit / UQC'],
    ['unitPrice','Unit price (₹)'],['discount','Discount (₹)'],['gstRate','Total GST %'],['cessRate','Cess %']];
  return `<div class="items">${d.items.map((item,index)=>`<article class="item"><div class="item-head"><h3>Item ${index+1}</h3>
    ${btn('save-line-service','Save to catalogue','subtle',`data-id="${index}"`)}${btn('remove-item','Remove','subtle danger',`data-id="${index}" ${d.items.length===1?'disabled':''}`)}</div>
    <div class="grid">${columns.map(([key,label,cls])=>`<div class="${cls??''}">${field(`items.${index}.${key}`,label,item[key],'text',
      ['code','description','hsn','unit'].includes(key)?'maxlength="220"':'inputmode="decimal" maxlength="18"')}</div>`).join('')}</div></article>`).join('')}</div>`;
}
function draftView() {
  const d=state.draft;
  const customerOptions = [['','Choose a saved customer'],...state.customers.filter(c=>search(state.draftSearch??'',[c.name,c.billing?.gstin,c.email,c.phone]))
    .map(c=>[c.id,`${c.name}${c.billing?.gstin?' · '+c.billing.gstin:''}`])];
  const shipmentFields = [['order','Order no.'],['orderDate','Order date'],['journey','Journey no.'],['origin','From'],['destination','To'],['container','Container no.'],
    ['containerSize','Container size (FT)'],['containerType','Container type'],['containerStatus','Container status (L/E)']];
  const buyerActions=btn('from-draft','Save as customer','subtle');
  const previewBtn=(id,label)=>btn('panel',label,'',`data-id="${id}" aria-pressed="${state.panel===id}"`);
  const editorTabs=[['details','Details'],['customer','Customer'],['items','Line items'],['notes','Notes']];
  const editing=d.editRecord;
  const registered=state.invoices.find(row=>row.id===editing?.id);
  const originalNumber=registered?.number;
  const protectedNumber=!!(editing&&(editing.irpLocked||d.irn||d.signedQr));
  const canEdit=!editing || (!protectedNumber&&(state.editNumber||d.number!==originalNumber));
  const numberAction=!editing?btn('next-number','Get next number','subtle'):
    protectedNumber?'<small>Number locked · IRP</small>':
    btn(canEdit?'reset-number':'change-number',canEdit?'Keep original':'Change number','subtle','','edit');
  const versions=editing?.revision ? Array.from({length:editing.revision},(_,i)=>
    `<option value="${i}">Version ${i+1}</option>`).reverse().join('') : '';
  const tabs=editorTabs.map(([key,label])=>btn('editor-tab',label,'subtle',`data-id="${key}" aria-pressed="${state.editorTab===key}"`)).join('');
  const hide=key=>state.editorTab===key?'':'hidden';
  return heading(editing?'Edit invoice':'Invoice editor',editing?'Save changes to update this entry in the register.':'Add your invoice details, choose a customer and review the PDF.','',`${editing?'Registered invoice':'Draft'} · ${e(originalNumber??d.number)}`)+
    (versions?`<div class="actions"><label>Previous PDFs <select name="previousVersion">${versions}</select></label>${btn('export-version','Export selected PDF')}</div>`:'')+
    `${state.issueError?`<p id="draft-error" class="notice error" role="alert">${e(state.issueError)}</p>`:''}<div class="editor-command"><div class="segment" aria-label="Editor view">${previewBtn('form','Form')}${previewBtn('preview','Preview')}</div>
      <div class="actions">${state.panel==='form'?btn('preview-mode',state.splitView?'Hide live preview':'Show live preview','preview-mode','','layout'):''}${`<span id="draft-save-status" class="save-status" role="status">${draftStatusText()}</span>`+btn('save-draft','Save draft','','','save')}${btn('discard','Discard draft','subtle danger')}${btn('issue',editing?'Save changes':'Issue invoice','primary',state.locked?'disabled':'','save')}</div></div>
    <div class="editor" data-panel="${state.panel}" data-preview="${state.splitView?'split':'form'}"><div class="pane form panel-list" id="draft-form">
    <nav class="editor-tabs" aria-label="Invoice sections">${tabs}</nav><div class="panel-list" ${hide('details')}>
    ${!state.settings.seller?.gstin?`<p class="notice">Set up your supplier GSTIN and address in Settings before issuing your first invoice.</p>`:''}
    ${section('Invoice details',`<div class="grid">${field('number','Invoice number',d.number,'text',canEdit?'maxlength="16" autocomplete="off"':'readonly')+field('date','Invoice date',d.date,'date')+
      field('dueDate','Payment due date (optional)',d.dueDate,'date')+placeOfSupply(d)+
      select('regime','India GST treatment',d.regime,[['split','CGST + SGST'],['utgst','CGST + UTGST'],['igst','IGST']])+
      toggle('reverseCharge','Reverse charge applies',d.reverseCharge)}</div>`,numberAction)}
    <p id="number-hint" role="status" class="number-hint" ${canEdit?'':'hidden'}>${e(numberProblem(d,state.invoices)||(editing?'Original number · '+originalNumber:'Enter a custom number or get the next INV number.'))}</p>
    ${section('Shipment details',`<div class="grid">${shipmentFields.map(([key,label])=>field(key,label,d[key],key==='orderDate'?'date':'text')).join('')}</div>`)}
    </div><div class="panel-list" ${hide('customer')}>
    ${section('Buyer',`<div class="customer-lookup"><div class="grid">${searchBox('draftCustomerSearch',state.draftSearch??'','Find by name or GSTIN')}
      ${btn('apply-customer','Use customer','subtle')}</div><div id="draft-customer-list">${select('customerId','Saved customer',d.customerId,customerOptions)}</div></div>
      ${partyGrid('buyer',d.buyer)}`,buyerActions)}
    ${section('Shipping / dispatch',partyGrid('ship',d.ship),btn('same-address','Copy billing address','subtle'))}
    </div><div class="panel-list" ${hide('items')}>
    ${section('Line items',servicePicker()+'<p class="muted">Enter the combined GST rate. For CGST + SGST, 18% splits into 9% each. Cess is separate.</p>'+lines(d),btn('add-item','Add line','','','plus'))}</div><div class="panel-list" ${hide('notes')}>
    ${section('Notes and payment',`<div class="grid">${field('paymentTerms','Payment terms',d.paymentTerms)+field('insurance','Insurance by',d.insurance)+
      field('transactionType','Transaction type',d.transactionType)+field('notes','Notes',d.notes,'textarea')}</div>
      <div class="payment-choice">${toggle('includePayment','Print a payment QR on this invoice',d.includePayment)}${select('paymentMethod','Payment QR type',d.paymentMethod??'bank',[['upi','UPI · scan to pay'],['bank','Bank transfer details']])}</div>
      <p class="muted">Add your payment details in Settings. UPI payments are recorded after you confirm receipt.</p>`)}
    ${section('Digital copy',`${toggle('includeDriveQr','Print a QR to open the invoice PDF',d.includeDriveQr)}
      <p class="muted">${state.drive.connected?'Drive creates the link when you save. Anyone with the link can view this PDF, including any printed payment details.':'Connect Google Drive in Settings before using this option.'} Wait for QR ready before sending the invoice.</p>
      ${editing&&registered?.driveId?'<p class="muted">Edits update the same Drive file when uploaded. Turning off the QR does not revoke earlier links. Use Restricted in Drive to stop sharing.</p>':''}`)}
    ${(state.settings.irp==='external'||d.irn)?section('IRP response',`<p class="notice">For applicable invoices, obtain the IRN and signed QR from your external Invoice Registration Portal workflow.</p><div class="grid">${
      field('irn','Invoice Reference Number',d.irn,'text','maxlength="64"')+field('signedQr','Signed QR text',d.signedQr,'textarea')}</div>`):''}
    </div></div><section class="card preview pane"><div class="preview-head"><h2>Print preview</h2><div class="actions">${btn('prev-page','‹','square','aria-label="Previous page"')}
      <span id="page-label" class="muted">1 / 1</span>${btn('next-page','›','square','aria-label="Next page"')}${btn('zoom',state.zoom?'Fit':'100%','','aria-label="Change preview zoom"')}</div></div>
    <div id="preview-paper" class="paper-wrap ${state.zoom?'zoomed':''}"></div><p id="preview-error" class="paper-error" hidden></p>
    <div class="totalsbar"><span class="muted">Invoice total</span><strong id="preview-total">${amount(0)}</strong></div></section></div>`;
}
function customerRows() {
  const results = state.customers.filter(c=>search(state.customerFilter,[c.name,c.billing?.gstin,c.billing?.address,c.email,c.phone]));
  if (!results.length) return `<div class="empty">${icon('people')}<h2>${state.customerFilter?'No matching customers':'No saved customers yet'}</h2>
    <p>Save billing and shipping details once, then fill them in from any new invoice.</p></div>`;
  return `<div class="table-wrap"><table><thead><tr><th>Customer</th><th>GSTIN</th><th>Contact</th><th>Actions</th></tr></thead><tbody>${results.map(c=> {
    const attr=`data-id="${e(c.id)}"`;
    return `<tr><td><strong>${e(c.name)}</strong><br><small>${e(c.billing?.state)}</small></td><td>${e(c.billing?.gstin)||'—'}</td>
      <td>${e(c.email||c.billing?.email||c.phone||c.billing?.phone)||'—'}</td><td><div class="actions">${btn('edit-customer','Edit','',attr)}${btn('remove-customer','Delete','subtle danger',attr)}</div></td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function customersView() {
  return heading('Customers','Manage contacts and their default billing and shipping details.','<button type="button" data-tool="balances">Outstanding</button>'+btn('new-customer','New customer','primary','','plus'),'Address book')+
    `<section class="card"><div class="listbar">${searchBox('customerSearch',state.customerFilter,'Search customers')}</div><div id="customer-rows">${customerRows()}</div></section>`;
}
function contactView() {
  const c=state.customer;
  return heading(c.id?'Edit customer':'New customer','Changes apply when you select this customer on a future invoice.',
    btn('cancel-customer','Cancel')+btn('save-customer','Save customer','primary','','save'),'Address book')+
    `<div id="contact-form" class="panel-list">${section('Customer contact',`<div class="grid three">${field('name','Display name',c.name)+
      field('email','Email',c.email,'email')+field('phone','Phone',c.phone,'tel')}</div>`)}
    ${section('Payment preferences',`<div class="grid">${field('tdsRate','Default TDS (%)',c.tdsRate,'text','inputmode="decimal" maxlength="6" placeholder="Optional"')}<p class="muted">Applies to the amount received on each new payment. Leave blank for manual entry. You can override it without changing this default.</p></div>`)}
    ${section('Billing details',partyGrid('billing',c.billing))}
    ${section('Default shipping details',partyGrid('shipping',c.shipping),btn('copy-customer-address','Copy billing details','subtle'))}</div>`;
}
function layoutView() {
  const template=state.layout;
  const item=template.blocks[state.selected];
  const choices=[['freight','Freight · SSKT layout'],['standard','Standard · A4 landscape'],
    ...Object.entries(state.settings.savedTemplates ?? {}).map(([key,value])=>[key,value.name])];
  const nums=[['x','Left'],['y','Top'],['w','Width'],['h','Height'],['size','Font size']];
  return heading('PDF layout editor','Move or resize fields on the page. Use the inspector for exact measurements and column widths.',
    btn('layout-undo','Undo','',state.layoutUndo.length?'':'disabled')+btn('layout-redo','Redo','',state.layoutRedo.length?'':'disabled')+btn('layout-snap',state.snap?'Grid on':'Grid off')+btn('save-layout','Save layout','primary','','save'),'Print design')+
    `<div class="layout-work"><section class="card"><div class="preview-head"><h2>Template preview</h2><div class="actions"><span class="pill">Sample data</span>${btn('layout-zoom',state.layoutZoom?'Fit':'100%')}</div></div>
      <div id="layout-stage" class="paper-wrap layout-stage ${state.layoutZoom?'zoomed':''}" aria-label="Draggable invoice preview"></div><p id="layout-error" class="paper-error" hidden></p></section>
    <div class="layout-properties">${section('Templates',`<div class="panel-list">
    ${select('layoutPreset','Load a template','',[['','Select template'],...choices])}
    ${field('templateName','Save a named copy',state.layoutName || '','text','maxlength="60"')}
    <div class="actions">${btn('save-layout-copy','Save copy')}</div></div>`)}<section class="card card-pad" id="paper-settings"><div class="cardhead"><h2>Paper</h2></div><div class="grid">
      ${field('width','Width (pt)',template.width,'number','min="300" max="1800" step="0.01"')+field('height','Height (pt)',template.height,'number','min="300" max="1800" step="0.01"')}</div>
      <div class="actions">${btn('resize-paper','Apply')}${btn('a4-landscape','A4 landscape','subtle')}</div></section>
    <section class="card card-pad" id="block-settings"><div class="cardhead"><h2>Section properties</h2></div>
      <div class="panel-list">${select('section','Section',state.selected,templateSections(template).map(key=>[key,template.blocks[key].label||key]))}
      <div class="grid">${field('label','Label',item.label,'text','maxlength="70"')+
      nums.map(([key,label])=>field(key,label,item[key],'number','min="0" max="1800" step="0.1"')).join('')+
      select('align','Text alignment',item.align??'left',[['left','Left'],['center','Center'],['right','Right']])+
      field('color',state.selected.endsWith('Rule')?'Rule color':'Text color',item.color,'color')+toggle('border',state.selected.endsWith('Rule')?'Show rule':'Show border',item.border)}</div></div></section>
    ${template.kind==='freight'&&state.selected==='items'?`<section class="card card-pad" id="column-settings"><div class="cardhead"><h2>Column proportions</h2></div>
      <div class="grid">${freightColumns.map(([key,label,ratio])=>field(key,label,template.columns?.[key]??(ratio*100).toFixed(1),'number','min="2" max="60" step="0.1"')).join('')}</div></section>`:''}
    </div></div>`;
}
async function refreshCloudInfo(){
  const node=q('#cloud-last');
  if(!node)return;
  try{
    const info=await invoke('cloud_info');
    if(!node.isConnected)return;
    node.textContent='Last successful Drive backup · '+(info.last?new Date(info.last).toLocaleString():'None from this workspace yet');
    if(info.error)node.textContent+=' · '+info.error;
    const count=q('#cloud-count');
    count.textContent=`${info.uploaded} uploaded · ${info.pending} pending · ${info.failed} need attention · ${info.local} local only · ${info.missing} without PDFs`;
    if(info.issue)count.textContent+=' · '+info.issue;
  }catch(err){node.textContent=text(err.message??err);}
}

async function cloudAction(action,id,button){
  const message=q('#cloud-progress'),history=q('#cloud-history');
  if(!message||!history||state.locked)return;
  if(action==='restore'&&!await confirm('Replace '+currentBook().name+'?',
    'Restore '+button.dataset.filename+' from this Google account? This replaces the active workspace and discards unsaved settings. A local safety copy will be saved first. Automatic uploads and daily backups will pause.','Restore workspace'))return;
  if(action==='backup'&&!await confirm('Back up this workspace?',
    'Upload saved records, including expenses, vendors and receipt attachments, and settings for '+currentBook().name+' to '+(state.drive.email||'the connected Google account')+'? The database has no app-level encryption.','Back up now'))return;
  state.locked=true;
  const form=q('#settings-form');
  form.inert=true;
  message.textContent=({backup:'Uploading and checking the workspace…',queue:'Checking saved PDFs…',history:'Loading backup history…',restore:'Checking the backup and saving a safety copy…'})[action];
  try{
    if(action==='restore'||action==='backup')await persistDraft();
    const result=await invoke('cloud_action',{action,id:id||''});
    if(action==='queue'){
      message.textContent=`${result.queued} queued. ${result.missing} without saved PDFs. ${result.other} linked to another account. Keep this business open to finish uploads.`;
    }else if(action==='backup'){
      message.textContent='Workspace backup verified and saved in Drive.';
      history.replaceChildren();
    }else if(action==='history'){
      message.textContent=result.length?'Private backups for this Google account. Check the business name before restoring.':'No private backups found for this Google account and app.';
      history.innerHTML=result.map(item=>`<div class="cloud-version"><div><strong>${e(item.name)}</strong><small>${e(new Date(item.createdTime).toLocaleString())} · ${Math.ceil(Number(item.size)/1024).toLocaleString()} KB</small></div>
        ${btn('cloud-restore','Restore','subtle','data-id="'+e(item.id)+'" data-filename="'+e(item.name)+'"')}</div>`).join('');
    }else if(action==='restore'){
      state.draft=null;
      state.note='Drive backup restored. Previous workspace saved at '+result.safety;
      await refresh();state.draft=await invoke('get_draft');
      state.view='help';render();notify('Workspace restored. Automatic backups paused.');
    }
  }catch(err){message.textContent=text(err.message??err);}
  finally{state.locked=false;form.inert=false;await refreshCloudInfo();}
}

function settingsView() {
  const s=state.settings;
  const connected=state.drive.connected;
  return heading('Settings','Manage your business details, GST and desktop preferences.',
    btn('save-settings','Save settings','primary','','save'),'Workspace preferences')+
    `<div id="settings-form" class="panel-list">${setupChecklist(true)}
    ${section('Appearance',`<div class="appearance-setting"><div><h3>Theme</h3><p class="muted">Use the computer to follow Windows, the sun for Light, or the moon for Dark.</p></div>${appearanceControls()}</div>
    <div class="material-choices" role="group" aria-label="Window style">${[['beautiful','Glass','Frosted panels, depth and Windows background blur.'],['performance','Performance','Opaque surfaces, fewer effects and minimal motion.']].map(([value,title,caption])=>
      `<button type="button" data-action="material-mode" data-material-mode="${value}" class="material-choice ${value}" aria-pressed="${visualMode()===value}"><span class="material-sample"><i></i><i></i><i></i></span><span><strong>${title}</strong><small>${caption}</small></span><span class="material-check">${icon('check')}</span></button>`).join('')}</div>
    <p class="muted material-note">Windows background blur is available on supported Windows 11 systems. Frosted app panels work on other systems. Windows accessibility preferences are respected.</p>
    <div class="accent-grid">${accentControls('light')}${accentControls('dark')}</div><p class="muted appearance-note">Each theme remembers its own accent. Changes save automatically on this PC and leave printed invoices unchanged.</p>
    <div class="appearance-setting"><div class="display-description"><h3>Smart sizing ✨</h3><p class="muted" data-display-hint></p><small>Your choice is remembered on this PC. Invoice print size stays the same.</small></div>${
      select('interfaceSize','Interface size',interfaceSize(),interfaceSizes.map(value=>[value,value==='smart'?'Smart ✨ (recommended)':`${value}%`]))}</div>
    <div class="grid preference-grid">${select('density','Spacing',density(),[['comfortable','Comfortable'],['compact','Compact']])}</div>`, '', 'settings-appearance')}
    ${section('Supplier profile',partyGrid('seller',s.seller)+`<div class="grid">${field('seller.tagline','Tagline',s.seller?.tagline)+field('seller.website','Website',s.seller?.website)}
    <label class="field"><span>Logo (PNG or JPEG)</span><input type="file" name="logo" accept="image/png,image/jpeg"></label></div>
    <div class="swatch">${validLogo(s.seller?.logo)?`<img src="${s.seller.logo}" alt="Supplier logo">${btn('remove-logo','Remove logo','subtle')}`:''}</div>`)}
    ${section('India GST e-invoicing',`<div class="grid">${select('irp','Invoice Registration Portal (IRP)',s.irp,[
      ['review','Choose before issuing'],['notRequired','IRP registration does not apply to this workflow'],['external','Bring IRN and signed QR from my IRP workflow']
    ])}</div><p class="muted">Confirm applicability for your business and transactions. The app accepts the official response details you provide.</p>`)}
    ${section('UPI payments',`<p class="muted">Use the UPI ID from your business’s payment app. Check the recipient in your UPI app before sharing an invoice.</p><div class="grid">${field('payment.upiId','Business UPI ID',s.payment?.upiId,'text','placeholder="business@bank" maxlength="320"')+field('payment.upiName','Payee name',s.payment?.upiName,'text','maxlength="100"')}</div>`, '', 'settings-upi')}
    ${section('Bank transfer QR',`<p class="notice">Optional. These details are stored on this PC and printed only when you enable the bank QR on an invoice.</p>
      <div class="grid">${paymentFields.map(([key,label])=>field('payment.'+key,label,s.payment?.[key],'text',key==='account'?'inputmode="numeric" maxlength="40" autocomplete="off"':'maxlength="75" autocomplete="off"')).join('')}</div>`)}
    ${section('Google Drive · Backup & Sync',`<div class="meta-line"><p>${connected?`Connected${state.drive.email?' as '+e(state.drive.email):''}.`:state.drive.configured?'Choose your Google account and allow access to files created by Invoicer In.':'Set up this PC once using a Google Desktop app JSON file. No AI Studio key needed.'}</p>
      <span class="tag ${connected?'ok':''}">${connected?'Connected':'Disconnected'}</span></div>
      <p class="muted">Drive access expires after seven days if the Google project is in Testing. Once your project owner publishes it in Google Auth Platform → Audience, reconnect with the same account.</p>
      ${connected?`<p class="notice">Uploads are private by default. Choose a PDF QR in Notes or Share on an individual invoice to allow link viewers.</p>
        ${toggle('driveAuto','Automatic invoice uploads · existing and new PDFs',s.driveAuto)}
        ${toggle('driveDaily','Back up this workspace daily',s.driveDaily)}
        <p class="muted">Save settings to apply both switches. Daily backups include expenses, vendors and receipt files. They run when this business is open and online. Copies stay in Drive until you remove them.</p>
        <div class="cloud-tools">
          <div><strong>Invoice PDFs</strong><p id="cloud-count" class="muted"></p><p class="muted">Upload saved PDFs by financial year and month. Existing uploads stay in place. Failed, paused and outdated PDFs for this account are retried.</p>
            ${btn('cloud-queue','Back up existing invoices','','','cloud')}</div>
          <div><strong>Full workspace</strong><p class="muted">Includes saved invoices, drafts, customers, services, payments, TDS and settings. No app-level encryption. Keep the folder private.</p>
          <div class="actions">${btn('cloud-backup','Back up now','primary','','cloud')}${btn('cloud-history','Backup history')}</div>
          <p id="cloud-last" class="muted"></p></div>
        </div>
        <div id="cloud-progress" role="status"></div>
        <div id="cloud-history"></div>`:
        `<details id="drive-form" ${state.drive.configured?'':'open'}><summary>${state.drive.configured?'Change desktop app registration':'One-time setup'}</summary>
         <p class="muted">If Google says this app has not completed verification, the project owner can add your sign-in email in Google Auth Platform → Audience → Test users for a testing project. Use the Desktop app JSON from Google Cloud. After sign-in, Windows remembers this app registration across business profiles. Each account signs in separately.</p>
         <label class="field"><span>Desktop app JSON</span><input type="file" name="driveCredentials" accept=".json,application/json"></label>
         <details><summary>Enter credentials manually</summary><div class="grid">${field('clientId','Desktop OAuth client ID','','text','autocomplete="off"')+
           field('clientSecret','Desktop OAuth client secret','','password','autocomplete="off"')}</div></details></details>
           <p class="muted">Choose Connect &amp; upload to automatically send all saved and future invoice PDFs to the selected account. Full workspace backups are separate.</p>`}`,
      connected?btn('connect','Reconnect','','data-id="refresh"','cloud')+btn('disconnect','Disconnect','subtle'):btn('connect','Connect Google Drive','','','cloud')+btn('connect','Connect & upload','primary','data-id="upload"','cloud'),'drive-settings')}
    ${utilitySettings(section)}
    ${section('Local data',`<p class="muted">Import your Python invoice and customer history or create a copy of this workspace database.</p>
    ${state.note?`<p class="notice">${e(state.note)}</p>`:''}`,btn('import','Import from Python')+btn('backup','Create backup')+btn('restore','Restore backup','subtle'))}
    </div>`;
}
function openExpense(vendorId=null) {
  if(!toastNode.classList.contains('error'))toastNode.textContent='';
  state.view='expenses';state.fieldErrors={};render({startExpense:{vendorId}});
}
function openReport(from,to,category='') {
  state.view='report';state.fieldErrors={};render({expensePeriod:{from,to,category}});
}
function render(options={}) {
  hidePopup();
  if(root.querySelector('.shell')?.dataset.view!==state.view)window.scrollTo(0,0);
  if(state.view==='invoices'&&period!=='all'&&!invoicePeriods(state.invoices).has(period))period='all';
  root.innerHTML = frame({dashboard:()=>dashboardView(icon,today()),vendors:()=>vendorsView(icon),invoices:invoicesView,expenses:()=>expensesView(icon,waves),draft:draftView,customers:customersView,contact:contactView,layout:layoutView,settings:settingsView,services:servicesView,service:serviceView,payments:paymentsView,report:reportView,help:helpView}[state.view]());
  paintWindowButton();
  if(state.view==='payments')showTds();
  if(state.view==='settings')refreshCloudInfo();
  if(state.view==='report')bindReport(options.expensePeriod);
  if(state.view==='dashboard')bindDashboard(q('#dashboard'),{today,invoke,icon,openExpense,openReport,invoices:state.invoices});
  if(state.view==='vendors')bindVendors(q('#vendors'),{invoke,icon,state,notify,confirm,openExpense,startVendor:options.startVendor}).catch(err=>notify(err.message??err,true));
  if(state.view==='expenses')bindExpenses(q('#expenses'),{invoke,icon,today,confirm,state,asBase64,openReport,startExpense:options.startExpense}).catch(err=>notify(err.message??err,true));
  tools.render();
  paintDisplayControls();
  paintColorControls();
  if(state.view==='draft') preview();
  if(state.view==='layout') layoutPreview();
}
function example() {
  return {
    number:'INV-0042',date:'2026-11-04',seller:{name:'Example Freight Studio',address:'12 Sample Lane, Pune 411001',gstin:'27ABCDE1234F1Z5'},
    buyer:{name:'Harbour Demo Works',address:'41 Sample Road, Mumbai 400001',state:'Maharashtra',stateCode:'27',gstin:'27AAAAA1111A1Z5'},
    ship:{name:'Harbour Demo Receiving',address:'14 Example Road, Mumbai 400001'},placeOfSupply:'Maharashtra',
    placeOfSupplyCode:'27',regime:'split',order:'PO-102',container:'DEMO 001',origin:'Pune',destination:'Mumbai',
    items:[{...emptyLine(),description:'Domestic freight service',hsn:'996511',quantity:'1',unit:'NOS',unitPrice:'1500',gstRate:'18'}],
    notes:'Thank you for your business.'
  };
}
const ctx=document.createElement('canvas').getContext('2d');
const measure=(value,size,style)=>{ctx.font=`${style ?? "normal"} ${size}px "Invoice Sans"`;return ctx.measureText(value).width;};
function cachedQrEncoder() {
  let last;
  return payload=>{
    if(!payload)return null;
    if(last?.payload===payload)return last.promise;
    const promise=invoke('encode_qr',{payload}).catch(error=>{
      if(last?.promise===promise) last=null;
      throw error;
    });
    last={payload,promise};
    return promise;
  };
}
const encodeInvoiceQr=cachedQrEncoder();
const encodePaymentQr=cachedQrEncoder();
const encodeViewerQr=cachedQrEncoder();
function qrFor(data,quote) {
  return encodeInvoiceQr(qrPayload(data,quote.totals));
}
function bankQrFor(data,quote) {
  return encodePaymentQr(paymentQrPayload(data.payment,{...quote.totals,number:data.number,date:data.date}));
}
async function preview() {
  const stamp=++state.latestPreview;
  const paper=document.querySelector('#preview-paper');
  const message=document.querySelector('#preview-error');
  if(!paper || !message) return;
  try {
    const d=invoiceSnapshot();
    const quote=await invoke('quote_invoice',{value:d});
    const [qr,paymentQr,viewerQr]=await Promise.all([qrFor(d,quote),bankQrFor(d,quote),
      d.includeDriveQr&&d.signedQr?.trim()?encodeViewerQr(d.driveQrLink):null]);
    const template=activeTemplate();
    const pages=documentPages(d,quote,template,qr,measure,{paymentQr,viewerQr});
    if(d.includeDriveQr&&!d.driveQrLink){
      // A draft must never display an invented or unrelated QR as a live link.
      for(const ops of pages)for(const op of ops) {
        if(op.type==='qr'&&op.value===qr&&!d.signedQr?.trim()){
          Object.assign(op,{type:'text',x:op.x+6,y:op.y+op.h/2,value:'QR on issue',size:8,color:'#486371'});
        }
      }
    }
    if(stamp!==state.latestPreview || !paper.isConnected) return;
    state.page=Math.max(0,Math.min(state.page,pages.length-1));
    paper.style.setProperty('--paper-width',template.width+'px');
    paper.innerHTML=toSvg(template,pages[state.page]);
    document.querySelector('#page-label').textContent=`${state.page+1} / ${pages.length}`;
    document.querySelector('#preview-total').textContent=amount(quote.totals.total);
    message.hidden=true;
  } catch(err) {
    if(stamp!==state.latestPreview || !paper.isConnected) return;
    paper.replaceChildren();
    document.querySelector('#page-label').textContent='—';
    message.textContent=text(err.message??err);message.hidden=false;
    document.querySelector('#preview-total').textContent='—';
  }
}
function layoutPreview() {
  const node=document.querySelector('#layout-stage');
  const warning=document.querySelector('#layout-error');
  if(!node || !warning) return;
  const d=example();
  const line={taxable:150000,cgst:13500,sgst:13500,igst:0,cess:0,total:177000};
  try {
    const pages=documentPages(d,{lines:[line],totals:line},state.layout,state.exampleQr,measure,{paymentQr:state.exampleQr});
    node.style.setProperty('--paper-width',state.layout.width+'px');
    node.innerHTML=toSvg(state.layout,pages[0],true,state.selected,state.snap);
    checkTemplate(state.layout);
    warning.hidden=true;
  } catch(err) {
    warning.textContent=text(err.message??err);warning.hidden=false;
  }
}
let draftTimer, draftWrite=Promise.resolve();
function queueDraft() {
  clearTimeout(draftTimer);
  state.draftRevision++;state.draftSaveStatus='saving';updateDraftStatus();
  draftTimer=setTimeout(()=>persistDraft().catch(error=>notify(error,true)),450);
}
function persistDraft() {
  clearTimeout(draftTimer);
  // A missing in-memory draft can also mean loading failed. Only Discard explicitly deletes one.
  if(!state.draft)return draftWrite;
  const value=clone(state.draft);
  const revision=state.draftRevision;
  draftWrite=draftWrite.catch(()=>{}).then(()=>invoke('save_draft',{value,invoiceId:value?.editRecord?.id??null})).then(()=>{
    if(revision===state.draftRevision){state.draftSaveStatus='saved';state.savedAt=new Date();updateDraftStatus();}
  },error=>{if(revision===state.draftRevision){state.draftSaveStatus='error';updateDraftStatus();}throw error;});
  return draftWrite;
}
async function refresh() {
  const [s, customers, invoices, drive, services, info]=await Promise.all(['get_settings','list_customers','list_invoices','drive_status','list_services','app_info'].map(c=>invoke(c)));
  Object.assign(state,{settings:s,customers,invoices,drive,services,info});
}
async function openDraft(base=null,importDay='') {
  if(state.draft?.editRecord) {await persistDraft();state.draft=await invoke('get_draft');}
  if(base || !state.draft) {
    const date=importDay||today();
    const number=await invoke('new_number',{date});
    const source=base?clone(base):{};
    delete source.payment;delete source.includePayment;delete source.paymentMethod;delete source.printDate;delete source.dueDate;
    delete source.driveQrLink;delete source.includeDriveQr;
    delete source.seller;delete source.irn;delete source.signedQr;delete source.legacySource;
    state.draft={buyer:{},ship:{},regime:'split',paymentMethod:state.settings.payment?.upiId?'upi':'bank',items:[emptyLine()],...source,date,number};
    if(!state.draft.items?.length) state.draft.items=[emptyLine()];
    state.draftSearch='';state.draftServiceFilter='';
    await persistDraft();
  }
  showEditor();
}
function showEditor() {
  state.fieldErrors={};state.issueError='';
  state.view='draft';state.editNumber=false;state.page=0;state.panel='form';state.editorTab='details';render();
}
function readSettings(form) {
  const next=clone(state.settings);
  for(const input of form.querySelectorAll('input:not([type=file]):not(#drive-form input),select,textarea')) {
    if(input.name && !input.matches('[data-appearance], [data-accent-control], [name=interfaceSize], [name=visualMode], [name=density]')) setByPath(next,input.name,input.type==='checkbox'?input.checked:input.value);
  }
  return next;
}
function reprint() {
  if(state.view==='draft') preview();
}
function asBase64(bytes) {
  let output='';
  for(let i=0;i<bytes.length;i+=16384) output+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(output);
}
const fontBytes=()=>fetch('./assets/DejaVuSans.ttf').then(r=>{if(!r.ok)throw new Error('Invoice font could not load.');return r.arrayBuffer();});
async function issue() {
  if(state.locked || modal.open || businessPanel.open || q('#workbench').open) return;
  if(!validateDraftFields())return;
  const edit=state.draft.editRecord;
  const online=state.draft.includeDriveQr;
  if(online&&!state.drive.connected){
    state.issueError='Connect Google Drive in Settings or turn off the PDF QR in Notes to save offline.';
    state.editorTab='notes';render();return;
  }
  const sharing=online?' Anyone with the link can view this PDF, including printed bank details. The QR will work after upload.':
    edit&&state.invoices.find(r=>r.id===edit.id)?.driveId?' Existing Drive viewers can see revisions after upload.':'';
  if(edit) {
    const original=state.invoices.find(row=>row.id===edit.id)?.number;
    const changed=original&&original!==state.draft.number;
    if(!await confirm(changed?'Change the registered invoice number?':'Save changes to this invoice?',
      changed?`Change ${original} to ${state.draft.number}? Payments and the previous PDF stay in the history. Previously shared copies may still show the old number. Check any external records before proceeding.`+sharing:
        'This updates the registered invoice and keeps the previous PDF in its version history.'+sharing,changed?'Change number and save':'Save changes'))return;
  } else if(!await confirm('Issue this invoice?', 'This saves the invoice number, customer details and PDF as a record. You can duplicate it for a future invoice.'+sharing, online?'Issue and share PDF':'Issue invoice')) return;
  state.locked=true;
  render();
  try {
    const data=invoiceSnapshot();
    const quote=await invoke('validate_invoice',{value:data});
    if(data.includePayment && !paymentQrPayload(data.payment,{total:quote.totals.total,number:data.number,date:data.date})) throw new Error('Complete the selected payment details in Settings before printing a payment QR.');
    const [paymentQr,bytes]=await Promise.all([bankQrFor(data,quote),fontBytes()]);
    if(!globalThis.fontkit) throw new Error('The embedded PDF font library could not load. Reinstall Invoicer In.');
    const template=activeTemplate();
    if(online){
      // Validate custom layout before creating anything on Drive.
      documentPages(data,quote,template,state.exampleQr,measure,{strict:true,paymentQr,viewerQr:state.exampleQr});
      notify('Preparing the Drive link for this invoice…');
      data.driveQrLink=await invoke('prepare_drive_qr',{id:edit?.id??null,number:data.number.trim(),day:data.date});
    }
    const qr=await qrFor(data,quote);
    const viewerQr=online&&data.signedQr?.trim()?await encodeViewerQr(data.driveQrLink):null;
    const pdf=await makePdf({pdfLib:globalThis.PDFLib,fontkit:globalThis.fontkit,fontBytes:bytes,data,quote,template,qr,paymentQr,viewerQr});
    await persistDraft();
    if(edit) await invoke('revise_invoice',{...edit,value:data,pdf:asBase64(pdf)});
    else await invoke('issue_invoice',{value:data,pdf:asBase64(pdf)});
    state.draft=null;state.view='invoices';state.filter='';period='all';filterBy='All';
    try {
      if(edit)state.draft=await invoke('get_draft');
      await refresh();
    }
    catch(err) { notify(`Invoice saved. ${err.message??err}`,true);return; }
    notify(`Invoice ${data.number} ${edit?'updated':'issued'}.`+(online?' Wait for QR ready before sharing.':''));
  } catch(error) {
    state.issueError=text(error.message??error);
    showDraftError(state.issueError);
  } finally { state.locked=false;render(); }
}
async function copyLink(url) {
  try { await navigator.clipboard.writeText(url);notify('Drive link copied.'); }
  catch { await confirm('Drive link',url,'Done'); }
}

function clearFieldError(name,input) {
  if(!state.fieldErrors[name])return;
  delete state.fieldErrors[name];
  input?.removeAttribute('aria-invalid');
  input?.closest('.field')?.querySelector('.field-error')?.remove();
  if(!Object.keys(state.fieldErrors).length) {
    state.issueError='';
    q('#draft-error')?.remove();
  }
}
root.addEventListener('input', event => {
  const input=event.target;
  const name=input.name;
  if(!name || input.type==='file'||name==='serviceCatalog') return;
  if(input.matches('[data-accent-control]')) {
    if(input.type==='color'||/^#[\da-f]{6}$/i.test(input.value))setAccentColor(input.dataset.accentControl,input.value);
    return;
  }
  clearFieldError(name,input);
  if(name==='draftServiceSearch'){state.draftServiceFilter=input.value;document.querySelector('#service-picker-options').innerHTML=serviceOptions();return;}
  if(name==='serviceSearch'){state.serviceFilter=input.value;document.querySelector('#service-rows').innerHTML=serviceRows();return;}
  if(input.closest('#service-form')){setByPath(state.service,name,input.value);return;}
  if(input.closest('#payment-form')){setByPath(state.paymentForm,name,input.value);showTds();return;}
  if(name==='invoiceSearch') {
    state.filter=input.value;document.querySelector('#invoice-rows').innerHTML=invoiceRows();return;
  }
  if(name==='customerSearch') {
    state.customerFilter=input.value;document.querySelector('#customer-rows').innerHTML=customerRows();return;
  }
  if(name==='draftCustomerSearch') {
    state.draftSearch=input.value;
    const candidates=state.customers.filter(c=>search(state.draftSearch,[c.name,c.billing?.gstin,c.email,c.phone]));
    document.querySelector('#draft-customer-list').innerHTML=select('customerId','Saved customer',state.draft.customerId,
      [['','Choose a saved customer'],...candidates.map(c=>[c.id,`${c.name}${c.billing?.gstin?' · '+c.billing.gstin:''}`])]);
    return;
  }
  const value=input.type==='checkbox'?input.checked:input.value;
  if(input.closest('#draft-form') && !state.locked) {
    if(name==='placeOfSupplyCode') {
      const previous=state.draft.placeOfSupplyCode;
      state.draft.placeOfSupply=gstStates.get(value) ?? (value && value===previous ? state.draft.placeOfSupply : '');
    }
    setByPath(state.draft,name,value);
    if(name==='number'||name==='date'){
      const hint=q('#number-hint'),issue=numberProblem(state.draft,state.invoices);
      if(hint){
        hint.textContent=issue||(state.draft.editRecord?'Original number · '+state.invoices.find(row=>row.id===state.draft.editRecord.id)?.number:'Invoice number available.');
        hint.classList.toggle('invalid',Boolean(issue));
      }
      const badge=q('.pagehead .eyebrow');
      if(badge&&!state.draft.editRecord)badge.textContent='Draft · '+state.draft.number;
    }
    queueDraft();
    if(name!=='customerId') {
      clearTimeout(reprint.timer);
      reprint.timer=setTimeout(reprint,140);
    }
  } else if(input.closest('#contact-form')) {
    setByPath(state.customer,name,value);
  } else if(name==='templateName' && state.view==='layout') {
    state.layoutName=value;
  } else if(input.closest('#column-settings')) {
    const n=Number(value);
    if(!Number.isFinite(n)||n<2||n>60) return;
    if(!input.dataset.history) {rememberLayout();input.dataset.history='yes';}
    (state.layout.columns ??= {})[name]=n;
    layoutPreview();
  } else if(input.closest('#block-settings') && name!=='section') {
    if(input.type==='number' && input.value==='') return;
    if(!input.dataset.history) {rememberLayout();input.dataset.history='yes';}
    state.layout.blocks[state.selected][name]=input.type==='number'?Number(value):value;
    layoutPreview();
  }
});
root.addEventListener('change', async event => {
  const input=event.target;
  if(input.matches('[data-accent-control]')) {
    if(!setAccentColor(input.dataset.accentControl,input.value)) {
      input.setAttribute('aria-invalid','true');notify('Enter a color such as #086e66.',true);
    }
    return;
  }
  if(input.name==='driveCredentials' && input.files?.[0]) {
    const file=input.files[0];
    try {
      input.closest('#drive-form').querySelectorAll('[name=clientId],[name=clientSecret]').forEach(el=>el.value='');
      if(file.size>64_000)throw Error('Choose a Google Desktop app client JSON file.');
      const client=JSON.parse(await file.text()).installed;
      if(!client?.client_id?.endsWith('.apps.googleusercontent.com') || typeof client.client_secret!=='string' || !client.client_secret)
        throw Error('Choose the JSON file downloaded for a Desktop app OAuth client.');
      const form=input.closest('#settings-form');
      form.querySelector('[name=clientId]').value=client.client_id;
      form.querySelector('[name=clientSecret]').value=client.client_secret;
      notify('Desktop client loaded. Choose Connect Google Drive.');
    } catch(error){notify(error instanceof SyntaxError?'This file is not valid JSON.':error.message,true);}
    input.value='';return;
  }
  if(input.name==='visualMode'){setVisualMode(input.value);return;}
  if(input.name==='density'){setDensity(input.value);return;}
  if(input.matches('[data-appearance]')) {setAppearance(input.value);return;}
  if(input.name==='interfaceSize') {
    try {await setInterfaceSize(input.value);}
    catch(error) {input.value=interfaceSize();notify(error.message??error,true);}
    return;
  }
  if(state.view==='layout' && input.name==='layoutPreset' && input.value) {
    const choices={freight:freightTemplate,standard:defaultTemplate};
    loadLayout(choices[input.value] ?? state.settings.savedTemplates[input.value].template);
  }
  if(state.view==='layout' && (input.closest('#block-settings') || input.closest('#column-settings')) && input.name!=='section') {
    delete input.dataset.history;
    updateHistoryButtons();
  }
  if(input.name==='section' && state.view==='layout') {
    state.selected=input.value;render();
  }
  if(input.name==='logo' && input.files?.[0]) {
    const file=input.files[0];
    if(!['image/png','image/jpeg'].includes(file.type) || file.size>1_250_000) {
      notify('Choose a PNG or JPEG logo under 1.25 MB.',true);return;
    }
    try {
      const form=document.querySelector('#settings-form');
      const previous=state.settings;
      const next=readSettings(form);
      const image=await new Promise((resolve,reject)=> {
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(new Error('The logo could not be read.'));
        reader.readAsDataURL(file);
      });
      if(state.settings!==previous || !form.isConnected) return;
      next.seller.logo=image;
      state.settings=next;render();
      notify('Logo loaded. Select Save settings to keep it.');
    } catch(err) {notify(err.message??err,true);}
  }
});
function updateHistoryButtons() {
  const undo=document.querySelector('[data-action=layout-undo]');
  const redo=document.querySelector('[data-action=layout-redo]');
  if(undo) undo.disabled=!state.layoutUndo.length;
  if(redo) redo.disabled=!state.layoutRedo.length;
}
let drag;
root.addEventListener('pointerdown', event => {
  const box=event.target.closest('[data-section]');
  if(!box || state.view!=='layout' || event.button!==0) return;
  const stage=event.target.closest('#layout-stage');
  const rect=stage.querySelector('svg').getBoundingClientRect();
  const section=box.dataset.section;
  const data=state.layout.blocks[section];
  state.selected=section;
  drag={stage,section,id:event.pointerId,x:event.clientX,y:event.clientY,left:data.x,top:data.y,width:data.w,height:data.h,resize:box.dataset.resize,previous:clone(state.layout),
    sx:state.layout.width/rect.width,sy:state.layout.height/rect.height};
  stage.setPointerCapture(event.pointerId);
  layoutPreview();
  event.preventDefault();
});
root.addEventListener('pointermove', event => {
  if(drag?.id!==event.pointerId) return;
  const b=state.layout.blocks[drag.section];
  const round=state.snap?4:.1;
  const clamp=(value,min,max)=>Math.max(min,Math.min(max,Math.round(value/round)*round));
  const dx=(event.clientX-drag.x)*drag.sx,dy=(event.clientY-drag.y)*drag.sy;
  if(drag.resize) {
    b.w=clamp(drag.width+dx,25,state.layout.width-b.x);
    b.h=clamp(drag.height+dy,drag.section.endsWith('Rule')?1:state.layout.kind==='freight'?8:14,state.layout.height-b.y);
  } else {
    b.x=clamp(drag.left+dx,0,state.layout.width-b.w);
    b.y=clamp(drag.top+dy,0,state.layout.height-b.h);
  }
  layoutPreview();
});
function endDrag(event) {
  if(drag?.id===event.pointerId) {
    if(event.type==='pointercancel')state.layout=drag.previous;
    else if(JSON.stringify(state.layout)!==JSON.stringify(drag.previous))rememberLayout(drag.previous);
    drag=null;render();
  }
}
root.addEventListener('pointerup',endDrag);
root.addEventListener('pointercancel',endDrag);

document.addEventListener('click', async event => {
  const button=event.target.closest('button[data-action]');
  if(!button || button.disabled) return;
  const {action,id}=button.dataset;
  if(menu.contains(button))hidePopup();
  if(state.locked && !['panel','prev-page','next-page','zoom','appearance'].includes(action)) return;
  try {
    if(action==='whatsapp'){await tools.open('share',id);return;}
    if(action==='appearance'){setAppearance(button.dataset.appearance);return;}
    if(action==='toggle-glass'){setVisualMode(visualMode()==='beautiful'?'performance':'beautiful');return;}
    if(action==='material-mode'){setVisualMode(button.dataset.materialMode);return;}
    if(action==='accent-preset'){setAccentColor(button.dataset.theme,button.dataset.accentPreset);return;}
    if(action==='accent-reset'){resetAccentColor(id);return;}
    if(action==='display-settings') {
      if(state.view==='draft') await persistDraft();
      if(state.view!=='settings'){state.view='settings';state.fieldErrors={};render();}
      document.querySelector('#settings-appearance')?.scrollIntoView({block:'start'});
      document.querySelector('[name="interfaceSize"]')?.focus({preventScroll:true});
    } else if(action==='nav') {
      if(state.view==='draft') await persistDraft();
      if(state.view==='settings' && id==='settings')return;
      if(state.view==='settings') state.settings=await invoke('get_settings');
      if(id==='invoices' && state.draft?.editRecord)state.draft=await invoke('get_draft');
      state.view=id;state.fieldErrors={};
      if(id==='layout') {state.layout=clone(activeTemplate());state.layoutUndo=[];state.layoutRedo=[];state.selected='items';}
      render();
    } else if(await businessAction(action,id,button)) {return;}
    else if(action==='new') { await openDraft(); }
    else if(action==='discard') {
      if(!await confirm('Discard this draft?','This removes the current draft from this PC.','Discard draft')) return;
      const invoiceId=state.draft.editRecord?.id??null;
      clearTimeout(draftTimer);await draftWrite.catch(()=>{});
      await invoke('save_draft',{value:null,invoiceId});
      state.draft=invoiceId?await invoke('get_draft'):null;state.view='invoices';render();
    } else if(action==='edit-invoice') {
      if(state.draft)await persistDraft();
      const row=state.invoices.find(r=>r.id===id);
      const pending=await invoke('get_draft',{invoiceId:id});
      const saved=pending??await invoke('get_invoice',{id});
      state.draft=pending??{...saved,editRecord:{id,revision:row.revision,irpLocked:Boolean(saved.irn||saved.signedQr)}};
      showEditor();
    } else if(action==='export-version') {
      const revision=Number(root.querySelector('[name=previousVersion]').value);
      if(await invoke('export_invoice',{id:state.draft.editRecord.id,revision}))notify('Previous PDF exported.');
    } else if(action==='duplicate') {
      if(state.draft?.editRecord){await persistDraft();state.draft=await invoke('get_draft');}
      if(state.draft && !await confirm('Replace the current draft?','Open a copy of the selected invoice in the editor.','Replace draft')) return;
      await openDraft(await invoke('get_invoice',{id}));
    } else if(action==='panel' || action==='editor-tab') {
      if(action==='panel') state.panel=id;
      else state.editorTab=id;
      render();
      root.querySelector(`[data-action="${action}"][data-id="${id}"]`).focus({preventScroll:true});
    } else if(action==='preview-mode') {
      state.splitView=!state.splitView;localStorage.setItem('invoicer-preview-mode',state.splitView?'split':'form');render();
      root.querySelector('[data-action="preview-mode"]').focus({preventScroll:true});
    }
    else if(action==='save-draft') {await persistDraft();notify('Draft saved.');}
    else if(action==='zoom') {state.zoom=!state.zoom;render();}
    else if(action==='prev-page' || action==='next-page') {state.page+=action==='prev-page'?-1:1;preview();}
    else if(action==='change-number'||action==='reset-number') {
      const draft=state.draft;
      const old=state.invoices.find(row=>row.id===draft.editRecord?.id);
      if(!old)return;
      state.editNumber=action==='change-number';
      if(!state.editNumber){draft.number=old.number;clearFieldError('number');queueDraft();}
      render();
      if(state.editNumber){const input=q('[name=number]');input.focus();input.select();}
    }
    else if(action==='next-number') {
      const draft=state.draft;
      const number=await invoke('new_number',{date:draft.date});
      if(draft!==state.draft||draft.editRecord)return;
      draft.number=number;clearFieldError('number');queueDraft();render();
    } else if(action==='add-item') {
      if(state.draft.items.length>=250) throw new Error('An invoice supports up to 250 lines.');
      state.draft.items.push(emptyLine());queueDraft();render();
    } else if(action==='remove-item') {
      if(state.draft.items.length>1) state.draft.items.splice(Number(id),1);
      queueDraft();render();
    } else if(action==='same-address') {
      state.draft.ship=clone(state.draft.buyer);queueDraft();render();
    } else if(action==='apply-customer') {
      const selected=document.querySelector('[name=customerId]').value;
      const c=state.customers.find(person=>person.id===selected);
      if(!c) throw new Error('Choose a saved customer first.');
      state.draft.customerId=c.id;
      state.draft.buyer={...clone(c.billing??{}),name:c.billing?.name||c.name,
        email:c.billing?.email||c.email||'',phone:c.billing?.phone||c.phone||''};
      state.draft.ship=clone(c.shipping??{});
      queueDraft();render();notify('Customer details filled in.');
    } else if(action==='issue') {await issue();}
    else if(action==='export') {if(await invoke('export_invoice',{id})) notify('PDF exported.');}
    else if(action==='register') {
      const rows=filteredInvoices();
      if(await invoke('export_register',{csv:csvRegister(rows)})) notify('Invoice register exported.');
    } else if(action==='new-customer' || action==='edit-customer' || action==='from-draft') {
      state.fromDraft=action==='from-draft';
      state.customer=action==='edit-customer'?clone(state.customers.find(c=>c.id===id)):
        state.fromDraft?{name:state.draft.buyer?.name??'',billing:clone(state.draft.buyer??{}),shipping:clone(state.draft.ship??{})}:
        {name:'',billing:{},shipping:{}};
      if(state.fromDraft) await persistDraft();
      state.view='contact';render();
    } else if(action==='cancel-customer') {
      state.view=state.fromDraft?'draft':'customers';render();
    } else if(action==='copy-customer-address') {
      state.customer.shipping=clone(state.customer.billing);render();
    } else if(action==='save-customer') {
      button.disabled=true;
      try {
        ratePoints(state.customer.tdsRate);
        const customer=await invoke('save_customer',{value:state.customer});
        state.customers=await invoke('list_customers');
        if(state.fromDraft) {state.draft.customerId=customer.id;state.editorTab='customer';queueDraft();}
        state.view=state.fromDraft?'draft':'customers';render();notify('Customer saved.');
      } finally {button.disabled=false;}
    } else if(action==='remove-customer') {
      if(!await confirm('Delete this customer?','Previously issued invoices retain their saved customer details.','Delete customer')) return;
      await invoke('delete_customer',{id});state.customers=await invoke('list_customers');render();notify('Customer deleted.');
    } else if(action==='resize-paper' || action==='a4-landscape') {
      const width=action==='a4-landscape'?defaultTemplate.width:Number(document.querySelector('#paper-settings [name=width]').value);
      const height=action==='a4-landscape'?defaultTemplate.height:Number(document.querySelector('#paper-settings [name=height]').value);
      if(![width,height].every(n=>Number.isFinite(n)&&n>=300&&n<=1800)) throw new Error('Enter paper dimensions between 300 and 1,800 points.');
      loadLayout(resizePaper(state.layout,width,height));
    } else if(action==='reset-layout') {
      if(!await confirm('Reset the layout?','Restore the included landscape template in the editor.','Reset layout')) return;
      loadLayout(state.layout.kind==='freight'?freightTemplate:defaultTemplate);
    } else if(action==='layout-snap') {state.snap=!state.snap;render();}
    else if(action==='layout-zoom') {state.layoutZoom=!state.layoutZoom;render();}
    else if(action==='layout-undo' || action==='layout-redo') {
      const [from,to]=action==='layout-undo'?[state.layoutUndo,state.layoutRedo]:[state.layoutRedo,state.layoutUndo];
      const previous=from.pop();
      if(previous) {
        to.push(clone(state.layout));state.layout=previous;
        if(!state.layout.blocks[state.selected])state.selected='items';
        render();
      }
    } else if(action==='save-layout' || action==='save-layout-copy') {
      checkTemplate(state.layout);
      const sample=example();
      const line={taxable:150000,cgst:13500,sgst:13500,cess:0,total:177000};
      documentPages(sample,{lines:[line],totals:line},state.layout,state.exampleQr,measure,{strict:true,paymentQr:state.exampleQr});
      const value={...state.settings,template:clone(state.layout)};
      if(action==='save-layout-copy') {
        const name=(state.layoutName ?? '').trim();
        if(!name) throw new Error('Enter a name for this template copy.');
        value.savedTemplates={...value.savedTemplates,[crypto.randomUUID()]:{name,template:clone(state.layout)}};
      }
      state.settings=await invoke('save_settings',{value});notify('Layout saved.');
    } else if(action==='save-settings') {
      const s=readSettings(document.querySelector('#settings-form'));
      state.settings=await invoke('save_settings',{value:s});render();notify('Settings saved.');
    } else if(action==='remove-logo') {
      state.settings=readSettings(document.querySelector('#settings-form'));
      delete state.settings.seller.logo;render();notify('Logo removed. Select Save settings to keep the change.');
    } else if(action.startsWith('cloud-')) {
      await cloudAction(action.slice(6),id,button);
    } else if(action==='connect') {
      const form=q('#settings-form');
      const clientId=form?.querySelector('[name=clientId]')?.value.trim()||'';
      const clientSecret=form?.querySelector('[name=clientSecret]')?.value.trim()||'';
      if(!state.drive.connected&&!state.drive.configured&&!clientId&&!clientSecret){
        if(state.view==='draft')await persistDraft();
        if(!form){
          if(['contact','service','payments','layout'].includes(state.view)&&
             !await confirm('Open Drive setup?','Unsaved edits on this page will be lost.','Open settings'))return;
          state.view='settings';render();
        }
        q('#drive-settings').scrollIntoView({block:'center'});
        q('[name=driveCredentials]').focus({preventScroll:true});
        notify('Choose the Desktop app JSON once on this PC.');return;
      }
      if((clientId||clientSecret)&&(!clientId.endsWith('.apps.googleusercontent.com')||!clientSecret))
        throw Error('Choose the Desktop app JSON or fill in both fields.');
      state.locked=true;button.disabled=true;
      try {
        notify('Complete Google sign-in in your browser.');
        state.drive=await invoke('drive_connect',{clientId,clientSecret});
        let settings=await invoke('get_settings');
        if(id==='upload')settings=await invoke('save_settings',{value:{...settings,driveAuto:true}});
        if(form)state.settings={...readSettings(form),driveAccount:settings.driveAccount,driveAuto:settings.driveAuto,driveDaily:settings.driveDaily};
        else state.settings=settings;
        render();notify(settings.driveAuto?'Drive connected. Invoice uploads will start automatically.':'Drive connected. Enable automatic uploads in Settings.');
        if(form)q('#drive-settings').scrollIntoView({block:'center'});
      } finally {state.locked=false;button.disabled=false;}
    } else if(action==='disconnect') {
      if(!await confirm('Disconnect Google Drive?','Future invoices will stay on this PC. Files already uploaded will remain in your Drive.','Disconnect')) return;
      await invoke('drive_disconnect');await refresh();render();notify('Google Drive disconnected.');
    } else if(action==='retry') {
      await invoke('drive_retry',{id});await refresh();render();notify('Upload queued again.');
    } else if(action==='share-link' || action==='copy-link') {
      const makePublic=action==='share-link';
      if(makePublic && !await confirm('Allow anyone with the link to view this invoice?',
          'Anyone who receives the link can open the PDF. You can remove this permission in Google Drive.','Enable link sharing')) return;
      await copyLink(await invoke('drive_link',{id,public:makePublic}));
    } else if(action==='backup') {
      if(await invoke('backup')) {
        state.info=await invoke('app_info');
        if(state.view==='help')render();
        notify('Workspace backup created.');
      }
    } else if(action==='import') {
      const report=await invoke('import_legacy');
      if(!report) return;
      await refresh();
      state.note=`Imported ${report.invoices} invoice(s) and ${report.customers} customer(s). Skipped ${report.skipped} record(s).`+
        (report.warnings.length?'\n'+report.warnings.slice(0,8).join('\n'):'');
      state.view='settings';render();notify('Import complete.');
    }
  } catch(err) {notify(err.message??err,true);}
});

async function launch(cmd,target,options) {
  if(cmd==='expense'||cmd==='vendor'){
    state.view=cmd==='expense'?'expenses':'vendors';
    state.fieldErrors={};
    render(cmd==='expense'?{startExpense:{id:target}}:{startVendor:target});
    return;
  }
  if(cmd==='import-pdf'){
    const {data,file}=options;
    if(data.destination==='expense'){
      state.view='expenses';
      render({startExpense:{data,file}});
    }else{
      if(state.draft)throw Error('A draft is already open.');
      await openDraft({buyer:{name:data.customer},notes:data.reference?'Source invoice '+data.reference:'',
        items:[{...emptyLine(),description:data.description,unitPrice:data.taxable}]},data.day);
    }
    return;
  }
  if(cmd==='nav'&&target.endsWith('-settings')){
    state.view='settings';render();
    document.getElementById(target)?.scrollIntoView({block:'start'});
    return;
  }
  // Route actions through the existing editor and validation handlers.
  const action=document.createElement('button');
  action.type='button';action.dataset.action=cmd;action.dataset.id=target;
  document.body.append(action);
  action.click();action.remove();
}
const tools=workspace({state,invoke,today,icon,confirm,launch,refresh,persistDraft,notify,render});

async function start() {
  if(!globalThis.__TAURI__?.core?.invoke) {
    root.innerHTML='<div class="splash">Open this workspace from the Invoicer In desktop app.</div>';
    return;
  }
  try {
    await displayReady;
    await refresh();
    state.draft=await invoke('get_draft');
    await document.fonts.load('10px "Invoice Sans"');
    state.exampleQr=await invoke('encode_qr',{payload:qrPayload(example(),{total:177000})});
    render();
    tools.start();
    const desktopWindow=globalThis.__TAURI__?.window?.getCurrentWindow();
    await desktopWindow?.onCloseRequested?.(async event=>{
      event.preventDefault();
      if(state.locked){notify('Finish the current operation before closing.');return;}
      if(q('#expense-editor[open],#vendor-editor[open]')) {
        if(modal.open || !await confirm('Close Invoicer In?', 'Changes in the open form will be lost.', 'Discard and close'))return;
      }
      try {await persistDraft();await desktopWindow.destroy();}
      catch(error){notify(`Save the draft before closing. ${error.message??error}`,true);}
    });
    await connectTitlebar(desktopWindow);
    setInterval(()=>{if(state.view==='settings'&&!state.locked)refreshCloudInfo();},12000);
    setInterval(async () => {
      if(state.view!=='invoices' || state.locked || !menu.hidden || businessPanel.open || q('#workbench').open) return;
      const previous=state.invoices;
      try {
        const rows=await invoke('list_invoices');
        if(state.view!=='invoices' || state.locked || !menu.hidden || businessPanel.open || q('#workbench').open || state.invoices!==previous || JSON.stringify(rows)===JSON.stringify(previous))return;
        const searchBox=root.querySelector('[name=invoiceSearch]');
        const cursor=document.activeElement===searchBox ? [searchBox.selectionStart,searchBox.selectionEnd] : null;
        const scrollLeft=root.querySelector('.table-wrap')?.scrollLeft;
        state.invoices=rows;
        render();
        if(cursor) {
          const input=root.querySelector('[name=invoiceSearch]');
          input.focus({preventScroll:true});
          input.setSelectionRange(...cursor);
        }
        const table=root.querySelector('.table-wrap');
        if(table && scrollLeft)table.scrollLeft=scrollLeft;
      } catch { /* Keep the existing register available during a transient database error. */ }
    },4500);
  } catch(err) {root.innerHTML=`<div class="splash">${e(err.message??err)}</div>`;}
  finally {
    await globalThis.__TAURI__?.window?.getCurrentWindow()?.show?.().catch(error=>notify(error.message??error,true));
  }
}
start();

function draftStatusText() {
  if(state.draftSaveStatus==='saving')return 'Saving…';
  if(state.draftSaveStatus==='error')return 'Save failed · try Save draft';
  return state.savedAt?`Saved ${state.savedAt.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}`:'Saved on this PC';
}
function updateDraftStatus() {
  const node=document.querySelector('#draft-save-status');
  if(node){node.textContent=draftStatusText();node.classList.toggle('error',state.draftSaveStatus==='error');}
}
function setupChecklist(inSettings=false) {
  const s=state.settings;
  const supplier=Boolean(s.seller?.name&&s.seller?.address&&s.seller?.gstin);
  const tax=['external','notRequired'].includes(s.irp);
  const payment=Boolean(paymentQrPayload({...s.payment,method:'upi'})||paymentQrPayload(s.payment));
  if(!inSettings&&supplier&&tax)return '';
  return section('Business setup',`<p class="muted">Save your business details once, then reuse them on every invoice.</p><div class="setup-steps">${[
    ['supplier','Business details',supplier,'Name, GSTIN, address and logo'],['tax','GST workflow',tax,'Confirm your e-invoicing workflow'],['payment','Payment details',payment,'UPI or bank details · optional']
  ].map(([id,label,done,hint])=>`<button type="button" data-action="setup-step" data-id="${id}" class="setup-step"><span class="step-check ${done?'done':''}">${icon(done?'check':'arrow')}</span><span><strong>${label}</strong><small>${hint}</small></span></button>`).join('')}</div>`);
}
function serviceOptions() {
  return select('serviceCatalog','Saved service','',[['','Choose a service'],...state.services.filter(s=>search(state.draftServiceFilter,[s.description,s.code,s.hsn])).map(s=>[s.id,`${s.description} · ${s.unitPrice||'0'} INR`])]);
}
function servicePicker() {
  return `<div class="service-picker"><div class="panel-list">${searchBox('draftServiceSearch',state.draftServiceFilter,'Find a saved service')}<div id="service-picker-options">${serviceOptions()}</div></div>${btn('apply-service','Add service','','','plus')}</div>`;
}
function serviceRows() {
  const rows=state.services.filter(s=>search(state.serviceFilter,[s.description,s.code,s.hsn]));
  if(!rows.length)return `<div class="empty">${icon('box')}<h2>${state.serviceFilter?'No matching services':'Your service catalogue starts here'}</h2><p>Save the descriptions, rates and units you use often, then add them to invoices.</p></div>`;
  return `<div class="table-wrap"><table><thead><tr><th>Service</th><th>HSN / SAC</th><th>Unit price</th><th>GST</th><th>Actions</th></tr></thead><tbody>${rows.map(s=>`<tr><td><strong>${e(s.description)}</strong><br><small>${e(s.code)}</small></td><td>${e(s.hsn)}</td><td>${e(s.unitPrice||'0')} INR / ${e(s.unit)}</td><td>${e(s.gstRate||'0')}%</td><td><div class="actions">${btn('edit-service','Edit','',`data-id="${e(s.id)}"`)}${btn('delete-service','Delete','subtle danger',`data-id="${e(s.id)}"`)}</div></td></tr>`).join('')}</tbody></table></div>`;
}
function servicesView() {
  return heading('Services','Keep the services and items you invoice regularly in one place.',btn('new-service','New service','primary','','plus'),'Service catalogue')+
    `<section class="card"><div class="listbar">${searchBox('serviceSearch',state.serviceFilter,'Search services by name or HSN')}</div><div id="service-rows">${serviceRows()}</div></section>`;
}
function serviceView() {
  const s=state.service;
  return heading(s.id?'Edit service':'New service','Choose your usual rates. You can adjust them on an individual invoice.',btn('cancel-service','Cancel')+btn('save-service','Save service','primary','','save'),'Service catalogue')+
    `<div id="service-form">${section('Service details',`<div class="grid">${[['code','Item code'],['description','Description'],['hsn','HSN / SAC'],['unit','Unit / UQC'],['unitPrice','Unit price (₹)'],['gstRate','Total GST %'],['cessRate','Cess %']].map(([key,label])=>field(key,label,s[key],'text',['unitPrice','gstRate','cessRate'].includes(key)?'inputmode="decimal" maxlength="18"':'maxlength="220"')).join('')}</div>`)}</div>`;
}
function newPayment(row) {
  const fixed=row.nextTdsPaise!=null;
  const tdsRate=fixed?'':row.nextTdsRate||state.paymentDefault||'';
  return {id:crypto.randomUUID(),tdsRate,mode:tdsRate?'percent':'amount',tds:fixed?(row.nextTdsPaise/100).toFixed(2):'',amount:((row.balance??row.total)/100).toFixed(2),date:today(),method:'Bank transfer',reference:'',note:''};
}
function nextTdsText(row){
  const pending=row.nextTdsRate?row.nextTdsRate+'% of receipt':row.nextTdsPaise!=null?amount(row.nextTdsPaise):'';
  return pending?'Saved for next payment · '+pending:'Save for the next payment without recording a receipt.';
}
function tdsControl(p) {
  const percent=p.mode==='percent';
  return `<div id="tds-control">
    <div class="tds-entry">${field(percent?'tdsRate':'tds',percent?'TDS (%)':'TDS (₹)',percent?p.tdsRate:p.tds,'text','inputmode="decimal" maxlength="18" aria-describedby="tds-result" placeholder="Optional"')}
    <div class="tds-switch" role="group" aria-label="TDS entry">
      ${btn('tds-mode','₹','','data-id="amount" aria-label="TDS amount" aria-pressed="'+!percent+'"')}
      ${btn('tds-mode','%','','data-id="percent" aria-label="TDS percentage" aria-pressed="'+percent+'"')}
    </div></div>
    <small id="tds-result" aria-live="polite"></small>
  </div>`;
}
function showTds(){
  const p=state.paymentForm,out=q('#tds-result');
  if(!out)return;
  out.classList.remove('invalid');
  try{
    const result=p.mode==='percent'?withholding(p.amount,p.tdsRate):'';
    out.textContent=result?`₹${result} TDS on ₹${p.amount} received`:
      p.mode==='percent'?'Percentage of this receipt':'Enter the deduction in rupees';
  }catch(error){out.textContent=error.message;out.classList.add('invalid');}
}
function paymentsView() {
  const row=state.invoices.find(r=>r.id===state.paymentInvoice);
  if(!row)return heading('Payments','This invoice is unavailable.',btn('nav','Back to invoices','', 'data-id="invoices"'));
  const p=state.paymentForm;
  const cards=[['Invoice total',row.total,'invoice'],['Received',row.paid??0,'wallet'],['Outstanding',row.balance??row.total,'time']];
  const status=statusLabel(row);
  const badge=icon(({Issued:'issued',Partial:'partial',Overdue:'overdue',Paid:'paid'})[status]||'time');
  const info=`<section class="pay-overview">
    <div class="pay-detail">
      <div><h1>${e(row.number)}</h1><span class="paymentTag ${e(status)}">${badge}${e(status)}</span></div>
      <strong>${e(row.buyer)}</strong>
      <span>${row.dueDate?'Due '+e(shortDay(row.dueDate)):'Issued '+e(shortDay(row.day))}</span>
    </div>
    ${cards.map(([label,value,glyph])=>`<div class="pay-stat"><span>${icon(glyph)}${label}</span><strong>${amount(value)}</strong></div>`).join('')}
    ${waves()}
  </section>`;
  const edit=state.editingReceipt;
  const correction=edit?`<section class="card pay-entry">
    <div class="pay-head"><h2>Edit TDS</h2><span>${e(shortDay(edit.date))} · ${e(edit.method)} · ${e(edit.reference||row.number)}</span></div>
    <div id="payment-form" class="tds-correction">
      ${field('basis','Amount received (₹)',p.amount,'text','readonly')}
      ${tdsControl(p)}
    </div>
    <div class="pay-foot"><small>Clear the field to remove TDS. This keeps the receipt and balance unchanged.</small>
      <div class="actions">${btn('cancel-tds','Cancel')+btn('save-tds','Save TDS','primary','','check')}</div>
    </div></section>`:'';
  const entry=edit?correction:row.balance===0?'':`<section class="card pay-entry">
    <div class="pay-head"><h2>Record payment</h2><span>Confirm receipt in your bank or payment app first.</span></div>
    <div id="payment-form">
      ${field('amount','Amount received (₹)',p.amount,'text','inputmode="decimal"')}
      <div class="tds-next">${tdsControl(p)}
        ${btn('next-tds','Save TDS only','subtle','title="Remember TDS for the next payment without recording money received"')}
        <small id="tds-pending">${nextTdsText(row)}</small>
      </div>
      ${field('date','Payment date',p.date,'date','max="'+today()+'"')}
      ${select('method','Payment method',p.method,['UPI','Bank transfer','Cash','Other'].map(v=>[v,v]))}
      ${field('reference','Transaction reference',p.reference,'text','maxlength="200" placeholder="Reference or UTR"')}
      ${field('note','Payment note',p.note,'textarea','placeholder="Optional"')}
    </div>
    <div class="pay-foot"><small id="tds-hint">${icon('info')}TDS is for reference only. Only the amount received reduces the balance.</small>
    ${btn('record-payment','Record payment','primary','','check')}</div>
  </section>`;
  const history=`<section class="card pay-history">
    <div class="pay-head"><h2>Payment history</h2><span class="numcount">${state.payments.length}</span>
      ${btn('nav','Back to invoices','subtle','data-id="invoices"','back')}</div>
    ${state.payments.length?`<div class="table-wrap"><table aria-label="Payment history">
     <thead><tr><th>Date</th><th>Method</th><th>Reference</th><th class="money">Received</th><th class="money">TDS</th><th>Action</th></tr></thead>
     <tbody>${state.payments.map(receipt=>`<tr>
      <td>${e(shortDay(receipt.date))}</td><td>${e(receipt.method)}</td><td>${e(receipt.reference)||'—'}</td>
      <td class="money">${amount(receipt.paise)}</td>
      <td class="money tds-value">${Number.isSafeInteger(receipt.tdsPaise)?amount(receipt.tdsPaise):'—'}${receipt.tdsRate?'<small>'+e(receipt.tdsRate)+'% of receipt</small>':''}</td>
      <td class="receipt-actions">${edit?(edit.id===receipt.id?'Editing TDS':''):
        btn('edit-tds',receipt.tdsPaise==null?'Add TDS':'Edit TDS','subtle',`data-id="${e(receipt.id)}"`)+
        btn('delete-payment','Remove','subtle danger',`data-id="${e(receipt.id)}"`)}</td></tr>`).join('')}</tbody></table></div>`:
    '<p class="muted">No payments recorded for this invoice.</p>'}
  </section>`;
  return info+entry+history;
}

function helpView() {
  const last=state.info.lastBackup?new Date(state.info.lastBackup).toLocaleString():'Create your first workspace backup';
  return heading('Help & about','Tools to keep Invoicer In ready for your business.','','Invoicer In')+
    `<div class="panel-list">${section('Invoicer In',`<button type="button" data-tool="tour">Guided tour</button><p>Version <strong>${e(state.info.version??'')}</strong></p><p>Built by <strong>Kelly Label Studio</strong> with an invoicing workflow developed for SSKT Logistics.</p><p class="muted">We share this open-source Windows app to help Indian small businesses create, reuse and manage GST invoices. The source uses the MIT licence.</p>`,btn('project-page','Source code','','data-id="source"')+btn('project-page','Updates & release notes','','data-id="updates"'))}
    ${section('Start menu',`<p>Refresh the app shortcut for this Windows account and open its folder. You can right-click the shortcut and choose <strong>Pin to Start</strong>.</p><p class="muted">Windows manages the pinned area and search results.</p>`,btn('repair-shortcut','Refresh Start menu shortcut'))}
    ${section('Cash flow &amp; expenses',`<p>Dashboard compares recorded receipts and expenses by payment date. Choose a month to see cash flow and spending by category.</p><p class="muted">Use Vendors to save regular payees. To link a previous payment, open Expenses → Edit and choose the saved vendor. Add bills there or save a copy. Report → Expense report creates a PDF with optional notes and references. Attached files stay out of reports.</p>`)}
    ${section('Workspace backup',`<p>Last successful backup</p><strong>${e(last)}</strong><p class="muted">Backups include invoices, PDFs, customers, services, receipts, expenses, vendors and receipt files. Restore checks the file and saves a safety copy of your current workspace.</p>${state.note?`<p class="notice">${e(state.note)}</p>`:''}`,btn('backup','Create backup')+btn('restore','Restore backup','subtle'))}
    ${section('Keyboard shortcuts',`<div class="shortcut-list"><p><kbd>Ctrl</kbd> + <kbd>N</kbd> New invoice</p><p><kbd>Ctrl</kbd> + <kbd>S</kbd> Save the current form</p><p><kbd>Ctrl</kbd> + <kbd>K</kbd> Focus search</p><p><kbd>Ctrl</kbd> + <kbd>Enter</kbd> Review and issue an invoice</p></div>`)}</div>`;
}
function validateDraftFields() {
  const d=state.draft;
  const errors={};
  const problem=numberProblem(d,state.invoices);
  if(problem)errors.number=problem;
  if(!d.date)errors.date='Choose an invoice date.';
  if(d.dueDate&&d.dueDate<d.date)errors.dueDate='Choose a date on or after the invoice date.';
  if(!d.placeOfSupplyCode)errors.placeOfSupplyCode='Choose the place of supply.';
  if(!d.buyer?.name?.trim())errors['buyer.name']='Enter the buyer name.';
  if(!d.buyer?.address?.trim())errors['buyer.address']='Enter the billing address.';
  if(!d.buyer?.state?.trim())errors['buyer.state']='Enter the state or union territory.';
  if(!/^\d{2}$/.test(d.buyer?.stateCode??''))errors['buyer.stateCode']='Enter the two-digit state code.';
  for(const [i,item] of d.items.entries()) {
    if(!item.description?.trim())errors[`items.${i}.description`]='Add a service or item description.';
    if(!/^\d+(\.\d{1,3})?$/.test(item.quantity??'')||Number(item.quantity)<=0)errors[`items.${i}.quantity`]='Use a quantity greater than zero.';
    if(!item.hsn?.trim())errors[`items.${i}.hsn`]='Add the HSN or SAC code.';
    if(!item.unitPrice?.trim()||!/^\d+(\.\d{1,2})?$/.test(item.unitPrice))errors[`items.${i}.unitPrice`]='Enter a price with up to two decimal places.';
  }
  state.fieldErrors=errors;
  if(!Object.keys(errors).length){state.issueError='';return true;}
  const first=Object.keys(errors)[0];
  state.editorTab=first.startsWith('buyer.')?'customer':first.startsWith('items.')?'items':'details';
  state.panel='form';state.issueError='Check the highlighted fields before saving this invoice.';render();
  root.querySelector(`[name="${first}"]`)?.focus();
  return false;
}
function showDraftError(message) {
  const line=message.match(/^Line (\d+): (quantity|unitPrice|discount|gstRate|cessRate)/);
  if(line){state.fieldErrors[`items.${Number(line[1])-1}.${line[2]}`]=message;state.editorTab='items';state.panel='form';}
}
async function businessAction(action,id,button) {
  if(action==='setup-step') {
    if(state.view!=='settings') {
      state.view='settings';
      render();
    }
    const name={supplier:'seller.name',tax:'irp',payment:'payment.upiId'}[id];
    root.querySelector(`[name="${name}"]`)?.focus();
  } else if(action==='new-service'||action==='edit-service'||action==='save-line-service') {
    state.serviceFromDraft=action==='save-line-service';
    state.service=action==='edit-service'?clone(state.services.find(s=>s.id===id)):
      action==='save-line-service'?clone(state.draft.items[Number(id)]):emptyLine();
    if(action==='save-line-service') {
      delete state.service.id;
      delete state.service.discount;
      await persistDraft();
    }
    state.view='service';render();
  } else if(action==='cancel-service') {
    state.view=state.serviceFromDraft?'draft':'services';render();
  } else if(action==='save-service') {
    button.disabled=true;
    try {await invoke('save_service',{value:state.service});state.services=await invoke('list_services');state.view=state.serviceFromDraft?'draft':'services';render();notify('Service saved.');}
    finally {button.disabled=false;}
  } else if(action==='delete-service') {
    if(!await confirm('Delete this saved service?','Invoices already issued keep their saved line items.','Delete service'))return true;
    await invoke('delete_service',{id});state.services=await invoke('list_services');render();
  } else if(action==='apply-service') {
    const id=root.querySelector('[name=serviceCatalog]').value;
    const service=state.services.find(s=>s.id===id);
    if(!service)throw Error('Choose a saved service first.');
    if(state.draft.items.length>=250)throw Error('An invoice supports up to 250 lines.');
    const item={...clone(service),quantity:'1',discount:''};
    delete item.id;
    const empty=state.draft.items.findIndex(line=>!line.description&&!line.unitPrice);
    if(empty>=0)state.draft.items[empty]=item;else state.draft.items.push(item);
    queueDraft();render();
  } else if(action==='next-tds') {
    if(state.editingReceipt)return true;
    const p=state.paymentForm;
    const value=p.mode==='percent'?{tdsRate:p.tdsRate.trim()}:{tds:p.tds.trim()};
    state.locked=true;button.disabled=true;
    try{
      await invoke('set_next_tds',{invoice:state.paymentInvoice,value});
      state.invoices=await invoke('list_invoices');
      const row=state.invoices.find(r=>r.id===state.paymentInvoice);
      q('#tds-pending').textContent=nextTdsText(row);
      notify((value.tds||value.tdsRate?'TDS saved for the next receipt.':'Pending TDS cleared.')+' No payment recorded.');
    } finally {state.locked=false;button.disabled=false;}
  } else if(action==='edit-tds') {
    const receipt=state.payments.find(r=>r.id===id);
    if(!receipt||state.editingReceipt)return true;
    state.unsavedPayment=state.paymentForm;
    state.editingReceipt=receipt;
    state.paymentForm=editReceiptTds(receipt);
    render();q('#tds-control input').select();
  } else if(action==='cancel-tds'||action==='save-tds') {
    if(!state.editingReceipt)return true;
    state.locked=true;button.disabled=true;
    try {
      if(action==='save-tds'){
        const invoice=state.paymentInvoice;
        await invoke('update_tds',{invoice,id:state.editingReceipt.id,value:tdsPatch(state.paymentForm)});
        state.payments=await invoke('list_payments',{invoice});
      }
      state.editingReceipt=null;state.paymentForm=state.unsavedPayment;state.unsavedPayment=null;
      render();
      if(action==='save-tds')notify('TDS updated. The receipt and balance are unchanged.');
    } finally {state.locked=false;button.disabled=false;}
  } else if(action==='tds-mode') {
    const p=state.paymentForm;
    if(p.mode===id)return true;
    if(id==='amount'){
      try{p.tds=withholding(p.amount,p.tdsRate);}catch{p.tds='';}
    }
    p.mode=id;
    q('#tds-control').outerHTML=tdsControl(p);
    showTds();q('#tds-control input').select();
  } else if(action==='payments') {
    const [payments,invoice]=await Promise.all([invoke('list_payments',{invoice:id}),invoke('get_invoice',{id})]);
    state.editingReceipt=null;state.unsavedPayment=null;
    state.paymentDefault=defaultRate(invoice,state.customers);
    state.paymentInvoice=id;state.payments=payments;
    state.paymentForm=newPayment(state.invoices.find(r=>r.id===id));state.view='payments';render();
  } else if(action==='record-payment'||action==='delete-payment') {
    if(state.editingReceipt)return true;
    if(action==='delete-payment'&&!await confirm('Remove this payment record?','This moves the receipt to the recycle bin and recalculates the local outstanding amount.','Remove payment'))return true;
    state.locked=true;button.disabled=true;
    try {
      if(action==='record-payment'){
        const value=paymentPayload(state.paymentForm);
        const item={...value,invoice:state.paymentInvoice,paise:expensePaise(value.amount)};
        let candidates=state.payments;
        if(value.reference?.trim()){
          try {candidates=(await invoke('search_data')).receipts;}catch{/* Check this invoice even if indexing fails. */}
        }
        const other=possibleDuplicate(candidates,item);
        if(other&&!await confirm('Possible duplicate receipt',
          `A similar receipt of ${inr(other.paise)} on ${other.day||other.date} exists for ${state.invoices.find(i=>i.id===other.invoice)?.number||'this invoice'}. Check the reference and amount before continuing.`,'Record anyway'))return true;
        await invoke('save_payment',{invoice:state.paymentInvoice,value});
      }
      else await invoke('delete_payment',{invoice:state.paymentInvoice,id});
      await refresh();state.payments=await invoke('list_payments',{invoice:state.paymentInvoice});
      state.paymentForm=newPayment(state.invoices.find(r=>r.id===state.paymentInvoice));render();notify('Payment records updated.');
    } finally {state.locked=false;button.disabled=false;}
  } else if(action==='restore') {
    if(!await confirm('Restore this workspace from a backup?','The selected backup will replace the invoices, contacts, services, receipts, expenses, vendors and receipt files in this profile. A safety copy is saved first. Google Drive uploads and daily folder backups are paused after restore.','Choose backup'))return true;
    state.locked=true;button.disabled=true;
    try {
      await draftWrite;
      const safety=await invoke('restore_backup');
      if(safety){await refresh();state.draft=await invoke('get_draft');state.note=`Backup restored. Your previous workspace is saved at ${safety}.`;state.view='help';render();notify('Workspace restored.');}
    } finally {state.locked=false;button.disabled=false;}
  } else if(action==='project-page') {
    await invoke('open_project_page',{page:id});
  } else if(action==='repair-shortcut') {
    button.disabled=true;
    try {await invoke('repair_start_menu');notify('Shortcut refreshed. Right-click Invoicer In in the opened folder and choose Pin to Start.');}
    finally {button.disabled=false;}
  } else return false;
  return true;
}

document.addEventListener('keydown',event=>{
  if(!(event.ctrlKey||event.metaKey)||event.altKey||modal.open||businessPanel.open||q('#workbench').open||q('#expense-editor[open],#vendor-editor[open]')||state.locked)return;
  const key=event.key.toLowerCase();
  if(key==='s'&&document.activeElement?.matches('[data-accent-control]')) {
    const input=document.activeElement;
    if(!setAccentColor(input.dataset.accentControl,input.value)) {
      event.preventDefault();input.setAttribute('aria-invalid','true');notify('Enter a color such as #086e66.',true);return;
    }
  }
  let button;
  if(key==='n'){event.preventDefault();openDraft().catch(error=>notify(error.message??error,true));return;}
  if(key==='s')button=root.querySelector(`[data-action="${({draft:'save-draft',settings:'save-settings',contact:'save-customer',service:'save-service'})[state.view]}"]`);
  if(key==='k'){event.preventDefault();tools.open('search');return;}
  if(key==='enter'&&state.view==='draft')button=root.querySelector('[data-action="issue"]');
  if(button){event.preventDefault();button.click();}
});
