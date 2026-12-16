'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveHarnessCatalog } = require('../../../src/mcp/harnessCatalog');
const { serveControl } = require('../src/control/serve.cjs');
const viewMod = require('../src/control/views/mcp-harnesses.js');

function makeHelpers() {
  return {
    escapeHtml: (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    pageHeader: (eyebrow, title, subtitle, action) => `<header data-eyebrow="${eyebrow}"><h1>${title}</h1><p>${subtitle}</p>${action || ''}</header>`,
    panel: (title, body) => `<section><h2>${title}</h2>${body}</section>`,
    statusBadgeHtml: (code, label) => `<span class="badge" data-code="${code}">${label}</span>`,
    btn: (label, attrs, cls) => `<button class="${cls || ''}" ${attrs || ''}>${label}</button>`,
    get: () => Promise.resolve({ ok: false, status: 0, error: 'SKIP' }),
    post: () => Promise.resolve({ ok: false, status: 0, error: 'SKIP' }),
    refresh: () => {},
  };
}

test('ADDENDUM-15: view Control mcp-harnesses merender seluruh katalog data-driven, ikon asli, dan bebas em-dash', () => {
  assert.equal(viewMod.def.label, 'Katalog Harness (MCP)');
  assert.equal(viewMod.def.group, 'Tools & Capabilities');

  const catalog = resolveHarnessCatalog({
    endpoint: 'http://127.0.0.1:3000/mcp',
    sessions: [
      { sessionId: 'mcp-live-1', harness: 'claude-code', clientName: 'claude-code', state: 'running', detail: 'Uji koneksi', lastSeenAt: Date.now(), unreadNotifications: 1, pendingDelegations: 0 },
    ],
  });

  viewMod.state.data = {
    daemonAvailable: true,
    daemonReason: null,
    endpoint: catalog.endpoint,
    entries: catalog.entries,
    sessions: [
      { sessionId: 'mcp-live-1', harness: 'claude-code', clientName: 'claude-code', state: 'running', detail: 'Uji koneksi', lastSeenAt: Date.now(), unreadNotifications: 1, pendingDelegations: 0 },
    ],
    notifications: [
      { id: 'wn-1', clientName: 'claude-code', title: 'Audit MCP', message: 'Berjalan', at: Date.now(), read: false },
    ],
    delegations: [],
  };
  viewMod.state.lastLoad = Date.now();

  const html = viewMod.def.render(makeHelpers());
  assert.ok(!html.includes('\u2014'), 'Teks produk tidak boleh mengandung em-dash');
  assert.ok(html.includes('data-eyebrow=""'), 'Tidak boleh ada label eyebrow/kicker');
  assert.ok(html.includes('http://127.0.0.1:3000/mcp'));
  for (const entry of catalog.entries) {
    assert.ok(html.includes(entry.name), 'Harus menampilkan nama harness: ' + entry.name);
    assert.ok(html.includes(entry.iconUrl), 'Harus menampilkan ikon resmi: ' + entry.iconUrl);
  }
  assert.ok(html.includes('Berjalan'));
  assert.ok(html.includes('Belum terhubung'));
  assert.ok(html.includes('Terverifikasi'));
  assert.ok(html.includes('Belum terverifikasi'));
});

test('serve.cjs menyajikan view mcp-harnesses.js dan ikon resmi /control/assets/harnesses/*', () => {
  function invoke(pathname) {
    let status = 0;
    let headers = {};
    let body = null;
    const req = {
      method: 'GET',
      headers: { host: '127.0.0.1:29623' },
      socket: { localAddress: '127.0.0.1', localPort: 29623 },
    };
    const res = {
      writeHead: (s, h) => { status = s; headers = h; },
      end: (b) => { body = b; },
    };
    serveControl(req, res, new URL('http://127.0.0.1:29623' + pathname));
    return { status, headers, body };
  }

  const index = invoke('/control/');
  assert.equal(index.status, 200);
  assert.ok(index.body.toString('utf8').includes('views/mcp-harnesses.js'));

  const svg = invoke('/control/assets/harnesses/claude-code.svg');
  assert.equal(svg.status, 200);
  assert.equal(svg.headers['content-type'], 'image/svg+xml');

  const ico = invoke('/control/assets/harnesses/antigravity.ico');
  assert.equal(ico.status, 200);
  assert.equal(ico.headers['content-type'], 'image/x-icon');

  const hermes = invoke('/control/assets/harnesses/hermes.svg');
  assert.equal(hermes.status, 200);
  assert.equal(hermes.headers['content-type'], 'image/svg+xml');

  // WS4: every catalog entry must have a unique, non-identical icon file (no shared placeholder bytes, no GitHub user avatars)
  const crypto = require('node:crypto');
  const fs = require('node:fs');
  const path = require('node:path');
  const catalog = resolveHarnessCatalog({ endpoint: 'http://127.0.0.1:29623/mcp', sessions: [] });
  const seenFiles = new Set();
  const seenHashes = new Set();
  for (const entry of catalog.entries) {
    assert.ok(!String(entry.iconSource || '').includes('avatars.githubusercontent.com'), 'Tidak boleh memakai avatar user GitHub: ' + entry.id);
    assert.ok(!seenFiles.has(entry.iconFile), 'Ikon tidak boleh dibagi dua harness: ' + entry.iconFile);
    seenFiles.add(entry.iconFile);
    const full = path.resolve(__dirname, '../src/control/assets/harnesses', entry.iconFile);
    assert.ok(fs.existsSync(full), 'Berkas ikon harus ada: ' + entry.iconFile);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    assert.ok(!seenHashes.has(hash), 'Berkas ikon tidak boleh byte-identical: ' + entry.iconFile);
    seenHashes.add(hash);
  }

  const bad = invoke('/control/assets/harnesses/../control.js');
  assert.equal(bad.status, 404);
});
