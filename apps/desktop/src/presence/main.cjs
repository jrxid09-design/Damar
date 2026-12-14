'use strict';
// DAMAR Idle Presence + Notch — Windows desktop host (Electron). Port of the Owner prototype
// C/ui-prototypes/w5/main.js with the demo flag and fixed prototype loopback path removed: state and presence.* config come from the
// DAMAR Core through core-presence.cjs (requester credential, GET-only allowlist). Mutations are Owner-authenticated
// here in main with the owner credential: a decision on a pending permission from the notch (IPC 'permission-decision')
// and the first-run onboarding writes (IPC 'damar-onboarding-*'); the renderer never sees a credential.
// Usage: electron src/presence [--session "<Core session dir>"] [--profile "<CLI profile dir>"]
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, globalShortcut, nativeImage, protocol, shell, session, dialog, desktopCapturer } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
try {
  const normal = os.constants?.priority?.PRIORITY_NORMAL ?? 0;
  if (os.getPriority(0) > normal) os.setPriority(0, normal);
} catch {}
const { coreEndpoint } = require('../cli/core-endpoint.cjs');
const { spawn } = require('node:child_process');
const files = require('./renderer-files.cjs');
const policy = require('./host-policy.cjs'), { windowOptions, uiResponse } = policy;
const { createCorePresence, watchCore, resolveSessionDirectory, dataRoot, writeProjectsUiState, DEFAULTS } = require('./core-presence.cjs');
const { probeCorePort, isFixturesBlockedOnProdRoot } = require('../core-host/core-watchdog.cjs');
const werkudaraUi = require('./werkudara-ui-recovery.cjs');
const { parseOpenOrganCommand, organAction } = require('../core-host/organ-open.cjs');
const { createGodsEyeBridge } = require('./gods-eye-bridge.cjs');
const godsEye = createGodsEyeBridge();
const { createFoundryScreenCapturer } = require('./foundry-screen-capture.cjs');
const { project, statusLine, pendingPermission, activityRows, projectWorkers, projectWorkerNotifications } = require('./projection.cjs');

const SELFTEST = process.env.DAMAR_PRESENCE_SELFTEST === '1'; // hidden window, prints security probe, exits
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const BRAND_ICON_PATH = path.join(__dirname, 'renderer', 'damaricon-clean.png');
const DAMAR_CMD = path.join(__dirname, '..', '..', 'damar.cmd');
// Damar Notch 3D stage model (the Owner's final base character). The renderer cannot fetch
// (CSP connect-src 'none'; scheme registered with supportFetchAPI:false), so the bytes cross
// on this one fixed IPC channel, read once and cached. No path input from the renderer.
const NOTCH3D_MODEL_PATH = path.join(__dirname, 'renderer', 'argon-assets', 'visuals', 'notch-3d', 'damar-notch-base-3d.glb');
let notch3dModelCache = null;

protocol.registerSchemesAsPrivileged([{ scheme: files.SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false } }]);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win = null, tray = null, savedBounds = null, isClosingConfirmed = false, appQuitting = false, cliFocusYielded = false, brandIcon = null;
let sessionDirectory = null, config = { source: 'defaults-not-loaded', ...DEFAULTS }, core = null, coreState = null, projection = project(null), lang = 'id', watcher = null, lastKnownTurnId = null;
let activityBaseline = null; // feed rows older than the first poll are history: not replayed as live ticker/emotes
let permDetail = { id: null, detail: null }; // owner-credential command detail for the pending permission (renderer feed redacts it)
let histCache = { at: 0, rows: [] }; // approval history for the Authority surface (owner read, 10 s cache)
let workersCache = { at: 0, rows: [] }; // notch worker rows: Pandawa runs (snapshot) + gateway agents (owner read, 5 s cache)
const fromMain = event => win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
const pending = () => (projection.presence?.activity.pendingPermissions ? pendingPermission(coreState?.activity || []) : null);
const message = () => {
  const p = pending(), rows = activityRows((coreState?.activity || []).filter(a => activityBaseline !== null && a.seq >= activityBaseline), config.notificationPrivacy);
  const prov = projection.providers;
  const activeProv = prov && Array.isArray(prov.providers) ? prov.providers.find(x => x.id === prov.active) : null;
  const providerSummary = prov ? {
    connected: Boolean(prov.executable || activeProv?.executable || (prov.providers || []).some(x => x.executable)),
    label: activeProv?.label || (typeof prov.active === 'string' ? prov.active : null),
    model: prov.model || activeProv?.model || null,
  } : null;
  return { config, view: { statusLine: statusLine(projection), status: projection.status, lifecycle: projection.presence?.lifecycle || null, lang,
    activity: { ...(projection.presence?.activity || {}), events: rows },
    sessionPills: projection.presence?.sessionPills || [], workers: workersCache.rows, workerNotifications: workersCache.notifications || [], media: projection.presence?.media || null, provider: providerSummary, pcActivity: pcActivitySnapshot(),
    // permissionId only; turnId stays in main (the renderer cannot target another turn).
    permission: p ? { permissionId: p.permissionId, tool: p.tool, file: p.file, detail: p.detail || (permDetail.id === p.permissionId ? permDetail.detail : null), added: p.added, removed: p.removed, allowable: p.allowable } : null,
    approvalHistory: histCache.rows } };
};

// PC activity sense for the Notch behavior engine (Fase 2 v3): ONE fixed
// PowerShell probe (no caller input) - foreground process, window size,
// input idle time - categorized generically here. Failures report null and
// the character simply receives no PC signals.
const PC_PROBE = "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class W{[DllImport(\"user32.dll\")]public static extern IntPtr GetForegroundWindow();[DllImport(\"user32.dll\")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);[DllImport(\"user32.dll\")]public static extern bool GetWindowRect(IntPtr h,out R r);public struct R{public int L;public int T;public int Rr;public int B;}[DllImport(\"user32.dll\")]public static extern bool GetLastInputInfo(ref L l);public struct L{public uint cb;public uint t;}}'; $h=[W]::GetForegroundWindow(); $fp=0; [W]::GetWindowThreadProcessId($h,[ref]$fp) | Out-Null; $pr=Get-Process -Id $fp -ErrorAction SilentlyContinue; $r=New-Object W+R; [W]::GetWindowRect($h,[ref]$r) | Out-Null; $li=New-Object W+L; $li.cb=[Runtime.InteropServices.Marshal]::SizeOf($li); [W]::GetLastInputInfo([ref]$li) | Out-Null; $idle=[Environment]::TickCount-$li.t; @{proc=$pr.ProcessName; w=$r.Rr-$r.L; h=$r.B-$r.T; idleMs=$idle} | ConvertTo-Json -Compress";
const PC_CATEGORIES = [[/everything|listary|searchhost|searchui|filelocator/i, 'search'], [/code|devenv|idea|webstorm|pycharm|sublime|notepad\+\+/i, 'code'], [/photoshop|illustrator|figma|blender|premiere|afterfx|davinci|krita|gimp/i, 'design'], [/powershell|windowsterminal|cmd|putty|mobaxterm|regedit/i, 'engineering'], [/burp|ghidra|wireshark/i, 'security'], [/spotify|vlc|wmplayer|plex/i, 'media']];
let pcCache = { at: 0, value: null };
function pcActivitySnapshot() {
  const nowMs = Date.now();
  if (nowMs - pcCache.at >= 2000) {
    pcCache.at = nowMs;
    try {
      require('node:child_process').execFile('powershell.exe', ['-NoProfile', '-Command', PC_PROBE], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
        if (err) { pcCache.value = null; return; }
        try {
          const raw = JSON.parse(String(stdout).trim().split('\n').pop());
          const proc = String(raw.proc || '');
          const hit = PC_CATEGORIES.find(([re]) => re.test(proc));
          const disp = targetDisplay().bounds;
          pcCache.value = { category: hit ? hit[1] : 'other', idleMs: Math.max(0, Number(raw.idleMs) || 0), fullscreen: Math.abs((Number(raw.w) || 0) - disp.width) <= 2 && Math.abs((Number(raw.h) || 0) - disp.height) <= 2 };
        } catch { pcCache.value = null; }
      });
    } catch { pcCache.value = null; }
  }
  return pcCache.value;
}
const push = () => { if (win && !win.isDestroyed()) win.webContents.send('damar-presence', message()); };

const micAllowed = (wc, permission, mediaTypes) => policy.micAllowed({ voiceEnabled: config.voiceEnabled, permission, mediaTypes, ownWindow: !!win && wc === win.webContents });
function targetDisplay() {
  if (config.display !== 'primary') { const d = screen.getAllDisplays().find(x => String(x.id) === config.display); if (d) return d; }
  return screen.getPrimaryDisplay();
}
function fitToDisplay() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  // Work area, not full bounds (Owner 2026-11-27): bottom-anchored Presence elements (the standby orb)
  // must sit fully above the Windows taskbar, never cropped by it.
  const { x, y, width, height } = targetDisplay().workArea;
  savedBounds = { x, y, width, height };
  syncWindowSurfaceState({ mode: currentSurfaceMode, notchState: currentNotchState, focusHeld: currentFocusHeld });
}

