'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const rendererFiles = require('../src/presence/renderer-files.cjs');
const mappers = require('../src/presence/renderer/modules/module-mappers.js');
const { readProjectsUiState, writeProjectsUiState } = require('../src/presence/core-presence.cjs');

const presenceRendererDir = path.resolve(__dirname, '../src/presence/renderer');
const dashboardPath = path.join(presenceRendererDir, 'modules/damar_project_Dashboard.html');
const foundry3dPath = path.join(presenceRendererDir, 'modules/damar_project_3d.html');
const idlePresentPath = path.join(presenceRendererDir, 'idle_present.html');

test('Projects Card & Foundry 3D: renderer allowlist serves pages, offline helpers, and 9 GLB/PBR assets without .blend files', () => {
  const expectedRoutes = [
    '/modules/damar_project_Dashboard.html',
    '/modules/damar_project_3d.html',
    '/modules/projects-tailwind.css',
    '/modules/projects-icons.js',
    '/modules/projects-postprocessing.js',
    '/modules/projects-audio.js',
    '/modules/assets/floor.glb',
    '/modules/assets/forge.glb',
    '/modules/assets/gate.glb',
    '/modules/assets/hero.glb',
    '/modules/assets/mcp.glb',
    '/modules/assets/pillar.glb',
    '/modules/assets/throne.glb',
    '/modules/assets/foundry_models.js',
    '/modules/assets/pbr_textures.js',
  ];

  const baseUrl = `${rendererFiles.SCHEME}://app`;
  for (const route of expectedRoutes) {
    const res = rendererFiles.resolve(baseUrl + route);
    assert.equal(res.status, 200, `Expected 200 for allowlisted route ${route}`);
    assert.ok(res.body && res.body.length > 0, `Expected non-empty body for ${route}`);
  }

  // .blend and .blend1 must NOT exist in repo assets or allowlist
  const assetsDir = path.join(presenceRendererDir, 'modules/assets');
  const assetFiles = fs.readdirSync(assetsDir);
  for (const f of assetFiles) {
    assert.ok(!/\.blend1?$/i.test(f), `Source Blender file must not be copied into repo: ${f}`);
  }
  assert.equal(rendererFiles.resolve(baseUrl + '/modules/assets/hero.blend').status, 404);
});

