import {escapeHtml as e} from './document.mjs';
import {shortDay} from './register.mjs';
import {inr} from './finance.mjs';

export const categories = ['Fuel','Tolls & parking','Freight & transport','Loading & unloading',
  'Vehicle maintenance','Driver allowance','Office expenses','Other'];
export const methods = ['Cash','UPI','Bank transfer','Card','Cheque','Other'];

export function vendorTotals(expenses) {
  const byVendor=new Map();
  for(const r of expenses) {
    if (!r.vendorId) continue;
    const group=byVendor.get(r.vendorId)??{total:0n,rows:[]};
    group.total+=BigInt(r.paise);
    group.rows.push(r);
    byVendor.set(r.vendorId,group);
  }
  return byVendor;
}

export function vendorsView(icon) {
  return `<section id="vendors">
    <header class="book-heading">
      <p>Save the businesses and people you pay regularly.</p>
      <button id="new-vendor" type="button" class="primary" disabled>${icon('plus')}Add vendor</button>
    </header>
    <div class="card register-card">
      <div class="vendor-toolbar">
        <div class="vendor-tabs" role="group" aria-label="Vendor status">
          <button type="button" data-archive="false" aria-pressed="true">Active</button>
          <button type="button" data-archive="true" aria-pressed="false">Archived</button>
        </div>
        <label class="search">${icon('search')}<input type="search" placeholder="Search name, phone or GSTIN" aria-label="Search vendors"></label>
      </div>
      <div id="vendor-list">Loading vendors…</div>
    </div>
    <p class="cash-foot">Totals include all dates for linked expenses. To link an earlier expense, choose Edit in Expenses and select a saved vendor.</p>
    <dialog id="vendor-editor" aria-labelledby="vendor-title"></dialog>
  </section>`;
}

function entry(v, icon) {
  const field=(name,label,limit,attrs='')=>`<label class="field"><span>${label}</span>
    <input name="${name}" maxlength="${limit}" value="${e(v?.[name])}" ${attrs}></label>`;
  return `<form autocomplete="off">
    <h2 id="vendor-title">${v?'Edit vendor':'Add vendor'}</h2>
    <p>Only the name is required. Defaults apply to new expenses.</p>
    <div class="grid">
      ${field('name','Vendor name',120,'required')}
      ${field('gstin','GSTIN',15,'placeholder="Optional"')}
      ${field('contact','Contact person',100)}
      ${field('phone','Phone',40,'type="tel"')}
      ${field('email','Email',150,'type="email"')}
      ${field('address','Address',500)}
      ${field('category','Usual category',60,'list="vendor-categories" placeholder="Choose or type"')}
      <datalist id="vendor-categories">${categories.map(n=>`<option value="${e(n)}"></option>`).join('')}</datalist>
      <label class="field"><span>Usual payment method</span>
        <select name="method"><option value="">Choose each time</option>${methods.map(n=>`<option ${v?.method===n?'selected':''}>${e(n)}</option>`).join('')}</select>
      </label>
    </div>
    <div class="notice error" role="alert"></div>
    <div class="modal-actions">
      ${v?`<button type="button" id="archive-vendor" class="subtle">${v.archived?'Restore':'Archive'}</button>`:''}
      <button type="button" data-dismiss>Cancel</button>
      <button type="submit" class="primary">${icon('check')}Save vendor</button>
    </div>
  </form>`;
}