// Core binding with bounded retry (AUD-008): Presence may start before Core, and Core crash recovery moves to a
// NEW session directory with rotated credentials. While unbound, or while the bound Core stays unreachable,
// the session directory is re-resolved with backoff (2 s doubling to 60 s); a live, reachable binding is never
// replaced. An explicit --session is honoured as given (resolveSessionDirectory returns it unchanged).
let rebind = { timer: null, delayMs: 2000, unreachableSince: null, lastAuthRebindAt: 0 }, raiseWatch = null;
function scheduleRebind() {
  if (rebind.timer) return;
  rebind.timer = setTimeout(() => { rebind.timer = null; bindCore(); }, rebind.delayMs);
  rebind.timer.unref?.();
  rebind.delayMs = Math.min(60000, rebind.delayMs * 2);
}
function logBridgeFailure(entry) {
  try {
    const file = path.join(dataRoot(), 'presence-bridge.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch {}
}
// Core wake-up helper: asks the product supervisor (release/damar.cjs) to ensure Core is running
// when Presence cannot reach it. Never spawns during shutdown, never duplicates an already-serving
// Core on the target port, and respects AUDIT5-001 fixture isolation.
let ensureCoreInFlight = null, ensureCoreLastSpawnAt = 0;
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
async function ensureCoreRunning(reason = 'presence') {
  if (appQuitting || isClosingConfirmed || SELFTEST) return { ok: false, skipped: 'SHUTTING_DOWN' };
  if (isFixturesBlockedOnProdRoot(process.env)) return { ok: false, error: 'FIXTURES_REQUIRE_ISOLATED_TEST_ENVIRONMENT' };
  if (ensureCoreInFlight) return ensureCoreInFlight;
  ensureCoreInFlight = (async () => {
    let port = 29623;
    try { const parsed = Number(new URL(coreEndpoint()).port); if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) port = parsed; } catch {}
    const probe = await probeCorePort({ port });
    if (probe.ok) {
      bindCore(true);
      return { ok: true, status: 'ALREADY_RUNNING', port };
    }
    const root = dataRoot();
    if (fs.existsSync(path.join(root, 'run', 'stop.request'))) return { ok: false, skipped: 'STOP_REQUESTED' };
    try {
      const runState = JSON.parse(fs.readFileSync(path.join(root, 'run', 'core.json'), 'utf8'));
      if (runState && pidAlive(runState.pid)) {
        scheduleRebind();
        return { ok: true, status: 'SUPERVISOR_RUNNING', pid: runState.pid };
      }
    } catch {}
    const nowMs = Date.now();
    if (nowMs - ensureCoreLastSpawnAt < 15000) return { ok: true, status: 'COOLDOWN' };
    ensureCoreLastSpawnAt = nowMs;
    const desktopRoot = path.join(__dirname, '..', '..');
    const launcher = path.join(desktopRoot, 'release', 'damar.cjs');
    if (!fs.existsSync(launcher)) return { ok: false, error: 'LAUNCHER_MISSING' };
    const bundledNode = path.join(desktopRoot, 'inherited-v53', 'node.exe');
    const nodeExe = fs.existsSync(bundledNode) ? bundledNode : (process.env.DAMAR_NODE || 'node');
    const spawnEnv = { ...process.env };
    delete spawnEnv.ELECTRON_RUN_AS_NODE;
    delete spawnEnv.NODE_OPTIONS;
    try {
      const child = spawn(nodeExe, [launcher, 'core', 'start'], { cwd: desktopRoot, env: spawnEnv, detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      logBridgeFailure({ route: 'damar-ensure-core', method: 'IPC', status: 202, code: 'CORE_WAKE_TRIGGERED', message: `reason=${reason} port=${port}` });
      for (const delay of [1500, 3500, 6500]) {
        const t = setTimeout(() => { if (!appQuitting && !isClosingConfirmed) bindCore(true); }, delay);
        t.unref?.();
      }
      return { ok: true, status: 'STARTING', port };
    } catch (e) {
      const msg = String(e?.code || e?.message || 'SPAWN_FAILED');
      logBridgeFailure({ route: 'damar-ensure-core', method: 'IPC', status: 500, code: 'CORE_WAKE_FAILED', message: msg });
      return { ok: false, error: msg };
    }
  })().finally(() => { ensureCoreInFlight = null; });
  return ensureCoreInFlight;
}

function bindCore(force = false) {
  const directory = resolveSessionDirectory({ session: arg('--session'), profile: arg('--profile') });
  if (!directory) { scheduleRebind(); return false; }
  if (!force && core && directory === sessionDirectory) {
    if (rebind.unreachableSince !== null) {
      // COREFIX: an unreachable binding must not be kept just because the resolved directory is
      // unchanged. After >10 s unreachable, force a full rebind (fresh core-presence instance with
      // re-read session.json/credentials.json) instead of only rescheduling: this is what previously
      // left the bridge stuck on 503 while the restarted Core answered on the same endpoint.
      if (Date.now() - rebind.unreachableSince > 10000) return bindCore(true);
      scheduleRebind();
    }
    return true;
  }
  let next;
  try { next = createCorePresence({ sessionDirectory: directory }); } catch { scheduleRebind(); return false; }
  // Replace the stale binding: stop its pollers and its raise-signal watch, reset per-session caches.
  try { watcher?.stop(); } catch {}
  try { raiseWatch?.close(); } catch {}
  watcher = null; raiseWatch = null;
  activityBaseline = null; histCache = { at: 0, rows: [] }; workersCache = { at: 0, rows: [] }; permDetail = { id: null, detail: null };
  core = next; sessionDirectory = directory; rebind.unreachableSince = null;
  watcher = watchCore(core, {
    onState: s => {
      const wasReachable = Boolean(coreState?.reachable);
      // COREFIX / COREFIX2: rebind on auth failure (stale credentials after session rotation), but enforce
      // a minimum cooldown so a transiently-mismatched last-core.json never causes a tight 401->bindCore(true)
      // storm, and return early without firing owner reads on an unreachable binding.
      if (!s.reachable && (s.status === 401 || s.status === 403)) {
        coreState = s; projection = project(s, config);
        push();
        const nowMs = Date.now();
        if (nowMs - rebind.lastAuthRebindAt >= 2000) {
          rebind.lastAuthRebindAt = nowMs;
          rebind.unreachableSince = null;
          rebind.delayMs = 2000;
          bindCore(true);
        } else {
          if (rebind.unreachableSince === null) rebind.unreachableSince = nowMs;
          scheduleRebind();
        }
        return;
      }
      // Unreachable for 10 s: look for a newer Core session (bounded backoff) and ask supervisor to ensure Core is up.
      else if (s.reachable) { rebind.unreachableSince = null; rebind.delayMs = 2000; rebind.lastAuthRebindAt = 0; }
      else if (rebind.unreachableSince === null) { rebind.unreachableSince = Date.now(); scheduleRebind(); }
      else if (Date.now() - rebind.unreachableSince > 10000) {
        scheduleRebind();
        // Werkudara special access: Core alive but this UI stuck on a dead generation -> rebind to
        // last-core.json now; relaunch the surface once per cooldown only if rebind cannot heal it.
        const stuckMs = Date.now() - rebind.unreachableSince;
        let port = 29623; try { port = Number(new URL(coreEndpoint()).port) || port; } catch {}
        probeCorePort({ port }).then(probe => {
          const decision = werkudaraUi.decideRecovery({ unreachableMs: stuckMs, corePortHealthy: Boolean(probe?.ok), lastRelaunchAt: rebind.lastWerkudaraRelaunchAt || 0 });
          if (decision.action === 'rebind') {
            werkudaraUi.journalRecovery(dataRoot(), { kind: 'ui-rebind', surface: 'presence', stuckMs, status: s.status || null, sessionDirectory });
            bindCore(true);
          } else if (decision.action === 'relaunch-ui' && !appQuitting && !SELFTEST) {
            rebind.lastWerkudaraRelaunchAt = Date.now();
            werkudaraUi.journalRecovery(dataRoot(), { kind: 'ui-relaunch', surface: 'presence', stuckMs, status: s.status || null, sessionDirectory });
            app.relaunch({ args: werkudaraUi.relaunchArgs(process.argv.slice(1)) });
            app.exit(0);
          } else if (decision.action === 'ensure-core') ensureCoreRunning('watcher-unreachable').catch(() => {});
        }).catch(() => ensureCoreRunning('watcher-unreachable').catch(() => {}));
      }
      coreState = s; projection = project(s, config);
      if (activityBaseline === null && s.reachable) activityBaseline = (s.activity || []).reduce((m, a) => Math.max(m, a.seq + 1), 0);
      push();
      if (s.reachable && !wasReachable) {
        requestRendererWindowStateSync();
        hideDropWin();
      }
      if (!s.reachable) return;
      // Approval history (owner read, cached): the Authority surface's record.
      if (core && Date.now() - histCache.at > 10000) { histCache.at = Date.now(); core.approvalHistory().then(rows => { if (Array.isArray(rows)) { histCache.rows = rows; push(); } }).catch(() => {}); }
      // Notch worker rows (Coucou agent parity): Pandawa runs come from the
      // snapshot already in hand; gateway-connected agents need the owner
      // read, cached at 5 s like the approval history at 10 s.
      if (core && Date.now() - workersCache.at > 5000) {
        workersCache.at = Date.now();
        Promise.all([
          core.gatewayView().catch(() => null),
          core.mcpWorkersView ? core.mcpWorkersView().catch(() => null) : Promise.resolve(null),
        ]).then(([gw, mcpW]) => {
          workersCache.rows = projectWorkers(coreState?.runs || [], gw, config.notificationPrivacy, Date.now(), mcpW);
          workersCache.notifications = projectWorkerNotifications(mcpW, config.notificationPrivacy);
          push();
        }).catch(() => {});
      }
      // Enrich the pending permission with its command detail (owner read).
      const p = pending();
      if (p && !p.detail && permDetail.id !== p.permissionId) {
        permDetail = { id: p.permissionId, detail: null };
        core.permissionDetail(p.permissionId).then(d => { if (d && permDetail.id === p.permissionId) { permDetail.detail = d; push(); } }).catch(() => {});
      } else if (!p && permDetail.id) permDetail = { id: null, detail: null };
    },
    onSettings: s => { const moved = s.display !== config.display; config = s; projection = project(coreState, config); push(); if (moved) fitToDisplay(); },
    stateMs: 1000,
  });
  // UI language follows Core's shared cli.language (polled with the settings cadence; change-only push).
  // One interval for the process; it always reads the current binding.
  const syncLang = () => core?.language().then(l => { if (l !== lang) { lang = l; push(); } }).catch(() => {});
  syncLang(); if (!bindCore.langTimer) { bindCore.langTimer = setInterval(syncLang, 5000); bindCore.langTimer.unref?.(); }
  // Control's "show Idle Presence" signal (POST /api/r9/presence/raise writes presence-raise.json into the
  // session directory): consume it and bring this window forward. A stale signal from before this process
  // started is dropped, not acted on.
  const raiseFile = path.join(directory, 'presence-raise.json');
  const uiActionFile = path.join(directory, 'presence-ui-action.json');
  try { fs.unlinkSync(raiseFile); } catch {}
  try { fs.unlinkSync(uiActionFile); } catch {}
  try {
    raiseWatch = fs.watch(directory, (eventType, name) => {
      if (name === 'presence-raise.json') {
        try { fs.unlinkSync(raiseFile); } catch { return; }
        bringWindowToFront();
        return;
      }
      // Organ-open signal from Core (organ_open tool, any surface): execute
      // the exact UI action in the renderer. Orb/Notch stay in standby;
      // every other organ brings Presence forward first.
      if (name !== 'presence-ui-action.json') return;
      let raw; try { raw = fs.readFileSync(uiActionFile, 'utf8'); fs.unlinkSync(uiActionFile); } catch { return; }
      let parsed; try { parsed = JSON.parse(raw); } catch { return; }
      const action = organAction(String(parsed?.organ || ''), typeof parsed?.id === 'string' ? parsed.id : null);
      if (!action || !win || win.isDestroyed()) return;
      if (action.action !== 'orb' && action.action !== 'notch') bringWindowToFront();
      try { win.webContents.send('damar-presence', { kind: 'ui-action', action }); } catch {}
    });
  } catch {}
  return true;
}

// Host + Damar health for the Diagnostics portal (Owner 2026-11-28): real
// readings from this machine via node:os/fs, sampled lightly (one 500 ms CPU
// sample per request; the surface polls on a 60 s cadence, never a hot loop).
function cpuSample() { let idle = 0, total = 0; for (const c of os.cpus()) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; } return { idle, total }; }
async function hostMetrics() {
  const a = cpuSample();
  await new Promise(r => setTimeout(r, 500));
  const b = cpuSample();
  const cpuLoadPct = b.total > a.total ? Math.max(0, Math.min(100, Math.round(100 - (100 * (b.idle - a.idle)) / (b.total - a.total)))) : 0;
  const totalMem = os.totalmem(), freeMem = os.freemem();
  let disk = null;
  try {
    const st = await fs.promises.statfs('C:\\');
    const totalGb = (st.blocks * st.bsize) / 1e9, freeGb = (st.bfree * st.bsize) / 1e9;
    disk = { usedPct: totalGb > 0 ? Math.round((100 * (totalGb - freeGb)) / totalGb) : 0, freeGb: Math.round(freeGb), totalGb: Math.round(totalGb) };
  } catch {}
  let corePort = null;
  try { corePort = new URL(coreEndpoint()).port || null; } catch {}
  let daemon = false;
  try { const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 1500); const r = await fetch('http://127.0.0.1:3000/', { signal: ctl.signal }); clearTimeout(t); daemon = r.status > 0; } catch {}
  const upSec = Math.floor(os.uptime());
  const upText = Math.floor(upSec / 86400) + ' hari ' + Math.floor((upSec % 86400) / 3600) + ' jam ' + Math.floor((upSec % 3600) / 60) + ' menit';
  return {
    host: {
      hostname: os.hostname(),
      cpuLoadPct, cpuCores: os.cpus().length,
      ramUsedPct: totalMem > 0 ? Math.round((100 * (totalMem - freeMem)) / totalMem) : 0,
      ramUsedGb: Math.round(((totalMem - freeMem) / 1e9) * 10) / 10, ramTotalGb: Math.round((totalMem / 1e9) * 10) / 10,
      disk, uptimeText: upText, osText: (typeof os.version === 'function' ? os.version() : os.type()) + ' ' + os.arch(),
    },
    damar: { corePort, coreBound: !!core, daemon3000: daemon },
    sampledAt: Date.now(),
  };
}

ipcMain.handle('damar-runtime-request', async (event, request) => {
  if (!fromMain(event)) return { ok: false, error: { kind: 'NOT_ALLOWED', message: 'Runtime bridge unavailable.' } };
  const method = String(request?.method || 'GET').toUpperCase(), route = String(request?.path || '');
  if (method === 'GET' && route === '/api/ui/presence/extras') {
    if (!core) return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'DAMAR Core tidak terjangkau.' } };
    try { const x = await core.extras(); return { ok: true, status: 200, data: { success: true, data: x } }; }
    catch { return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'Data portal tidak terbaca.' } }; }
  }
  if (method === 'GET' && route === '/api/ui/presence/projects-live') {
    if (!core) return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'DAMAR Core tidak terjangkau.' } };
    try { const pl = await core.projectsLive(); return { ok: true, status: 200, data: { success: true, data: pl } }; }
    catch { return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'Data Projects tidak terbaca dari Core.' } }; }
  }
  if (method === 'GET' && route.startsWith('/api/ui/presence/foundry-captures')) {
    try {
      let sources = null;
      const qIdx = route.indexOf('?sources=');
      if (qIdx >= 0) {
        sources = decodeURIComponent(route.slice(qIdx + 9)).split(',').map(s => s.trim()).filter(Boolean);
      }
      const cap = await foundryCapturer.capture({ sources });
      if (cap.available === false && cap.blockedReason) {
        logBridgeFailure({ route: '/api/ui/presence/foundry-captures', method: 'GET', status: 503, code: 'DESKTOP_CAPTURER_UNAVAILABLE', message: cap.blockedReason });
      }
      return { ok: true, status: 200, data: { success: true, data: cap } };
    } catch (e) {
      const msg = String(e?.message || 'CAPTURE_FAILED');
      logBridgeFailure({ route: '/api/ui/presence/foundry-captures', method: 'GET', status: 500, code: 'CAPTURE_FAILED', message: msg });
      return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: msg } };
    }
  }
  if (method === 'GET' && route === '/api/ui/presence/cyber-actions/state') {
    if (!core) return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'DAMAR Core tidak terjangkau.' } };
    const r = await core.cyberActionState();
    return r.ok ? { ok: true, status: 200, data: { success: true, data: r.data } }
      : { ok: false, error: { kind: r.error, status: 502, message: r.detail || r.error } };
  }
  if (method === 'POST' && route === '/api/ui/presence/cyber-actions') {
    if (!core) return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'DAMAR Core tidak terjangkau.' } };
    const r = await core.cyberAction(request?.body || {});
    return r.ok ? { ok: true, status: 200, data: { success: true, data: r.data } }
      : { ok: false, error: { kind: r.error, status: r.status || 502, message: r.detail || r.error } };
  }
  if (method === 'GET' && route === '/api/ui/presence/host') {
    try { const m = await hostMetrics(); return { ok: true, status: 200, data: { success: true, data: m } }; }
    catch { return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'Metrik host tidak terbaca.' } }; }
  }
  if (method === 'GET' && route === '/api/ui/presence/gods-eye') {
    try {
      const ge = await godsEye.status();
      return { ok: true, status: 200, data: { success: true, data: { ...ge, watchpoints: projection.matadewa?.areas || [], alerts: projection.matadewa?.alerts?.items || [] } } };
    } catch { return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'Status God\'s Eye tidak terbaca.' } }; }
  }
  if (method === 'POST' && route === '/api/ui/presence/gods-eye/start') {
    try { const r = await godsEye.start(); return { ok: true, status: 200, data: { success: true, data: r } }; }
    catch { return { ok: false, error: { kind: 'UNAVAILABLE', status: 500, message: 'Gagal menjalankan God\'s Eye.' } }; }
  }
  // Conversation is brokered to Core's agent turns (core-presence.chat): the page's one conversation lives on
  // Presence's own attached Core session. Everything else stays on the read-only projection policy.
  if (method === 'POST' && route === '/api/ui/conversations/cancel') {
    if (!core) return { ok: false, status: 503, error: { kind: 'UNAVAILABLE', status: 503, message: 'DAMAR Core tidak terjangkau.' } };
    try { const cancelled = await core.cancelActiveTurn?.(); return { ok: true, status: 200, data: { success: true, cancelled: Boolean(cancelled) } }; }
    catch { return { ok: false, status: 500, error: { kind: 'CANCEL_FAILED', status: 500, message: 'Gagal membatalkan giliran aktif.' } }; }
  }
  if (method === 'POST' && route === '/api/ui/conversations/messages') {
    // A direct command to open one of Damar's own organs is executed as a
    // UI action here, before any model turn: "buka cybersec" opens the
    // Cybersec panel, it never becomes a text explanation of Cybersec.
    const openAction = parseOpenOrganCommand(String(request?.body?.text ?? ''));
    if (openAction) {
      const action = { ...openAction, id: 'ui-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) };
      if (action.action !== 'orb' && action.action !== 'notch') bringWindowToFront();
      try { event.sender.send('damar-presence', { kind: 'ui-action', action }); } catch {}
      return { ok: true, status: 200, data: { success: true, data: { answer: action.label + ' terbuka.', turnId: null, sessionId: 'dsc_presence', turnStatus: 'COMPLETED', uiAction: action } } };
    }
    if (!core || !coreState?.reachable) { bindCore(true); ensureCoreRunning('chat-disconnected').catch(() => {}); }
    if (!core) {
      logBridgeFailure({ route, method, status: 503, code: 'CORE_CONNECTING', message: 'DAMAR Core belum terhubung.' });
      return { ok: false, error: { kind: 'CONNECTING', status: 503, code: 'CORE_CONNECTING', message: 'Menghubungkan ke DAMAR Core.' } };
    }
    const runTurn = () => core.chat(String(request?.body?.text ?? ''), delta => {
      // Progressive reply: partial text is pushed on the presence channel;
      // the final answer still returns with this request (identical text).
      const tid = core?.lastTurnId?.() || lastKnownTurnId || null;
      if (tid) lastKnownTurnId = tid;
      try { event.sender.send('damar-presence', { kind: 'chat-delta', text: delta, turnId: tid }); } catch {}
    }, phase => {
      const tid = core?.lastTurnId?.() || null;
      if (tid) lastKnownTurnId = tid;
      // Single turn-status statement: Core accepted the turn (Berpikir).
      try { event.sender.send('damar-presence', { kind: 'chat-phase', phase }); } catch {}
    }, (step, key) => {
      // Snippet lines: the turn's real actions/reasoning, streamed live.
      try { event.sender.send('damar-presence', { kind: 'chat-step', step, key }); } catch {}
    }, action => {
      // Damar opened one of his own organs mid-turn (organ_open tool).
      try { event.sender.send('damar-presence', { kind: 'ui-action', action }); } catch {}
    });
    try {
      let r = await runTurn();
      if (!r.ok && r.rebindNeeded) {
        logBridgeFailure({ route, method, status: r.status || 503, code: r.error || 'CORE_CONNECTING', message: 'Rebinding Core session before retry.' });
        if (bindCore(true) && core) r = await runTurn();
      }
      if (r?.turnId) lastKnownTurnId = r.turnId;
      else if (core?.lastTurnId?.()) lastKnownTurnId = core.lastTurnId();
      if (!r.ok) {
        // Error containment: a failed turn answers inside the conversation
        // (Indonesian notice from core-presence) and never flips the surface
        // to UNAVAILABLE; only transport-level failures stay errors.
        if (typeof r.notice === 'string' && r.notice) return { ok: true, status: 200, data: { success: true, data: { answer: r.notice, turnId: r.turnId || core?.lastTurnId?.() || lastKnownTurnId || null, sessionId: 'dsc_presence', turnFailed: true, failLines: Array.isArray(r.failLines) ? r.failLines : [] } } };
        const errCode = r.error || 'TURN_FAILED';
        const errStatus = r.status || 502;
        const errKind = r.rebindNeeded ? 'CONNECTING' : 'TURN_FAILED';
        logBridgeFailure({ route, method, status: errStatus, code: errCode, message: errKind });
        return { ok: false, error: { kind: errKind, status: errStatus, code: errCode, message: errCode } };
      }
      return { ok: true, status: 200, data: { success: true, data: { answer: r.answer, turnId: r.turnId || core?.lastTurnId?.() || lastKnownTurnId || null, sessionId: 'dsc_presence', turnStatus: r.turnStatus || 'COMPLETED', ...(r.uiAction ? { uiAction: r.uiAction } : {}), ...(r.turnStatus === 'COMPLETED_NO_ARTIFACT' ? { turnNoArtifact: true, artifacts: r.artifacts || null } : {}) } } };
    } catch (e) {
      const msg = String(e?.code || e?.message || 'CORE_UNREACHABLE');
      logBridgeFailure({ route, method, status: 503, code: 'CORE_UNREACHABLE', message: msg });
      return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, code: 'CORE_UNREACHABLE', message: msg } };
    }
  }
  if (method === 'GET' && /^\/api\/ui\/conversations\/[A-Za-z0-9_-]+$/.test(route)) {
    if (!core) return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'DAMAR Core tidak terjangkau.' } };
    return { ok: true, status: 200, data: { success: true, data: { turns: core.conversationHistory() } } };
  }
  const resp = uiResponse(request, projection);
  if (!resp.ok && resp.error?.status >= 500) logBridgeFailure({ route, method, status: resp.error.status, code: resp.error.kind, message: resp.error.message });
  return resp;
});
ipcMain.handle('damar-presence-get', event => (fromMain(event) ? message() : null));
ipcMain.handle('damar-ensure-core', async event => {
  if (!fromMain(event)) return { ok: false, error: 'NOT_ALLOWED' };
  return ensureCoreRunning('renderer-ipc');
});
ipcMain.handle('damar-notch-model', event => {
  if (!fromMain(event)) return null;
  try { return notch3dModelCache || (notch3dModelCache = fs.readFileSync(NOTCH3D_MODEL_PATH)); } catch { return null; }
});
// Notch file drop (Coucou drop parity): the preload resolves the dropped
// files to real paths (webUtils); main validates each one (exists, regular
// file, size cap) and reads it, then Core's binding stores it as a task
// attachment (core-presence.dropFiles). The renderer never sends bytes and
// never names a destination.
// The path still comes from the renderer, so each one is checked on its own (a bad entry never sinks the others):
// absolute, not a symlink/junction, an existing regular file within the size cap, and outside DAMAR's own data
// (session credentials, keys). Every refusal is recorded in <session>\dropped-files-rejected.jsonl.
function dropRefusal(p) {
  if (!p || !path.isAbsolute(p)) return 'PATH_TIDAK_ABSOLUT';
  let st;
  try { st = fs.lstatSync(p); } catch { return 'BERKAS_TIDAK_ADA'; }
  if (st.isSymbolicLink()) return 'TAUTAN_SIMBOLIK';
  if (!st.isFile()) return 'BUKAN_BERKAS_REGULER';
  if (st.size <= 0 || st.size > 25 * 1024 * 1024) return 'UKURAN_DI_LUAR_BATAS';
  let real; try { real = fs.realpathSync.native(p).toLowerCase(); } catch { return 'BERKAS_TIDAK_ADA'; }
  const inside = root => { const r = path.resolve(root).toLowerCase(); return real === r || real.startsWith(r + path.sep); };
  if ([require('./core-presence.cjs').dataRoot(), sessionDirectory && path.dirname(sessionDirectory)].filter(Boolean).some(inside)) return 'LOKASI_DATA_DAMAR';
  return null;
}
async function processDropEntries(entries) {
  if (!core) return { ok: false, error: 'NOT_ALLOWED' };
  try {
    const list = [];
    for (const e of Array.isArray(entries) ? entries.slice(0, 5) : []) {
      const p = String(e?.path || '');
      const reason = dropRefusal(p);
      if (reason) {
        try { fs.appendFileSync(path.join(sessionDirectory, 'dropped-files-rejected.jsonl'), JSON.stringify({ at: new Date().toISOString(), path: p.slice(0, 520), reason }) + '\n'); } catch {}
        continue;
      }
      list.push({ name: path.basename(p), dataBase64: fs.readFileSync(p).toString('base64') });
    }
    if (!list.length) return { ok: false, error: 'NO_VALID_FILES' };
    return core.dropFiles(list);
  } catch { return { ok: false, error: 'DROP_FAILED' }; }
}
ipcMain.handle('damar-drop-files', async (event, entries) => {
  if (!fromMain(event)) return { ok: false, error: 'NOT_ALLOWED' };
  const res = await processDropEntries(entries);
  return res;
});
ipcMain.handle('damar-media-control', async (event, request) => {
  if (!fromMain(event) || !core) return { ok: false };
  try { await core.mediaControl(String(request?.action || '')); return { ok: true }; } catch { return { ok: false }; }
});
function readConfiguredVoiceSettings() {
  const candidates = [
    arg('--profile') ? path.join(arg('--profile'), 'core-settings.json') : null,
    path.join(dataRoot(), 'profile', 'core-settings.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed.voice === 'object' && parsed.voice) return parsed.voice;
    } catch {}
  }
  if (sessionDirectory) {
    try {
      const vf = path.join(sessionDirectory, 'canonical', 'configs', 'voice.json');
      if (fs.existsSync(vf)) {
        const vj = JSON.parse(fs.readFileSync(vf, 'utf8'));
        return {
          preset: vj?.tts?.voice || 'supertonic-M2',
          pitchSemitones: vj?.runtime?.pitchSemitones ?? 0,
          style: vj?.runtime?.style || 'normal',
          ...(vj?.runtime || {}),
        };
      }
    } catch {}
  }
  return { preset: 'supertonic-M2', pitchSemitones: 0, style: 'normal' };
}

