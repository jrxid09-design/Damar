'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const mappers = require('../src/presence/renderer/modules/module-mappers.js');
const rendererFiles = require('../src/presence/renderer-files.cjs');
const { readMemoryDbSync } = require('../src/presence/memory-db-reader.cjs');

function assertHtmlInlineScriptsValid(filePath) {
  const html = fs.readFileSync(filePath, 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 1, 'expected inline script in ' + path.basename(filePath));
  for (const m of scripts) {
    assert.doesNotThrow(() => new Function(m[1]), 'invalid inline script syntax in ' + path.basename(filePath));
  }
  return html;
}

test('Wave A #1 Memory: readMemoryDbSync reads real SQLite bi-temporal graph and excludes sensitive rows', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-mem-test-'));
  const dbPath = path.join(tmp, 'memory.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE entities (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, name TEXT, importance REAL DEFAULT 0.5, confidence REAL DEFAULT 1.0, first_seen_at TEXT, last_seen_at TEXT, created_at TEXT, merged_into INTEGER);
    CREATE TABLE entity_relations (id INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER, to_id INTEGER, relation TEXT, confidence REAL DEFAULT 1.0, created_at TEXT);
    CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, content TEXT, summary TEXT, source TEXT, importance REAL DEFAULT 0.5, confidence REAL DEFAULT 1.0, occurred_at TEXT, created_at TEXT, last_recalled_at TEXT, recall_count INTEGER DEFAULT 0, valid_until TEXT, superseded_by INTEGER, sensitive INTEGER DEFAULT 0, pinned INTEGER DEFAULT 0);
    CREATE TABLE memory_edges (id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT, predicate TEXT, object TEXT, confidence REAL DEFAULT 1.0, source TEXT, valid_from TEXT, valid_to TEXT, recorded_at TEXT, superseded_at TEXT);
    CREATE TABLE memory_entities (memory_id INTEGER, entity_id INTEGER, role TEXT);
    INSERT INTO entities (kind, name, importance, first_seen_at, last_seen_at, created_at) VALUES ('person', 'Maronns', 0.9, '2026-12-01 10:00:00', '2026-12-04 10:00:00', '2026-12-01 10:00:00');
    INSERT INTO entities (kind, name, importance, first_seen_at, last_seen_at, created_at) VALUES ('project', 'Damar', 0.95, '2026-12-01 10:00:00', '2026-12-04 11:00:00', '2026-12-01 10:00:00');
    INSERT INTO entity_relations (from_id, to_id, relation, created_at) VALUES (1, 2, 'owns', '2026-12-01 10:00:00');
    INSERT INTO memories (type, content, source, importance, occurred_at, created_at, recall_count, superseded_by, sensitive) VALUES ('semantic', 'Kota lama: Bandung', 'chat', 0.7, '2026-12-01 10:00:00', '2026-12-01 10:00:00', 1, 2, 0);
    INSERT INTO memories (type, content, source, importance, occurred_at, created_at, recall_count, superseded_by, sensitive) VALUES ('semantic', 'Kota baru: Jakarta', 'chat', 0.9, '2026-12-03 10:00:00', '2026-12-03 10:00:00', 3, NULL, 0);
    INSERT INTO memories (type, content, source, importance, occurred_at, created_at, recall_count, superseded_by, sensitive) VALUES ('episodic', 'Rapat arsitektur Presence hari ini', 'chat', 0.85, '2026-12-04 12:00:00', '2026-12-04 12:00:00', 2, NULL, 0);
    INSERT INTO memories (type, content, source, importance, occurred_at, created_at, recall_count, superseded_by, sensitive) VALUES ('semantic', 'SECRET_TOKEN_SHOULD_NOT_LEAK', 'chat', 0.9, '2026-12-04 12:00:00', '2026-12-04 12:00:00', 0, NULL, 1);
    INSERT INTO memory_edges (subject, predicate, object, valid_from, valid_to, recorded_at, superseded_at) VALUES ('Maronns', 'lives_in', 'Bandung', '2026-12-01 10:00:00', '2026-12-03 10:00:00', '2026-12-01 10:00:00', '2026-12-03 10:00:00');
    INSERT INTO memory_edges (subject, predicate, object, valid_from, valid_to, recorded_at, superseded_at) VALUES ('Maronns', 'lives_in', 'Jakarta', '2026-12-03 10:00:00', NULL, '2026-12-03 10:00:00', NULL);
    INSERT INTO memory_entities (memory_id, entity_id, role) VALUES (3, 2, 'mentions');
  `);
  db.close();

  try {
    const snap = readMemoryDbSync(dbPath);
    assert.equal(snap.available, true);
    assert.equal(snap.memories.length, 3, 'sensitive row must be excluded');
    assert.ok(!snap.memories.some(m => m.content.includes('SECRET_TOKEN')));
    assert.equal(snap.entities.length, 2);
    assert.equal(snap.edges.length, 2);

    const now = Date.parse('2026-12-04T14:00:00Z');
    const truth = {
      status: 'CONNECTED',
      presence: { asOf: '2026-12-04T13:59:50Z' },
      extras: {
        memory: { memories: 3, entities: 2, documents: 0, embeddings: true },
        memoryGraph: snap,
      },
    };
    const model = mappers.mapMemory(truth, now);
    assert.equal(model.connected, true);
    assert.equal(model.empty, false);
    assert.equal(model.stats.memories, 3);
    assert.equal(model.replayQueue.length, 1, 'only active episodic memory enters CLS replay queue');
    assert.equal(model.replayQueue[0].type, 'episodic');
    assert.equal(model.invalidatedCount, 2, '1 superseded memory + 1 superseded edge');

    // Time slider replay at Dec 2 (before Dec 3 supersession): Bandung is still valid, Jakarta not yet created
    const dec2 = mappers.sliceMemoryAt(model, Date.parse('2026-12-02T12:00:00Z'));
    assert.equal(dec2.memories.length, 1);
    assert.equal(dec2.memories[0].invalidatedAtSlice, false);
    assert.equal(dec2.edges.length, 1);
    assert.equal(dec2.edges[0].invalidatedAtSlice, false);

    // Time slider at Dec 4 (LIVE): Bandung stays visible as invalidated, not vanished
    const dec4 = mappers.sliceMemoryAt(model, now);
    assert.equal(dec4.memories.length, 3);
    const oldMem = dec4.memories.find(m => m.content.includes('Bandung'));
    assert.equal(oldMem.invalidatedAtSlice, true);
    const oldEdge = dec4.edges.find(e => e.object === 'Bandung');
    assert.equal(oldEdge.invalidatedAtSlice, true);

    // Card face glanceable summary
    const card = mappers.cardSummaryMemory(truth, now);
    assert.equal(card.primary, '3 memori');
    assert.equal(card.tone, 'ok');
    assert.match(card.status, /Store/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave A #1 Memory: honest empty state when memory.db has zero records, and renderer-files serves module safely', () => {
  const emptyTruth = {
    status: 'CONNECTED',
    presence: { asOf: '2026-12-04T14:00:00Z' },
    extras: { memory: { memories: 0, entities: 0, documents: 0, embeddings: false }, memoryGraph: { available: false, reason: 'DB_NOT_FOUND' } },
  };
  const m = mappers.mapMemory(emptyTruth, Date.parse('2026-12-04T14:00:05Z'));
  assert.equal(m.empty, true);
  assert.equal(m.replayQueue.length, 0);
  const card = mappers.cardSummaryMemory(emptyTruth, Date.parse('2026-12-04T14:00:05Z'));
  assert.equal(card.primary, '0 memori');
  assert.equal(card.tone, 'muted');

  const res = rendererFiles.resolve('damar-presence://app/modules/memory.html');
  assert.equal(res.status, 200);
  assert.match(rendererFiles.CSP, /connect-src 'none'/);
  assert.match(rendererFiles.CSP, /frame-src 'self'/);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/memory.html'));
});

test('Wave A #2 Authority: detects consecutive fast rubber-stamp approvals and maps Lee & See triad', () => {
  const now = 1764850000000;
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 2000).toISOString() },
    extras: { settings: { autonomy: 'tanya' } },
    approvals: [{ state: 'PENDING', permissionId: 'perm-3' }],
    permission: { permissionId: 'perm-3', tool: 'workspace_shell', detail: 'rm -rf temp', allowable: true },
    approvalHistory: [
      { permissionId: 'perm-1', tool: 'workspace_write', file: 'a.txt', decision: 'once', mode: 'tanya', at: now - 20000, answeredAt: now - 19300 }, // 700ms fast
      { permissionId: 'perm-2', tool: 'workspace_edit', file: 'b.txt', decision: 'session', mode: 'tanya', at: now - 10000, answeredAt: now - 9100 }, // 900ms fast (2nd in a row -> rubber stamp!)
      { permissionId: 'perm-3', tool: 'workspace_shell', detail: 'rm -rf temp', decision: null, mode: 'tanya', at: now - 4000, answeredAt: null },
    ],
  };
  const m = mappers.mapAuthority(truth, now);
  assert.equal(m.gateMode, 'tanya');
  assert.equal(m.pendingCount, 1);
  assert.equal(m.activeItem.waitMs, 4000);
  assert.equal(m.metrics.fastApprovalCount, 2);
  assert.equal(m.metrics.maxRubberStampStreak, 2);
  assert.equal(m.metrics.rubberStampAlert, true);
  assert.equal(m.history.find(h => h.permissionId === 'perm-2').rubberStampFlag, true);

  const card = mappers.cardSummaryAuthority(truth, now);
  assert.equal(card.primary, '1 menunggu');
  assert.equal(card.tone, 'alert');

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/authority.html').status, 200);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/authority.html'));
});

test('Wave A #3 Models: maps ModelSync staleness per provider and Parasuraman 4-stage autonomy vector', () => {
  const now = 1764850000000;
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 3000).toISOString() },
    providers: {
      active: 'openrouter',
      model: 'openai/gpt-4o',
      executable: true,
      liveInference: true,
      combos: [{ id: 'fast-combo', targets: ['openrouter/gpt-4o-mini'] }],
      providers: [
        {
          id: 'openrouter', label: 'OpenRouter', kind: 'live', model: 'openai/gpt-4o', executable: true,
          grantStatus: 'granted', authorizedModels: ['*'], extraModels: ['openai/gpt-4o-mini'], aliases: ['fast'],
          keyCount: 2, healthyKeys: 2,
          catalogSync: { syncedAt: now - 120000, stale: false, snapshotAgeMs: 120000, upstreamCount: 42, lastError: null },
        },
        {
          id: 'local-ollama', label: 'Ollama Lokal', kind: 'live', model: 'llama3', executable: false,
          grantStatus: 'none', authorizedModels: [], extraModels: [], aliases: [],
          keyCount: 0, healthyKeys: 0,
          catalogSync: { syncedAt: now - 3600000, stale: true, snapshotAgeMs: 3600000, upstreamCount: 5, lastError: 'ECONNREFUSED' },
        },
      ],
    },
    extras: { settings: { autonomy: 'tanya' }, usage: { totalTokens: 12500, limitTokens: 500000 } },
  };

  const m = mappers.mapModels(truth, now);
  assert.equal(m.providers.length, 2);
  assert.equal(m.staleCount, 1);
  assert.equal(m.totalCatalogModels, 47);
  assert.equal(m.providers[0].sync.stale, false);
  assert.equal(m.providers[1].sync.stale, true);
  assert.equal(m.autonomyVector.stages.length, 4);
  assert.deepEqual(m.autonomyVector.stages.map(s => s.key), ['acquire', 'analyse', 'decide', 'act']);
  assert.equal(m.autonomyVector.profile, 'Tanya Semua');

  const card = mappers.cardSummaryModels(truth, now);
  assert.equal(card.primary, 'gpt-4o');
  assert.match(card.trend, /1 sync stale/);
  assert.equal(card.tone, 'warn');

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/models.html').status, 200);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/models.html'));
});

test('Wave A #4 Capabilities: lights ONLY invoked capability nodes and maps live ReAct stream', () => {
  const now = 1764850000000;
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 2000).toISOString() },
    extras: {
      capabilities: { toolsExposed: 18, toolsTotal: 22, clientsRunning: 2, plugins: 3, mcpServers: 2, mcpConnected: 1 },
      kapabilitas: {
        mcpServers: [
          { id: 'filesystem', running: true, transport: 'stdio', tools: ['read_file', 'write_file'], lastError: null },
          { id: 'blender', running: false, transport: 'stdio', tools: ['render_scene'], lastError: 'not running' },
        ],
        plugins: [{ id: 'git-helper', name: 'Git Helper', category: 'dev', toolCount: 4, loaded: true, source: 'builtin' }],
        skills: [{ name: 'audit-code', enabled: true, valid: true }],
        productivity: [],
      },
    },
    activityEvents: [
      { seq: 1, turnId: 't1', kind: 'turn_start', at: now - 5000 },
      { seq: 2, turnId: 't1', kind: 'read', tool: 'filesystem__read_file', file: 'README.md', at: now - 4000 },
      { seq: 3, turnId: 't1', kind: 'final', status: 'COMPLETED', at: now - 2000 },
    ],
  };

  const m = mappers.mapCapabilities(truth, now);
  assert.equal(m.totalCalls, 1);
  assert.equal(m.activeInvokedNodes, 1);
  const fsNode = m.nodes.find(n => n.name === 'filesystem');
  const blNode = m.nodes.find(n => n.name === 'blender');
  assert.equal(fsNode.invoked, true);
  assert.equal(fsNode.invokedCount, 1);
  assert.equal(blNode.invoked, false, 'uncalled node must stay dim/uninvoked');
  assert.equal(m.reactStream.length, 3);
  assert.deepEqual(m.reactStream.map(r => r.phase), ['Observation', 'Action', 'Thought']);

  const card = mappers.cardSummaryCapabilities(truth, now);
  assert.equal(card.primary, '18 tool');
  assert.equal(card.tone, 'ok');

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/capabilities.html').status, 200);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/capabilities.html'));
});

test('Wave A #5 Devices: classifies Model/Shadow/Twin honestly and decays freshness from real sync timestamps', () => {
  const now = 1764850000000;
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 4000).toISOString() },
    host: {
      sampledAt: now - 5000,
      host: { hostname: 'WORKSTATION-1', osText: 'Windows 11 x64', cpuLoadPct: 24, cpuCores: 12, ramUsedPct: 58, disk: { usedPct: 62 }, uptimeText: '2 hari' },
      damar: { corePort: '29623', coreBound: true, daemon3000: true },
    },
    extras: {
      devices: {
        gateway: {
          enabled: true, port: 4310, keys: 1,
          clients: [{ label: 'CLI Remote', requests: 14, lastUsed: new Date(now - 600000).toISOString() }], // 10 min ago -> stale
        },
      },
    },
    workers: [{ kind: 'mcp', sessionId: 's1', name: 'Cursor MCP', harness: 'cursor', state: 'connected', at: now - 12000 }],
  };

  const m = mappers.mapDevices(truth, now);
  assert.equal(m.counts.total, 4);
  const hostDev = m.devices.find(d => d.id === 'host-local');
  const gwDev = m.devices.find(d => d.id === 'damar-gateway');
  const staleClient = m.devices.find(d => d.name === 'CLI Remote');
  assert.equal(hostDev.nistClass, 'Shadow');
  assert.equal(hostDev.sync.state, 'live');
  assert.equal(gwDev.nistClass, 'Twin');
  assert.equal(staleClient.sync.state, 'stale');
  assert.equal(staleClient.sync.freshness, 0);

  const card = mappers.cardSummaryDevices(truth, now);
  assert.equal(card.primary, '4 perangkat');
  assert.equal(card.tone, 'ok');

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/devices.html').status, 200);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/devices.html'));
});

test('Wave A #6 Diagnostics: builds 4 SRE Golden Signals rows and flatlines ECG when Core data stops', () => {
  const now = 1764850000000;
  const liveTruth = {
    status: 'CONNECTED',
    presence: { lifecycle: 'READY', asOf: new Date(now - 2000).toISOString(), activity: { sessions: 2, activeTurns: 1, pendingPermissions: 0, activePandawaRuns: 1 } },
    host: {
      sampledAt: now - 2000,
      host: { cpuLoadPct: 31, ramUsedPct: 60, disk: { usedPct: 55 } },
      damar: { corePort: '29623', coreBound: true, daemon3000: true },
    },
    providers: { executable: true, providers: [{ id: 'openrouter', catalogSync: { lastError: null } }] },
    extras: { usage: { attempts: 12, totalTokens: 45000, limitTokens: 500000, blocked: false }, capabilities: { mcpConnected: 1, mcpServers: 2, clientsRunning: 1 }, kapabilitas: { mcpServers: [{ id: 'fs', running: true, lastError: null }, { id: 'bl', running: false, lastError: 'down' }] } },
    missionsLive: { recent: [{ state: 'COMPLETED' }] },
    coreHeartbeat: [
      { t: now - 4000, ok: true, rttMs: 14, cpu: 28, ram: 60 },
      { t: now - 2000, ok: true, rttMs: 18, cpu: 31, ram: 60 },
    ],
  };

  const mLive = mappers.mapDiagnostics(liveTruth, now);
  assert.equal(mLive.ecg.flatline, false);
  assert.equal(mLive.goldenSignals.length, 4);
  // Symptom-first ordering: MCP has an error so it ranks ahead of healthy rows
  assert.equal(mLive.goldenSignals[0].id, 'mcp');
  assert.equal(mLive.goldenSignals[0].status, 'warn');

  // When data stops (> 12s ago), ECG MUST go flatline
  const mStale = mappers.mapDiagnostics(liveTruth, now + 20000);
  assert.equal(mStale.ecg.flatline, true);

  const card = mappers.cardSummaryDiagnostics(liveTruth, now);
  assert.equal(card.primary, 'CPU 31%');
  assert.equal(card.tone, 'warn');

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/diagnostics.html').status, 200);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/diagnostics.html'));
});
