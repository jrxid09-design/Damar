'use strict';
// CONTROLFIX: CRUD isi memori jangka panjang Core untuk DAMAR Control.
//
// Rute kanonis ASLI (src/routes/api/v1/console.js) + tokenGuard ASLI +
// gerbang front-door core-host ASLI (memoryEntriesGate) dipasang di scratch
// express app dan diuji lewat HTTP loopback sungguhan. DB memori otomatis
// ter-isolasi ke tmpdir di proses test (src/memory/db/index.js, isTestProcess).
//
// Catatan harness: pola "Core lintasan" (tests/control-dashboard.test.cjs)
// menjalankan snapshot kanonis yang di-pin sehingga tidak bisa merangkai rute
// src baru; karenanya router kanonis dan gerbang front-door diuji di sini
// secara langsung tanpa membangun ulang snapshot.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const CONSOLE_TOKEN = 'controlfix-console-token-0123456789abcdef';
const OWNER_TOKEN = 'controlfix-owner-token-0123456789abcdef';
process.env.DAMAR_TOKEN = CONSOLE_TOKEN;

const { tokenGuard } = require('../../../src/core/auth/tokenCompare');
const consoleRouter = require('../../../src/routes/api/v1/console');
const coreHost = require('../src/core-host/core-host.cjs');

const app = express();
app.use(express.json());
// Gerbang front-door yang sama dengan core-host.cjs: tulis memori wajib
// kredensial owner; setelah owner terbukti, Authorization diterjemahkan ke
// token console yang dikenal app kanonis.
app.use('/api/v1/console', (req, res, next) => {
  const gate = coreHost.memoryEntriesGate(req.method, req.originalUrl.split('?')[0], req.headers.authorization, OWNER_TOKEN, CONSOLE_TOKEN);
  if (!gate.ok) return res.status(403).json({ success: false, error: gate.error });
  if (gate.authorization !== undefined) req.headers.authorization = gate.authorization;
  next();
});
app.use('/api/v1/console', tokenGuard({ roleWhenAuthenticated: 'superadmin', surface: 'console' }));
app.use('/api/v1/console', consoleRouter);

let server;
let base;

before(async () => {
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { database } = require('../../../src/memory/db');
  await database.close();
});

