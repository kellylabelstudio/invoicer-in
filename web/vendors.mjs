import {escapeHtml as e} from './document.mjs';

const field = (name,label,value='',type='text',extra='') => `<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${e(value)}" ${extra}></label>`;
export function vendorsView(icon) {
  return `<section id="vendors-page" aria-label="Vendors">
    <header class="pagehead"><div><span class="eyebrow">Business directory</span><h1>Vendors</h1><p>Keep suppliers and service providers in one place. Select them when recording paid expenses.</p></div><div class="actions"><button type="button" id="vendor-add" class="primary" disabled>${icon('plus')} New vendor</button></div></header>
    <div class="vendor-overview"><section class="card card-pad"><span class="muted">Active vendors</span><strong id="vendor-active">—</strong></section><section class="card card-pad"><span class="muted">Archived vendors</span><strong id="vendor-archived">—</strong></section></div>
    <section class="card register-card"><div class="regtop"><div class="regname"><h2>Vendor directory</h2><span id="vendor-feedback" role="status"></span></div><label class="search">${icon('search')}<input type="search" id="vendor-search" placeholder="Search vendors" aria-label="Search vendors"></label><label><input type="checkbox" id="vendor-show-archived"> Include archived</label></div><div id="vendor-rows" role="status">Loading vendors…</div></section>
    <dialog id="vendor-editor" aria-labelledby="vendor-title"></dialog>
  </section>`;
}
export async function bindVendors(page,{invoke,icon,state,confirm}) {
  const q = s => page.querySelector(s);
  let vendors;
  try { vendors=await invoke('list_vendors'); }
  catch(error) {q('#vendor-rows').textContent='Unable to open the vendor directory. '+(error.message??error);return;}
  if(!page.isConnected)return;
  const editor=q('#vendor-editor'), rows=q('#vendor-rows'), search=q('#vendor-search'), archived=q('#vendor-show-archived');
  function paint() {
    q('#vendor-active').textContent=vendors.filter(v=>!v.archived).length;
    q('#vendor-archived').textContent=vendors.filter(v=>v.archived).length;
    const term=search.value.trim().toLowerCase();
    const visible=vendors.filter(v=>(archived.checked||!v.archived)&&[v.name,v.contact,v.email,v.phone,v.notes].some(x=>String(x??'').toLowerCase().includes(term)));
    rows.innerHTML=visible.length?`<div class="table-wrap"><table aria-label="Vendors"><thead><tr><th>Business</th><th>Contact</th><th>Phone</th><th>Email</th><th>Status</th><th>Actions</th></tr></thead><tbody>${visible.map(v=>`<tr><td><strong>${e(v.name)}</strong></td><td>${e(v.contact)||'—'}</td><td>${e(v.phone)||'—'}</td><td>${e(v.email)||'—'}</td><td><span class="expense-tag">${v.archived?'Archived':'Active'}</span></td><td><button type="button" data-vendor="${e(v.id)}">${icon('edit')} Edit</button></td></tr>`).join('')}</tbody></table></div>`:`<div class="empty">${icon('people')}<h2>${vendors.length?'No matching vendors':'Add your first vendor'}</h2><p>${vendors.length?'Change the search or archive filter.':'Add a regular supplier, transport partner or service provider.'}</p></div>`;
  }
  function open(vendor) {
    const id=vendor?.id??crypto.randomUUID();
    editor.innerHTML=`<form><h2 id="vendor-title">${vendor?'Edit vendor':'New vendor'}</h2><p class="muted">Vendor details are stored in this business profile. Existing expense payee names remain unchanged.</p><div class="grid">
      ${field('name','Business name',vendor?.name,'text','maxlength="120" required')}
      ${field('contact','Contact person',vendor?.contact,'text','maxlength="120"')}
      ${field('phone','Phone',vendor?.phone,'tel','maxlength="60"')}
      ${field('email','Email',vendor?.email,'email','maxlength="200"')}
      <label class="field full"><span>Notes</span><textarea name="notes" maxlength="500" rows="3">${e(vendor?.notes)}</textarea></label></div>
      <div class="notice error" role="alert"></div><div class="modal-actions">${vendor?`<button type="button" id="vendor-archive" class="subtle">${vendor.archived?'Restore vendor':'Archive vendor'}</button>`:''}<button type="button" id="vendor-cancel">Cancel</button><button type="submit" class="primary">${icon('check')} Save vendor</button></div></form>`;
    const form=editor.querySelector('form');
    const errorBox=form.querySelector('[role=alert]');
    async function save(archive=false) {
      if(state.locked)return;
      if(archive&&(!vendor.archived)&&!await confirm('Archive this vendor?','Previously recorded expenses and payee names are preserved. The vendor will be hidden from new expense choices.','Archive vendor'))return;
      state.locked=true; form.inert=true; errorBox.textContent='';
      try {
        const details=archive?{name:vendor.name,contact:vendor.contact,phone:vendor.phone,email:vendor.email,notes:vendor.notes}:Object.fromEntries(new FormData(form));
        const saved=await invoke('save_vendor',{value:{...details,id,revision:vendor?.revision??0,archived:archive?!vendor.archived:(vendor?.archived??false)}});
        const index=vendors.findIndex(v=>v.id===id);
        if(index<0)vendors.push(saved);else vendors[index]=saved;
        vendors.sort((a,b)=>a.name.localeCompare(b.name,'en-IN'));
        editor.close(); paint();q('#vendor-feedback').textContent=archive?(saved.archived?'Vendor archived.':'Vendor restored.'):'Vendor saved.';
      }catch(error){errorBox.textContent=error.message??error;}
      finally {state.locked=false;form.inert=false;}
    }
    form.onsubmit=event=>{event.preventDefault(); if(form.reportValidity())save();};
    q('#vendor-cancel').onclick=()=>{if(!state.locked)editor.close();};
    if(vendor)q('#vendor-archive').onclick=()=>save(true);
    editor.oncancel=event=>{if(state.locked)event.preventDefault();};
    editor.onkeydown=event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();if(!state.locked)form.requestSubmit();}};
    editor.showModal();form.elements.name.focus();
  }
  q('#vendor-add').disabled=false;q('#vendor-add').onclick=()=>open();
  search.oninput=paint;archived.onchange=paint;
  rows.onclick=event=>{const target=event.target.closest('button[data-vendor]');if(target)open(vendors.find(v=>v.id===target.dataset.vendor));};
  paint();
}
