'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mappers = require('../src/presence/renderer/modules/module-mappers.js');
const captureModPath = path.resolve(__dirname, '../src/presence/foundry-screen-capture.cjs');
const mainPath = path.resolve(__dirname, '../src/presence/main.cjs');
const idlePresentPath = path.resolve(__dirname, '../src/presence/renderer/idle_present.html');
const dashboardPath = path.resolve(__dirname, '../src/presence/renderer/modules/damar_project_Dashboard.html');
const foundry3dPath = path.resolve(__dirname, '../src/presence/renderer/modules/damar_project_3d.html');

function makeFakeNativeImage({ width = 1280, height = 720, empty = false, alpha = 255 } = {}) {
  const makeImg = (w, h) => ({
    isEmpty: () => empty || w <= 0 || h <= 0,
    getSize: () => ({ width: w, height: h }),
    resize: ({ width: nextW, height: nextH }) => {
      if (nextW && !nextH) {
        const scaledH = Math.max(1, Math.round((h * nextW) / Math.max(1, w)));
        return makeImg(nextW, scaledH);
      }
      if (nextH && !nextW) {
        const scaledW = Math.max(1, Math.round((w * nextH) / Math.max(1, h)));
        return makeImg(scaledW, nextH);
      }
      return makeImg(nextW || w, nextH || h);
    },
    toBitmap: () => {
      const buf = Buffer.alloc(Math.max(4, Math.min(w * h * 4, 4096)));
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = 18;
        buf[i + 1] = 24;
        buf[i + 2] = 32;
        buf[i + 3] = alpha;
      }
      return buf;
    },
    toJPEG: (_quality = 78) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, w & 0xff, h & 0xff, 0xff, 0xd9]),
  });
  return makeImg(width, height);
}