function appendBridgeVoiceTtsTrace(fields) {
  try {
    const { logTts, voiceLog } = require('../core-host/voice-stt.cjs');
    const coreLogPath = path.join(dataRoot(), 'logs', 'core.log');
    fs.mkdirSync(path.dirname(coreLogPath), { recursive: true });
    logTts(fields, (kind, payload) => {
      voiceLog(kind, payload, line => {
        try { fs.appendFileSync(coreLogPath, line + '\n', 'utf8'); } catch {}
      });
      if (sessionDirectory) {
        try {
          fs.appendFileSync(path.join(sessionDirectory, 'voice-tts.jsonl'), JSON.stringify({ t: Date.now(), ...payload }) + '\n', 'utf8');
        } catch {}
      }
    });
  } catch {}
}

async function synthesizeViaLocalSupertonicRecovery(text, { voice, pitchSemitones, style, steps, cfg }) {
  if (process.env.DAMAR_VOICE_FORCE_SUPERTONIC_UNAVAILABLE === '1') {
    const err = new Error('SUPERTONIC_FORCED_UNAVAILABLE: Supertonic sengaja dinonaktifkan dalam uji terkendali');
    err.code = 'SUPERTONIC_FORCED_UNAVAILABLE';
    throw err;
  }
  const voiceEngines = require(path.resolve(__dirname, '..', '..', '..', '..', 'src', 'voice', 'local', 'engines.js'));
  const { computeEnvelope } = require(path.resolve(__dirname, '..', '..', '..', '..', 'src', 'voice', 'providers', 'speechEnvelope.js'));
  const pitch = typeof pitchSemitones === 'number' && Number.isFinite(pitchSemitones) ? pitchSemitones : (Number(cfg?.pitchSemitones) || 0);
  const effStyle = style === 'jarvis' || style === 'normal' ? style : (cfg?.style === 'jarvis' ? 'jarvis' : 'normal');
  const effSteps = Number.isInteger(steps) && steps >= 3 && steps <= 8 ? steps : 5;
  const fx = (pitch === 0 && effStyle === 'normal') ? null : {
    pitch_semitones: pitch,
    style: effStyle,
    fx: {
      pitch_semitones: cfg?.jarvisPitchSemitones ?? -2,
      ring_hz: cfg?.jarvisRingModHz ?? 32,
      ring_depth: cfg?.jarvisRingModDepth ?? 0.4,
      reverb_wet: cfg?.jarvisReverbWet ?? 0.15,
      reverb_decay_ms: cfg?.jarvisReverbDecayMs ?? 110,
      eq_low_db: cfg?.jarvisEqLowDb ?? 2,
      eq_presence_db: cfg?.jarvisEqPresenceDb ?? 3,
      eq_high_db: cfg?.jarvisEqHighDb ?? 2,
    },
  };
  await voiceEngines.recoverSupertonicServer();
  const out = await voiceEngines.synthesize(text, { voice, steps: effSteps, fx });
  let env = null;
  try { env = computeEnvelope(out.audio, { frameMs: 40 }); } catch {}
  return {
    out,
    data: {
      wavBase64: out.audio.toString('base64'),
      engine: 'supertonic-3',
      voice: out.voice,
      pitchSemitones: pitch,
      style: effStyle,
      synthMs: out.ms,
      fxMs: out.fxMs || 0,
      durationMs: env ? Math.round(env.durationMs) : null,
      envelope: env ? { frameMs: env.frameMs, frames: env.frames } : null,
    },
  };
}

