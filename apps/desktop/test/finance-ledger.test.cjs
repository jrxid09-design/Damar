'use strict';
// Finance ledger: totals only from recorded entries, empty stays honest,
// CRUD persists to the real file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createFinanceLedger } = require('../src/core-host/finance.cjs');

test('finance ledger CRUD + honest empty state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-finance-'));
  const file = path.join(dir, 'finance-ledger.json');
  const fin = createFinanceLedger({ file });
  let s = fin.status();
  assert.equal(s.terhubung, true);
  assert.equal(s.entryCount, 0);
  assert.deepEqual(s.totals, {});
  assert.match(s.note, /kosong/);
  const a = fin.create({ kind: 'income', amount: 1500000, currency: 'idr', category: 'kredit', source: 'uji' });
  const b = fin.create({ kind: 'expense', amount: 250000, category: 'pod' });
  s = fin.status();
  assert.equal(s.entryCount, 2);
  assert.deepEqual(s.totals.IDR, { income: 1500000, expense: 250000, net: 1250000, count: 2 });
  fin.update(b.id, { amount: 300000 });
  assert.equal(fin.status().totals.IDR.net, 1200000);
  assert.throws(() => fin.create({ kind: 'income', amount: 0 }), /FINANCE_AMOUNT_REQUIRED/);
  assert.throws(() => fin.create({ kind: 'hack', amount: 1 }), /FINANCE_KIND_INVALID/);
  fin.remove(a.id); fin.remove(b.id);
  s = createFinanceLedger({ file }).status();
  assert.equal(s.entryCount, 0);
  assert.deepEqual(s.totals, {});
});