export async function bindVendors(page,{invoke,icon,state,notify,confirm,openExpense,startVendor}) {
  const list=page.querySelector('#vendor-list'), add=page.querySelector('#new-vendor');
  const dialog=page.querySelector('dialog'), search=page.querySelector('input');
  let vendors,groups,archived=false;
  try {
    const [records,expenses]=await Promise.all([invoke('list_vendors'),invoke('list_expenses')]);
    vendors=records;
    groups=vendorTotals(expenses);
  } catch(err) { list.textContent=err.message??String(err);return; }
  if (!page.isConnected) return;

  function paint() {
    for (const b of page.querySelectorAll('[data-archive]')) {
      b.setAttribute('aria-pressed', String(b.dataset.archive===String(archived)));
    }
    const query=search.value.trim().toLowerCase();
    const filtered=vendors.filter(v=>v.archived===archived &&
      [v.name,v.phone,v.contact,v.gstin,v.email,v.category,v.address].some(s=>s.toLowerCase().includes(query)));
    if(!filtered.length) {
      list.innerHTML=`<div class="empty">${icon('vendor')}<h2>${query?'No matching vendors':archived?'No archived vendors':'No vendors saved yet'}</h2>
        <p>${query?'Try a different name or contact detail.':archived?'Archived vendors keep their expense history.':'Add a supplier or driver to reuse their details when recording an expense.'}</p></div>`;
      return;
    }
    list.innerHTML=filtered.map(v=>{
      const history=groups.get(v.id)??{rows:[],total:0n};
      const info=[v.contact,v.phone,v.email].filter(Boolean).join(' · ');
      const defaults=[v.category,v.method].filter(Boolean).join(' · ');
      return `<article class="vendor-row" data-vendor="${e(v.id)}">
        <div class="vendor-id"><span class="vendor-avatar">${e(v.name.slice(0,1).toUpperCase())}</span>
          <div><h3>${e(v.name)}</h3>${info?`<small>${e(info)}</small>`:''}
          ${v.gstin?`<small>GSTIN ${e(v.gstin)}</small>`:''}
          ${defaults?`<small>${e(defaults)}</small>`:''}</div></div>
        <div class="vendor-total"><strong>${inr(history.total)}</strong><small>${history.rows.length} linked expense${history.rows.length===1?'':'s'}</small></div>
        <div class="actions">
          <button data-edit type="button" aria-label="Edit ${e(v.name)}">${icon('edit')}Edit</button>
          ${v.archived?'':`<button type="button" class="vendor-pay" data-add>${icon('plus')}Record expense</button>`}
        </div>
        ${history.rows.length?`<details><summary>Payment history</summary>
          ${history.rows.map(r=>`<div class="vendor-payment"><span>${e(shortDay(r.day))}</span>
          <span>${e(r.payee)} · ${e(r.category)} · ${e(r.method)}${r.reference?' · '+e(r.reference):''}</span>
          <b>${inr(r.paise)}</b></div>`).join('')}</details>`:''}
      </article>`;
    }).join('');
  }
  function edit(v) {
    const id=v?.id??crypto.randomUUID();
    dialog.innerHTML=entry(v,icon);
    const form=dialog.querySelector('form');
    const alert=form.querySelector('[role=alert]');
    dialog.oncancel=event=>{if(state.locked) event.preventDefault();};
    dialog.onkeydown=event=>{
      if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){
        event.preventDefault(); if(!state.locked) form.requestSubmit();
      }
    };
    form.querySelector('[data-dismiss]').onclick=()=>{if(!state.locked) dialog.close();};
    async function save(toggle=false) {
      if(state.locked)return;
      if(toggle&&!await confirm(v.archived?'Restore vendor?':'Archive vendor?',
          'Saved expenses keep the original payee. Unsaved edits will be discarded.',v.archived?'Restore':'Archive'))return;
      state.locked=form.inert=true;
      try {
        const value=toggle?{...v,archived:!v.archived}:
          {...Object.fromEntries(new FormData(form)), id, revision:v?.revision??0, archived:v?.archived??false};
        const saved=await invoke('save_vendor',{value});
        if(v)vendors[vendors.indexOf(v)]=saved;
        else vendors.push(saved);
        vendors.sort((a,b)=>a.name.localeCompare(b.name,'en-IN'));
        if(!toggle)archived=saved.archived;
        search.value='';
        dialog.close(); paint(); notify(toggle?(saved.archived?'Vendor archived.':'Vendor restored.'):'Vendor saved.');
      }catch(err){alert.textContent=err.message??String(err);alert.scrollIntoView({block:'nearest'});}
      finally{state.locked=form.inert=false;}
    }
    form.onsubmit=event=>{event.preventDefault();save();};
    if(v)form.querySelector('#archive-vendor').onclick=()=>save(true);
    dialog.showModal();
    form.elements.namedItem('name').focus();
  }
  add.disabled=false;
  add.onclick=()=>edit();
  search.oninput=paint;
  for(const b of page.querySelectorAll('[data-archive]'))b.onclick=()=>{archived=b.dataset.archive==='true';paint();};
  list.onclick=event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const selected=vendors.find(v=>v.id===button.closest('article').dataset.vendor);
    if(!selected)return;
    if(button.hasAttribute('data-edit'))edit(selected);
    if(button.hasAttribute('data-add'))openExpense(selected.id);
  };
  paint();
  if(startVendor){
    const vendor=vendors.find(v=>v.id===startVendor);
    if(vendor)edit(vendor);
  }
}
