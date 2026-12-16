'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mappers = require('../src/presence/renderer/modules/module-mappers.js');

test('Temuan 6 — mapProjects: stale queued delegations from dead sessions never activate docks, never count as active queue, and surface honestly as stale history', () => {
  const now = Date.parse('2026-12-07T06:00:00.000Z');
  const twoDaysAgo = Date.parse('2026-12-05T10:30:15.531Z'); // 1796483815531-style stale queued delegation

  // Case A: 0 sessions connected (like live muse-stress-runner + stale claude-code delegation)
  const deadZeroSessTruth = {
    status: 'CONNECTED',
    presence: { state: 'READY', activity: { activeTurns: 0 }, pendingPermissions: 0, asOf: '2026-12-07T05:59:58.000Z' },
    coreHeartbeat: [{ t: now - 1000, ok: true, rttMs: 14 }],
    projectsLive: {
      source: 'core',
      execMode: 'build',
      projects: [],
      pendingProposals: [],
      discussions: [],
      werkudaraActivity: [],
      mcpWorkers: {
        available: true,
        endpoint: 'http://127.0.0.1:29623/mcp',
        counts: { connected: 0, totalSessions: 0, unreadNotifications: 0, pendingDelegations: 2 },
        sessions: [],
        delegations: [
          {
            id: 'wdel-315f4f18',
            sessionId: 'mcp-6977755f-dead',
            workerId: 'muse:mcp-6977755f',
            clientName: 'muse-stress-runner',
            harness: 'muse',
            task: 'TEGURAN WERKUDARA lama 1',
            requestedBy: 'werkudara',
            state: 'queued',
            createdAt: twoDaysAgo,
            updatedAt: twoDaysAgo,
          },
          {
            id: 'wdel-old-claude',
            sessionId: 'mcp-old-claude-dead',
            workerId: 'claudecode:dead',
            clientName: 'claude-code',
            harness: 'claude-code',
            task: 'Tugas basi dari sesi Claude Code kemarin',
            requestedBy: 'damar',
            state: 'queued',
            createdAt: twoDaysAgo,
            updatedAt: twoDaysAgo,
          },
        ],
        notifications: [],
      },
    },
  };

  const mappedA = mappers.mapProjects(deadZeroSessTruth, now);
  assert.equal(mappedA.activeDelegations.length, 0, 'Dead-session stale delegations must not be counted as active');
  assert.equal(mappedA.staleDelegations.length, 2, 'Stale dead-session delegations must be classified as historical');
  assert.equal(mappedA.staleDelegations[0].stale, true);
  assert.match(mappedA.staleDelegations[0].historyLabel, /riwayat lama/i);
  for (const fw of mappedA.foundryWorkers) {
    assert.equal(fw.active, false, `Worker ${fw.id} must not be active from dead-session delegation`);
  }
  assert.equal(mappedA.pandawaStates.damar.active, false);
  assert.equal(mappedA.pandawaStates.damar.activeWorkerId, null);

  // Case B: Claude Code reconnects with a NEW idle session ('sess_claude_new'), while the 2-day-old queued delegation
  // for dead session 'mcp-old-claude-dead' is still in Core's delegations array -> MUST NOT light up the new idle session!
  const newIdleSessWithOldDeadDelTruth = {
    ...deadZeroSessTruth,
    projectsLive: {
      ...deadZeroSessTruth.projectsLive,
      mcpWorkers: {
        ...deadZeroSessTruth.projectsLive.mcpWorkers,
        counts: { connected: 1, totalSessions: 1, unreadNotifications: 0, pendingDelegations: 2 },
        sessions: [
          { sessionId: 'sess_claude_new', harness: 'claude-code', clientName: 'claude-code', state: 'connected', pendingDelegations: 0 },
        ],
      },
    },
  };

  const mappedB = mappers.mapProjects(newIdleSessWithOldDeadDelTruth, now);
  const claudeB = mappedB.foundryWorkers.find((w) => w.id === 'claudecode');
  assert.equal(claudeB.connected, true);
  assert.equal(claudeB.active, false, 'Stale delegation from dead session must NEVER activate a newly connected idle worker session');
  assert.equal(claudeB.statusBadge, 'IDLE');
  assert.equal(claudeB.staleDelegationsCount, 1);
  assert.equal(mappedB.activeDelegations.length, 0);
  assert.equal(mappedB.pandawaStates.damar.activeWorkerId, null);

  // Case C: Real worker latency — Pandawa Bus gets real Core heartbeat RTT (14ms), worker without session latency has latencyMs = null (never invented!)
  const pandawaChip = mappedB.dashboardWorkers.find((w) => w.id === 'pandawa');
  const claudeChip = mappedB.dashboardWorkers.find((w) => w.id === 'claudecode');
  assert.equal(pandawaChip.latencyMs, 14, 'Pandawa Bus should reflect real Core heartbeat RTT');
  assert.equal(claudeChip.latencyMs, null, 'Worker without real latency metric must have latencyMs = null (no fabricated ms)');

  // Case D: A delegation whose owning session IS currently connected (or fresh within window) genuinely activates that worker
  const liveDelTruth = {
    ...newIdleSessWithOldDeadDelTruth,
    projectsLive: {
      ...newIdleSessWithOldDeadDelTruth.projectsLive,
      mcpWorkers: {
        ...newIdleSessWithOldDeadDelTruth.projectsLive.mcpWorkers,
        sessions: [
          { sessionId: 'sess_claude_new', harness: 'claude-code', clientName: 'claude-code', state: 'connected', latencyMs: 27 },
          { sessionId: 'sess_codex_live', harness: 'codex', clientName: 'codex-cli', state: 'connected' },
        ],
        delegations: [
          ...deadZeroSessTruth.projectsLive.mcpWorkers.delegations,
          {
            id: 'wdel-live-claude',
            sessionId: 'sess_claude_new',
            harness: 'claude-code',
            task: 'Audit layout panggung skala-pas',
            requestedBy: 'damar',
            state: 'queued',
            createdAt: twoDaysAgo, // even if older, owning session sess_claude_new IS currently connected!
            updatedAt: twoDaysAgo,
          },
          {
            id: 'wdel-fresh-codex',
            sessionId: null, // unassigned session yet, but fresh timestamp (30s ago)
            harness: 'codex',
            task: 'Jalankan suite tes desktop',
            requestedBy: 'damar',
            state: 'queued',
            createdAt: now - 30_000,
            updatedAt: now - 30_000,
          },
        ],
      },
    },
  };
  const mappedD = mappers.mapProjects(liveDelTruth, now);
  const claudeD = mappedD.foundryWorkers.find((w) => w.id === 'claudecode');
  const codexD = mappedD.foundryWorkers.find((w) => w.id === 'codex');
  assert.equal(claudeD.active, true, 'Delegation owned by currently connected session must activate worker');
  assert.equal(claudeD.latencyMs, 27, 'Worker with real numeric session latencyMs preserves it');
  assert.equal(codexD.active, true, 'Fresh delegation within freshness window activates connected worker');
  assert.equal(codexD.latencyMs, null);
  assert.equal(mappedD.activeDelegations.length, 2);
  assert.equal(mappedD.staleDelegations.length, 2);
});


