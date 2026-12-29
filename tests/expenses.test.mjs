import test from 'node:test';
import assert from 'node:assert/strict';
import {expensePaise, expenseRegister} from '../web/expenses.mjs';

const records = [
  {day:'2025-04-01', payee:'Example Garage', category:'Repairs', method:'Cash', paise:10000, reference:'BILL-4', notes:''},
  {day:'2025-03-31', payee:'Example Fuel', category:'Fuel', method:'UPI', paise:10001, reference:'DEMO', notes:'Trip 42'},
  {day:'2025-03-30', payee:'Example Fuel', category:'Fuel', method:'Card', paise:515, reference:'', notes:'Trip 39'},
];

test('outgoing rupees convert to whole paise including Indian grouping', () => {
  for (const [input, expected] of [['.01',1],[' 100.1 ',10010],['1,23,456.78',12345678],
    ['123,456.78',12345678], ['0.29',29], ['10,00,00,00,00,000.00',100_000_000_000_000]]) {
    assert.equal(expensePaise(input), expected);
  }
  for (const bad of ['', '0', '-7', '1e3', '1.345', '12,00', '0,1', '1.2.3', 'NaN', '1000000000000.01'])
    assert.throws(() => expensePaise(bad));
});

test('outgoing totals follow inclusive date, category and text filters', () => {
  assert.equal(expenseRegister(records).total, '₹205.16');
  assert.equal(expenseRegister(records,{to:'2025-03-31'}).total, '₹105.16');
  assert.equal(expenseRegister(records,{from:'2025-03-31'}).total, '₹200.01');
  assert.deepEqual(expenseRegister(records,{from:'2025-03-30',to:'2025-03-31',category:'Fuel',search:' trip 42 '}),
    {rows:[records[1]], total:'₹100.01'});
  assert.equal(expenseRegister(records,{from:'2025-03-31',to:'2025-03-31'}).total, '₹100.01');
  assert.throws(() => expenseRegister(records,{from:'2025-04-01',to:'2025-03-01'}));
  assert.equal(expenseRegister(records,{category:'Other'}).total, '₹0.00');
});

test('find an outgoing payment by payee, method, reference, note or amount', () => {
  for (const term of ['example garage', 'CASH', 'bill-4']) {
    assert.deepEqual(expenseRegister(records,{search:term}).rows, [records[0]]);
  }
  for (const term of ['5.15','trip 39','Card']) {
    assert.deepEqual(expenseRegister(records,{search:term}).rows, [records[2]]);
  }
  assert.equal(expenseRegister([]).total, '₹0.00');
});

test('expense totals stay exact even if the aggregate exceeds Number safe integer limits', () => {
  const entries = Array(100).fill({...records[0],paise:100_000_000_000_000});
  entries.push({...records[1],paise:1});
  assert.equal(expenseRegister(entries).total, '₹10,00,00,00,00,00,000.01');
});