ipcMain.handle('damar-voice-synthesize', async (event, request) => {
  if (!fromMain(event)) return { ok: false, error: 'NOT_ALLOWED', speechHeld: true };
  const { resolveDamarSupertonicVoice, formatSupertonicIdentity, supertonicPresetShort } = require('../core-host/voice-stt.cjs');
  const cfg = readConfiguredVoiceSettings();
  const enforcedVoice = resolveDamarSupertonicVoice(request?.voice, cfg.preset);
  const synthesisSource = formatSupertonicIdentity(enforcedVoice);
  const preset = supertonicPresetShort(enforcedVoice);
  const text = typeof request?.text === 'string' ? request.text.trim().slice(0, 2000) : '';
  if (!text) return { ok: false, status: 400, error: 'VOICE_TEXT_INVALID', speechHeld: true };

  if (!core || !coreState?.reachable) {
    bindCore(true);
    ensureCoreRunning('tts-disconnected').catch(() => {});
  }
  const turnId = (typeof request?.turnId === 'string' && request.turnId.trim())
    ? request.turnId.trim().slice(0, 80)
    : (core?.lastTurnId?.() || lastKnownTurnId || null);
  const chunkIndex = Number.isInteger(request?.chunkIndex) && request.chunkIndex >= 0 ? request.chunkIndex : null;
  const surface = typeof request?.surface === 'string' && request.surface.trim() ? request.surface.trim().slice(0, 32) : 'presence';
  const wantRecover = request?.recover === true;
  const tStart = Date.now();

  if (process.env.DAMAR_VOICE_FORCE_SUPERTONIC_UNAVAILABLE === '1') {
    const forcedErr = 'SUPERTONIC_FORCED_UNAVAILABLE: Supertonic sengaja dinonaktifkan dalam uji terkendali';
    appendBridgeVoiceTtsTrace({ turnId, chunkIndex, surface, requested: enforcedVoice, speechHeld: true, recoveryAttempted: wantRecover, traceOrigin: 'presence-bridge', error: forcedErr });
    logBridgeFailure({ route: '/api/r9/voice/synthesize', method: 'POST', status: 503, code: 'SUPERTONIC_FORCED_UNAVAILABLE', message: `turnId=${turnId || '-'} voice=${synthesisSource} speechHeld=true` });
    return { ok: false, status: 503, error: forcedErr, speechHeld: true, turnId, voice: enforcedVoice, synthesisSource };
  }

  const enrichedReq = {
    ...(request || {}),
    text,
    voice: enforcedVoice,
    turnId: turnId || undefined,
    chunkIndex: chunkIndex !== null ? chunkIndex : undefined,
    surface,
  };

  let res = null;
  if (core && !wantRecover) {
    try {
      res = await core.synthesizeVoice(enrichedReq);
      if (!res?.ok && res?.rebindNeeded) {
        if (bindCore(true) && core) res = await core.synthesizeVoice(enrichedReq);
      }
    } catch (e) {
      res = { ok: false, status: 503, error: e?.message || 'CORE_TTS_UNREACHABLE' };
    }
  }

  // BRIEF-VOICE3 Bagian 2: Saat percobaan pertama gagal, adapter langsung memicu permintaan pemulihan (recover: true):
  // pulihkan service Supertonic lokal lalu sintesis dengan suara M1..M5 sesuai pengaturan; bila tetap gagal, catat speechHeld jujur.
  if (!res?.ok && wantRecover) {
    try {
      const rec = await synthesizeViaLocalSupertonicRecovery(text, {
        voice: enforcedVoice,
        pitchSemitones: request?.pitchSemitones,
        style: request?.style,
        steps: request?.steps,
        cfg,
      });
      const totalMs = Date.now() - tStart;
      appendBridgeVoiceTtsTrace({
        turnId,
        chunkIndex,
        surface,
        requested: enforcedVoice,
        out: rec.out,
        text,
        totalMs,
        recovered: true,
        traceOrigin: 'presence-recovery',
      });
      return {
        ok: true,
        status: 200,
        data: {
          ...rec.data,
          preset,
          synthesisSource,
          turnId,
          chunkIndex,
          recovered: true,
          loggedTurnTrace: true,
        },
      };
    } catch (recErr) {
      // One more attempt via Core after rebind in case Core owns Supertonic in an isolated root
      if (bindCore(true) && core) {
        try {
          const retryCore = await core.synthesizeVoice({ ...enrichedReq, recover: true });
          if (retryCore?.ok && retryCore?.data?.wavBase64) res = retryCore;
        } catch {}
      }
      if (!res?.ok) {
        const finalErr = String(recErr?.code || recErr?.message || res?.error || 'SUPERTONIC_SYNTHESIS_FAILED').slice(0, 200);
        if (wantRecover) {
          // Final failure after recovery attempt: log held speech once with turnId & Supertonic identity
          appendBridgeVoiceTtsTrace({
            turnId,
            chunkIndex,
            surface,
            requested: enforcedVoice,
            speechHeld: true,
            recoveryAttempted: true,
            traceOrigin: 'presence-bridge',
            error: finalErr,
          });
          logBridgeFailure({
            route: '/api/r9/voice/synthesize',
            method: 'POST',
            status: res?.status || 503,
            code: 'SUPERTONIC_SPEECH_HELD',
            message: `turnId=${turnId || '-'} voice=${synthesisSource} error=${finalErr}`,
          });
        }
        return {
          ok: false,
          status: res?.status || 503,
          error: finalErr,
          speechHeld: true,
          recoveryAttempted: Boolean(wantRecover),
          turnId,
          voice: enforcedVoice,
          synthesisSource,
        };
      }
    }
  }
  if (!res?.ok) {
    return {
      ok: false,
      status: res?.status || 503,
      error: String(res?.error || 'CORE_TTS_FAILED').slice(0, 200),
      speechHeld: true,
      recoveryAttempted: false,
      turnId,
      voice: enforcedVoice,
      synthesisSource,
    };
  }

  // Success via Core: ensure per-turn synthesisSource + turnId trace exists even when bound to pre-restart Core
  const outVoice = resolveDamarSupertonicVoice(res.data?.voice || enforcedVoice, cfg.preset);
  const outSource = formatSupertonicIdentity(outVoice);
  const outPreset = supertonicPresetShort(outVoice);
  if (!res.data?.loggedTurnTrace) {
    let wavBuf = null;
    try { wavBuf = res.data?.wavBase64 ? Buffer.from(res.data.wavBase64, 'base64') : null; } catch {}
    appendBridgeVoiceTtsTrace({
      turnId,
      chunkIndex,
      surface,
      requested: enforcedVoice,
      out: { audio: wavBuf, voice: outVoice, ms: res.data?.synthMs ?? null, fxMs: res.data?.fxMs || 0 },
      text,
      totalMs: Date.now() - tStart,
      traceOrigin: 'presence-turn-correlator',
    });
  }
  return {
    ok: true,
    status: 200,
    data: {
      ...res.data,
      engine: 'supertonic-3',
      voice: outVoice,
      preset: outPreset,
      synthesisSource: outSource,
      turnId,
      chunkIndex,
    },
  };
});
// OE-19 & BRIEF-VOICE: Presence mic audio (renderer-recorded WAV) -> Core whisper.cpp STT, Owner-authenticated here.
// When Core is still running a pre-restart session (e.g. blocked by an active Pandawa Council debate so it has not
// yet loaded prompt-biased warm whisper-server), wake-word spotting (request.prompt) uses the same canonical local
// voice-stt warm server directly in Presence main and retires it automatically once Core exposes /api/r9/voice/status.
let legacyWakeStt = null;
let coreHasModernVoiceStatus = false;
function getLegacyWakeStt() {
  if (legacyWakeStt) return legacyWakeStt;
  try {
    const voiceEngines = require(path.resolve(__dirname, '..', '..', '..', '..', 'src', 'voice', 'local', 'engines.js'));
    const { createVoiceStt, voiceLog } = require('../core-host/voice-stt.cjs');
    const coreLogPath = path.join(require('./core-presence.cjs').dataRoot(), 'logs', 'core.log');
    const logToCoreAndStdout = (kind, fields) => {
      voiceLog(kind, fields, line => {
        try { fs.appendFileSync(coreLogPath, line + '\n', 'utf8'); } catch {}
      });
    };
    legacyWakeStt = createVoiceStt({ engines: voiceEngines, log: logToCoreAndStdout });
    legacyWakeStt.warm?.().catch(() => {});
    return legacyWakeStt;
  } catch { return null; }
}
function stopLegacyWakeStt() {
  if (!legacyWakeStt) return;
  try { legacyWakeStt.close?.(); } catch {}
  legacyWakeStt = null;
}
ipcMain.handle('damar-voice-transcribe', async (event, request) => {
  if (!fromMain(event)) return { ok: false, error: 'NOT_ALLOWED' };
  if (!core || !coreState?.reachable) {
    bindCore(true);
    ensureCoreRunning('stt-disconnected').catch(() => {});
  }
  try {
    if (request?.probe === true) {
      let pr = core ? await core.transcribeVoice(request) : null;
      if ((!pr || (!pr.ok && pr.rebindNeeded)) && bindCore(true) && core) {
        pr = await core.transcribeVoice(request);
      }
      if (pr?.ok && pr.data?.stt && !pr.data.stt.legacyCore) {
        coreHasModernVoiceStatus = true;
        stopLegacyWakeStt();
        return pr;
      }
      if (pr?.ok && pr.data?.stt?.legacyCore && config.voiceEnabled) {
        coreHasModernVoiceStatus = false;
        getLegacyWakeStt();
        return pr;
      }
      if (config.voiceEnabled) {
        const localStt = getLegacyWakeStt();
        if (localStt) return { ok: true, status: 200, data: { stt: { ...localStt.status(), mode: 'local-fallback' } } };
      }
      return pr || { ok: false, error: 'CORE_CONNECTING' };
    }
    // BRIEF-VOICE2 Bagian 3: When bound to a pre-restart Core session (!coreHasModernVoiceStatus),
    // serve BOTH wake-word and user-command transcriptions through the warm resident whisper-server
    // so command STT never falls back to cold-spawning whisper-cli.exe.
    if ((!coreHasModernVoiceStatus || !core) && config.voiceEnabled) {
      const localStt = getLegacyWakeStt();
      if (localStt) {
        try {
          const data = await localStt.transcribe(request || {});
          return { ok: true, status: 200, data };
        } catch (sttErr) {
          if (sttErr?.code) return { ok: false, status: sttErr.status || 400, error: sttErr.code };
        }
      }
    }
    let res = core ? await core.transcribeVoice(request || {}) : { ok: false, rebindNeeded: true, error: 'CORE_STT_UNREACHABLE' };
    if (!res?.ok && res?.rebindNeeded) {
      if (bindCore(true) && core) {
        res = await core.transcribeVoice(request || {});
      }
      if (!res?.ok && config.voiceEnabled) {
        const localStt = getLegacyWakeStt();
        if (localStt) {
          try {
            const data = await localStt.transcribe(request || {});
            return { ok: true, status: 200, data };
          } catch (sttErr) {
            if (sttErr?.code) return { ok: false, status: sttErr.status || 400, error: sttErr.code };
          }
        }
      }
    }
    return res;
  } catch (e) { return { ok: false, error: e?.code || e?.message || 'VOICE_TRANSCRIBE_FAILED' }; }
});
ipcMain.handle('damar-pick-folder', async (event, opts) => {
  if (!fromMain(event)) return { ok: false, canceled: true, error: 'NOT_ALLOWED' };
  try {
    const title = typeof opts?.title === 'string' && opts.title.trim() ? opts.title.trim().slice(0, 120) : 'Pilih Folder Tujuan Project';
    const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
    return { ok: true, canceled: Boolean(r.canceled), path: r.canceled ? null : (r.filePaths?.[0] || null) };
  } catch (e) {
    return { ok: false, canceled: true, error: e?.message || 'FOLDER_PICKER_FAILED' };
  }
});
ipcMain.handle('damar-council-action', async (event, request) => {
  if (!fromMain(event)) return { ok: false, error: 'NOT_ALLOWED', message: 'Aksi tidak diizinkan.' };
  const action = String(request?.action || '');
  const payload = request?.payload && typeof request.payload === 'object' ? request.payload : {};
  if (action === 'projects-set-exec-mode') {
    try {
      const mode = String(payload.mode || '').toLowerCase();
      const res = core?.setProjectsExecMode ? core.setProjectsExecMode(mode) : writeProjectsUiState({ execMode: mode });
      return { ok: true, data: res, execMode: res.execMode, message: `Mode Eksekusi disimpan: ${res.execMode.toUpperCase()}` };
    } catch (e) {
      return { ok: false, error: e?.message || 'EXEC_MODE_INVALID', message: 'Mode eksekusi tidak valid.' };
    }
  }
  if (action === 'projects-open-folder') {
    const rawPath = typeof payload.path === 'string' ? payload.path.replace(/^file:\/\//i, '').trim() : '';
    if (!rawPath || !path.isAbsolute(rawPath)) {
      return { ok: false, error: 'FOLDER_PATH_INVALID', message: 'Lokasi folder bukan path absolut lokal.' };
    }
    try {
      const st = fs.statSync(rawPath);
      if (!st.isDirectory()) return { ok: false, error: 'NOT_A_DIRECTORY', message: 'Lokasi tersebut bukan folder.' };
      const errMsg = await shell.openPath(rawPath);
      if (errMsg) return { ok: false, error: 'OPEN_FOLDER_FAILED', message: `Gagal membuka folder: ${errMsg}` };
      return { ok: true, data: { path: rawPath }, message: `Membuka folder: ${rawPath}` };
    } catch {
      return { ok: false, error: 'FOLDER_NOT_FOUND', message: 'Folder tidak ditemukan di perangkat ini.' };
    }
  }
  if (!core || !coreState?.reachable) {
    bindCore(true);
    if (!core) return { ok: false, error: 'CORE_UNREACHABLE', message: 'DAMAR Core belum terhubung.' };
  }
  try {
    let res;
    if (action === 'council-command') {
      res = await core.startCouncilDiscussion({ topic: payload.text || payload.topic, mode: payload.mode || 'debate', caseId: payload.caseId || null });
    } else if (action === 'council-case-start') {
      res = await core.startCaseDiscussion(payload.caseId);
    } else if (action === 'council-brief-decision' || action === 'council-project-decision') {
      res = await core.decideCouncilProposal({
        proposalId: payload.proposalId || payload.projectId || payload.briefId,
        decision: payload.decision,
        note: payload.note || '',
        projectKind: payload.projectKind || 'new',
        targetDir: payload.targetDir || null,
        existingProjectId: payload.existingProjectId || null,
      });
    } else if (action === 'automation-get') {
      res = await core.automationSettings();
    } else if (action === 'automation-set') {
      const values = {};
      if (typeof payload.councilAuto === 'boolean') values.councilAuto = payload.councilAuto;
      if (typeof payload.werkudaraPatrol === 'boolean') values.werkudaraPatrol = payload.werkudaraPatrol;
      if (!Object.keys(values).length) return { ok: false, error: 'AUTOMATION_VALUES_REQUIRED' };
      res = await core.automationSettings(values);
    } else {
      return { ok: false, error: 'ACTION_UNKNOWN', message: 'Aksi Council tidak dikenali.' };
    }
    if (res?.ok) { setTimeout(() => { try { watcher?.pollState?.(); } catch {} }, 250); }
    return res;
  } catch (e) {
    return { ok: false, error: 'COUNCIL_ACTION_FAILED', message: e?.message || 'Gagal memproses aksi Council.' };
  }
});
// First-run onboarding (presence-onboarding.js). Save: Core composes the config update + completion flag;
// a 409 (already completed) is success-shaped here - the watcher push then closes the flow with fresh config.
ipcMain.handle('damar-onboarding-save', async (event, values) => {
  if (!fromMain(event) || !core) return { ok: false, error: 'NOT_ALLOWED' };
  try {
    const r = await core.saveOnboarding(values || {});
    if (r.ok || r.status === 409) { try { await watcher?.pollSettings(); } catch {} }
    return { ok: r.ok || r.status === 409, status: r.status, error: r.ok ? null : r.body?.error || 'HTTP_' + r.status, data: r.body?.data || null };
  } catch { return { ok: false, error: 'CORE_UNAVAILABLE' }; }
});
// Step 0 connect: the API key passes through main to Core's secret store only; the result never contains it.
ipcMain.handle('damar-onboarding-connect', async (event, request) => {
  if (!fromMain(event) || !core) return { ok: false, error: 'NOT_ALLOWED' };
  try { return await core.connectProvider({ provider: String(request?.provider || 'custom'), baseUrl: String(request?.baseUrl || ''), apiKey: String(request?.apiKey || '') }); }
  catch (e) { return { ok: false, error: e?.message || 'CONNECT_FAILED' }; }
});
// Step 0 picker state: presets + live connections + OAuth status from Core (the routes return no secrets).
ipcMain.handle('damar-onboarding-picker', async (event) => {
  if (!fromMain(event) || !core) return { ok: false, error: 'NOT_ALLOWED' };
  try { return await core.providerPickerState(); }
  catch (e) { return { ok: false, error: e?.message || 'PICKER_STATE_FAILED' }; }
});
// Step 0 OAuth start: Core mints the PKCE authorize URL; main opens it in the Owner's default browser.
ipcMain.handle('damar-onboarding-oauth-start', async (event) => {
  if (!fromMain(event) || !core) return { ok: false, error: 'NOT_ALLOWED' };
  try {
    const r = await core.oauthStart();
    if (!r.ok || !/^https:\/\//.test(r.authorizeUrl || '')) return { ok: false, error: r.error || 'OAUTH_START_FAILED' };
    await shell.openExternal(r.authorizeUrl);
    return { ok: true };
  } catch (e) { return { ok: false, error: e?.message || 'OAUTH_START_FAILED' }; }
});
// Step 0 OAuth wait: main polls Core until the browser login lands, then Core's connect tail runs there.
ipcMain.handle('damar-onboarding-oauth-wait', async (event) => {
  if (!fromMain(event) || !core) return { ok: false, error: 'NOT_ALLOWED' };
  try { return await core.oauthWaitAndFinish(); }
  catch (e) { return { ok: false, error: e?.message || 'OAUTH_WAIT_FAILED' }; }
});
// Branch A interview turn: Core holds the system prompt and model; main forwards only the turns.
ipcMain.handle('damar-onboarding-chat', async (event, request) => {
  if (!fromMain(event) || !core) return { ok: false, error: 'NOT_ALLOWED' };
  try {
    const r = await core.onboardingChat(Array.isArray(request?.messages) ? request.messages : []);
    return { ok: r.ok, status: r.status, error: r.ok ? null : r.body?.error || 'HTTP_' + r.status, data: r.body?.data || null };
  } catch { return { ok: false, error: 'CORE_UNAVAILABLE' }; }
});
// Owner decision from the notch. Accepted only for the request Core currently reports as pending; Allow only where the
// notch shows the whole request (projection.pendingPermission.allowable). Core enforces Owner auth + first-wins.
ipcMain.handle('permission-decision', async (event, request) => {
  if (!fromMain(event) || !core) return { ok: false, error: 'NOT_ALLOWED' };
  const p = pending(), decision = String(request?.decision || '');
  if (!p || request?.permissionId !== p.permissionId) return { ok: false, error: 'PERMISSION_NOT_PENDING' };
  if (!['once', 'session', 'deny'].includes(decision) || (decision !== 'deny' && !p.allowable)) return { ok: false, error: 'DECISION_NOT_ALLOWED_FROM_NOTCH' };
  try { const r = await core.decide({ turnId: p.turnId, permissionId: p.permissionId, decision }); return { ok: r.ok, status: r.status, error: r.ok ? null : r.body?.error || 'HTTP_' + r.status }; }
  catch { return { ok: false, error: 'CORE_UNAVAILABLE' }; }
});
// Dashboard = DAMAR Control on the Core's own loopback origin (openControl: the `damar control` Owner launch URL).
ipcMain.handle('damar-navigate-surface', async (event, surface) => {
  if (!fromMain(event) || surface !== 'dashboard' || !core) return false;
  await openControl();
  return true;
});
ipcMain.handle('launch-damar-cli', async event => {
  if (!fromMain(event)) throw new Error('CLI launch unavailable.');
  if (process.platform !== 'win32' || /["\r\n]/.test(DAMAR_CMD)) throw new Error('DAMAR CLI launcher unavailable.');
  cliFocusYielded = true; win.setAlwaysOnTop(false); // let the terminal be seen (prototype main.js behaviour)
  await new Promise((resolve, reject) => {
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `start "DAMAR CLI" "${DAMAR_CMD}"`], { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true });
    child.once('error', e => { cliFocusYielded = false; applyWindowZOrder(isStandbySurface); reject(e); });
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return true;
});

// DAMAR Control (legacy CC2/UIX surfaces are retired by Core). Same Owner launch as `damar control`
// (src/control/launch.cjs controlUrl: credential only in the URL fragment); falls back to the bare /control/ page,
// which then asks for credentials. Called only on an explicit Owner click (gear, notch button, tray).
async function openControl() {
  if (!core) return false;
  let url;
  try { url = require('../control/launch.cjs').controlUrl(sessionDirectory); } catch { url = new URL('/control/', core.endpoint).toString(); }
  await shell.openExternal(url);
  return true;
}

let isStandbySurface = false;
let currentSurfaceMode = 'full', currentNotchState = 'hidden', currentFocusHeld = false;
function requestRendererWindowStateSync() {
  if (!win || win.isDestroyed()) return;
  try { win.webContents.send('request-window-state-sync'); } catch {}
}
function isFoundry3dPageOpen() {
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || isStandbySurface) return false;
  try {
    const mf = win.webContents?.mainFrame;
    if (!mf || !Array.isArray(mf.frames)) return false;
    return mf.frames.some(f => {
      try { return !f.isDestroyed?.() && String(f.url || '').includes('/modules/damar_project_3d.html'); }
      catch { return false; }
    });
  } catch {
    return false;
  }
}
const foundryCapturer = createFoundryScreenCapturer({
  desktopCapturer,
  isFoundryOpen: isFoundry3dPageOpen,
  getPresenceWindowInfo: () => {
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || isStandbySurface) return null;
    let sourceId = null, title = 'DAMAR Presence';
    try { sourceId = win.getMediaSourceId(); } catch {}
    try { title = win.getTitle() || 'DAMAR Presence'; } catch {}
    return { sourceId, pid: process.pid, title };
  },
  capturePresenceWindow: async () => {
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || isStandbySurface) return null;
    try { return await win.webContents.capturePage(); } catch { return null; }
  },
  getExcludeSourceIds: () => {
    const ids = [];
    try { if (win && !win.isDestroyed()) ids.push(win.getMediaSourceId()); } catch {}
    try { if (dropWin && !dropWin.isDestroyed()) ids.push(dropWin.getMediaSourceId()); } catch {}
    return ids;
  },
  getTargetDisplayId: () => {
    try { return String(targetDisplay().id); } catch { return null; }
  },
  getMcpSessions: () => {
    try { return core?.foundryWorkerSessions ? core.foundryWorkerSessions() : []; } catch { return []; }
  },
});
function applyWindowZOrder(standby) {
  isStandbySurface = Boolean(standby);
  if (!win || win.isDestroyed()) return;
  if (isStandbySurface && !cliFocusYielded) win.setAlwaysOnTop(true, 'screen-saver');
  else win.setAlwaysOnTop(false);
}

function syncWindowSurfaceState(payload = {}) {
  const mode = policy.SURFACE_MODES.includes(payload?.mode) ? payload.mode : currentSurfaceMode;
  currentSurfaceMode = mode;
  if (typeof payload?.notchState === 'string') currentNotchState = payload.notchState;
  if (typeof payload?.focusHeld === 'boolean') currentFocusHeld = payload.focusHeld;
  if (!win || win.isDestroyed()) return;
  const workArea = targetDisplay().workArea;
  savedBounds = { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height };
  const geom = policy.computeWindowGeometryForSurface({ mode, workArea });
  applyWindowZOrder(geom.alwaysOnTop);
  const wantFocusable = geom.focusable || currentFocusHeld;
  try { win.setFocusable(Boolean(wantFocusable)); } catch {}
  if (!win.isMinimized()) {
    try {
      if (win.isMaximized() && mode !== 'full') win.unmaximize();
      const cur = win.getBounds();
      if (cur.x !== geom.bounds.x || cur.y !== geom.bounds.y || cur.width !== geom.bounds.width || cur.height !== geom.bounds.height) {
        win.setBounds(geom.bounds);
      }
    } catch {}
  }
  if (!geom.standby) {
    rendererIgnore = false;
    watchOverride = false;
    applyIgnore(false);
  }
  armDropWin(Boolean(geom.standby));
}

function bringWindowToFront() {
  if (!win || win.isDestroyed() || SELFTEST) return;
  rendererIgnore = false; watchOverride = false;
  win.setIgnoreMouseEvents(false);
  if (win.isMinimized()) win.restore();
  syncWindowSurfaceState({ mode: currentSurfaceMode, notchState: currentNotchState, focusHeld: currentFocusHeld });
  win.show();
  if (!isStandbySurface || currentFocusHeld) {
    try { win.setFocusable(true); win.focus(); } catch {}
  }
  win.moveTop();
  applyWindowZOrder(isStandbySurface);
  requestRendererWindowStateSync();
}

function createWindow() {
  const { x, y, width, height } = targetDisplay().workArea;
  savedBounds = { x, y, width, height };
  win = new BrowserWindow(windowOptions({ bounds: savedBounds, icon: brandIcon, show: !SELFTEST }));
  applyWindowZOrder(false);
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());
  wc.on('will-attach-webview', e => e.preventDefault());
  win.loadURL(files.ENTRY);
  wc.on('did-finish-load', () => { bringWindowToFront(); push(); requestRendererWindowStateSync(); hideDropWin(); if (SELFTEST) selfTest(); });
  screen.on('display-metrics-changed', fitToDisplay);
  win.on('restore', () => { bringWindowToFront(); wc.send('window-restored'); requestRendererWindowStateSync(); });
  win.on('focus', () => { if (cliFocusYielded) { cliFocusYielded = false; applyWindowZOrder(isStandbySurface); } });
  win.on('close', e => { if (!isClosingConfirmed && !SELFTEST) { e.preventDefault(); win.setIgnoreMouseEvents(false); wc.send('play-outro-before-close'); } });
}