const fs = require('node:fs');
const path = require('node:path');
const captureModPath = path.resolve(__dirname, '../src/presence/foundry-screen-capture.cjs');

function makeFakeImg({ width = 1280, height = 800, empty = false, alpha = 255, rgb = [20, 28, 40] } = {}) {
  const mk = (w, h) => ({
    isEmpty: () => empty || w <= 0 || h <= 0,
    getSize: () => ({ width: w, height: h }),
    resize: ({ width: nw }) => mk(nw || w, Math.max(1, Math.round((h * (nw || w)) / Math.max(1, w)))),
    toBitmap: () => {
      const b = Buffer.alloc(64);
      for (let i = 0; i < b.length; i += 4) { b[i] = rgb[0]; b[i + 1] = rgb[1]; b[i + 2] = rgb[2]; b[i + 3] = alpha; }
      return b;
    },
    toJPEG: () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, w & 0xff, h & 0xff, 0xff, 0xd9]),
  });
  return mk(width, height);
}

test('Temuan 2 — foundry-screen-capture: Damar monitor prioritizes (1) Presence window, falls back to (2) Desktop screen, then (3) null (Terminal), with explicit Presence/Desktop source labels while keeping Presence excluded from worker docks', async () => {
  const { createFoundryScreenCapturer } = require(captureModPath);
  let nowMs = 1_700_100_000_000;
  let sources = [];
  let presenceFallbackImg = null;

  const capturer = createFoundryScreenCapturer({
    desktopCapturer: { getSources: async () => sources },
    probeWindowMeta: async () => ({
      hwndPids: { 99901: 35080, 99902: 35080, 10010: 33480 },
      procs: [
        { pid: 35080, ppid: 1000, name: 'electron.exe', cmd: 'electron.exe src/presence' },
        { pid: 33480, ppid: 1000, name: 'agy.exe', cmd: 'agy.exe' },
      ],
    }),
    isFoundryOpen: () => true,
    getPresenceWindowInfo: () => ({ sourceId: 'window:99901:0', pid: 35080, title: 'DAMAR Super AI Agent' }),
    capturePresenceWindow: async () => presenceFallbackImg,
    getExcludeSourceIds: () => ['window:99901:0', 'window:99902:0'],
    getTargetDisplayId: () => '2528732444',
    now: () => nowMs,
  });

  // (1) Primary: Presence window is available in windowSources -> selects Presence (NOT Desktop screen), excludes drop target & excludes Presence from workers
  sources = [
    { id: 'screen:2528732444:0', display_id: '2528732444', name: 'Entire screen', thumbnail: makeFakeImg({ width: 2560, height: 1440 }) },
    { id: 'window:99902:0', name: 'Damar drop target', thumbnail: makeFakeImg({ width: 280, height: 130 }) },
    { id: 'window:99901:0', name: 'DAMAR Super AI Agent', thumbnail: makeFakeImg({ width: 1600, height: 960 }) },
    { id: 'window:10010:0', name: 'C:\\Workspace\\Damar', thumbnail: makeFakeImg({ width: 1200, height: 800 }) },
  ];
  const r1 = await capturer.capture();
  assert.ok(r1.damar, 'Expected Damar Presence window capture');
  assert.equal(r1.damar.sourceKind, 'presence');
  assert.equal(r1.damar.sourceType, 'window');
  assert.match(r1.damar.label, /^Presence\b/, `Label must explicitly name Presence source, got: ${r1.damar.label}`);
  assert.ok(r1.damar.width <= 1024);
  assert.ok(r1.workers.antigravity, 'Worker window capture must remain intact');
  for (const wid of ['claudecode', 'codex', 'antigravity', 'opencode', 'hermes']) {
    if (r1.workers[wid]) {
      assert.ok(!/DAMAR Super AI Agent|Presence/i.test(r1.workers[wid].label), 'Presence window must never leak into worker docks');
    }
  }

  // (1b) Layered transparent window case on Windows: desktopCapturer returns alpha=0 for Presence window, but direct capturePresenceWindow succeeds -> still (1) Presence!
  nowMs += 5000;
  sources = [
    { id: 'screen:2528732444:0', display_id: '2528732444', name: 'Entire screen', thumbnail: makeFakeImg({ width: 2560, height: 1440 }) },
    { id: 'window:99901:0', name: 'DAMAR Super AI Agent', thumbnail: makeFakeImg({ width: 1600, height: 960, alpha: 0 }) },
  ];
  presenceFallbackImg = makeFakeImg({ width: 2560, height: 1392 });
  const r1b = await capturer.capture();
  assert.ok(r1b.damar);
  assert.equal(r1b.damar.sourceKind, 'presence');
  assert.match(r1b.damar.label, /^Presence\b/);

  // (1c) All-black GDI thumbnail (R=0,G=0,B=0,A=255) on WS_EX_LAYERED transparent Presence window -> rejected, falls through to capturePresenceWindow ('presence')!
  nowMs += 5000;
  sources = [
    { id: 'screen:2528732444:0', display_id: '2528732444', name: 'Entire screen', thumbnail: makeFakeImg({ width: 2560, height: 1440 }) },
    { id: 'window:99901:0', name: 'DAMAR Super AI Agent', thumbnail: makeFakeImg({ width: 1600, height: 960, alpha: 255, rgb: [0, 0, 0] }) },
  ];
  presenceFallbackImg = makeFakeImg({ width: 2560, height: 1392 });
  const r1c = await capturer.capture();
  assert.ok(r1c.damar);
  assert.equal(r1c.damar.sourceKind, 'presence');
  assert.equal(r1c.damar.matchedBy, 'browser-window', 'All-black layered GDI thumbnail must be rejected in favor of live BrowserWindow capturePage');

  // (2) Fallback 1: Presence window truly cannot be captured (neither windowSources nor capturePresenceWindow) -> falls back honestly to Desktop screen labeled 'Desktop'
  nowMs += 5000;
  presenceFallbackImg = null;
  sources = [
    { id: 'screen:2528732444:0', display_id: '2528732444', name: 'Entire screen', thumbnail: makeFakeImg({ width: 2560, height: 1440 }) },
  ];
  const r2 = await capturer.capture();
  assert.ok(r2.damar, 'Expected Desktop fallback when Presence window cannot be captured');
  assert.equal(r2.damar.sourceKind, 'desktop');
  assert.equal(r2.damar.sourceType, 'screen');
  assert.match(r2.damar.label, /^Desktop\b/, `Fallback label must explicitly name Desktop source, got: ${r2.damar.label}`);

  // (3) Fallback 2: Both Presence window and Desktop screen fail -> returns damar: null so Foundry renders honest Terminal fallback labeled 'Terminal'
  nowMs += 5000;
  sources = [
    { id: 'screen:2528732444:0', display_id: '2528732444', name: 'Entire screen', thumbnail: makeFakeImg({ width: 0, height: 0, empty: true }) },
  ];
  const r3 = await capturer.capture();
  assert.equal(r3.damar, null, 'When both Presence and Desktop fail, damar capture must be null so Terminal fallback renders');
});


