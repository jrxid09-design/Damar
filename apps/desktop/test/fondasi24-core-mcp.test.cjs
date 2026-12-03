'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ensurePersistentMcpToken, createCoreMcpServer } = require('../src/core-host/core-mcp.cjs');
const { createMcpWorkersBinding } = require('../src/core-host/mcp-workers.cjs');
const viewMod = require('../src/control/views/mcp-harnesses.js');

const INSTALL_ROOT = path.resolve(__dirname, '../../..');

test('Fondasi24 WS1: token MCP persisten tetap sama lintas restart Core dan POST /mcp enforce auth 401/200', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws1-mcp-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));

  // 1. Token dibuat sekali dan persisten lintas restart
  const first = ensurePersistentMcpToken({ dataRoot });
  assert.equal(first.created, true);
  assert.ok(first.token.startsWith('damar-mcp-'));
  const second = ensurePersistentMcpToken({ dataRoot });
  assert.equal(second.created, false);
  assert.equal(second.token, first.token);

  // 2. Jalankan Core MCP HTTP handler pada port ephemeral
  const coreMcp1 = createCoreMcpServer({ dataRoot, port: 29623, installRoot: INSTALL_ROOT });
  assert.equal(coreMcp1.token(), first.token);
  assert.equal(coreMcp1.endpoint(), 'http://127.0.0.1:29623/mcp');

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    coreMcp1.handleHttp(req, res, url).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  // 3. Tanpa token -> 401
  const noAuthRes = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(noAuthRes.status, 401);

  // 4. Token salah -> 401
  const badAuthRes = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token-123' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(badAuthRes.status, 401);

  // 5. Dengan token persisten -> 200 + Mcp-Session-Id
  const initRes = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + first.token },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.0' } },
    }),
  });
  assert.equal(initRes.status, 200);
  const sid = initRes.headers.get('mcp-session-id');
  assert.ok(sid && sid.startsWith('mcp-'));
  const initJson = await initRes.json();
  assert.equal(initJson.result.serverInfo.name, 'damar');

  // 6. GET /mcp/health dengan token -> 200, host: 'core'
  const healthRes = await fetch(base + '/mcp/health', {
    headers: { authorization: 'Bearer ' + first.token },
  });
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.host, 'core');
  assert.equal(healthJson.workersConnected, 1);

  // 7. Binding mcp-workers & Katalog Harness menunjuk Core 29623 + token persisten
  const binding = createMcpWorkersBinding({ installRoot: INSTALL_ROOT, coreMcp: coreMcp1 });
  const catalog = await binding.harnessCatalog();
  assert.equal(catalog.daemonAvailable, true);
  assert.equal(catalog.source, 'core');
  assert.equal(catalog.endpoint, 'http://127.0.0.1:29623/mcp');
  assert.equal(catalog.mcpToken, first.token);
  const claude = catalog.entries.find((e) => e.id === 'claude-code');
  assert.ok(claude);
  assert.ok(claude.configSnippet.includes('http://127.0.0.1:29623/mcp'));
  assert.ok(claude.configSnippet.includes(first.token));
  assert.ok(claude.cliCommand.includes('http://127.0.0.1:29623/mcp'));
  assert.ok(claude.cliCommand.includes(first.token));

  // 8. Simulasi restart Core (instansiasi baru) -> token tetap identik
  const coreMcp2 = createCoreMcpServer({ dataRoot, port: 29623, installRoot: INSTALL_ROOT });
  assert.equal(coreMcp2.token(), first.token);

  // 9. View Control merender panel token persisten tanpa em-dash
  viewMod.state.data = catalog;
  viewMod.state.lastLoad = Date.now();
  const html = viewMod.def.render({
    escapeHtml: (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    pageHeader: (e, title, sub, a) => `<header><h1>${title}</h1><p>${sub}</p>${a || ''}</header>`,
    panel: (t, b) => `<section><h2>${t}</h2>${b}</section>`,
    statusBadgeHtml: (c, l) => `<span>${l}</span>`,
    btn: (l, a, c) => `<button ${a || ''}>${l}</button>`,
    get: () => Promise.resolve({ ok: false }),
    post: () => Promise.resolve({ ok: false }),
    refresh: () => {},
  });
  assert.ok(html.includes('Salin token'));
  assert.ok(html.includes('Tampilkan token'));
  assert.ok(html.includes('http://127.0.0.1:29623/mcp'));
  assert.ok(!html.includes('\u2014'));
});
