'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const obsidianGraph = require('../src/presence/renderer/modules/obsidian-graph.js');
const mappers = require('../src/presence/renderer/modules/module-mappers.js');
const projection = require('../src/presence/projection.cjs');
const rendererFiles = require('../src/presence/renderer-files.cjs');

const MODULES_DIR = path.resolve(__dirname, '../src/presence/renderer/modules');

test('GRAF #1: Obsidian force-directed simulation separates nodes, drifts gently, and drags neighbors elastically', () => {
  const sim = obsidianGraph.createForceSimulation({ warmupTicks: 24 });
  sim.resize(700, 480);
  sim.setData({
    nodes: [
      { id: 'core:damar', label: 'Damar', isCore: true, radius: 19, active: false },
      { id: 'n1', label: 'filesystem', radius: 7, active: true },
      { id: 'n2', label: 'blender', radius: 6, active: false },
      { id: 'n3', label: 'memory', radius: 6, active: false },
    ],
    edges: [
      { id: 'e1', source: 'core:damar', target: 'n1', active: true, restLength: 90 },
      { id: 'e2', source: 'core:damar', target: 'n2', active: false, restLength: 90 },
      { id: 'e3', source: 'n1', target: 'n3', active: false, restLength: 75 },
    ],
  });

  const n1 = sim.getNode('n1');
  const n2 = sim.getNode('n2');
  const n3 = sim.getNode('n3');
  assert.ok(n1 && n2 && n3);

  // Nodes must separate organically (not stacked on same point)
  assert.ok(Math.hypot(n1.x - n2.x, n1.y - n2.y) > 15, 'repulsion must separate nodes');

  // Subtle organic floating drift across time (not frozen rigid)
  const x0 = n2.x;
  const y0 = n2.y;
  for (let i = 1; i <= 25; i++) sim.step(33, 500 + i * 240);
  const moved = Math.hypot(n2.x - x0, n2.y - y0);
  assert.ok(moved > 0.05 && moved < 80, `node should float subtly alive, moved=${moved}`);

  // Dragging n1 pulls connected neighbor n3 elastically toward it
  const n3BeforeX = n3.x;
  n1.pinned = true;
  n1.x = 620;
  n1.y = 240;
  for (let i = 0; i < 30; i++) sim.step(16, 8000 + i * 16);
  assert.ok(n3.x > n3BeforeX + 10, `connected neighbor n3 should follow dragged n1 (before=${n3BeforeX}, after=${n3.x})`);
  n1.pinned = false;

  // Live data update preserves existing coordinates without teleporting
  const keepX = n2.x;
  const keepY = n2.y;
  sim.setData({
    nodes: [
      { id: 'core:damar', label: 'Damar', isCore: true, radius: 19, active: false },
      { id: 'n1', label: 'filesystem', radius: 7, active: false },
      { id: 'n2', label: 'blender', radius: 6, active: false },
      { id: 'n3', label: 'memory', radius: 6, active: false },
    ],
    edges: [
      { id: 'e1', source: 'core:damar', target: 'n1', active: false, restLength: 90 },
      { id: 'e2', source: 'core:damar', target: 'n2', active: false, restLength: 90 },
      { id: 'e3', source: 'n1', target: 'n3', active: false, restLength: 75 },
    ],
  });
  assert.equal(sim.getNode('n2').x, keepX);
  assert.equal(sim.getNode('n2').y, keepY);
  assert.equal(sim.hasActivePulse(), false, 'idle graph must report hasActivePulse=false');
});