test('Projects Card & Foundry 3D: zero external URLs, zero mock projects, valid inline scripts, hash portal navigation', () => {
  const dashHtml = fs.readFileSync(dashboardPath, 'utf8');
  const f3dHtml = fs.readFileSync(foundry3dPath, 'utf8');
  const idleHtml = fs.readFileSync(idlePresentPath, 'utf8');

  for (const [label, html] of [['Dashboard 2D', dashHtml], ['Foundry 3D', f3dHtml]]) {
    // 1. Valid inline script syntax
    const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.equal(scripts.length, 1, `${label} must have 1 inline script`);
    assert.doesNotThrow(() => new Function(scripts[0][1]), `${label} inline script must parse cleanly`);

    // 2. Zero external network URLs (CSP connect-src 'none')
    const urls = [...html.matchAll(/https?:\/\/[^\s"'`<)]+/gi)].map((m) => m[0]);
    for (const u of urls) {
      assert.match(u, /^http:\/\/127\.0\.0\.1:/, `${label} must not reference external URL: ${u}`);
    }

    // 3. Zero personal names or hardcoded simulated projects from prototype
    assert.ok(!/Maronns/i.test(html), `${label} must not contain personal names`);
    assert.ok(!/Damar Sovereign Commerce|Aksara Mobile Banking|Nusantara Agent Marketplace/i.test(html), `${label} must not contain mock prototype projects`);
    assert.ok(!/D:\\Projects\\/i.test(html), `${label} must not contain fake D:\\Projects paths`);
  }

  // Portal links use hash fragments (#entry=portal / #from=3d) rather than query strings rejected by renderer-files.cjs
  assert.ok(dashHtml.includes('./damar_project_3d.html#entry=portal'), 'Dashboard must portal to Foundry 3D via #entry=portal');
  assert.ok(f3dHtml.includes('./damar_project_Dashboard.html#from=3d'), 'Foundry 3D must return to Dashboard via #from=3d');

  // Presence Projects card routes developer module to damar_project_Dashboard.html
  assert.ok(idleHtml.includes("developer: ['/modules/damar_project_Dashboard.html', 'Projects']"), 'Presence developer card must open damar_project_Dashboard.html');
  assert.ok(idleHtml.includes('developer: M.cardSummaryProjects'), 'Presence developer glance must use cardSummaryProjects');
});

test('mapProjects & cardSummaryProjects: honest empty state with zero simulated data when Core sources are empty', () => {
  const emptyTruth = {
    status: 'CONNECTED',
    presence: { state: 'READY', activity: { activeTurns: 0 }, pendingPermissions: 0, asOf: '2026-12-07T03:30:00.000Z' },
    projectsLive: {
      source: 'core',
      execMode: 'build',
      projects: [],
      pendingProposals: [],
      proposals: [],
      discussions: [],
      werkudaraActivity: [],
      mcpWorkers: { available: true, endpoint: 'http://127.0.0.1:29623/mcp', sessions: [], delegations: [], notifications: [] },
      harnesses: [],
    },
    host: { host: { cpuLoadPct: 18, diskUsedPct: 42 } },
  };

  const mapped = mappers.mapProjects(emptyTruth, Date.parse('2026-12-07T03:30:05.000Z'));
  assert.equal(mapped.connected, true);
  assert.equal(mapped.kpis.total, 0);
  assert.equal(mapped.kpis.active, 0);
  assert.equal(mapped.kpis.done, 0);
  assert.equal(mapped.kpis.pendingProposals, 0);
  assert.equal(mapped.kpis.runningDiscussions, 0);
  assert.equal(mapped.activeProjects.length, 0);
  assert.equal(mapped.pendingProposals.length, 0);
  assert.equal(mapped.werkudaraLogsChrono.length, 0);
  assert.equal(mapped.werkudaraLogsNewest.length, 0);
  assert.equal(mapped.foundryWorkers.length, 5);
  for (const fw of mapped.foundryWorkers) {
    assert.equal(fw.connected, false);
    assert.equal(fw.active, false);
  }

  const glance = mappers.cardSummaryProjects(emptyTruth);
  assert.equal(glance.primary, '0 project');
  assert.equal(glance.trend, 'Siap di Council');
  assert.equal(glance.status, 'Kosong');
});

test('mapProjects: maps real council-projects, pending proposals, Werkudara journal, Pandawa states, and active MCP worker delegations', () => {
  const now = Date.parse('2026-12-07T03:40:00.000Z');
  const truth = {
    status: 'CONNECTED',
    presence: { state: 'READY', activity: { activeTurns: 1 }, pendingPermissions: 0, asOf: '2026-12-07T03:39:58.000Z' },
    projectsLive: {
      source: 'core',
      execMode: 'rnd',
      projects: [
        {
          projectId: 'prj_01',
          title: 'Damar Core Telemetry',
          mission: 'Integrasi metrik real-time Core ke modul desktop.',
          status: 'ACTIVE',
          projectKind: 'new',
          targetDir: 'C:\\Workspace\\Damar',
          approvedAt: '2026-12-07T03:00:00.000Z',
          packages: [{ owner: 'Janaka', title: 'Endpoint', summary: 'Gunakan endpoint /api/r9/werkudara/activity' }],
        },
      ],
      pendingProposals: [
        {
          proposalId: 'prop_abcdef123456',
          title: 'Optimasi Indexing Graph',
          mission: 'Percepat kueri graf pengetahuan lokal.',
          status: 'PENDING_OWNER',
          createdAt: '2026-12-07T03:20:00.000Z',
        },
      ],
      proposals: [
        {
          proposalId: 'prop_abcdef123456',
          title: 'Optimasi Indexing Graph',
          status: 'PENDING_OWNER',
        },
      ],
      discussions: [
        {
          discussionId: 'disc_01',
          topic: 'Evaluasi Arsitektur MCP',
          state: 'RUNNING',
          round: 2,
          maxRounds: 3,
          events: [
            { type: 'message', member: 'puntadewa', summary: 'Kita utamakan isolasi sesi worker.', round: 2, t: '2026-12-07T03:39:45.000Z' },
            { type: 'message', member: 'janaka', summary: 'Setuju, gunakan protokol JSON-RPC ketat.', round: 2, t: '2026-12-07T03:39:50.000Z' },
          ],
        },
      ],
      werkudaraActivity: [
        {
          t: '2026-12-07T03:39:50.000Z',
          source: 'council',
          actor: 'janaka',
          kind: 'round_turn',
          summary: 'Menyusun kontrak JSON-RPC untuk stasiun worker.',
          status: 'OK',
        },
        {
          t: '2026-12-07T03:39:55.000Z',
          source: 'mcp',
          actor: 'codex',
          sessionId: 'sess_codex_1',
          kind: 'delegation',
          tool: 'codex_exec',
          summary: 'Menjalankan audit berkas core-presence.cjs',
          status: 'RUNNING',
        },
      ],
      mcpWorkers: {
        available: true,
        endpoint: 'http://127.0.0.1:29623/mcp',
        sessions: [
          { sessionId: 'sess_codex_1', harness: 'codex', clientName: 'codex-cli', state: 'running' },
          { sessionId: 'sess_claude_1', harness: 'claude-code', clientName: 'claude-code', state: 'idle' },
        ],
        delegations: [
          {
            id: 'del_1',
            sessionId: 'sess_codex_1',
            harness: 'codex',
            state: 'running',
            task: 'Audit core-presence.cjs',
            result: '+ Verified token stripping on harnesses',
            updatedAt: '2026-12-07T03:39:56.000Z',
          },
        ],
        notifications: [],
      },
      harnesses: [],
    },
    host: { host: { cpuLoadPct: 35, ramUsedGb: 8.2, ramTotalGb: 16, diskUsedPct: 55 } },
  };

  const mapped = mappers.mapProjects(truth, now);
  assert.equal(mapped.execMode, 'rnd');
  assert.equal(mapped.kpis.active, 1);
  assert.equal(mapped.kpis.pendingProposals, 1);
  assert.equal(mapped.kpis.runningDiscussions, 1);
  assert.equal(mapped.activeProjects[0].title, 'Damar Core Telemetry');
  assert.equal(mapped.activeProjects[0].folderPath, 'C:\\Workspace\\Damar');
  assert.equal(mapped.pendingProposals[0].proposalId, 'prop_abcdef123456');

  // Werkudara logs: chronological for 3D terminal, newest-first for Dashboard Log tab
  assert.equal(mapped.werkudaraLogsChrono.length, 2);
  assert.ok(mapped.werkudaraLogsChrono[0].ttyLine.toLowerCase().includes('janaka'));
  assert.ok(mapped.werkudaraLogsChrono[1].ttyLine.toLowerCase().includes('codex'));
  assert.equal(mapped.werkudaraLogsNewest[0].rawActor, 'codex');

  // Worker stations: Codex is connected + active with real output; Claude Code is connected + idle; Antigravity is disconnected + idle
  const codex = mapped.foundryWorkers.find((w) => w.id === 'codex');
  const claude = mapped.foundryWorkers.find((w) => w.id === 'claudecode');
  const agy = mapped.foundryWorkers.find((w) => w.id === 'antigravity');
  assert.equal(codex.connected, true);
  assert.equal(codex.active, true);
  assert.ok(codex.outputLines.some((l) => l.includes('Verified token stripping')));
  assert.equal(claude.connected, true);
  assert.equal(claude.active, false);
  assert.equal(agy.connected, false);
  assert.equal(agy.active, false);

  // Pandawa states & Damar delegation target
  assert.equal(mapped.pandawaStates.janaka.active, true);
  assert.equal(mapped.pandawaStates.puntadewa.active, true);
  assert.equal(mapped.pandawaStates.damar.activeWorkerId, 'codex');

  const glance = mappers.cardSummaryProjects(truth, now);
  assert.equal(glance.primary, '1 project');
  assert.match(glance.trend, /1 menunggu ACC/);
  assert.equal(glance.status, 'Perlu ACC');
});

test('writeProjectsUiState & readProjectsUiState: persists Execution Mode honestly on disk and rejects invalid modes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-projects-ui-'));
  const env = { DAMAR_DATA_ROOT: tmpDir };
  try {
    assert.equal(readProjectsUiState(env).execMode, 'build');

    const savedRnd = writeProjectsUiState({ execMode: 'RND' }, env);
    assert.equal(savedRnd.execMode, 'rnd');
    assert.equal(readProjectsUiState(env).execMode, 'rnd');

    const savedMaint = writeProjectsUiState({ execMode: 'maint' }, env);
    assert.equal(savedMaint.execMode, 'maint');
    assert.equal(readProjectsUiState(env).execMode, 'maint');

    assert.throws(() => writeProjectsUiState({ execMode: 'nonexistent-runner' }, env), /EXEC_MODE_INVALID/);
    assert.equal(readProjectsUiState(env).execMode, 'maint');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