const dashboardPath = path.resolve(__dirname, '../src/presence/renderer/modules/damar_project_Dashboard.html');
const foundry3dPath = path.resolve(__dirname, '../src/presence/renderer/modules/damar_project_3d.html');

test('Temuan 1, 3 & 4 — Dashboard HTML: wing-glass never overrides .fixed, uses proportional fit-scale stage so panels never cover cube or hide KPI strip on small windows, and cube click guarantees deterministic navigation', () => {
  const dashSrc = fs.readFileSync(dashboardPath, 'utf8');

  // 1. CSS cascade fix: .wing-glass must NOT unconditionally set `position: relative;` after projects-tailwind.css `.fixed`
  const wingGlassBlocks = [...dashSrc.matchAll(/\.wing-glass\s*\{([\s\S]*?)\}/g)].map((m) => m[1]);
  assert.ok(wingGlassBlocks.length >= 1, 'Expected .wing-glass rule');
  for (const body of wingGlassBlocks) {
    assert.ok(!/(?:^|;|\s)position\s*:\s*relative\b/i.test(body), '.wing-glass must not override .fixed with unconditional position: relative');
  }

  // 2. Proportional fit-scale design stage (`updateStageScale` / `DESIGN_STAGE_W`) so small Presence module frames scale proportionally instead of stacking or hiding KPI strip / pipeline rail
  assert.ok(dashSrc.includes('DESIGN_STAGE_W') && dashSrc.includes('DESIGN_STAGE_H'), 'Dashboard must define reference design stage dimensions for fit-scaling');
  assert.ok(dashSrc.includes('updateStageScale'), 'Dashboard must scale the spatial stage proportionally on any module frame size');
  assert.ok(!/<footer[^>]*\bhidden\s+lg:flex\b/.test(dashSrc), 'Bottom-center KPI Horizon must not be hidden via viewport lg:flex on scaled small module frames');
  assert.ok(!/<nav[^>]*\bhidden\s+xl:flex\b/.test(dashSrc), 'Top pipeline rail must not be hidden via viewport xl:flex on scaled small module frames');

  // 3. All 5 required panels exist at their exact owner-design positions:
  // Top-left Kesehatan Sistem, Bottom-left MCP Worker Mesh, Wide Right Project Stream, Bottom-center KPI Horizon, Orchestration ticker + EXPORT
  assert.match(dashSrc, /id="wing-system-health"[^>]*\bfixed\b[^>]*\btop-16\b[^>]*\bleft-5\b/);
  assert.match(dashSrc, /id="wing-worker-mesh"[^>]*\bfixed\b[^>]*\bbottom-5\b[^>]*\bleft-5\b/);
  assert.match(dashSrc, /id="wing-project-stream"[^>]*\bfixed\b[^>]*\btop-16\b[^>]*\bbottom-5\b[^>]*\bright-5\b/);
  assert.match(dashSrc, /id="kpi-horizon"[^>]*\bfixed\b[^>]*\bbottom-5\b[^>]*\bleft-1\/2\b/);
  assert.ok(dashSrc.includes('id="btn-export-quick"') && dashSrc.includes('id="stream-live-ticker"'));

  // 4. Cube click -> Foundry navigation must have an animation-independent timer guarantee (setTimeout fallback) + 3D raycast hit support
  assert.ok(dashSrc.includes('commitPortalNavigation'), 'Cube portal transition must have an idempotent commitPortalNavigation with setTimeout guarantee independent of requestAnimationFrame');
  assert.ok(dashSrc.includes('THREE.Raycaster'), 'Dashboard WebGL relic stage must also raycast clicks on the 3D hologram cube/rings/pedestal');
});


