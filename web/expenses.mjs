import {escapeHtml as e, displayDate} from './document.mjs';
import {shortDay} from './register.mjs';
import {harbour} from './harbour.mjs';
import {buildExpenseReport,expenseMoney,expensePdf} from './expense-report.mjs';

const categories = ['Fuel', 'Tolls & parking', 'Freight & transport', 'Loading & unloading',
  'Vehicle maintenance', 'Driver allowance', 'Office expenses', 'Other'];
const methods = ['Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque', 'Other'];

// Convert typed rupees once, using decimal digits throughout. Accept both
// Indian and western digit grouping without silently dropping stray commas.
export function expensePaise(input) {
  const value = String(input).trim();
  if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{0,2})?|\.\d{1,2})$/.test(value))
    throw Error('Enter an amount in rupees with up to two decimal places.');
  const [whole, cents = ''] = value.replaceAll(',', '').split('.');
  const paise = BigInt(whole + cents.padEnd(2, '0'));
  if (paise < 1n || paise > 100_000_000_000_000n)
    throw Error('Enter an amount from ₹0.01 to ₹10,00,00,00,00,000.');
  return Number(paise);
}

function decimal(paise, grouped = false) {
  const n = BigInt(paise);
  const rupees = n / 100n;
  return (grouped ? rupees.toLocaleString('en-IN') : String(rupees)) + '.' + String(n % 100n).padStart(2, '0');
}
const money = amount => '₹' + decimal(amount, true);
const unique = values => [...new Set(values)].sort((a,b) => a.localeCompare(b, 'en-IN'));
const option = value => `<option value="${e(value)}">${e(value)}</option>`;

export function expenseRegister(records, {search = '', category = '', from = '', to = ''} = {}) {
  if (from && to && to < from) throw Error('Choose an end date on or after the start date.');
  const query = search.trim().toLowerCase();
  const rows = records.filter(row =>
    (!from || row.day >= from) && (!to || row.day <= to) &&
    (!category || row.category === category) &&
    (!query || [row.payee, row.notes, row.reference, row.category, row.method, row.day,
      displayDate(row.day), shortDay(row.day), decimal(row.paise), money(row.paise)]
      .some(value => value.toLowerCase().includes(query))));
  const total = rows.reduce((sum, row) => sum + BigInt(row.paise), 0n);
  return {rows, total: money(total)};
}

export function expensesView(icon, waves) {
  return `<section id="expenses" aria-label="Expenses">
    <div class="numbers expense-banner">${harbour}${waves()}
      <div class="expense-summary" role="status">
        <h1>${icon('wallet')}Total paid out</h1>
        <strong id="expense-total">—</strong>
        <span id="expense-count">Loading expenses…</span>
      </div>
    </div>
    <section class="card register-card">
      <div class="regtop">
        <div class="regname"><h2>Expense register</h2><span id="expense-feedback" role="status"></span></div>
        <div class="actions"><button id="expense-pdf" type="button" disabled>${icon('report')}Export PDF</button><button id="add-expense" class="primary" type="button" disabled>${icon('plus')}Record expense</button></div>
      </div>
      <div class="expense-filters">
        <label class="field"><span>Search expenses</span><span class="search">${icon('search')}<input type="search" name="expenseSearch" placeholder="Payee, method, reference…" aria-label="Search expenses"></span></label>
        <label class="field"><span>Category</span><select id="expense-category"><option value="">All categories</option></select></label>
        <label class="field"><span>From</span><input type="date" id="expense-from" min="0001-01-01" max="9999-12-31"></label>
        <label class="field"><span>To</span><input type="date" id="expense-to" min="0001-01-01" max="9999-12-31"></label>
        <button type="button" class="subtle" id="expense-clear">Reset</button>
      </div>
      <div id="expense-category-summary" aria-label="Matching expense totals by category"></div>
      <div id="expense-rows"></div>
    </section>
    <dialog id="expense-editor" aria-labelledby="expense-title"></dialog>
  </section>`;
}