async function selfTest() {
  const wc = win.webContents, prefs = wc.getLastWebPreferences?.() || {};
  const probe = await wc.executeJavaScript(`(async () => ({
    require: typeof require, process: typeof process, bridge: Object.keys(window.damarDesktop || {}).sort(),
    fetchBlocked: await fetch('http://127.0.0.1:1/').then(() => false, () => true),
    island: typeof window.__DAMAR_ISLAND__?.configure, notchState: window.__DAMAR_ISLAND__?.getState?.(),
    status: document.querySelector('#damarIsland .di-status')?.textContent || null,
    configSource: document.body.dataset.presenceConfigSource || null,
    deniedPost: await window.damarDesktop.runtimeRequest({ path: '/api/ui/conversations/messages', method: 'POST' })
  }))()`).catch(e => ({ error: String(e.message) }));
  // Real-renderer lifecycle scenario (shortened orb window, Owner morph 620 ms): orb -> morph -> compact, no timed
  // auto-hide, voice yields to orb and returns, pointer-leave hides and the orb stays hidden.
  const island = await wc.executeJavaScript(`(async () => {
    const I = window.__DAMAR_ISLAND__, sleep = ms => new Promise(r => setTimeout(r, ms)), t0 = performance.now(), log = [];
    addEventListener('damar-island-state', e => log.push([e.detail.from, e.detail.to, Math.round(performance.now() - t0)]));
    const orbOpacity = () => Number(getComputedStyle(document.getElementById('siriOrbDock')).opacity);
    // Event/condition waits instead of fixed sleeps (deterministic under load); the fixed sleeps that remain are
    // deliberate hold windows proving that nothing changes on its own (no timed auto-hide, voice holds the orb).
    const until = async (cond, ms) => { const end = performance.now() + ms; while (!cond()) { if (performance.now() > end) return false; await sleep(25); } return true; };
    const state = s => () => I.getState() === s;
    I.configure({ idleToNotchMs: 1000, morphMs: 620, notchEnabled: true });
    document.body.classList.add('siri-dock-active');
    await until(state('compact'), 8000); const afterMorph = I.getState();
    await sleep(3000); const afterWait = I.getState();
    I.voiceStart(); await until(state('orb'), 3000); const voiceState = I.getState(), voiceOrbOpacityTarget = document.body.dataset.islandNotch || null;
    await sleep(1500); const voiceHeld = I.getState();
    I.voiceEnd(); await until(state('compact'), 8000); const afterVoice = I.getState();
    I.fsm.pointerLeft(); await until(state('hidden'), 3000);
    // The orb must reach opacity 0 (CSS transition may be throttled under load) and then stay there.
    await until(() => orbOpacity() === 0, 5000); await sleep(700);
    const afterLeave = I.getState(), orbAfterLeave = orbOpacity();
    // A Mata Dewa watchlist alert peeks the hidden notch to compact and never expands it on its own.
    dispatchEvent(new CustomEvent('damar-presence-activity', { detail: { seq: 1e9, kind: 'alert', source: 'mata-dewa', label: 'Gate cam · watchlist match' } }));
    await until(state('compact'), 3000); await sleep(700); const alertPeek = I.getState();
    I.reveal(); await until(state('compact'), 3000); I.fsm.pointerEntered(); await until(state('expanded'), 3000);
    { const el = document.getElementById('damarIsland'); let last = -1; await until(() => { const h = Math.round(el.getBoundingClientRect().height); const stable = h === last && h >= 150; last = h; return stable; }, 5000); }
    const box = document.getElementById('damarIsland').getBoundingClientRect(), st = document.querySelector('#damarIsland .di-status').getBoundingClientRect(),
      ctl = document.querySelector('#damarIsland .di-controls').getBoundingClientRect();
    const expandedFit = { state: I.getState(), islandBottom: Math.round(box.bottom), statusBottom: Math.round(st.bottom), controlsBottom: Math.round(ctl.bottom), statusVisible: st.height > 0 && st.bottom <= box.bottom, controlsVisible: ctl.height > 0 && ctl.bottom <= box.bottom + 0.5 };
    I.fsm.pointerLeft(); I.fsm.pointerLeft();
    I.configure({ notchEnabled: false }); await until(state('orb'), 3000); const disabled = I.getState(); await sleep(1500); const disabledHeld = I.getState();
    await sleep(300);
    return { log, afterMorph, afterWait, voiceState, voiceOrbOpacityTarget, voiceHeld, afterVoice, afterLeave, orbAfterLeave, alertPeek, disabled, disabledHeld, expandedFit,
      motion: { reduced: window.__DAMAR_MOTION__?.reduced(), parked: window.__DAMAR_MOTION__?.parkedCount() },
      fonts: { cinzel: document.fonts.check('600 16px "Cinzel"'), decorative: document.fonts.check('700 16px "Cinzel Decorative"'), loaded: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family) },
      greeting: document.getElementById('greetingTitle')?.textContent || null,
      lang: document.documentElement.lang, mic: document.getElementById('damarIsland').dataset.mic || null,
      workspaceLabel: (() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const t = n.nodeValue.trim(); if (/^(Main Workspace|Ruang Kerja Utama)$/i.test(t)) return t; } return null; })(),
      reducedMotionClass: document.documentElement.classList.contains('damar-reduced-motion'), settingsPopoverDisplay: getComputedStyle(document.getElementById('settingsPopover')).display };
  })()`).catch(e => ({ error: String(e.message) }));
  process.stdout.write('PRESENCE_SELFTEST ' + JSON.stringify({ webPreferences: { nodeIntegration: prefs.nodeIntegration, contextIsolation: prefs.contextIsolation, sandbox: prefs.sandbox, webSecurity: prefs.webSecurity },
    window: { alwaysOnTop: win.isAlwaysOnTop() }, probe, island, projectionStatus: projection.status, configSource: config.source,
    mic: { audio: micAllowed(wc, 'media', ['audio']), video: micAllowed(wc, 'media', ['video']), audioVideo: micAllowed(wc, 'media', ['audio', 'video']), notifications: micAllowed(wc, 'notifications', []), voiceEnabled: config.voiceEnabled } }) + '\n');
  isClosingConfirmed = true; app.exit(0);
}

