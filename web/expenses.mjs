import {escapeHtml as e, displayDate} from './document.mjs';
import {shortDay} from './register.mjs';
import {harbour} from './harbour.mjs';

import {possibleDuplicate} from './ledger.mjs';
import {categories,methods} from './vendors.mjs';
import {bindReceipts} from './receipts.mjs';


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
        <div class="actions">
          <button type="button" id="expense-report" disabled title="Use dates and category. Text search does not apply to the PDF.">${icon('report')}Expense report</button>
          <button id="add-expense" class="primary" type="button" disabled>${icon('plus')}Record expense</button>
        </div>
      </div>
      <div class="expense-filters">
        <label class="field"><span>Search expenses</span><span class="search">${icon('search')}<input type="search" name="expenseSearch" placeholder="Payee, method, reference…" aria-label="Search expenses"></span></label>
        <label class="field"><span>Category</span><select id="expense-category"><option value="">All categories</option></select></label>
        <label class="field"><span>From</span><input type="date" id="expense-from" min="0001-01-01" max="9999-12-31"></label>
        <label class="field"><span>To</span><input type="date" id="expense-to" min="0001-01-01" max="9999-12-31"></label>
        <button type="button" class="subtle" id="expense-clear">Reset</button>
      </div>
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
        ${row.attachments?.length?`<span class="bill-count">${icon('clip')}${row.attachments.length} file${row.attachments.length===1?'':'s'}</span>`:''}
        ${row.notes ? `<small title="${e(row.notes)}">${e(row.notes)}</small>` : ''}</td>
      <td><span class="expense-tag" title="${e(row.category)}">${e(row.category)}</span></td>
      <td>${e(row.method)}${row.reference ? `<small title="${e(row.reference)}">${e(row.reference)}</small>` : ''}</td>
      <td class="expense-money">${money(row.paise)}</td>
      <td><button type="button" data-expense="${e(row.id)}" aria-label="Edit expense for ${e(row.payee)}">${icon('edit')}Edit</button></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

function expenseForm(row, records, today, icon, vendors) {
  const editing = Boolean(row);
  return `<form autocomplete="off">
    <h2 id="expense-title">${editing ? 'Edit expense' : 'Record expense'}</h2>
    <p>Log a payment already made. This won’t send money or change customer balances.</p>
    <div class="grid">
      <label class="field"><span>Saved vendor</span>
        <select id="expense-vendor"><option value="">One-off payee</option>
          ${vendors.filter(v=>!v.archived||v.id===row?.vendorId).map(v=>
            `<option value="${e(v.id)}">${e(v.name)}${v.archived?' (archived)':''}</option>`).join('')}
        </select>
      </label>
      <label class="field"><span>Paid to</span>
        <input name="payee" list="expense-payees" required maxlength="120" placeholder="Supplier, driver or business" value="${e(row?.payee)}">
        <datalist id="expense-payees">${unique(records.map(r => r.payee)).map(option).join('')}</datalist>
      </label>
      <label class="field"><span>Amount paid (₹)</span>
        <input name="amount" inputmode="decimal" required maxlength="22" placeholder="0.00" value="${editing ? decimal(row.paise) : ''}"></label>
      <label class="field"><span>Paid on</span>
        <input name="day" type="date" required min="0001-01-01" max="${today}" value="${e(row?.day ?? today)}"></label>
      <label class="field"><span>Category</span>
        <input name="category" required maxlength="60" list="expense-types" placeholder="Choose or type a category" value="${e(row?.category)}">
        <datalist id="expense-types">${unique([...categories, ...records.map(r => r.category)]).map(option).join('')}</datalist>
      </label>
      <label class="field"><span>Payment method</span>
        <select name="method" required><option value="">Choose method</option>${methods.map(option).join('')}</select></label>
      <label class="field"><span>Reference (optional)</span>
        <input name="reference" maxlength="120" placeholder="Bill no., UTR or receipt no." value="${e(row?.reference)}"></label>
      <label class="field"><span>Notes (optional)</span>
        <textarea name="notes" maxlength="500" rows="2" placeholder="Trip, vehicle or reason for payment">${e(row?.notes)}</textarea></label>
    </div>
    <section class="bills">
      <div><strong>Receipts &amp; bills</strong><button type="button" id="choose-files">${icon('clip')}Attach files</button></div>
      <input type="file" multiple hidden accept=".pdf,.jpeg,.jpg,.png">
      <small>PDF, JPEG or PNG · Up to 5 files, 5 MB each, 10 MB total</small>
      <div id="bill-list"></div>
      <div role="status"></div>
    </section>
    <div class="notice error" role="alert"></div>
    <div class="modal-actions">
      ${editing ? '<button type="button" class="subtle" id="remove-expense">Remove</button>' : ''}
      <button type="button" id="cancel-expense">Cancel</button>
      <button type="submit" class="primary">${icon('check')}${editing ? 'Save changes' : 'Save expense'}</button>
    </div>
  </form>`;
}