function expenseRows(rows, hasRecords, icon) {
  if (!rows.length) return `<div class="empty">${icon('wallet')}
    <h2>${hasRecords ? 'No matching expenses' : 'No expenses recorded yet'}</h2>
    <p>${hasRecords ? 'Try a different date, category or search.' :
      'Use Record expense to log fuel, tolls or other costs the business has already paid.'}</p></div>`;
  return `<div class="table-wrap"><table aria-label="Recorded expenses">
    <thead><tr><th>Paid on</th><th>Paid to</th><th>Category</th><th>Method</th>
      <th class="expense-money">Amount</th><th>Actions</th></tr></thead>
    <tbody>${rows.map(row => `<tr>
      <td>${e(shortDay(row.day))}</td>
      <td><strong title="${e(row.payee)}">${e(row.payee)}</strong>
        ${row.notes ? `<small title="${e(row.notes)}">${e(row.notes)}</small>` : ''}</td>
      <td><span class="expense-tag" title="${e(row.category)}">${e(row.category)}</span></td>
      <td>${e(row.method)}${row.reference ? `<small title="${e(row.reference)}">${e(row.reference)}</small>` : ''}</td>
      <td class="expense-money">${money(row.paise)}</td>
      <td><button type="button" data-expense="${e(row.id)}" aria-label="Edit expense for ${e(row.payee)}">${icon('edit')}Edit</button></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

function expenseForm(row, records, today, icon, vendors, prefill) {
  const editing = Boolean(row);
  return `<form autocomplete="off">
    <h2 id="expense-title">${editing ? 'Edit expense' : 'Record expense'}</h2>
    <p>Log a payment already made. This won’t send money or change customer balances.</p>
    <div class="grid">
      <label class="field full"><span>Vendor (optional)</span>
        <select name="vendorId"><option value="">Unlinked expense</option>${vendors.filter(v=>!v.archived||v.id===row?.vendorId).map(v=>`<option value="${e(v.id)}" ${v.id===(row?.vendorId??prefill?.id)?'selected':''}>${e(v.name)}${v.archived?' (archived)':''}</option>`).join('')}</select></label>
      <label class="field full"><span>Paid to</span>
        <input name="payee" list="expense-payees" required maxlength="120" placeholder="Supplier, driver or business" value="${e(row?.payee??prefill?.name)}">
        <datalist id="expense-payees">${unique(records.map(r => r.payee)).map(option).join('')}</datalist>
      </label>
      <label class="field"><span>Amount paid (₹)</span>
        <input name="amount" inputmode="decimal" required maxlength="22" placeholder="0.00" value="${editing ? decimal(row.paise) : ''}"></label>
      <label class="field"><span>Paid on</span>
        <input name="day" type="date" required min="0001-01-01" max="${today}" value="${e(row?.day ?? today)}"></label>
      <label class="field"><span>Category</span>
        <input name="category" required maxlength="60" list="expense-types" placeholder="Choose or type a category" value="${e(row?.category??prefill?.category)}">
        <datalist id="expense-types">${unique([...categories, ...records.map(r => r.category)]).map(option).join('')}</datalist>
      </label>
      <label class="field"><span>Payment method</span>
        <select name="method" required><option value="">Choose method</option>${methods.map(option).join('')}</select></label>
      <label class="field full"><span>Reference (optional)</span>
        <input name="reference" maxlength="120" placeholder="Bill no., UTR or receipt no." value="${e(row?.reference)}"></label>
      <label class="field full"><span>Notes (optional)</span>
        <textarea name="notes" maxlength="500" rows="2" placeholder="Trip, vehicle or reason for payment">${e(row?.notes)}</textarea></label>
    </div>
    ${editing?`<section class="receipt-panel" aria-label="Receipt attachments"><h3>Receipt attachments</h3><p>Up to five PDF, JPEG or PNG files, 10 MiB each. These files are saved immediately to this expense and included in local backups, not Drive backups.</p><div id="expense-receipt-list" aria-live="polite">Loading attached receipts…</div><button type="button" id="expense-attach" disabled>${icon('plus')} Attach receipt</button></section>`:'<p class="muted">After saving this expense, you can attach its receipts from Edit.</p>'}
    <div class="notice error" role="alert"></div>
    <div class="modal-actions">
      ${editing ? '<button type="button" class="subtle" id="remove-expense">Remove</button>' : ''}
      <button type="button" id="cancel-expense">Cancel</button>
      <button type="submit" class="primary">${icon('check')}${editing ? 'Save changes' : 'Save expense'}</button>
    </div>
  </form>`;
}

export async function bindExpenses(page, {invoke, icon, today, confirm, state, notify, fontBytes, asBase64,startVendorId}) {
  const find = selector => page.querySelector(selector);
  const dialog = find('#expense-editor');
  const add = find('#add-expense');
  const pdfButton=find('#expense-pdf'), categorySummary=find('#expense-category-summary');
  const search = find('[type=search]');
  const category = find('#expense-category');
  const from = find('#expense-from'), to = find('#expense-to');
  const table = find('#expense-rows');
  const count = find('#expense-count');
  const total = find('#expense-total');
  const clear = find('#expense-clear');
  const feedback = find('#expense-feedback');
  let feedbackTimer;
  let records,vendors,visibleReport=null;
  try {
    [records,vendors] = await Promise.all([invoke('list_expenses'),invoke('list_vendors')]);
  } catch (error) {
    count.textContent = 'Expenses unavailable';
    table.textContent = 'Reopen Expenses to retry. ' + (error.message ?? error);
    return;
  }
  if (!page.isConnected) return;

  function updateCategories() {
    const previous = category.value;
    const options = unique(records.map(row => row.category));
    category.innerHTML = '<option value="">All categories</option>' + options.map(option).join('');
    if (options.includes(previous)) category.value = previous;
  }

  function paint() {
    const filters = {search: search.value, from: from.value, to: to.value, category: category.value};
    const active = Object.values(filters).some(Boolean) || !from.validity.valid || !to.validity.valid;
    clear.disabled = !active;
    try {
      if (!from.validity.valid || !to.validity.valid) throw Error('Enter valid dates or clear the date fields.');
      const result = expenseRegister(records, filters);
      const n = result.rows.length;
      visibleReport=buildExpenseReport(result.rows,filters);
      categorySummary.innerHTML=visibleReport.categories.slice(0,8).map(c=>`<div><span>${e(c.name)} · ${c.count}</span><b>${expenseMoney(c.paise)}</b></div>`).join('')+(visibleReport.categories.length>8?'<small>Export PDF for all categories.</small>':'');
      pdfButton.disabled=!n;
      total.textContent = result.total;
      count.textContent = `${n} expense${n === 1 ? '' : 's'} · ${active ? 'Matching filters' : 'All dates'}`;
      table.innerHTML = expenseRows(result.rows, records.length > 0, icon);
      return result.rows;
    } catch (error) {
      total.textContent = '—';
      visibleReport=null;pdfButton.disabled=true;categorySummary.replaceChildren();
      count.textContent = 'Check filters';
      table.textContent = error.message;
      return [];
    }
  }

  function resetFilters() {
    search.value = category.value = from.value = to.value = '';
    paint();
  }

  function editor(row, vendorId=null) {
    const id = row?.id ?? crypto.randomUUID();
    const prefill=!row&&vendors.find(v=>v.id===vendorId&&!v.archived);
    dialog.innerHTML = expenseForm(row, records, today(), icon, vendors, prefill);
    const form = dialog.querySelector('form');
    form.elements.method.value = row?.method ?? prefill?.method ?? '';
    let previous=prefill||null;
    form.elements.vendorId.onchange=()=>{
      const selected=vendors.find(v=>v.id===form.elements.vendorId.value);
      // Linking old bills must never silently alter their historical payee,
      // category or payment method. Defaults apply only to new entries.
      if(row||!selected)return;
      if(!form.elements.payee.value||form.elements.payee.value===previous?.name)form.elements.payee.value=selected.name;
      if(!form.elements.category.value||form.elements.category.value===previous?.category)form.elements.category.value=selected.category||'';
      if(!form.elements.method.value||form.elements.method.value===previous?.method)form.elements.method.value=selected.method||'';
      previous=selected;
    };
    const errorBox = form.querySelector('[role=alert]');
    const cancel = find('#cancel-expense');
    const remove = find('#remove-expense');
    cancel.onclick = () => { if (!state.locked) dialog.close(); };
    dialog.oncancel = event => { if (state.locked) event.preventDefault(); };
    dialog.onkeydown = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!state.locked) form.requestSubmit();
      }
    };

    async function write(removing) {
      if (state.locked) return;
      errorBox.textContent = '';
      if (removing && !await confirm('Remove expense?',
          `Remove ${money(row.paise)} paid to ${row.payee} on ${shortDay(row.day)} from this register? Any attached receipts will also be removed. This won’t reverse the payment.`,
          'Remove expense')) return;
      state.locked = true;
      try {
        if (removing) {
          await invoke('delete_expense', {id, revision: row.revision});
          records = records.filter(item => item.id !== id);
        } else {
          const fields = Object.fromEntries(new FormData(form));
          const {amount, ...details} = fields;
          const value = {...details, vendorId:details.vendorId||null, id, revision: row?.revision ?? 0, paise: expensePaise(amount)};
          const saved = await invoke('save_expense', {value});
          if (row) records[records.indexOf(row)] = saved;
          else records.unshift(saved);
          records.sort((a,b) => b.day.localeCompare(a.day));
        }
        dialog.close();
        updateCategories();
        const shown = paint();
        const hidden = !removing && !shown.some(item => item.id === id);
        if (hidden) resetFilters();
        const message = removing ? 'Expense removed.' : row ? 'Expense updated.' : 'Expense saved.';
        // Keep confirmation away from controls, even on the last visible row.
        clearTimeout(feedbackTimer);
        feedback.textContent = message + (hidden ? ' Filters cleared.' : '');
        feedbackTimer = setTimeout(() => { feedback.textContent = ''; }, 4700);
      } catch (error) {
        errorBox.textContent = error.message ?? error;
        errorBox.scrollIntoView({block:'nearest'});
      } finally {
        state.locked = false;
      }
    }
    if(row) {
      const receiptList=find('#expense-receipt-list'), attach=find('#expense-attach');
      let files=[];
      async function refreshReceipts(){
        if(!receiptList?.isConnected)return;
        try {
          files=await invoke('list_expense_receipts',{expenseId:id});
          if(!receiptList.isConnected)return;
          receiptList.innerHTML=files.length?files.map(file=>`<div class="receipt-row"><span><b>${e(file.name)}</b><br>${Math.ceil(file.size/1024)} KiB</span>${["image/png","image/jpeg"].includes(file.mime)?`<button type="button" data-receipt-preview="${e(file.id)}">View</button>`: ''}<button type="button" data-receipt-export="${e(file.id)}" aria-label="Save copy of ${e(file.name)}">Save copy</button><button type="button" data-receipt-remove="${e(file.id)}" aria-label="Remove ${e(file.name)}">Remove</button></div>`).join(''):'<p>No files attached.</p>';
          attach.disabled=files.length>=5;
        }catch(error){receiptList.textContent='Unable to list receipts. '+(error.message??error);attach.disabled=true;}
      }
      async function receiptAction(action,file){
        if(state.locked)return;
        if(action==='remove'&&!await confirm('Remove receipt file?',`Remove ${file.name} from this expense? The original file is unchanged.`,'Remove receipt'))return;
        state.locked=true;form.inert=true;errorBox.textContent='';
        try{
          if(action==='attach')await invoke('attach_expense_receipt',{expenseId:id,revision:row.revision});
          if(action==='remove')await invoke('delete_expense_receipt',{expenseId:id,id:file.id,revision:row.revision});
          if(action==='export') {
            if(await invoke('export_expense_receipt',{expenseId:id,id:file.id}))notify('Receipt copy saved.');
          }
          await refreshReceipts();
        } catch(error){errorBox.textContent=error.message??error;}
        finally{state.locked=false;form.inert=false;}
      }
      attach.onclick=()=>receiptAction('attach');
      receiptList.onclick=event=>{
        const target=event.target.closest('button[data-receipt-remove],button[data-receipt-export],button[data-receipt-preview]');
        if(!target)return;
        const remove=target.dataset.receiptRemove, preview=target.dataset.receiptPreview;
        const selected=files.find(f=>f.id===(remove??preview??target.dataset.receiptExport));
        if(!selected||state.locked)return;
        if(preview){
          const parent=target.closest('.receipt-row'), old=parent.querySelector('img');
          if(old){old.remove();target.textContent='View';return;}
          state.locked=true;form.inert=true;errorBox.textContent='';
          (async()=>{
            try{
              const src=await invoke('preview_expense_receipt',{expenseId:id,id:selected.id});
              if(!/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(src))throw Error('Invalid receipt preview.');
              const image=new Image();image.alt=selected.name;image.src=src;
              await image.decode();if(parent.isConnected){parent.append(image);target.textContent='Hide';}
            }catch(error){errorBox.textContent=error.message??error;}
            finally{state.locked=false;form.inert=false;}
          })();
          return;
        }
        receiptAction(remove?'remove':'export',selected);
      };
      refreshReceipts();
    }
    form.onsubmit = event => { event.preventDefault(); write(false); };
    if (remove) remove.onclick = () => write(true);
    dialog.showModal();
    form.elements.payee.focus();
  }

  pdfButton.onclick=async()=>{
    if(!visibleReport||!visibleReport.count||state.locked)return;
    const report=visibleReport;
    state.locked=true;pdfButton.disabled=true;
    try{
      const bytes=await expensePdf({report,seller:state.settings.seller??{},generated:today(),fontBytes:await fontBytes()});
      const dates=report.records.map(r=>r.day).sort();
      if(await invoke('export_report',{from:report.from||dates[0],to:report.to||dates.at(-1),customer:null,kind:'expenses',pdf:asBase64(bytes)}))notify('Expense report saved.');
    }catch(error){notify(error.message??error,true);}
    finally{state.locked=false;if(page.isConnected)paint();}
  };
  add.disabled = false;
  add.onclick = () => editor();
  table.onclick = event => {
    const button = event.target.closest('button[data-expense]');
    if (button) editor(records.find(row => row.id === button.dataset.expense));
  };
  clear.onclick = resetFilters;
  find('.expense-filters').oninput = paint;
  updateCategories();
  paint();
  if(startVendorId&&vendors.some(v=>v.id===startVendorId&&!v.archived))editor(null,startVendorId);
}