// Single instance: Presence is one surface with one Notch state machine. A
// second process renders a second, independent notch (Owner report
// 2026-11-28: an expanded notch plus a small collapsed one above it, each
// expandable). The launcher's own refusal only covers its path, so the app
// enforces it here. Selftest probes are exempt (headless, short-lived).
if (!SELFTEST) {
  if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
  app.on('second-instance', () => { bringWindowToFront(); });
}

app.whenReady().then(() => {
  protocol.handle(files.SCHEME, request => {
    const r = files.resolve(request.url);
    return new Response(r.body || null, { status: r.status, headers: r.status === 200 ? { ...files.HEADERS, 'content-type': r.type } : files.HEADERS });
  });
  // Device permissions: none, except the microphone (audio only, never video) when the Owner opted in through Core
  // (presence.voiceEnabled = true, default false). The notch shows a mic indicator while it is on.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) =>
    callback(micAllowed(wc, permission, details?.mediaTypes)));
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => micAllowed(wc, permission, details?.mediaType ? [details.mediaType] : ['audio']));
  try { const image = nativeImage.createFromPath(BRAND_ICON_PATH); if (!image.isEmpty()) brandIcon = image; } catch {}
  bindCore();
  startMouseButtonSensor();
  createWindow();
  if (brandIcon && !SELFTEST) {
    try {
      tray = new Tray(brandIcon);
      tray.setToolTip('DAMAR Presence');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Buka Dashboard Damar (Alt+D)', click: () => bringWindowToFront() },
        { label: 'Open DAMAR Control', click: () => { openControl().catch(() => {}); } },
        { type: 'separator' },
        { label: 'Tutup Damar', click: () => { if (win) win.webContents.send('play-outro-before-close'); } },
      ]));
      tray.on('click', () => bringWindowToFront());
    } catch (err) { console.warn('DAMAR tray could not be initialized:', err.message); }
  }
  if (!SELFTEST) globalShortcut.register('Alt+D', () => {
    if (!win) return;
    if (win.isMinimized() || !win.isVisible()) bringWindowToFront(); else win.webContents.send('toggle-standby-orb');
  });
});