const vm = require('node:vm');
const audioModPath = path.resolve(__dirname, '../src/presence/renderer/modules/projects-audio.js');
const idlePresentPath = path.resolve(__dirname, '../src/presence/renderer/idle_present.html');

test('Temuan 5 & 4 — projects-audio.js + Foundry 3D + idle_present: total audio silence on cinema exit, return to dashboard, and module teardown, plus visible Foundry camera tabs and Project & Delegasi action', async () => {
  const audioSrc = fs.readFileSync(audioModPath, 'utf8');
  const f3dSrc = fs.readFileSync(foundry3dPath, 'utf8');
  const idleSrc = fs.readFileSync(idlePresentPath, 'utf8');

  // 1. Test projects-audio.js engine directly in VM with fake WebAudio nodes: starting loop/pad/delay then calling Tone.stopAll() must stop transport, loops, active voices, zero delay feedback, and suspend/close AudioContext
  let stoppedOscCount = 0;
  let suspendedCount = 0;
  let closedCount = 0;
  class FakeParam {
    constructor(v = 1) { this.value = v; }
    setValueAtTime(v) { this.value = v; }
    linearRampToValueAtTime(v) { this.value = v; }
    exponentialRampToValueAtTime(v) { this.value = v; }
    cancelScheduledValues() {}
  }
  class FakeNode {
    constructor() {
      this.gain = new FakeParam(1);
      this.frequency = new FakeParam(440);
      this.delayTime = new FakeParam(0.3);
    }
    connect() { return this; }
    disconnect() {}
  }
  class FakeOsc extends FakeNode {
    constructor() { super(); this.onended = null; this.stopped = false; this.scheduledStopAt = null; }
    start() {}
    stop(when) {
      if (typeof when === 'number' && when > 0.5) {
        this.scheduledStopAt = when;
        return;
      }
      if (!this.stopped) {
        this.stopped = true;
        stoppedOscCount++;
        if (this.onended) this.onended();
      }
    }
  }
  class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.sampleRate = 44100;
      this.currentTime = 0.5;
      this.destination = new FakeNode();
    }
    async resume() { this.state = 'running'; }
    async suspend() { suspendedCount++; this.state = 'suspended'; }
    async close() { closedCount++; this.state = 'closed'; }
    createBuffer(_c, len) { return { getChannelData: () => new Float32Array(len) }; }
    createGain() { return new FakeNode(); }
    createDelay() { return new FakeNode(); }
    createBiquadFilter() { return new FakeNode(); }
    createOscillator() { return new FakeOsc(); }
    createBufferSource() { return new FakeOsc(); }
  }

  const sandbox = {
    AudioContext: FakeAudioContext,
    setInterval,
    clearInterval,
    Math,
    Number,
    String,
    Array,
    Set,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(audioSrc, sandbox);

  const Tone = sandbox.Tone;
  assert.equal(typeof Tone.stopAll, 'function', 'Tone adapter must expose Tone.stopAll()');
  assert.equal(typeof Tone.getAudioDiagnostics, 'function', 'Tone adapter must expose Tone.getAudioDiagnostics()');

  await Tone.start();
  const reverb = new Tone.FeedbackDelay('8n.', 0.42).toDestination();
  const pad = new Tone.PolySynth(Tone.Synth, {}).connect(reverb);
  const loop = new Tone.Loop(() => {}, '8n').start();
  Tone.Transport.start();
  pad.triggerAttackRelease(['D2', 'A2', 'F3', 'D4'], '1m', Tone.now());

  const during = Tone.getAudioDiagnostics();
  assert.equal(during.ctxState, 'running');
  assert.equal(during.transportRunning, true);
  assert.equal(during.activeLoopsCount, 1);
  assert.ok(during.activeVoicesCount >= 4, `Expected >=4 active voices, got ${during.activeVoicesCount}`);

  await Tone.stopAll({ close: false });
  const afterExit = Tone.getAudioDiagnostics();
  assert.equal(afterExit.transportRunning, false, 'Transport timer must stop on Tone.stopAll()');
  assert.equal(afterExit.activeLoopsCount, 0, 'All Tone.Loops must stop on Tone.stopAll()');
  assert.equal(afterExit.activeVoicesCount, 0, 'All active oscillators/voices must stop immediately');
  assert.ok(stoppedOscCount >= 4, 'Oscillators must have .stop() invoked');
  assert.ok(suspendedCount >= 1, 'AudioContext must suspend when silenced');
  assert.equal(afterExit.ctxState, 'suspended');
  void loop;

  await Tone.stopAll({ close: true });
  assert.ok(closedCount >= 1, 'AudioContext must close on full teardown');

  // 2. Verify damar_project_3d.html calls silenceAllFoundryAudio on (a) cinema exit, (b) return to dashboard, and (c) module close / teardown
  assert.ok(f3dSrc.includes('function silenceAllFoundryAudio'), 'Foundry 3D must define silenceAllFoundryAudio');
  const toggleCinMatch = /async function toggleCinemaMode\(enable\)\s*\{([\s\S]*?)\n    \}/.exec(f3dSrc);
  assert.ok(toggleCinMatch && toggleCinMatch[1].includes('silenceAllFoundryAudio'), 'toggleCinemaMode(false) must call silenceAllFoundryAudio');
  const retDashMatch = /function launchReturnToDashboardPortal\(\)\s*\{([\s\S]*?)\n    \}/.exec(f3dSrc);
  assert.ok(retDashMatch && retDashMatch[1].includes('silenceAllFoundryAudio'), 'launchReturnToDashboardPortal must silence all Foundry audio');
  assert.ok(f3dSrc.includes('commitReturnToDashboard'), 'Return to Dashboard must have animation-independent navigation guarantee');
  assert.ok(f3dSrc.includes("damar-module-teardown"), 'Foundry 3D must listen for damar-module-teardown to close audio');
  assert.ok(idleSrc.includes("damar-module-teardown"), 'idle_present.html must send damar-module-teardown when closing/leaving Projects module');

  // 3. Verify Foundry 3D camera tabs are never hidden via lg:flex on smaller module frames, and Project & Delegasi button + delegation form exist
  assert.ok(!/<div[^>]*\bhidden\s+lg:flex\b[^>]*>[\s\S]{0,200}data-cam="overview"/.test(f3dSrc), 'Foundry 3D camera tabs must remain visible on normal Presence module frame sizes');
  assert.ok(f3dSrc.includes('Project &amp; Delegasi'), 'Foundry 3D dock must display Project & Delegasi button');
  assert.ok(f3dSrc.includes('id="drw-add-task"'), 'Foundry 3D Project & Delegasi drawer must include real Core delegation form');
});