test('GRAF #2: Models graph pulses ONLY from real Core activity and stays calm when idle', () => {
  const now = 1765300000000;
  const baseTruth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 1000).toISOString(), activity: { activeTurns: 0, activePandawaRuns: 0 } },
    providers: {
      active: 'openrouter',
      model: 'openai/gpt-4o',
      executable: true,
      liveInference: true,
      providers: [
        {
          id: 'openrouter', label: 'OpenRouter', kind: 'live', model: 'openai/gpt-4o', executable: true,
          extraModels: ['openai/gpt-4o-mini'], catalogSync: { syncedAt: now - 5000, stale: false, upstreamCount: 10 },
        },
        {
          id: 'ollama', label: 'Ollama', kind: 'live', model: 'llama3', executable: true,
          extraModels: [], catalogSync: { syncedAt: now - 5000, stale: false, upstreamCount: 2 },
        },
      ],
    },
    missionsLive: { active: [] },
    activityEvents: [],
  };

  // Idle state: ZERO pulsing providers or models
  const idle = mappers.mapModels(baseTruth, now);
  assert.equal(idle.activity.pulsing, false);
  assert.deepEqual(idle.activity.pulsingProviders, []);
  assert.deepEqual(idle.activity.pulsingModels, []);
  assert.equal(idle.providers.every(p => p.pulsing === false), true);

  // Orphaned stale turn_start without final while Core reports activeTurns=0 must stay calm (never stick pulsing)
  const staleOrphan = mappers.mapModels({
    ...baseTruth,
    activityEvents: [{ seq: 9, turnId: 't-orphan', kind: 'turn_start', provider: 'openrouter', model: 'openai/gpt-4o', at: now - 90000 }],
  }, now);
  assert.equal(staleOrphan.activity.pulsing, false, 'stale orphaned turn_start with activeTurns=0 must not pulse');
  assert.equal(staleOrphan.providers.every(p => p.pulsing === false), true);

  // Active turn state: ONLY active provider & active model pulse; idle Ollama stays calm
  const activeTruth = {
    ...baseTruth,
    presence: { asOf: new Date(now - 500).toISOString(), activity: { activeTurns: 1, activePandawaRuns: 0 } },
    activityEvents: [{ seq: 10, turnId: 't-live', kind: 'turn_start', provider: 'openrouter', model: 'openai/gpt-4o', at: now - 800 }],
  };
  const active = mappers.mapModels(activeTruth, now);
  assert.equal(active.activity.pulsing, true);
  const orProv = active.providers.find(p => p.id === 'openrouter');
  const olProv = active.providers.find(p => p.id === 'ollama');
  assert.equal(orProv.pulsing, true);
  assert.deepEqual(orProv.pulsingModels, ['openai/gpt-4o']);
  assert.equal(olProv.pulsing, false, 'idle provider must stay calm');
});

test('GRAF #3: Capabilities graph pulses ONLY active tools/files and stays calm once turn settles', () => {
  const now = 1765300000000;
  const baseTruth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 1000).toISOString(), activity: { activeTurns: 0 } },
    extras: {
      capabilities: { toolsExposed: 12, toolsTotal: 14, plugins: 1, mcpServers: 2, mcpConnected: 2 },
      kapabilitas: {
        mcpServers: [
          { id: 'filesystem', running: true, transport: 'stdio', tools: ['read_file'] },
          { id: 'blender', running: true, transport: 'stdio', tools: ['render_scene'] },
        ],
        plugins: [{ id: 'git-helper', name: 'Git Helper', loaded: true, toolCount: 3 }],
        skills: [{ name: 'audit-code', enabled: true }],
        productivity: [],
      },
    },
  };

  // Historical completed call (60s ago): invoked=true for session tally, but pulsing=false (idle/calm!)
  const settled = mappers.mapCapabilities({
    ...baseTruth,
    activityEvents: [
      { seq: 1, turnId: 't-old', kind: 'turn_start', at: now - 65000 },
      { seq: 2, turnId: 't-old', kind: 'read', tool: 'filesystem__read_file', file: 'README.md', at: now - 62000 },
      { seq: 3, turnId: 't-old', kind: 'final', status: 'COMPLETED', at: now - 60000 },
    ],
  }, now);
  assert.equal(settled.isPulsing, false);
  assert.equal(settled.nodes.find(n => n.name === 'filesystem').invoked, true);
  assert.equal(settled.nodes.find(n => n.name === 'filesystem').pulsing, false);
  assert.equal(settled.nodes.find(n => n.name === 'blender').pulsing, false);
  assert.equal(settled.activeFiles[0].pulsing, false);

  // Live active turn calling filesystem on memory.html: ONLY filesystem + memory.html pulse
  const live = mappers.mapCapabilities({
    ...baseTruth,
    presence: { asOf: new Date(now - 500).toISOString(), activity: { activeTurns: 1 } },
    activityEvents: [
      { seq: 4, turnId: 't-now', kind: 'turn_start', at: now - 2000 },
      { seq: 5, turnId: 't-now', kind: 'edit', tool: 'filesystem__read_file', file: 'memory.html', at: now - 1200 },
    ],
  }, now);
  assert.equal(live.isPulsing, true);
  assert.equal(live.nodes.find(n => n.name === 'filesystem').pulsing, true);
  assert.equal(live.nodes.find(n => n.name === 'blender').pulsing, false, 'unused capability stays calm');
  assert.equal(live.activeFiles.find(f => f.name === 'memory.html').pulsing, true);
});