// File drags cannot reach a mouse-ignored window. A lightweight background
// button sensor checks whether the primary mouse button is held down during an
// external drag gesture that started outside the top-center zone; normal pointer
// hover or clicks initiated inside the top-center zone NEVER un-ignore the window
// when the Notch is hidden (BRIEF-NOTCH5 Bagian A & C).
let rendererIgnore = false, watchOverride = false;
let mouseBtnDown = false, dragStartedOutsideTopZone = false, mouseSensorProc = null;
function startMouseButtonSensor() {
  if (process.platform !== 'win32' || SELFTEST || mouseSensorProc) return;
  const pyExe = path.join(__dirname, '..', '..', 'runtime', 'python', 'python.exe');
  if (!fs.existsSync(pyExe)) return;
  const pyCode = [
    'import ctypes, os, sys, time',
    'u = ctypes.windll.user32',
    'k = ctypes.windll.kernel32',
    'ppid = int(sys.argv[1])',
    'SYNCHRONIZE = 0x00100000',
    'last = None',
    'ticks = 0',
    'while True:',
    '    ticks += 1',
    '    if ticks % 30 == 0:',
    '        h = k.OpenProcess(SYNCHRONIZE, False, ppid)',
    '        if not h:',
    '            sys.exit(0)',
    '        wait = k.WaitForSingleObject(h, 0)',
    '        k.CloseHandle(h)',
    '        if wait == 0:',
    '            sys.exit(0)',
    '    vk = 2 if u.GetSystemMetrics(23) else 1',
    '    down = 1 if (u.GetAsyncKeyState(vk) & 0x8000) else 0',
    '    if down != last:',
    '        last = down',
    '        sys.stdout.write(str(down) + "\\n")',
    '        sys.stdout.flush()',
    '    time.sleep(0.03)',
  ].join('\n');
  try {
    const child = spawn(pyExe, ['-u', '-c', pyCode, String(process.pid)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    mouseSensorProc = child;
    let buf = '';
    child.stdout.on('data', chunk => {
      buf += String(chunk);
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        const nextDown = line === '1';
        if (nextDown === mouseBtnDown) continue;
        mouseBtnDown = nextDown;
        if (mouseBtnDown) {
          let insideNow = false;
          try { insideNow = inDropZone(screen.getCursorScreenPoint()); } catch {}
          dragStartedOutsideTopZone = !insideNow;
        } else {
          dragStartedOutsideTopZone = false;
          syncDropTargetVisibility();
        }
      }
    });
    child.on('exit', () => { if (mouseSensorProc === child) mouseSensorProc = null; mouseBtnDown = false; dragStartedOutsideTopZone = false; });
    child.unref?.();
  } catch {}
}
function stopMouseButtonSensor() {
  const p = mouseSensorProc;
  mouseSensorProc = null;
  mouseBtnDown = false;
  dragStartedOutsideTopZone = false;
  if (p) { try { p.kill(); } catch {} }
}
function applyIgnore(ignore) {
  try { if (ignore) win.setIgnoreMouseEvents(true, { forward: true }); else win.setIgnoreMouseEvents(false); } catch {}
}
function inDropZone(p) {
  if (!win || win.isDestroyed()) return false;
  const d = targetDisplay().workArea;
  const cx = d.x + d.width / 2;
  // Top-center Notch drop reception zone on the active display.
  return p.x >= cx - 140 && p.x <= cx + 140 && p.y >= d.y && p.y <= d.y + 130;
}
let lastForwardedCursorKey = '';
setInterval(() => {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  const pt = screen.getCursorScreenPoint();
  const inside = inDropZone(pt);
  const wantDragUnignore = policy.shouldUnignoreForFileDrag({
    rendererIgnore,
    inTopZone: inside,
    mouseButtonDown: mouseBtnDown,
    dragStartedOutsideTopZone,
  });
  if (wantDragUnignore && !watchOverride) { watchOverride = true; applyIgnore(false); }
  else if (!wantDragUnignore && watchOverride && (!inside || !mouseBtnDown)) { watchOverride = false; if (rendererIgnore) applyIgnore(true); }
  syncDropTargetVisibility(inside);
  if (rendererIgnore && isStandbySurface) {
    try {
      const b = win.getBounds();
      if (pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height) {
        const key = `${pt.x},${pt.y}`;
        if (key !== lastForwardedCursorKey) {
          lastForwardedCursorKey = key;
          win.webContents.send('damar-drop-move', { x: pt.x, y: pt.y });
        }
      } else {
        lastForwardedCursorKey = '';
      }
    } catch {}
  } else {
    lastForwardedCursorKey = '';
  }
}, 60);
ipcMain.on('set-ignore-mouse', (event, ignore) => {
  if (!fromMain(event) || win.isMinimized()) return;
  rendererIgnore = Boolean(ignore);
  if (!rendererIgnore) { watchOverride = false; applyIgnore(false); }
  else if (!watchOverride) applyIgnore(true);
  // While the drop-zone watcher holds the window interactive, a renderer
  // request to re-ignore is recorded but NOT applied until the cursor
  // leaves the zone: re-ignoring mid-drag removes the OLE drop target
  // under an active drag and wedges the session (proven 2026-12-03).
});
// Dedicated drag-and-drop target window (owner, 2026-12-03; synced in BRIEF-NOTCH5 Bagian A & C).
// Must NEVER be visible outside an active drag: on startup, after Core restart, and after a drag ends
// it stays strictly hidden so it never draws a 280x130 dark/occluding box at top-center or blocks clicks
// on windows underneath a hidden Notch.
let dropWin = null, dropArmed = false, dropDragHovering = false, dropPressTimer = 0;
function ensureDropWin() {
  if (dropWin && !dropWin.isDestroyed()) return dropWin;
  if (!win || win.isDestroyed()) return null;
  const d = targetDisplay().workArea;
  dropWin = new BrowserWindow({
    width: 280, height: 130,
    x: Math.round(d.x + d.width / 2 - 140), y: d.y,
    frame: false, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true, skipTaskbar: true,
    focusable: false, resizable: false, movable: false, hasShadow: false, show: false,
    webPreferences: { preload: path.join(__dirname, 'drop-target-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  dropWin.setAlwaysOnTop(true, 'screen-saver');
  dropWin.loadFile(path.join(__dirname, 'renderer', 'drop-target.html'));
  dropWin.on('closed', () => { dropWin = null; dropDragHovering = false; });
  return dropWin;
}
function hideDropWin() {
  clearTimeout(dropPressTimer);
  dropPressTimer = 0;
  dropDragHovering = false;
  if (dropWin && !dropWin.isDestroyed() && dropWin.isVisible()) {
    try { dropWin.hide(); } catch {}
  }
}
function syncDropTargetVisibility(insideOverride) {
  if (!dropArmed || appQuitting || isClosingConfirmed || !win || win.isDestroyed() || win.isMinimized()) {
    hideDropWin();
    return;
  }
  let inside = typeof insideOverride === 'boolean' ? insideOverride : false;
  if (typeof insideOverride !== 'boolean') {
    try { inside = inDropZone(screen.getCursorScreenPoint()); } catch { inside = false; }
  }
  const activeExternalDrag = Boolean(
    dropDragHovering ||
    (mouseBtnDown && dragStartedOutsideTopZone && inside)
  );
  if (!activeExternalDrag) {
    hideDropWin();
    return;
  }
  const w = ensureDropWin();
  if (!w) return;
  const d = targetDisplay().workArea;
  const wantX = Math.round(d.x + d.width / 2 - 140), wantY = d.y;
  try {
    const b = w.getBounds();
    if (b.x !== wantX || b.y !== wantY) w.setPosition(wantX, wantY);
  } catch {}
  if (!w.isVisible()) { try { w.showInactive(); } catch {} }
}
function armDropWin(armed) {
  dropArmed = Boolean(armed);
  if (!dropArmed) { hideDropWin(); return; }
  syncDropTargetVisibility();
}
ipcMain.on('set-drop-arm', (event, armed) => { if (!fromMain(event)) return; armDropWin(Boolean(armed)); });
ipcMain.on('dropwin-hover', (event, on) => {
  if (!dropWin || event.sender !== dropWin.webContents) return;
  dropDragHovering = Boolean(on);
  if (win && !win.isDestroyed()) win.webContents.send('damar-drop-hover', dropDragHovering);
  if (!dropDragHovering) syncDropTargetVisibility();
});
ipcMain.on('dropwin-press', (event, pos) => {
  if (!dropWin || event.sender !== dropWin.webContents) return;
  hideDropWin();
  if (win && !win.isDestroyed()) win.webContents.send('damar-drop-click', pos || {});
});
ipcMain.on('dropwin-move', (event, pos) => {
  if (!dropWin || event.sender !== dropWin.webContents) return;
  if (win && !win.isDestroyed()) win.webContents.send('damar-drop-move', pos || {});
});
ipcMain.on('dropwin-files', async (event, entries) => {
  if (!dropWin || event.sender !== dropWin.webContents) return;
  dropDragHovering = false;
  hideDropWin();
  const res = await processDropEntries(entries);
  if (win && !win.isDestroyed()) win.webContents.send('damar-drop-result', res);
  armDropWin(false);
});
ipcMain.on('sync-window-state', (event, payload) => {
  if (!fromMain(event)) return;
  syncWindowSurfaceState(payload || {});
});
ipcMain.on('log-mode-transition', (event, payload) => {
  if (!fromMain(event) || !payload || typeof payload !== 'object') return;
  const ok = Boolean(payload.ok);
  const action = typeof payload.action === 'string' ? payload.action.slice(0, 48) : 'unknown';
  const reason = typeof payload.reason === 'string' && payload.reason ? payload.reason.slice(0, 96) : (ok ? null : 'UNKNOWN');
  const record = {
    route: 'mode-transition',
    method: 'FSM',
    status: ok ? 200 : 409,
    code: ok ? 'MODE_TRANSITION_OK' : 'MODE_TRANSITION_FAILED',
    action,
    from: typeof payload.from === 'string' ? payload.from.slice(0, 32) : null,
    to: typeof payload.to === 'string' ? payload.to.slice(0, 32) : null,
    reason,
    source: typeof payload.source === 'string' ? payload.source.slice(0, 64) : null,
    detail: typeof payload.detail === 'string' ? payload.detail.slice(0, 240) : null,
    voiceActive: typeof payload.voiceActive === 'boolean' ? payload.voiceActive : undefined,
    notchEnabled: typeof payload.notchEnabled === 'boolean' ? payload.notchEnabled : undefined,
    orbPhaseDone: typeof payload.orbPhaseDone === 'boolean' ? payload.orbPhaseDone : undefined,
  };
  logBridgeFailure(record);
  if (!ok) {
    try {
      const coreLogPath = path.join(dataRoot(), 'logs', 'core.log');
      fs.mkdirSync(path.dirname(coreLogPath), { recursive: true });
      fs.appendFileSync(coreLogPath, 'MODE_TRANSITION_FAILED ' + JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', 'utf8');
    } catch {}
  }
});
ipcMain.on('set-standby-mode', (event, standby) => {
  if (!fromMain(event)) return;
  // Non-activating standby overlay: must not steal focus from the Owner's desktop (prototype main.js:209-215).
  // Always-on-top applies ONLY to Orb/Notch standby mode (WS6); full/expanded/home Presence is a normal window.
  applyWindowZOrder(standby);
  if (!standby) {
    syncWindowSurfaceState({ mode: currentSurfaceMode === 'collapsed-orb' ? 'collapsed-orb' : 'full', focusHeld: false });
  } else {
    try { win.setFocusable(false); } catch {}
    armDropWin(true);
  }
});
ipcMain.on('set-focusable', (event, focusable) => {
  if (!fromMain(event) || !win || win.isDestroyed()) return;
  // The notch prompt borrows focusability while it is open so the Owner can
  // type; standby normally keeps the window non-focusable (no focus steal).
  currentFocusHeld = Boolean(focusable);
  try { win.setFocusable(currentFocusHeld); if (currentFocusHeld) win.focus(); } catch {}
});ipcMain.on('window-control', (event, action) => {
  if (!fromMain(event)) return;
  if (action === 'minimize') { win.setIgnoreMouseEvents(false); win.webContents.send('enter-standby'); } // Minimize Presence = lipat ke orb standby (perilaku Owner 2026-11-30), BUKAN minimize OS: jendela harus tetap di layar supaya alur orb -> notch -> hover-reveal hidup.
  else if (action === 'maximize') { win.setIgnoreMouseEvents(false); syncWindowSurfaceState({ mode: 'full' }); }
  else if (action === 'close') { win.setIgnoreMouseEvents(false); win.webContents.send('play-outro-before-close'); }
  else if (action === 'force-close') { isClosingConfirmed = true; app.quit(); }
});
app.on('web-contents-created', (_e, contents) => contents.on('will-navigate', e => e.preventDefault()));
app.on('before-quit', () => { appQuitting = true; });
app.on('will-quit', () => { appQuitting = true; globalShortcut.unregisterAll(); });
app.on('will-quit', () => { stopLegacyWakeStt(); stopMouseButtonSensor(); hideDropWin(); godsEye.stop(); });
app.on('window-all-closed', () => { stopLegacyWakeStt(); stopMouseButtonSensor(); hideDropWin(); godsEye.stop(); if (process.platform !== 'darwin') app.quit(); });
