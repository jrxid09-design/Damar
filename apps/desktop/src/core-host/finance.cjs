'use strict';
// Finance organ (Core-local ledger): the Owner's own book of money entries,
// persisted beside the Owner settings (profile scope, survives Core sessions).
// No external account is connected and no balance is ever invented: totals are
// computed only from entries the Owner (or Damar for the Owner) recorded here.
// CRUD goes through the Core API (r9-routes /api/r9/finance*), owner only,
// matching the Control admin principle: every segment is full CRUD over the
// real store, nothing read-only, nothing hidden behind a summary.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const KINDS = new Set(['income', 'expense', 'note']);
const MAX_ENTRIES = 5000;

function fail(status, error) { return Object.assign(Error(error), { status }); }
const clean = (v, n) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, n);

function normalize(input, existing = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'FINANCE_ENTRY_INVALID');
  const kind = input.kind !== undefined ? String(input.kind) : (existing?.kind || 'expense');
  if (!KINDS.has(kind)) throw fail(400, 'FINANCE_KIND_INVALID');
  let amount = input.amount !== undefined ? Number(input.amount) : (existing?.amount ?? 0);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e15) throw fail(400, 'FINANCE_AMOUNT_INVALID');
  amount = Math.round(amount * 100) / 100;
  if (kind !== 'note' && amount <= 0) throw fail(400, 'FINANCE_AMOUNT_REQUIRED');
  const currency = clean(input.currency !== undefined ? input.currency : (existing?.currency || 'IDR'), 8).toUpperCase() || 'IDR';
  if (!/^[A-Z]{3,8}$/.test(currency)) throw fail(400, 'FINANCE_CURRENCY_INVALID');
  const atRaw = input.at !== undefined ? input.at : (existing?.at || null);
  let at = null;
  if (atRaw !== null && atRaw !== undefined && atRaw !== '') {
    const t = typeof atRaw === 'number' ? atRaw : Date.parse(String(atRaw));
    if (!Number.isFinite(t)) throw fail(400, 'FINANCE_DATE_INVALID');
    at = new Date(t).toISOString();
  }
  return {
    kind, amount, currency, at,
    category: clean(input.category !== undefined ? input.category : (existing?.category || ''), 80),
    note: clean(input.note !== undefined ? input.note : (existing?.note || ''), 500),
    source: clean(input.source !== undefined ? input.source : (existing?.source || ''), 120),
  };
}

function createFinanceLedger({ file } = {}) {
  if (!file || !path.isAbsolute(file)) throw Error('FINANCE_FILE_REQUIRED');
  function read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(parsed?.entries) ? parsed.entries.filter(e => e && typeof e.id === 'string') : [];
    } catch { return []; }
  }
  function write(entries) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 1), 'utf8');
    fs.renameSync(tmp, file);
  }
  function status() {
    const entries = read();
    const totals = {};
    for (const e of entries) {
      const t = totals[e.currency] || (totals[e.currency] = { income: 0, expense: 0, net: 0, count: 0 });
      if (e.kind === 'income') t.income += e.amount;
      else if (e.kind === 'expense') t.expense += e.amount;
      t.count += 1;
    }
    for (const t of Object.values(totals)) {
      t.income = Math.round(t.income * 100) / 100;
      t.expense = Math.round(t.expense * 100) / 100;
      t.net = Math.round((t.income - t.expense) * 100) / 100;
    }
    const sorted = [...entries].sort((a, b) => String(b.at || b.createdAt).localeCompare(String(a.at || a.createdAt)));
    return {
      terhubung: true, connected: true, source: 'core-local-ledger',
      entryCount: entries.length, totals,
      entries: sorted.slice(0, 200),
      note: entries.length ? 'Total dihitung hanya dari entri ledger lokal ini; tidak ada rekening eksternal terhubung.'
        : 'Ledger lokal terhubung dan masih kosong: belum ada entri, tidak ada saldo yang dikarang.',
      generatedAt: Date.now(),
    };
  }
  function create(input) {
    const entries = read();
    if (entries.length >= MAX_ENTRIES) throw fail(409, 'FINANCE_LEDGER_FULL');
    const now = new Date().toISOString();
    const entry = { id: 'fin_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16), ...normalize(input), createdAt: now, updatedAt: now };
    if (!entry.at) entry.at = now;
    entries.push(entry); write(entries);
    return entry;
  }
  function update(id, input) {
    const entries = read();
    const i = entries.findIndex(e => e.id === id);
    if (i < 0) throw fail(404, 'FINANCE_ENTRY_NOT_FOUND');
    const entry = { ...entries[i], ...normalize(input, entries[i]), id: entries[i].id, createdAt: entries[i].createdAt, updatedAt: new Date().toISOString() };
    entries[i] = entry; write(entries);
    return entry;
  }
  function remove(id) {
    const entries = read();
    const next = entries.filter(e => e.id !== id);
    if (next.length === entries.length) throw fail(404, 'FINANCE_ENTRY_NOT_FOUND');
    write(next);
    return { removed: id, entryCount: next.length };
  }
  return { status, create, update, remove, file };
}

module.exports = { createFinanceLedger, normalize };