test('GRAF #4: Memory graph pulses ONLY recalled/written memories and stays calm when idle', () => {
  const now = 1765300000000;
  const baseTruth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 1000).toISOString(), activity: { activeTurns: 0 } },
    extras: {
      memory: { memories: 2, entities: 2, documents: 0, embeddings: true },
      memoryGraph: {
        available: true,
        fetchedAt: now - 1000,
        memories: [
          { id: 101, type: 'semantic', content: 'Arsitektur graf Obsidian', source: 'chat', importance: 0.9, occurred_at: now - 120000, created_at: now - 120000, last_recalled_at: now - 90000, recall_count: 2 },
          { id: 102, type: 'episodic', content: 'Catatan lama', source: 'chat', importance: 0.5, occurred_at: now - 300000, created_at: now - 300000, last_recalled_at: null, recall_count: 0 },
        ],
        entities: [
          { id: 1, kind: 'project', name: 'Damar', importance: 0.95, first_seen_at: now - 300000, last_seen_at: now - 90000, created_at: now - 300000 },
          { id: 2, kind: 'concept', name: 'Obsidian', importance: 0.7, first_seen_at: now - 300000, last_seen_at: now - 300000, created_at: now - 300000 },
        ],
        relations: [{ id: 1, from_id: 1, to_id: 2, relation: 'uses', created_at: now - 200000 }],
        edges: [],
        memoryEntities: [{ memory_id: 101, entity_id: 1, role: 'mentions' }],
      },
    },
    activityEvents: [],
  };

  // Idle: ZERO pulsing nodes
  const idle = mappers.mapMemory(baseTruth, now);
  assert.equal(idle.activity.pulsing, false);
  assert.deepEqual(idle.activity.activeMemoryIds, []);
  assert.deepEqual(idle.activity.activeEntityIds, []);

  // Live Core memory_recall event for memory #101: ONLY #101 and connected entity #1 pulse (#102 and #2 stay calm)
  const active = mappers.mapMemory({
    ...baseTruth,
    activityEvents: [
      { seq: 7, turnId: 't-mem', kind: 'turn_start', at: now - 2000 },
      { seq: 8, turnId: 't-mem', kind: 'memory_recall', memoryIds: [101], at: now - 1500 },
    ],
  }, now);
  assert.equal(active.activity.pulsing, true);
  assert.deepEqual(active.activity.activeMemoryIds, [101]);
  assert.deepEqual(active.activity.activeEntityIds, [1]);
});

test('GRAF #5: projection.activityRow forwards tool/provider/model/memoryIds without leaking owner detail', () => {
  const row = projection.activityRow({
    seq: 42,
    turnId: 'turn-1',
    kind: 'read',
    tool: 'filesystem__read_file',
    file: 'models.html',
    provider: 'openrouter',
    model: 'openai/gpt-4o',
    memoryIds: [101, 202, 'bad'],
    detail: 'SECRET_OWNER_PROMPT_MUST_NOT_PASS',
    at: 1765300000000,
  });
  assert.equal(row.tool, 'filesystem__read_file');
  assert.equal(row.provider, 'openrouter');
  assert.equal(row.model, 'openai/gpt-4o');
  assert.deepEqual(row.memoryIds, [101, 202]);
  assert.equal('detail' in row, false, 'redacted detail must never cross activityRow');
});

test('GRAF #6: Core node named Damar (zero HOST), title-only UI, allowlist, and performance guardrails', () => {
  // Allowlist serves obsidian-graph.js
  const served = rendererFiles.resolve('damar-presence://app/modules/obsidian-graph.js');
  assert.equal(served.status, 200);
  assert.match(served.type, /javascript/);

  // Performance guardrails present in obsidian-graph.js
  const engineSrc = fs.readFileSync(path.join(MODULES_DIR, 'obsidian-graph.js'), 'utf8');
  assert.ok(obsidianGraph.DEFAULT_CONFIG.activeFpsCap <= 30);
  assert.ok(obsidianGraph.DEFAULT_CONFIG.idleFpsCap <= 20);
  assert.match(engineSrc, /visibilitychange/);
  assert.match(engineSrc, /IntersectionObserver/);
  assert.match(engineSrc, /prefers-reduced-motion/);

  // All 3 graph surfaces use obsidian-graph.js, omit HOST, and keep titles clean without subtitle descriptions
  for (const name of ['memory.html', 'capabilities.html', 'models.html']) {
    const html = fs.readFileSync(path.join(MODULES_DIR, name), 'utf8');
    assert.ok(html.includes('/modules/obsidian-graph.js'), `${name} must load obsidian-graph.js`);
    assert.ok(html.includes('mountObsidianGraph'), `${name} must mount Obsidian force graph`);
    assert.ok(!/\bhost\b/i.test(html), `${name} must not contain HOST label`);
    assert.ok(!html.includes('class="topbar-sub"'), `${name} must not render detail description under topbar title`);
    assert.ok(!html.includes('class="kpi-sub"'), `${name} must not render detail description under KPI labels`);
    assert.ok(!html.includes('class="stage-desc"'), `${name} must not render detail description under stage titles`);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length >= 1);
    for (const m of scripts) {
      assert.doesNotThrow(() => new Function(m[1]), `syntax error in ${name}`);
    }
  }

  const capHtml = fs.readFileSync(path.join(MODULES_DIR, 'capabilities.html'), 'utf8');
  assert.ok(capHtml.includes("label: 'Damar'"), 'Capabilities core node must be named Damar');
});