test('foundry-screen-capture: zero disk/network imports and matches Damar screen (<=1024) + worker windows (<=640) honestly', async () => {
  const captureSrc = fs.readFileSync(captureModPath, 'utf8');
  assert.ok(!/\brequire\s*\(\s*['"](?:node:)?(?:fs|http|https|net|dgram)['"]\s*\)/.test(captureSrc), 'Capture module must never import fs or network modules');

  const { createFoundryScreenCapturer } = require(captureModPath);

  const fakeSources = [
    {
      id: 'screen:2528732444:0',
      display_id: '2528732444',
      name: 'Screen 1',
      thumbnail: makeFakeNativeImage({ width: 1920, height: 1080 }),
    },
    // Presence's own window — must be excluded
    {
      id: 'window:99901:0',
      name: 'DAMAR Presence',
      thumbnail: makeFakeNativeImage({ width: 1280, height: 800 }),
    },
    // Antigravity window matched by app process name ('agy') even when title is just workspace name
    {
      id: 'window:10010:0',
      name: 'C:\\Workspace\\Damar',
      thumbnail: makeFakeNativeImage({ width: 1200, height: 800 }),
    },
    // Claude Code window matched by active terminal title
    {
      id: 'window:10020:0',
      name: '✳ Claude Code — damar',
      thumbnail: makeFakeNativeImage({ width: 900, height: 600 }),
    },
    // Single-session PowerShell console running Codex CLI in child process tree
    {
      id: 'window:10030:0',
      name: 'Windows PowerShell',
      thumbnail: makeFakeNativeImage({ width: 800, height: 500 }),
    },
    // Multi-tab Windows Terminal with generic title and 2 shell tabs (1 OpenCode, 1 idle) — ambiguous, MUST NOT match!
    {
      id: 'window:10040:0',
      name: 'Windows PowerShell',
      thumbnail: makeFakeNativeImage({ width: 1000, height: 700 }),
    },
    // Chrome browser tab viewing Hermes docs — browser window, MUST NOT match!
    {
      id: 'window:10050:0',
      name: 'Hermes Agent Documentation - Google Chrome',
      thumbnail: makeFakeNativeImage({ width: 1280, height: 720 }),
    },
  ];

  const fakeWindowMeta = {
    hwndPids: {
      10010: 33480,
      10020: 11248,
      10030: 24200,
      10040: 41000,
      10050: 29144,
    },
    procs: [
      { pid: 33480, ppid: 10628, name: 'agy.exe', cmd: '"C:\\App\\agy.exe" C:\\Workspace\\Damar' },
      { pid: 11248, ppid: 10628, name: 'WindowsTerminal.exe', cmd: 'WindowsTerminal.exe' },
      { pid: 24200, ppid: 10628, name: 'powershell.exe', cmd: 'powershell.exe' },
      { pid: 24201, ppid: 24200, name: 'node.exe', cmd: 'node C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js' },
      { pid: 41000, ppid: 10628, name: 'WindowsTerminal.exe', cmd: 'WindowsTerminal.exe' },
      { pid: 41001, ppid: 41000, name: 'pwsh.exe', cmd: 'pwsh.exe' },
      { pid: 41002, ppid: 41001, name: 'opencode.exe', cmd: 'opencode.exe' },
      { pid: 41003, ppid: 41000, name: 'pwsh.exe', cmd: 'pwsh.exe' },
      { pid: 29144, ppid: 10628, name: 'chrome.exe', cmd: 'chrome.exe' },
    ],
  };

  let nowMs = 1_700_000_000_000;
  const capturer = createFoundryScreenCapturer({
    desktopCapturer: {
      getSources: async () => fakeSources,
    },
    probeWindowMeta: async () => fakeWindowMeta,
    isFoundryOpen: () => true,
    getExcludeSourceIds: () => ['window:99901:0'],
    getTargetDisplayId: () => '2528732444',
    now: () => nowMs,
  });

  const res = await capturer.capture();
  assert.equal(res.available, true);
  assert.equal(res.active, true);

  // 1. Damar Presence window captured as primary source (<= 1024, JPEG data URL in memory), while still excluded from all worker docks
  assert.ok(res.damar, 'Damar Presence capture must be present');
  assert.equal(res.damar.sourceKind, 'presence');
  assert.equal(res.damar.sourceType, 'window');
  assert.ok(res.damar.width <= 1024, `Expected Damar width <= 1024, got ${res.damar.width}`);
  assert.equal(res.damar.height, 640);
  assert.match(res.damar.dataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(res.damar.capturedAt, nowMs);
  assert.match(res.damar.label, /^Presence · DAMAR Presence/);

  // 2. Antigravity matched via app name (agy.exe), resized <= 640
  assert.ok(res.workers.antigravity, 'Antigravity window must match via agy.exe process');
  assert.equal(res.workers.antigravity.sourceType, 'window');
  assert.ok(res.workers.antigravity.width <= 640, `Expected worker width <= 640, got ${res.workers.antigravity.width}`);
  assert.match(res.workers.antigravity.dataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(res.workers.antigravity.capturedAt, nowMs);

  // 3. Claude Code matched via active terminal window title
  assert.ok(res.workers.claudecode, 'Claude Code window must match via terminal title');
  assert.ok(res.workers.claudecode.width <= 640);
  assert.ok(res.workers.claudecode.label.includes('Claude Code'));

  // 4. Codex matched via unambiguous single-shell PowerShell child process
  assert.ok(res.workers.codex, 'Codex CLI in single-session PowerShell must match via child process tree');
  assert.ok(res.workers.codex.width <= 640);

  // 5. OpenCode in multi-tab Windows Terminal with generic title is ambiguous -> MUST be null (honesty rule)
  assert.equal(res.workers.opencode, null, 'Ambiguous multi-tab terminal must not fabricate or guess capture');

  // 6. Hermes only open as a Chrome docs tab -> MUST be null (honesty rule)
  assert.equal(res.workers.hermes, null, 'Browser tab must never be matched as worker window');
});

test('foundry-screen-capture: enforces Foundry-open-only gating, >= 4s per-source minimum interval, and honest desktopCapturer error reporting', async () => {
  const { createFoundryScreenCapturer } = require(captureModPath);

  let foundryOpen = false;
  let getSourcesCalls = 0;
  let nowMs = 1_700_000_010_000;

  const capturer = createFoundryScreenCapturer({
    desktopCapturer: {
      getSources: async () => {
        getSourcesCalls++;
        return [
          {
            id: 'screen:0:0',
            display_id: '0',
            name: 'Entire Screen',
            thumbnail: makeFakeNativeImage({ width: 1024, height: 576 }),
          },
        ];
      },
    },
    probeWindowMeta: async () => ({ hwndPids: {}, procs: [] }),
    isFoundryOpen: () => foundryOpen,
    now: () => nowMs,
  });

  // 1. Foundry closed -> zero captures taken
  const closedRes = await capturer.capture();
  assert.equal(closedRes.active, false);
  assert.equal(closedRes.damar, null);
  assert.equal(getSourcesCalls, 0, 'Must NEVER capture when Foundry page is not open');

  // 2. Foundry open at t=10s -> captures once
  foundryOpen = true;
  const firstOpen = await capturer.capture();
  assert.equal(firstOpen.active, true);
  assert.equal(getSourcesCalls, 1);
  assert.equal(firstOpen.damar.capturedAt, 1_700_000_010_000);

  // 3. Requested again 2.5s later (< 4s) -> throttled, returns cached frame with original capturedAt
  nowMs += 2500;
  const throttled = await capturer.capture();
  assert.equal(getSourcesCalls, 1, 'Must enforce >= 4000 ms minimum interval between captures');
  assert.equal(throttled.damar.capturedAt, 1_700_000_010_000, 'Must preserve genuine capturedAt timestamp on cached frame');

  // 4. Requested at +4.1s (>= 4s) -> captures fresh frame
  nowMs += 1600;
  const refreshed = await capturer.capture();
  assert.equal(getSourcesCalls, 2);
  assert.equal(refreshed.damar.capturedAt, 1_700_000_014_100);

  // 5. desktopCapturer unavailable / denied -> honest blockedReason, zero simulated data
  const deniedCapturer = createFoundryScreenCapturer({
    desktopCapturer: {
      getSources: async () => {
        throw new Error('Failed to get sources: Access denied by system');
      },
    },
    probeWindowMeta: async () => ({ hwndPids: {}, procs: [] }),
    isFoundryOpen: () => true,
    now: () => nowMs,
  });
  const denied = await deniedCapturer.capture();
  assert.equal(denied.available, false);
  assert.match(denied.blockedReason, /Access denied by system/);
  assert.equal(denied.damar, null);
  for (const k of ['claudecode', 'codex', 'antigravity', 'opencode', 'hermes']) {
    assert.equal(denied.workers[k], null);
  }
});

test('formatCaptureFrameStatus: marks frames > 30s old honestly (e.g. "bingkai 45 dtk lalu") and never disguises them as live', () => {
  assert.equal(typeof mappers.formatCaptureFrameStatus, 'function');

  const t0 = Date.parse('2026-12-07T01:45:00.000Z');
  const fresh = mappers.formatCaptureFrameStatus(t0, t0 + 12_000);
  assert.equal(fresh.valid, true);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.ageSec, 12);
  assert.match(fresh.clockText, /^\d{2}:\d{2}:\d{2}$/);

  const stale45 = mappers.formatCaptureFrameStatus(t0, t0 + 45_000);
  assert.equal(stale45.valid, true);
  assert.equal(stale45.stale, true);
  assert.equal(stale45.ageSec, 45);
  assert.equal(stale45.ageLabel, 'bingkai 45 dtk lalu');
  assert.ok(!/\bLIVE\b/i.test(stale45.statusText), `Stale frame status must never say LIVE: ${stale45.statusText}`);
  assert.ok(stale45.statusText.includes('bingkai 45 dtk lalu'));

  const invalid = mappers.formatCaptureFrameStatus(null, t0);
  assert.equal(invalid.valid, false);
});

test('Foundry terminal is restricted to the open project frame and never requests screenshots', () => {
  const [main, idle, dashboard, foundry] = [mainPath, idlePresentPath, dashboardPath, foundry3dPath].map(p => fs.readFileSync(p, 'utf8'));
  for (const source of [main, idle, dashboard, foundry]) assert.ok(!source.includes('foundry-captures'));
  assert.ok(main.includes('if (!isFoundry3dPageOpen())'));
  assert.ok(main.includes('core.terminalTail()'));
  assert.ok(idle.includes('ev.source !== fr.contentWindow'));
  assert.ok(idle.includes("framePath.endsWith('/damar_project_3d.html')"));
  assert.ok(idle.includes('/api/ui/presence/terminal-tail'));
  assert.ok(foundry.includes('foundry-terminal-get'));
  assert.ok(foundry.includes('IDLE · TIDAK ADA DELEGASI AKTIF'));
  assert.ok(!foundry.includes('screenCaptures'));
});

test('Terminal tail separates tools from process output, strips controls and never persists output', () => {
  const persisted = [];
  const journal = require('../src/core-host/activity-journal.cjs').createActivityJournal({
    file: 'unused', appendDurable: (_, row) => persisted.push(row), readJsonl: () => []
  });
  journal.terminalEvent({type:'run', target:'node --test apps/desktop/test/projects-motion-foundry.test.cjs', output:'\x1b[32mpass\x1b[0m\nTOKEN=private', exitCode:0});
  journal.terminalEvent({type:'tool', actor:'janaka', badge:'READ', target:'src/app.js'});
  journal.terminalEvent({type:'run', target:'echo $PASSWORD', output:'should not appear'});
  journal.terminalEvent({type:'agent', output:'private chat'});
  assert.equal(persisted.length,0);
  journal.record({source:'pandawa', actor:'nakula', kind:'tool_step', tool:'workspace_list', detail:'files'});
  const rows = journal.terminalTail();
  assert.deepEqual(rows.map(r=>r.actor), ['damar','janaka','damar','nakula']);
  assert.deepEqual(rows[0].output,['pass','[disamarkan]']);
  assert.equal(rows[0].exitCode,0);
  assert.deepEqual(rows[2].output,[]);
  assert.equal(rows[3].badge,'workspace_list');
  for(let i=0;i<60;i++)journal.terminalEvent({type:'tool',target:String(i)});
  assert.equal(journal.terminalTail().length,16);
});

test('foundry-screen-capture: rejects minimized/cloaked windows and drops back to null honestly when a worker window closes', async () => {
  const { createFoundryScreenCapturer } = require(captureModPath);
  let nowMs = 1_700_000_050_000;
  let currentSources = [
    {
      id: 'screen:0:0',
      display_id: '0',
      name: 'Screen 1',
      thumbnail: makeFakeNativeImage({ width: 1600, height: 900 }),
    },
    // Minimized Codex window (0x0) -> must return null
    {
      id: 'window:20010:0',
      name: 'codex',
      thumbnail: makeFakeNativeImage({ width: 0, height: 0, empty: true }),
    },
    // Cloaked/transparent OpenCode window (alpha=0) -> must return null
    {
      id: 'window:20020:0',
      name: 'OpenCode',
      thumbnail: makeFakeNativeImage({ width: 800, height: 600, alpha: 0 }),
    },
    // Active Antigravity window -> valid capture in cycle 1, then closed in cycle 2
    {
      id: 'window:20030:0',
      name: 'Damar - Antigravity',
      thumbnail: makeFakeNativeImage({ width: 1000, height: 700 }),
    },
  ];

  const capturer = createFoundryScreenCapturer({
    desktopCapturer: { getSources: async () => currentSources },
    probeWindowMeta: async () => ({ hwndPids: {}, procs: [] }),
    isFoundryOpen: () => true,
    now: () => nowMs,
  });

  const cycle1 = await capturer.capture();
  assert.equal(cycle1.workers.codex, null, 'Minimized 0x0 window must fall back to null');
  assert.equal(cycle1.workers.opencode, null, 'Cloaked alpha=0 window must fall back to null');
  assert.ok(cycle1.workers.antigravity, 'Visible Antigravity window must be captured in cycle 1');

  // Cycle 2 (+5s): Antigravity window closed -> must return null so Foundry renders real text terminal
  nowMs += 5000;
  currentSources = currentSources.slice(0, 1);
  const cycle2 = await capturer.capture();
  assert.equal(cycle2.workers.antigravity, null, 'Closed worker window must drop back to null immediately on next cycle');
});