export async function bindExpenses(page, {invoke, icon, today, confirm, state, asBase64, openReport, startExpense}) {
  const find = selector => page.querySelector(selector);
  const dialog = find('#expense-editor');
  const add = find('#add-expense');
  const search = find('[type=search]');
  const category = find('#expense-category');
  const from = find('#expense-from'), to = find('#expense-to');
  const table = find('#expense-rows');
  const count = find('#expense-count');
  const total = find('#expense-total');
  const clear = find('#expense-clear');
  const feedback = find('#expense-feedback');
  let feedbackTimer;
  const report = find('#expense-report');
  let records, vendors;
  try {
    [records, vendors] = await Promise.all([invoke('list_expenses'),invoke('list_vendors')]);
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
      report.disabled = !records.length;
      total.textContent = result.total;
      count.textContent = `${n} expense${n === 1 ? '' : 's'} · ${active ? 'Matching filters' : 'All dates'}`;
      table.innerHTML = expenseRows(result.rows, records.length > 0, icon);
      return result.rows;
    } catch (error) {
      total.textContent = '—';
      report.disabled = true;
      count.textContent = 'Check filters';
      table.textContent = error.message;
      return [];
    }
  }

  function resetFilters() {
    search.value = category.value = from.value = to.value = '';
    paint();
  }

  function editor(row, vendorId, imported) {
    const id = row?.id ?? crypto.randomUUID();
    dialog.innerHTML = expenseForm(row, records, today(), icon, vendors);
    const form = dialog.querySelector('form');
    form.elements.method.value = row?.method ?? '';
    const errorBox = form.querySelector('[role=alert]');
    const vendor = find('#expense-vendor');
    vendor.value = row?.vendorId ?? vendorId ?? '';
    const fields = form.elements;
    function chooseVendor() {
      const selected = vendors.find(v=>v.id===vendor.value);
      fields.payee.readOnly = Boolean(selected);
      if (selected) {
        fields.payee.value = row?.vendorId===selected.id ? row.payee : selected.name;
        if (!row) {
          fields.category.value = selected.category;
          fields.method.value = selected.method;
        }
      } else {
        fields.payee.value = row?.payee ?? '';
        if(!row) fields.method.value = fields.category.value = '';
      }
    }
    vendor.onchange = chooseVendor;
    chooseVendor();
    const attachments = bindReceipts(form,row,{invoke,state,asBase64,errorBox});
    if(imported?.data){
      const {supplier,total,day,reference,description}=imported.data;
      fields.payee.value=supplier;fields.amount.value=total;fields.reference.value=reference;
      fields.day.value=day||'';fields.notes.value=description;
      if(imported.file){
        const files=new DataTransfer();
        files.items.add(imported.file);
        const file=form.querySelector('input[type=file]');
        file.files=files.files;file.onchange();
      }
    }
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
          `Remove ${money(row.paise)} paid to ${row.payee} on ${shortDay(row.day)} from this register?${row.attachments?.length?' Receipt files will move to the recycle bin.':''} This won’t reverse the payment.`,
          'Remove expense')) return;
      state.locked = form.inert = true;
      try {
        if (removing) {
          await invoke('delete_expense', {id, revision: row.revision});
          records = records.filter(item => item.id !== id);
        } else {
          const fields = Object.fromEntries(new FormData(form));
          const {amount, ...details} = fields;
          const value = {...details, id, revision: row?.revision ?? 0, paise: expensePaise(amount)};
          const existing=possibleDuplicate(records,value);
          if(existing&&!await confirm('Possible duplicate expense',
            `${existing.payee} · ${money(existing.paise)} · ${shortDay(existing.day)} matches the reference or the date and amount. Save another entry?`,'Save anyway'))return;
          const related = {vendorId:vendor.value||null, ...await attachments()};
          const saved = await invoke('save_expense', {value,related});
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
        state.locked = form.inert = false;
      }
    }
    form.onsubmit = event => { event.preventDefault(); write(false); };
    if (remove) remove.onclick = () => write(true);
    dialog.showModal();
    (vendor.value ? fields.amount : fields.payee).focus();
  }

  add.disabled = false;
  add.onclick = () => editor();
  table.onclick = event => {
    const button = event.target.closest('button[data-expense]');
    if (button) editor(records.find(row => row.id === button.dataset.expense));
  };
  report.onclick = () => {
    const first = records.reduce((day,r)=>day<r.day?day:r.day, to.value||today());
    openReport(from.value||first,to.value||today(),category.value);
  };
  clear.onclick = resetFilters;
  find('.expense-filters').oninput = paint;
  if (startExpense?.id){
    const row=records.find(r=>r.id===startExpense.id);
    if(row)editor(row);
  } else if(startExpense)editor(null,startExpense.vendorId,startExpense);
  updateCategories();
  paint();
}