test('Temuan 1, 3, 4, 5 & 6 — Hardening: Foundry stage scale capped <= 1, real delegation fields & MCP modal history, hidden-tab audio silence, Dashboard active worker real latency + archive folder actions', () => {
  const dashSrc = fs.readFileSync(dashboardPath, 'utf8');
  const f3dSrc = fs.readFileSync(foundry3dPath, 'utf8');

  // 1. Foundry 3D fit-scale stage must cap scale <= 1 so fullscreen windows stay 1:1 with browser design while small windows scale down proportionally
  const foundryScaleFn = /function updateFoundryStageScale\(\)\s*\{([\s\S]*?)\n    \}/.exec(f3dSrc);
  assert.ok(foundryScaleFn, 'Expected updateFoundryStageScale in Foundry 3D');
  assert.match(foundryScaleFn[1], /Math\.min\(\s*1\s*,/, 'updateFoundryStageScale must cap scale <= 1 on large/fullscreen displays');

  // 2. Foundry 3D delegation panel must read real Core delegation fields (d.clientName / d.harness and d.state), not undefined d.targetWorker / d.status alone
  const delPanelFn = /function renderDelegationPanelHtml\(\)\s*\{([\s\S]*?)\n    \}/.exec(f3dSrc);
  assert.ok(delPanelFn, 'Expected renderDelegationPanelHtml in Foundry 3D');
  assert.ok(delPanelFn[1].includes('d.clientName') && delPanelFn[1].includes('d.harness'), 'Delegation panel must read real Core d.clientName / d.harness');
  assert.ok(delPanelFn[1].includes('d.state'), 'Delegation panel must read real Core d.state');

  // 3. Foundry 3D MCP modal must render stale dead-session delegations honestly as historical archive and display real worker latencyMs only when finite
  const f3dMcpFn = /function renderMcpModal\(\)\s*\{([\s\S]*?)\n    \}/.exec(f3dSrc);
  assert.ok(f3dMcpFn, 'Expected renderMcpModal in Foundry 3D');
  assert.ok(f3dMcpFn[1].includes('staleDelegations'), 'Foundry 3D MCP modal must archive stale dead-session delegations honestly');
  assert.ok(f3dMcpFn[1].includes('latencyMs'), 'Foundry 3D MCP modal must display real worker latencyMs when available');

  // 4. projects-audio.js Tone.start() must resume whenever ctx.state is not 'running'/'closed' so rapid mute/unmute transitions never stay suspended
  const audioSrc = fs.readFileSync(audioModPath, 'utf8');
  assert.ok(audioSrc.includes("ctx.state !== 'running'"), 'Tone.start must resume any non-running open AudioContext');

  // 5. Dashboard worker chips must show real latencyMs when available (without truncating worker names or fabricating numbers when unavailable), and Archive cards must wire folder opening
  const renderWorkersFn = /function renderWorkers\(\)\s*\{([\s\S]*?)\n    \}/.exec(dashSrc);
  assert.ok(renderWorkersFn, 'Expected renderWorkers in Dashboard');
  assert.ok(/hasRealLat\s*\?\s*`\$\{w\.latencyMs\}ms`\s*:\s*\(w\.active\s*\?\s*'AKTIF'\s*:\s*w\.statusBadge\)/.test(renderWorkersFn[1]), 'Worker chip must show real latencyMs when available and honest state badge without fabricated ms when unavailable');

  const openDetailFn = /function openProjectDetail\(id\)\s*\{([\s\S]*?)\n    \}/.exec(dashSrc);
  assert.ok(openDetailFn && openDetailFn[1].includes('state.archive'), 'openProjectDetail must also inspect state.archive so archived project cards open cleanly');

  // 6. Foundry 3D updateProjectedLabel must dynamically update .tag-title (not just .tag-sub) so DAMAR MONITOR · PRESENCE never stays stuck on frame-0 TERMINAL label after async JPEG decode!
  const updLabelFn = /function updateProjectedLabel\([\s\S]*?\n    \}/.exec(f3dSrc);
  assert.ok(updLabelFn && updLabelFn[0].includes('.tag-title'), 'updateProjectedLabel must update .tag-title dynamically when capture source changes from Terminal to Presence');

  // 7. idle_present.html mountModuleFrame must wire iframe interaction events to resetIdleTimer() AND release setIgnoreMouse(false) when cursor enters iframe from transparent click-through gap!
  const idleSrc = fs.readFileSync(idlePresentPath, 'utf8');
  const mountFn = /function mountModuleFrame\([\s\S]*?\n    \}/.exec(idleSrc);
  assert.ok(mountFn && mountFn[0].includes('resetIdleTimer'), 'mountModuleFrame must bind iframe user interactions to resetIdleTimer()');
  assert.ok(mountFn && mountFn[0].includes('setIgnoreMouse(false)'), 'mountModuleFrame must release setIgnoreMouse(false) when pointer enters module iframe so cube clicks are never swallowed by click-through');
});
