'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadHarnessCatalog, resolveHarnessCatalog } = require('../../../src/mcp/harnessCatalog');

const REQUIRED_IDS = [
  'claude-code',
  'codex',
  'antigravity',
  'opencode',
  'hermes',
  'deepseek',
  'kimi-code',
  'zcode',
  'dot',
  'muse',
  'generic',
];

test('ADDENDUM-15: katalog harness data-driven memuat 10 harness wajib + generik beserta ikon resmi di disk', () => {
  const raw = loadHarnessCatalog();
  assert.equal(raw.schemaVersion, 'damar.harness-catalog.v1');
  const ids = raw.entries.map((e) => e.id);
  for (const reqId of REQUIRED_IDS) {
    assert.ok(ids.includes(reqId), 'Harness wajib harus ada di katalog: ' + reqId);
  }

  const assetsDir = path.resolve(__dirname, '../src/control/assets/harnesses');
  for (const entry of raw.entries) {
    assert.ok(entry.name && typeof entry.name === 'string');
    assert.ok(entry.iconFile && typeof entry.iconFile === 'string');
    const iconPath = path.join(assetsDir, entry.iconFile);
    assert.ok(fs.existsSync(iconPath), 'Berkas ikon resmi harus ada: ' + iconPath);
    assert.ok(fs.statSync(iconPath).size > 100, 'Berkas ikon tidak boleh kosong: ' + iconPath);
    assert.ok(['verified', 'unverified'].includes(entry.verificationStatus));
    assert.ok(entry.docSource && typeof entry.docSource === 'string');
  }

  // Dot harus jujur belum terverifikasi (tidak mengarang format config)
  const dot = raw.entries.find((e) => e.id === 'dot');
  assert.equal(dot.verificationStatus, 'unverified');
  assert.equal(dot.supportsMcpClient, 'unverified');
});

test('ADDENDUM-15: resolveHarnessCatalog memproyeksikan endpoint nyata dan status sesi jujur', () => {
  const resolved = resolveHarnessCatalog({
    endpoint: 'http://127.0.0.1:3000/mcp',
    sessions: [
      { sessionId: 'mcp-1', harness: 'claude-code', clientName: 'claude-code', state: 'running', detail: 'Audit', lastSeenAt: 1000, unreadNotifications: 1, pendingDelegations: 0 },
      { sessionId: 'mcp-2', harness: 'codex', clientName: 'codex-cli', state: 'disconnected', detail: null, lastSeenAt: 900, unreadNotifications: 0, pendingDelegations: 0 },
    ],
  });

  const claude = resolved.entries.find((e) => e.id === 'claude-code');
  assert.equal(claude.endpoint, 'http://127.0.0.1:3000/mcp');
  assert.ok(claude.configSnippet.includes('http://127.0.0.1:3000/mcp'));
  assert.ok(!claude.configSnippet.includes('{{ENDPOINT}}'));
  assert.equal(claude.connectionStatus, 'running');
  assert.equal(claude.connectedSessions, 1);

  const codex = resolved.entries.find((e) => e.id === 'codex');
  assert.equal(codex.connectionStatus, 'disconnected');
  assert.equal(codex.connectedSessions, 0);

  const hermes = resolved.entries.find((e) => e.id === 'hermes');
  assert.equal(hermes.connectionStatus, 'not_connected');
  assert.equal(hermes.connectedSessions, 0);
});