async function call(method, route, token, body) {
  const headers = {};
  if (token) headers.authorization = 'Bearer ' + token;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

describe('CONTROLFIX: CRUD isi memori jangka panjang Core', () => {

  it('menolak baca tanpa kredensial dengan 401', async () => {
    const list = await call('GET', '/api/v1/console/memory/entries');
    assert.equal(list.status, 401);
    assert.equal(list.body.success, false);
    const one = await call('GET', '/api/v1/console/memory/entries/1');
    assert.equal(one.status, 401);
  });

  it('menolak tulis dengan kredensial console di gerbang front-door (403 OWNER_REQUIRED)', async () => {
    const post = await call('POST', '/api/v1/console/memory/entries', CONSOLE_TOKEN, { content: 'x', type: 'episodic' });
    assert.equal(post.status, 403);
    assert.equal(post.body.success, false);
    assert.equal(post.body.error, 'OWNER_REQUIRED');
    const patch = await call('PATCH', '/api/v1/console/memory/entries/1', CONSOLE_TOKEN, { content: 'x' });
    assert.equal(patch.status, 403);
    assert.equal(patch.body.error, 'OWNER_REQUIRED');
    const del = await call('DELETE', '/api/v1/console/memory/entries/1', CONSOLE_TOKEN);
    assert.equal(del.status, 403);
    assert.equal(del.body.error, 'OWNER_REQUIRED');
  });

  it('roundtrip CRUD owner: buat, baca teks penuh, ubah, daftar, hapus', async () => {
    const created = await call('POST', '/api/v1/console/memory/entries', OWNER_TOKEN, {
      content: 'CONTROLFIX fakta uji: kopi tubruk Garuda.',
      type: 'preference'
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.success, true);
    const id = created.body.data && created.body.data.id;
    assert.equal(typeof id, 'number');
    assert.equal(created.body.data.content, 'CONTROLFIX fakta uji: kopi tubruk Garuda.');
    assert.equal(created.body.data.type, 'preference');
    assert.equal(created.body.data.source, 'manual');

    // Baca satu dengan kredensial console (jalur baca console).
    const one = await call('GET', '/api/v1/console/memory/entries/' + id, CONSOLE_TOKEN);
    assert.equal(one.status, 200);
    assert.equal(one.body.success, true);
    assert.equal(one.body.data.content, 'CONTROLFIX fakta uji: kopi tubruk Garuda.');

    const updated = await call('PATCH', '/api/v1/console/memory/entries/' + id, OWNER_TOKEN, {
      content: 'CONTROLFIX fakta uji: kopi tubruk Garuda diganti teh.',
      type: 'semantic'
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.success, true);
    assert.equal(updated.body.data.content, 'CONTROLFIX fakta uji: kopi tubruk Garuda diganti teh.');
    assert.equal(updated.body.data.type, 'semantic');

    const list = await call('GET', '/api/v1/console/memory/entries?limit=200', CONSOLE_TOKEN);
    assert.equal(list.status, 200);
    assert.equal(list.body.success, true);
    assert.ok(Number.isFinite(list.body.data.total));
    const item = (list.body.data.items || []).find(x => x.id === id);
    assert.ok(item, 'entri hasil roundtrip ada di daftar');
    assert.equal(item.content, 'CONTROLFIX fakta uji: kopi tubruk Garuda diganti teh.');
    assert.equal(item.type, 'semantic');
    assert.equal(item.source, 'manual');
    assert.equal(typeof item.occurredAt, 'string');
    assert.equal(typeof item.createdAt, 'string');
    assert.equal(item.pinned, false);
    assert.equal(item.sensitive, false);
    assert.ok(item.metadata && typeof item.metadata === 'object');

    const removed = await call('DELETE', '/api/v1/console/memory/entries/' + id, OWNER_TOKEN);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.success, true);

    const gone = await call('GET', '/api/v1/console/memory/entries/' + id, CONSOLE_TOKEN);
    assert.equal(gone.status, 404);
  });

  it('q menelusuri isi memori di seluruh store', async () => {
    const a = await call('POST', '/api/v1/console/memory/entries', OWNER_TOKEN, {
      content: 'CONTROLFIX zar unik xyzzy untuk pencarian.',
      type: 'episodic'
    });
    assert.equal(a.status, 201);
    await call('POST', '/api/v1/console/memory/entries', OWNER_TOKEN, {
      content: 'CONTROLFIX catatan lain yang tidak mengandung penanda itu.',
      type: 'episodic'
    });

    const hit = await call('GET', '/api/v1/console/memory/entries?q=' + encodeURIComponent('xyzzy'), CONSOLE_TOKEN);
    assert.equal(hit.status, 200);
    assert.equal(hit.body.data.total, 1);
    assert.equal(hit.body.data.items.length, 1);
    assert.equal(hit.body.data.items[0].id, a.body.data.id);
    assert.equal(hit.body.data.items[0].content, 'CONTROLFIX zar unik xyzzy untuk pencarian.');
  });

  it('limit dan offset dipatuhi', async () => {
    const tag = 'controlfix-page-' + Date.now();
    await call('POST', '/api/v1/console/memory/entries', OWNER_TOKEN, { content: tag + ' satu', type: 'episodic' });
    await call('POST', '/api/v1/console/memory/entries', OWNER_TOKEN, { content: tag + ' dua', type: 'episodic' });

    const all = await call('GET', '/api/v1/console/memory/entries?q=' + encodeURIComponent(tag), CONSOLE_TOKEN);
    assert.equal(all.body.data.total, 2);
    assert.equal(all.body.data.items.length, 2);

    const first = await call('GET', '/api/v1/console/memory/entries?q=' + encodeURIComponent(tag) + '&limit=1&offset=0', CONSOLE_TOKEN);
    assert.equal(first.body.data.items.length, 1);
    const second = await call('GET', '/api/v1/console/memory/entries?q=' + encodeURIComponent(tag) + '&limit=1&offset=1', CONSOLE_TOKEN);
    assert.equal(second.body.data.items.length, 1);
    assert.notEqual(first.body.data.items[0].id, second.body.data.items[0].id);
  });

  it('gerbang front-door dan kabelnya di core-host.cjs benar', () => {
    // Perilaku gerbang yang sama yang dipakai front door.
    assert.deepEqual(coreHost.memoryEntriesGate('GET', '/api/v1/console/memory/entries', 'Bearer ' + CONSOLE_TOKEN, OWNER_TOKEN, CONSOLE_TOKEN), { ok: true });
    assert.deepEqual(coreHost.memoryEntriesGate('GET', '/api/v1/console/memory/entries/12', 'Bearer ' + CONSOLE_TOKEN, OWNER_TOKEN, CONSOLE_TOKEN), { ok: true });
    const denied = coreHost.memoryEntriesGate('POST', '/api/v1/console/memory/entries', 'Bearer salah', OWNER_TOKEN, CONSOLE_TOKEN);
    assert.equal(denied.ok, false);
    assert.equal(denied.error, 'OWNER_REQUIRED');
    const ownerWrite = coreHost.memoryEntriesGate('PATCH', '/api/v1/console/memory/entries/12', 'Bearer ' + OWNER_TOKEN, OWNER_TOKEN, CONSOLE_TOKEN);
    assert.equal(ownerWrite.ok, true);
    assert.equal(ownerWrite.authorization, 'Bearer ' + CONSOLE_TOKEN);
    assert.equal(coreHost.memoryEntriesGate('POST', '/api/r9/provider', 'Bearer ' + OWNER_TOKEN, OWNER_TOKEN, CONSOLE_TOKEN).ok, true);

    // Kabel front-door: rute terpasang, gerbang dipanggil, 403 dikirim.
    const source = fs.readFileSync(path.join(__dirname, '../src/core-host/core-host.cjs'), 'utf8');
    assert.ok(source.includes("'/api/v1/console/memory/entries'"), 'READ_ROUTES memuat rute baca entries');
    assert.ok(source.includes('/^\\/api\\/v1\\/console\\/memory\\/entries$/'), 'MOUNT_PATTERNS memuat entries');
    assert.ok(source.includes('memoryEntriesGate(req.method, url.pathname'), 'front door memanggil gerbang');
    assert.ok(source.includes('send(403, memGate.error)'), 'front door mengirim 403 dari gerbang');
  });

});
