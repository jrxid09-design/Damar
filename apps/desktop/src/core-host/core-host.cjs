'use strict';
// Run-owned isolated Core host on the approved endpoint 127.0.0.1:29623.
// Snapshot cross-check tag: db598c1dc9802a6e
// Composes the existing inherited r7r3 launcher (jobs/approval authority) with a per-session copy of a
// hash-pinned canonical Damar snapshot (core-snapshot/) for: a fixed allowlist of authenticated read-only
// console GET routes, the Produktivitas (MCP) console mounts (GET reads + OAuth provider callback; write
// paths are forwarded untouched so the canonical manager gate decides them — this host never bypasses
// that gate), and Owner-gated Pandawa runs through canonical agentHub with the configured providers
// (offline fixture providers only under DAMAR_CORE_TEST_FIXTURES=1). Outbound network is OPEN by Owner
// policy (web tools, Mata Dewa feeds, remote providers); DAMAR_EGRESS=loopback restores the loopback-only
// guard (see child()). The HTTP listener itself binds loopback. No other canonical route is reachable.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

// COREFIX2: Windows Task Scheduler (/RL LIMITED) launches processes at Priority=7 (BelowNormal,
// BasePriority 6). Under host CPU load from Normal-priority processes, a BelowNormal Core child
// starves in ThreadState=Ready for 60-110s during boot and misses every watchdog health check.
// Promote only from lower priority up to Normal (never downgrade AboveNormal/High).
function ensureNormalPriority(osMod = os) {
  try {
    const normal = osMod.constants?.priority?.PRIORITY_NORMAL ?? 0;
    const current = osMod.getPriority(0);
    if (typeof current === 'number' && current > normal) {
      osMod.setPriority(0, normal);
      return true;
    }
  } catch {}
  return false;
}

// Installed product: DAMAR_DATA_ROOT (absolute, e.g. %LOCALAPPDATA%\DAMAR) replaces the development scratch root.
const DATA_ROOT = process.env.DAMAR_DATA_ROOT && path.isAbsolute(process.env.DAMAR_DATA_ROOT) ? path.resolve(process.env.DAMAR_DATA_ROOT) : null;
const CANDIDATE = path.resolve(__dirname, '../..');
// Product root for loadSrcModule/installRoot consumers (core-mcp, cyber,
// otomasi, mcp-productivity, mcp-workers): in the repo layout CANDIDATE is
// apps/desktop and the root is two levels above; in the installed (flat)
// layout CANDIDATE already IS the product root (<install>/src/core-host
// sits two levels below it). Detect by the staged root src/mcp tree.
const INSTALL_ROOT = fs.existsSync(path.join(CANDIDATE, 'src', 'mcp')) ? CANDIDATE : path.resolve(CANDIDATE, '..', '..');
// Development fallback: the r7r3-scratch folder two levels above the candidate checkout (no machine path in shipped code).
const SCRATCH = DATA_ROOT || path.resolve(CANDIDATE, '../../r7r3-scratch');
// A fresh development checkout has no scratch root yet; create it (the installed product uses DATA_ROOT).
if (!DATA_ROOT) fs.mkdirSync(SCRATCH, { recursive: true });
const SNAPSHOT = path.resolve(process.env.DAMAR_CORE_SNAPSHOT || path.join(CANDIDATE, 'core-snapshot'));
const PORT = Number(process.env.DAMAR_CORE_PORT || 29623);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw Error('CORE_PORT_INVALID');
// Retired inherited UI surfaces (old control centre, previews, mobile/presence prototypes). DAMAR Control is /control/.
const LEGACY_UI = /^\/(cc2|uix|__r6|__preview-adapters|s|mobile)(\/|$|\?)/;
const retired = res => { res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ success: false, error: 'LEGACY_SURFACE_RETIRED' })); };
const READ_ROUTES = Object.freeze(['/api/v1/console/tools', '/api/v1/console/plugins', '/api/v1/console/mcp/servers', '/api/v1/console/agents', '/api/v1/console/safety', '/api/v1/console/memory/stats', '/api/v1/console/memory/entries', '/api/v1/console/context', '/api/v1/console/mcp/productivity']);
// Parameterized Produktivitas (MCP) mounts. GET entries are reads like READ_ROUTES. Write entries are
// forwarded untouched: the canonical app applies its own MCP-administration gate (managerOnly legacy
// boundary in src/routes/api/v1/console.js), so a mounted write still cannot execute from this surface.
// The OAuth callback is the one mount that accepts a query string: the provider browser returns with
// ?code&state and the canonical handler verifies the single-use state (see productivityController).
const MOUNT_PATTERNS = Object.freeze([
  { method: 'GET', pattern: /^\/api\/v1\/console\/mcp\/productivity\/health\/[A-Za-z0-9_-]+$/ },
  { method: 'POST', pattern: /^\/api\/v1\/console\/mcp\/productivity\/client\/[A-Za-z0-9_-]+$/ },
  { method: 'DELETE', pattern: /^\/api\/v1\/console\/mcp\/productivity\/client\/[A-Za-z0-9_-]+$/ },
  { method: 'POST', pattern: /^\/api\/v1\/console\/mcp\/productivity\/(?:connect|disconnect|services)\/[A-Za-z0-9_-]+$/ },
  { method: 'POST', pattern: /^\/api\/v1\/console\/mcp\/productivity\/filesystem\/grants$/ },
  { method: 'POST', pattern: /^\/api\/v1\/console\/mcp\/productivity\/blender\/target$/ },
  { method: 'POST', pattern: /^\/api\/v1\/console\/mcp\/productivity\/seed$/ },
  { method: 'GET', pattern: /^\/api\/v1\/console\/mcp\/oauth\/[A-Za-z0-9_-]+\/callback$/, query: true },
  // Core long-term memory entries (Control memory CRUD). GET entries are
  // console-credential reads like READ_ROUTES (query: true for ?limit&q);
  // POST/PATCH/DELETE are forwarded only after the front-door Owner gate
  // below, because the canonical console router would accept the console
  // token for them (tokenGuard grants superadmin on that surface).
  { method: 'GET', pattern: /^\/api\/v1\/console\/memory\/entries$/, query: true },
  { method: 'POST', pattern: /^\/api\/v1\/console\/memory\/entries$/ },
  { method: 'GET', pattern: /^\/api\/v1\/console\/memory\/entries\/[0-9]+$/ },
  { method: 'PATCH', pattern: /^\/api\/v1\/console\/memory\/entries\/[0-9]+$/ },
  { method: 'DELETE', pattern: /^\/api\/v1\/console\/memory\/entries\/[0-9]+$/ },
]);

// Owner gate for memory-entry writes, shared with the desktop tests. The
// canonical app knows only the console token, so after Owner authority is
// proven here the Authorization header is translated to it (authentication,
// not authorization). Comparison is timing-safe like r9-routes tokenEq.
const tokenEq = (a, b) => typeof a === 'string' && typeof b === 'string' && crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
function memoryEntriesGate(method, pathname, authorization, ownerToken, consoleToken) {
  if (!/^\/api\/v1\/console\/memory\/entries(\/[0-9]+)?$/.test(pathname)) return { ok: true };
  if (method === 'GET') return { ok: true };
  const h = authorization || '';
  if (!tokenEq(h.startsWith('Bearer ') ? h.slice(7) : '', ownerToken)) return { ok: false, error: 'OWNER_REQUIRED' };
  return { ok: true, authorization: 'Bearer ' + consoleToken };
}

function insideScratch(target) {
  const t = path.resolve(target).toLowerCase();
  return t.startsWith(SCRATCH.toLowerCase() + path.sep);
}

function cleanEnvironment(directory) {
  const home = path.join(directory, 'home');
  const env = {};
  for (const key of ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) if (process.env[key]) env[key] = process.env[key];
  const sys = process.env.SystemRoot || 'C:\\Windows';
  Object.assign(env, {
    // powershell.exe is required by the inherited leader lease for process start identity.
    PATH: `${sys}\\System32;${sys};${sys}\\System32\\WindowsPowerShell\\v1.0`,
    DAMAR_CORE_PORT: String(PORT),
    USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'),
    // Production unless the caller explicitly runs under NODE_ENV=test.
    NODE_ENV: process.env.NODE_ENV === 'test' ? 'test' : 'production',
    NODE_PATH: (process.env.DAMAR_REQUIRE_TRACE && process.env.DAMAR_TRACE_NODE_PATH) || path.join(SNAPSHOT, 'node_modules'), DAMAR_CORE_HOST_CHILD: '1', DAMAR_CORE_SNAPSHOT: SNAPSHOT,
  });
  if (process.env.DAMAR_CORE_TEST_FIXTURES === '1') env.DAMAR_CORE_TEST_FIXTURES = '1';
  if (process.env.DAMAR_PANDAWA_PARALLEL !== undefined) {
    if (!/^[1-3]$/.test(process.env.DAMAR_PANDAWA_PARALLEL)) throw Error('PANDAWA_PARALLEL_INVALID');
    env.DAMAR_PANDAWA_PARALLEL = process.env.DAMAR_PANDAWA_PARALLEL;
  }
  if (DATA_ROOT) env.DAMAR_DATA_ROOT = DATA_ROOT;
  // Absolute interpreter for allowlisted workspace commands (the child PATH holds System32 only).
  const python = findPython();
  if (python) env.DAMAR_PYTHON = python;
  // Prevent Python helpers (e.g. Supertonic TTS) from writing __pycache__/*.pyc inside immutable canonical/src.
  env.PYTHONDONTWRITEBYTECODE = '1';
  // Local voice installation directory (Supertonic 3 / Whisper / Piper models live at repo root data/voice or DATA_ROOT/voice).
  const repoVoiceDir = path.resolve(CANDIDATE, '..', '..', 'data', 'voice');
  const dataVoiceDir = DATA_ROOT ? path.join(DATA_ROOT, 'voice') : null;
  if (process.env.DAMAR_VOICE_LOCAL_DIR && path.isAbsolute(process.env.DAMAR_VOICE_LOCAL_DIR)) env.DAMAR_VOICE_LOCAL_DIR = process.env.DAMAR_VOICE_LOCAL_DIR;
  else if (fs.existsSync(repoVoiceDir)) env.DAMAR_VOICE_LOCAL_DIR = repoVoiceDir;
  else if (dataVoiceDir && fs.existsSync(dataVoiceDir)) env.DAMAR_VOICE_LOCAL_DIR = dataVoiceDir;
  // Remembered provider keys (DPAPI, current user) live in the real user profile, not the session's private home.
  env.DAMAR_KEY_STORE = process.env.DAMAR_KEY_STORE && path.isAbsolute(process.env.DAMAR_KEY_STORE) ? process.env.DAMAR_KEY_STORE
    : path.join(process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'), 'DAMAR', 'provider-keys');
  if (process.env.DAMAR_EGRESS === 'loopback') env.DAMAR_EGRESS = 'loopback';
  // Cyber binding target override (loopback only): the desktop Core reads the
  // DCD posture projection from the canonical daemon at 127.0.0.1:3000 by
  // default; this exists so a verification harness can point at a scratch
  // daemon instance instead of the Owner's running one.
  if (process.env.DAMAR_CYBER_DAEMON_URL && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(process.env.DAMAR_CYBER_DAEMON_URL)) env.DAMAR_CYBER_DAEMON_URL = process.env.DAMAR_CYBER_DAEMON_URL;
  // Otomasi binding target override (loopback only): same rationale as the
  // Cyber override above; a verification harness can point at a scratch
  // daemon instance instead of the Owner's running one.
  if (process.env.DAMAR_OTOMASI_DAEMON_URL && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(process.env.DAMAR_OTOMASI_DAEMON_URL)) env.DAMAR_OTOMASI_DAEMON_URL = process.env.DAMAR_OTOMASI_DAEMON_URL;
  // The Owner-approved workspace_shell tool runs with the user's real PATH and profile, not the session home.
  for (const [k, v] of Object.entries({ PATH: process.env.PATH, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME || process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, TEMP: process.env.TEMP, TMP: process.env.TMP })) if (v) env['DAMAR_USER_' + k] = v;
  // Local skill library (skills not distributed through git) lives in the Owner's Damar data folder, not the session home.
  env.DAMAR_SKILLS_LIBRARY = require('./skill-catalog.cjs').localLibraryDir();
  // Model-grant rollback witness also lives in the real profile, outside every session directory.
  env.DAMAR_WITNESS_DIR = process.env.DAMAR_WITNESS_DIR && path.isAbsolute(process.env.DAMAR_WITNESS_DIR) ? process.env.DAMAR_WITNESS_DIR
    : path.join(process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'), 'DAMAR', 'authority');
  // Sandbox grant registry (crash sweep); tests point it at a scratch file.
  if (process.env.DAMAR_SANDBOX_REGISTRY && path.isAbsolute(process.env.DAMAR_SANDBOX_REGISTRY)) env.DAMAR_SANDBOX_REGISTRY = process.env.DAMAR_SANDBOX_REGISTRY;
  // Owner settings are profile-scoped across distinct Core sessions. Keep this data-only file under the
  // approved scratch root; test hosts can select an isolated profile file the same way.
  if (process.env.DAMAR_CORE_SETTINGS_FILE && path.isAbsolute(process.env.DAMAR_CORE_SETTINGS_FILE) && insideScratch(process.env.DAMAR_CORE_SETTINGS_FILE))
    env.DAMAR_CORE_SETTINGS_FILE = process.env.DAMAR_CORE_SETTINGS_FILE;
  // Persistent memory store lives outside per-session directories (under DAMAR data root / profile dir)
  // so memories & entities survive across Core sessions and restarts; authority capabilities stay per-session.
  const { resolvePersistentMemoryDb } = require('./memory-consolidator.cjs');
  env.DAMAR_MEMORY_DB = resolvePersistentMemoryDb({
    dataRoot: DATA_ROOT,
    scratch: SCRATCH,
    settingsFile: env.DAMAR_CORE_SETTINGS_FILE || null,
    env: process.env,
  });
  if (process.env.DAMAR_PROVIDER_DEADLINES_FILE && insideScratch(process.env.DAMAR_PROVIDER_DEADLINES_FILE)) env.DAMAR_PROVIDER_DEADLINES_FILE = process.env.DAMAR_PROVIDER_DEADLINES_FILE;
  // Builder-only trace mode (scripts/build-core-snapshot.cjs) records which packages Core actually loads.
  if (process.env.DAMAR_REQUIRE_TRACE) env.DAMAR_REQUIRE_TRACE = process.env.DAMAR_REQUIRE_TRACE;
  return env;
}

// First real python.exe on the parent PATH (the Microsoft Store alias stub under WindowsApps is skipped).
function findPython() {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir || /\\WindowsApps\\?$/i.test(dir)) continue;
    const exe = path.join(dir, 'python.exe');
    try { if (fs.statSync(exe).isFile()) return exe; } catch {}
  }
  return null;
}

function hashTree(root) {
  const files = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw Error('CANONICAL_REPARSE_REFUSED');
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const bytes = fs.readFileSync(full);
        files.push({ path: path.relative(root, full).split(path.sep).join('/'), bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
      }
    }
  })(root);
  return files;
}
const sameTree = (a, b) => a.length === b.length && a.every((row, i) => row.path === b[i].path && row.sha256 === b[i].sha256);

// Deny every outbound TCP connection that is not loopback. Records denials for evidence.
// `allow`: exact public hostnames still reachable on port 443 (Mata Dewa feeds, src/mata-dewa/egress.cjs HOSTS).
function installEgressGuard(allow = []) {
  const net = require('node:net'), denied = [];
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const o = first && typeof first === 'object' ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
    if (o && o.path === undefined) {
      const host = String(o.host ?? 'localhost').replace(/^\[|\]$/g, '').toLowerCase();
      if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !(allow.includes(host) && Number(o.port) === 443)) {
        denied.push({ host: host.slice(0, 64), port: Number(o.port) || null });
        process.nextTick(() => this.destroy(Error('EGRESS_DENIED_ISOLATED_CORE')));
        return this;
      }
    }
    return original.apply(this, args);
  };
  return denied;
}

// Parent mode: refuse unsafe inputs, then run the child with a clean, redirected environment.
function parent(directory, resume, recoverFrom) {
  ensureNormalPriority();
  if (!directory || !path.isAbsolute(directory) || !insideScratch(directory) || directory.split(/[\\/]/).includes('..')) throw Error('EXPLICIT_NEW_SCRATCH_SESSION_REQUIRED');
  if (resume ? !fs.existsSync(path.join(directory, 'FINISHED.json')) : fs.existsSync(directory)) throw Error(resume ? 'FINISHED_SESSION_REQUIRED_FOR_RESUME' : 'SESSION_DIRECTORY_EXISTS');
  if (process.env.NODE_OPTIONS) throw Error('NODE_OPTIONS_REFUSED');
  if (recoverFrom && !insideScratch(recoverFrom)) throw Error('SCRATCH_RECOVERY_SOURCE_REQUIRED');
  if (recoverFrom) {
    // Crash recovery into a NEW identity (inherited contract: rotated credentials, no grants, supervisor OFF).
    // Core's append-only Pandawa/receipt/session ledgers move byte-exact; interrupted work becomes OUTCOME_UNKNOWN, never replayed.
    require(path.join(CANDIDATE, 'inherited-v53/scripts/r7r3-recover.cjs')).recover(path.resolve(recoverFrom), directory, SCRATCH);
    for (const f of ['pandawa-runs.jsonl', 'usage-receipts.jsonl', 'cli-sessions.jsonl', 'agent-turn-history.jsonl', 'agent-turns.jsonl', 'checkpoints.jsonl', 'project-memory.jsonl', 'discussions.jsonl']) if (fs.existsSync(path.join(recoverFrom, f))) fs.copyFileSync(path.join(recoverFrom, f), path.join(directory, f), fs.constants.COPYFILE_EXCL);
  }
  const lifecycle = require('./core-lifecycle.cjs'), statusFile = path.join(directory, 'core-lifecycle.json');
  let currentResume = resume, activeChild = null, shutdownRequested = false, restartRequested = false, stopTimedOut = false;
  let reserved = null, restartTimes = [], stopTimer = null, previousChildPid = null, forceKilledForRestart = false;
  const childEnv = cleanEnvironment(directory);
  // AUDIT5-001: refuse fixture mode against the production data root here in
  // the supervisor too, before any child is spawned. The child re-checks with
  // DAMAR_USER_LOCALAPPDATA because cleanEnvironment rewrites LOCALAPPDATA to
  // the session home, which made the child-side prod-root check miss.
  if (childEnv.DAMAR_CORE_TEST_FIXTURES === '1') {
    const supervisorProdRoot = path.resolve(process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'), 'DAMAR').toLowerCase();
    const effectiveRoot = childEnv.DAMAR_DATA_ROOT ? path.resolve(childEnv.DAMAR_DATA_ROOT).toLowerCase() : null;
    if (!effectiveRoot || effectiveRoot === supervisorProdRoot) throw Error('FIXTURES_REQUIRE_ISOLATED_TEST_ENVIRONMENT');
  }
  const mark = (state, reason = null) => { try { lifecycle.writeStatus(statusFile, { state, reason, attempt: restartTimes.length, pid: activeChild?.pid ?? null, previousPid: previousChildPid }); } catch {} };
  const finishParent = code => { process.exitCode = code ?? 1; if (process.connected) process.disconnect(); };
  function requestStop() {
    if (shutdownRequested) return;
    shutdownRequested = true; mark('STOPPING');
    if (activeChild?.connected) activeChild.send({ type: 'R7R3_STOP' });
    stopTimer = setTimeout(() => { if (activeChild && activeChild.exitCode === null) { stopTimedOut = true; mark('STOP_TIMEOUT', 'GRACEFUL_SHUTDOWN_TIMEOUT'); console.error('CORE_STOP_TIMEOUT: session and process preserved; no force termination was attempted.'); } }, lifecycle.STOP_TIMEOUT_MS);
    stopTimer.unref?.();
  }
  function startChild() {
    const args = [__filename, directory, ...(currentResume ? ['--resume'] : recoverFrom ? ['--recovered'] : [])];
    mark(currentResume ? 'RESUMING' : 'STARTING');
    const child = spawn(process.execPath, args, { env: childEnv, cwd: CANDIDATE, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true });
    if (activeChild?.pid) previousChildPid = activeChild.pid; activeChild = child; restartRequested = false; reserved = null; stopTimedOut = false; mark(currentResume ? 'RESUMING' : 'STARTING');
    if (process.send && Number.isInteger(child.pid)) { try { process.send({ type: 'R7R3_CHILD_PID', pid: child.pid }); } catch {} }
    child.on('message', message => {
      if (message?.type === 'R7R3_READY') { mark('READY'); if (process.send) process.send({ type: 'R7R3_READY' }); return; }
      if (message?.type === 'R7R3_RESTART_RESERVE' && typeof message.requestId === 'string') {
        const now = Date.now(); restartTimes = restartTimes.filter(t => now - t < lifecycle.RESTART_WINDOW_MS);
        if (reserved && reserved.expiresAt <= now) reserved = null;
        const allowed = !shutdownRequested && !restartRequested && !reserved && restartTimes.length < lifecycle.MAX_RESTARTS_PER_WINDOW;
        if (allowed) reserved = { requestId: message.requestId, expiresAt: now + 5000 };
        if (child.connected) child.send({ type: allowed ? 'R7R3_RESTART_RESERVED' : 'R7R3_RESTART_RESERVATION_FAILED', requestId: message.requestId });
        return;
      }
      if (message?.type === 'R7R3_RESTART_CANCEL' && reserved?.requestId === message.requestId) { reserved = null; return; }
      if (message?.type === 'R7R3_RESTART_COMMIT' && reserved?.requestId === message.requestId && reserved.expiresAt > Date.now()) {
        reserved = null; restartTimes.push(Date.now()); restartRequested = true; currentResume = true; previousChildPid = child.pid; mark('STOPPING_FOR_RESTART');
        if (child.connected) child.send({ type: 'R7R3_STOP' });
        stopTimer = setTimeout(() => { if (activeChild === child && child.exitCode === null) { stopTimedOut = true; forceKilledForRestart = true; mark('STOP_TIMEOUT', 'RESTART_GRACEFUL_SHUTDOWN_TIMEOUT_FORCE_KILL_OWNED_PID'); console.error('CORE_RESTART_TIMEOUT: graceful stop timed out; terminating owned Core PID ' + child.pid + ' so restart completes with old PID dead before new PID starts.'); try { process.kill(child.pid, 'SIGKILL'); } catch {} } }, lifecycle.STOP_TIMEOUT_MS);
        stopTimer.unref?.(); return;
      }
      if (message?.type === 'R7R3_STOP') { requestStop(); return; }
      if (process.send) process.send(message);
    });
    child.on('error', () => { mark('FAILED', 'CORE_CHILD_START_FAILED'); finishParent(1); });
    child.on('exit', code => {
      if (activeChild !== child) return;
      clearTimeout(stopTimer); activeChild = null;
      if (shutdownRequested) { mark(code === 0 ? 'STOPPED' : 'STOP_FAILED', code === 0 ? null : 'CORE_EXIT_NONZERO'); finishParent(code === 0 ? 0 : code); return; }
      if (restartRequested) {
        const finished = fs.existsSync(path.join(directory, 'FINISHED.json'));
        // Owner restart contract: old PID must be dead before new PID lives. A force-killed hung child
        // cannot write FINISHED.json; resume the same session anyway (ledgers are append-only, work was
        // refused admission while outstanding) instead of leaving Core dead.
        if (forceKilledForRestart) { forceKilledForRestart = false; stopTimedOut = false; mark('RESTARTING', 'OLD_PID_FORCE_KILLED'); setTimeout(startChild, 100); return; }
        if (code !== 0 || !finished || stopTimedOut) {
          mark('RESTART_FAILED', !finished ? 'FINISHED_MARKER_MISSING' : code !== 0 ? 'CORE_EXIT_NONZERO' : 'SHUTDOWN_TIMEOUT');
          console.error('CORE_RESTART_FAILED: durable finish was not confirmed; session was preserved and no process was force-killed.');
          finishParent(1); return;
        }
        mark('RESTARTING'); setTimeout(startChild, 100); return;
      }
      mark('EXITED', code === 0 ? null : 'UNEXPECTED_CORE_EXIT'); finishParent(code ?? 1);
    });
  }
  process.once('SIGINT', requestStop); process.once('SIGTERM', requestStop);
  process.on('message', message => {
    if (message?.type === 'R7R3_STOP') requestStop();
    else if (message?.type === 'R7R3_FORCE_KILL' && activeChild && activeChild.exitCode === null && Number.isInteger(activeChild.pid)) {
      try { process.kill(activeChild.pid, 'SIGKILL'); } catch {}
    }
  });
  startChild();
}

async function child(directory, resume, recovered = false) {
  ensureNormalPriority();
  if (!insideScratch(process.env.USERPROFILE || '') || process.env.DAMAR_TOKEN) throw Error('UNISOLATED_ENVIRONMENT_REFUSED');
  if (process.env.DAMAR_REQUIRE_TRACE) {
    const Module = require('node:module'), seen = new Set(), resolve = Module._resolveFilename;
    Module._resolveFilename = function (...a) { const f = resolve.apply(this, a); if (f.includes('node_modules')) seen.add(f); return f; };
    process.on('exit', () => fs.writeFileSync(process.env.DAMAR_REQUIRE_TRACE + '.' + process.pid + '.json', JSON.stringify([...seen].sort(), null, 1)));
  }
  const snapshotManifest = JSON.parse(fs.readFileSync(path.join(SNAPSHOT, 'SNAPSHOT_MANIFEST.json'), 'utf8'));
  const lifecycleBridge = require('./core-lifecycle.cjs').createChildBridge({ file: path.join(directory, 'core-lifecycle.json') });
  // Owner policy: Core may reach the network (web tools, Mata Dewa feeds, remote providers).
  // DAMAR_EGRESS=loopback restores the isolated loopback-only Core.
  const egressDenied = process.env.DAMAR_EGRESS === 'loopback' ? installEgressGuard(require('../mata-dewa/egress.cjs').HOSTS) : [];
  const { start } = require(path.join(CANDIDATE, 'inherited-v53/src/r7r3/launcher.cjs'));
  // Launcher creates/resumes the session directory, credentials and installs the scratch-only write guard.
  const runtime = await start({ directory, port: PORT, resume, recovered, scratchRoot: SCRATCH });
  // The inherited server listens before the host routes below are wired: until then DAMAR routes answer 503
  // CORE_STARTING (never the inherited app's 404, which a reconnecting CLI would read as "turn unknown").
  const OURS = /^\/(api\/(r9\/|v1\/console)|mcp(\/|$))/;
  const bootOriginal = runtime.server.listeners('request');
  runtime.server.removeAllListeners('request');
  runtime.server.on('request', (req, res) => {
    if (LEGACY_UI.test(req.url || '')) return retired(res);
    if (!OURS.test(req.url || '')) { for (const l of bootOriginal) l.call(runtime.server, req, res); return; }
    res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': '1' }); res.end(JSON.stringify({ success: false, error: 'CORE_STARTING' }));
  });
  // Materialize the (empty, valid) durable job state so inherited crash recovery always has a source to copy.
  if (!resume && !recovered) try { fs.writeFileSync(path.join(directory, 'jobs.json'), JSON.stringify({ schemaVersion: 1, sequence: 0, plans: [], events: [] }), { flag: 'wx', mode: 0o600 }); } catch {}
  let consoleLifecycle;
  let shutdownTurns = async () => {}, shutdownGateway = async () => {}, shutdownCatalogSync = () => {}, sandboxLifecycle = null, activeVoiceEngines = null;
  const fixturesEnabled = process.env.DAMAR_CORE_TEST_FIXTURES === '1';
  const prodDataRoot = path.resolve(process.env.DAMAR_USER_LOCALAPPDATA || process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'), 'DAMAR').toLowerCase();
  const isProdDataRoot = !DATA_ROOT || path.resolve(DATA_ROOT).toLowerCase() === prodDataRoot;
  if (fixturesEnabled && (process.env.NODE_ENV !== 'test' || PORT === 29623 || isProdDataRoot)) throw Error('FIXTURES_REQUIRE_ISOLATED_TEST_ENVIRONMENT');
  if (fixturesEnabled) process.env.DAMAR_COGNITION_V5_ROOT = directory;
  const providers = {};
  if (fixturesEnabled) {
    const { createOfflineProvider } = require('./offline-provider.cjs');
    providers['offline-fixture-a'] = createOfflineProvider({ id: 'offline-fixture-a', model: 'damar-offline-fixture-a', models: ['damar-offline-fixture-a', 'damar-offline-fixture-a-mini'], imageInput: false });
    providers['offline-fixture-b'] = createOfflineProvider({ id: 'offline-fixture-b', model: 'damar-offline-fixture-b', models: ['damar-offline-fixture-b', 'damar-offline-fixture-b-mini'], imageInput: false });
  }
  try {
    for (const p of Object.values(providers)) await p.start();
    for (const sub of ['home/tmp', 'home/AppData/Roaming', 'home/AppData/Local', 'canonical/cwd', 'canonical/configs']) fs.mkdirSync(path.join(directory, sub), { recursive: true });
    const copyRoot = path.join(directory, 'canonical');
    const pinned = hashTree(path.join(SNAPSHOT, 'src'));
    if (!sameTree(pinned, snapshotManifest.src.files)) throw Error('CORE_SNAPSHOT_MANIFEST_MISMATCH');
    if (!resume) {
      fs.cpSync(path.join(SNAPSHOT, 'src'), path.join(copyRoot, 'src'), { recursive: true, errorOnExist: true, verbatimSymlinks: true });
      fs.copyFileSync(path.join(SNAPSHOT, 'package.json'), path.join(copyRoot, 'package.json'));
    }
    const copy = hashTree(path.join(copyRoot, 'src'));
    if (!sameTree(pinned, copy)) throw Error('CANONICAL_COPY_MISMATCH');
    if (!resume) fs.writeFileSync(path.join(copyRoot, 'CANONICAL_COPY_MANIFEST.json'), JSON.stringify({ count: copy.length, snapshotAggregate: snapshotManifest.src.aggregate, files: copy }), { flag: 'wx' });
    const fixture = providers['offline-fixture-a'];
    const canonicalProviders = fixturesEnabled
      ? { active: 'custom', providers: { custom: { apiKey: 'offline-fixture', baseUrl: fixture.baseUrl(), model: fixture.model } }, llamacpp: { model: null }, updatedAt: null }
      : { active: 'custom', providers: { custom: { apiKey: null, baseUrl: null, model: null } }, llamacpp: { model: null }, updatedAt: null };
    fs.writeFileSync(path.join(copyRoot, 'configs/providers.json'), JSON.stringify(canonicalProviders));
    const credFile = path.join(directory, 'console-credentials.json');
    if (!fs.existsSync(credFile)) fs.writeFileSync(credFile, JSON.stringify({ console: crypto.randomBytes(32).toString('hex') }), { flag: 'wx', mode: 0o600 });
    process.env.DAMAR_TOKEN = JSON.parse(fs.readFileSync(credFile, 'utf8')).console;
    // Safe one-time migration for persistent memory.db: never overwrite an existing persistent DB with an empty per-session stub.
    const { resolvePersistentMemoryDb, migrateMemoryDbIfNeeded } = require('./memory-consolidator.cjs');
    const persistentMemoryDb = resolvePersistentMemoryDb({
      dataRoot: DATA_ROOT,
      scratch: SCRATCH,
      settingsFile: process.env.DAMAR_CORE_SETTINGS_FILE || null,
      env: process.env,
    });
    process.env.DAMAR_MEMORY_DB = persistentMemoryDb;
    if (!fixturesEnabled && process.env.NODE_ENV !== 'test') {
      migrateMemoryDbIfNeeded({
        targetFile: persistentMemoryDb,
        legacyCandidates: [
          path.join(copyRoot, 'data', 'memory.db'),
          path.resolve(CANDIDATE, '..', '..', 'data', 'memory.db'),
        ],
      });
    }
    // External MCP client registry (Composio bridge etc.) must survive Core
    // sessions: point it at the profile, not the per-session canonical cwd
    // (registrations there vanished on every restart). Fixtures stay isolated.
    if (!process.env.DAMAR_MCP_CONFIG) {
      process.env.DAMAR_MCP_CONFIG = fixturesEnabled
        ? path.join(directory, 'mcp-servers.json')
        : path.join(SCRATCH, 'profile', 'mcp-servers.json');
    }
    process.chdir(path.join(copyRoot, 'cwd')); // dotenv reads cwd/.env: none exists here.
    const app = require(path.join(copyRoot, 'src/app.js'));
    const hub = require(path.join(copyRoot, 'src/services/agentHub.js'));
    const providerConfig = require(path.join(copyRoot, 'src/services/providerConfigService.js'));
    const aiRuntime = require(path.join(copyRoot, 'src/services/aiRuntimeService.js'));
    const usageService = require(path.join(copyRoot, 'src/services/usageService.js'));
    const deadlines = require('./provider-deadlines.cjs').createProviderDeadlines(process.env.DAMAR_PROVIDER_DEADLINES_FILE || path.join(directory, 'provider-deadlines.json'));
    deadlines.install({ aiRuntime, HttpClient: require(path.join(copyRoot, 'src/plugins/http/services/HttpClient.js')),
      turnContext: require('./agent-turns.cjs').turnContext });
    // Suite v2 Tahap 0 harness instrumentation (harness-instrumentation.cjs): sabotage test hooks (PRE-04).
    const harness = require('./harness-instrumentation.cjs');
    const harnessRefs = { turns: null };
    const sabotage = harness.createSabotage({ record: row => { try { harnessRefs.turns?.noteHarness(row); } catch {} } });
    const keyStoreDir = process.env.DAMAR_KEY_STORE || path.join(require('node:os').homedir(), 'AppData', 'Local', 'DAMAR', 'provider-keys');
    const keyStore = require('./key-store.cjs').createKeyStore({ dir: keyStoreDir, python: process.env.DAMAR_PYTHON && path.isAbsolute(process.env.DAMAR_PYTHON) ? process.env.DAMAR_PYTHON : null });
    let registry = null, coreSettings = null;
    // Grants are durable across Core sessions: journal + key beside provider-connections.json (tests: session directory).
    const grantsDir = fixturesEnabled ? directory : keyStoreDir;
    const modelGrants = require('./model-grants.cjs').createModelGrants({ directory: (fs.mkdirSync(grantsDir, { recursive: true }), grantsDir), candidate: CANDIDATE, port: PORT,
      ownerAuthority: require('./model-grants.cjs').profileSecret(grantsDir),
      witness: process.env.DAMAR_WITNESS_DIR ? require('./user-witness.cjs').createUserWitness({ root: process.env.DAMAR_WITNESS_DIR }) : null });
    const providerRuntime = fixturesEnabled ? null : require('./provider-runtime.cjs').createProviderRuntime({ providerConfig, aiRuntime,
      canDispatch: () => registry?.active()?.executable === true });
    if (providerRuntime) aiRuntime.reconfigure();
    registry = require('./provider-registry.cjs').createProviderRegistry({
      fixtures: Object.values(providers),
      // Provider connections are user-scoped and persist next to the remembered keys (isolated tests: the session directory).
      routeFile: path.join(fixturesEnabled ? directory : keyStoreDir, 'provider-connections.json'), modelGrants,
      keyStore, applyLive: providerRuntime ? args => providerRuntime.activate(args) : undefined,
      defaultSelection: () => coreSettings?.view?.().lastSelection || null,
      applyFixture: async (fixture, model) => {
        if (!fixturesEnabled) throw Error('FIXTURES_DISABLED');
        providerConfig.setProvider('custom', { apiKey: 'offline-fixture', baseUrl: fixture.baseUrl(), model });
        providerConfig.setActive('custom');
        await aiRuntime.reconfigure();
      },
    });
    // PRE-04 grant vector: an overlay on the grant-dependent registry reads (nothing durable is touched).
    harness.overlayRegistry(registry, sabotage, require('./agent-turns.cjs').turnContext);
    // Provider router (key rotation, cooldown/failover, combos) sits inside the usage meter: install it first.
    const routeOverride = () => require('./cognitive.cjs').runScope.getStore()?.route || null;
    const providerRouter = require('./provider-router.cjs').createProviderRouter({ registry, routeOverride, timeouts: () => deadlines.view(), signalOf: () => require('./agent-turns.cjs').turnContext.getStore()?.signal || null });
    if (providerRuntime) providerRouter.installCanonical(require(path.join(copyRoot, 'src/plugins/http/services/HttpClient.js')), { transport: true });
    const usageLedgerFile = process.env.DAMAR_KEY_STORE && insideScratch(keyStoreDir)
      ? path.join(keyStoreDir, 'live-inference-usage.jsonl')
      : path.join(SCRATCH, 'provider-usage', 'live-inference-usage.jsonl');
    const liveBudget = providerRuntime ? require('./provider-budget.cjs').createProviderBudget({
      file: usageLedgerFile,
      httpClient: require(path.join(copyRoot, 'src/plugins/http/services/HttpClient.js')),
      turnContext: require('./agent-turns.cjs').turnContext,
      // A Pandawa member route is metered against (and billed to) the routed target's own grant, not the selection's.
      provider: () => { const a = registry.active(), o = a.kind === 'live' ? routeOverride() : null; if (!o) return a;
        const t = registry.targets(o.connection, o.model)[0];
        return t ? { ...a, executable: true, limits: t.auth?.limits, injectedTokens: t.injectedTokens, billed: { id: t.id, model: t.model } } : { ...a, executable: false, reason: 'LIVE_MODEL_NOT_AUTHORIZED' }; },
      ledger: registry.active().ledger,
      // User token budget, read live from core settings (null field = unlimited).
      // PRE-04 token vector: while armed, the total cap sits `remainingTokens` above what is already spent and reserved.
      limitsFn: () => {
        const base = coreSettings.tokenBudget();
        const rem = sabotage.remainingTokens({ turnId: require('./agent-turns.cjs').turnContext.getStore()?.id || null });
        if (rem === null) return base;
        const v = liveBudget ? liveBudget.view() : { totalTokens: 0, reservedTokens: 0 };
        return { ...(base || {}), totalTokens: harness.effectiveTokenCap(v.totalTokens + v.reservedTokens, rem) };
      },
      inputTokenBound: require('./provider-budget.cjs').byteInputBound,
    }) : null;
    providerRouter.useBudget(liveBudget);
    // PRE-03 model latency per turn + PRE-04 provider faults (above meter & router so real key health is never poisoned).
    harness.installProviderTransport({ HttpClient: require(path.join(copyRoot, 'src/plugins/http/services/HttpClient.js')), turnContext: require('./agent-turns.cjs').turnContext, sabotage, layer: 'outer',
      isProviderUrl: u => { const a = registry.active(), raw = typeof a?.baseUrl === 'function' ? a.baseUrl() : a?.baseUrl; const b = String(raw || '').replace(/\/$/, ''); return !!b && String(u).startsWith(b + '/'); },
      activeProvider: () => registry.active(),
      onModelCall: m => harnessRefs.turns?.noteModelCall(m) });
    // DAMAR /v1 gateway: its own listener (off until the Owner enables it in Control), settings + keys beside the profile.
    const gateway = require('./gateway.cjs').createGateway({ file: path.join(grantsDir, 'gateway.json'), registry, router: providerRouter, budget: liveBudget });
    shutdownGateway = () => gateway.stop();
    try { await gateway.start(); } catch (error) { console.error('GATEWAY_START_FAILED ' + error.code); }
    const oauthLogin = require('./oauth-login.cjs').createOAuthLogin({ keyStore, registrySync: {
      connect: async (key) => {
        try {
          if (!registry?.list().providers.some(p => p.id === 'openrouter' && p.kind === 'live')) return { synced: false, note: 'no-openrouter-connection' };
          const added = registry.addKeys('openrouter', key);
          const kid = added?.added?.[0]?.kid;
          if (kid) keyStore.save('oauth-openrouter-kid', kid);
          return { synced: !!kid, note: kid ? undefined : 'duplicate-or-invalid' };
        } catch { return { synced: false, note: 'sync-failed' }; }
      },
      disconnect: async () => {
        try { const kid = keyStore.load('oauth-openrouter-kid'); if (kid) registry.deleteKey('openrouter', kid); keyStore.forget('oauth-openrouter-kid'); } catch {}
      },
      connectProvider: async (providerId, bundle, spec) => {
        try {
          if (providerId === 'openrouter') {
            if (!registry?.list().providers.some(p => p.id === 'openrouter' && p.kind === 'live')) {
              registry.syncOAuthConnection('openrouter', { label: spec.label, baseUrl: spec.baseUrl, accessToken: bundle.accessToken, models: spec.models || [] });
              return { synced: true };
            }
            const added = registry.addKeys('openrouter', bundle.accessToken);
            const kid = added?.added?.[0]?.kid;
            if (kid) keyStore.save('oauth-openrouter-kid', kid);
            return { synced: !!kid, note: kid ? undefined : 'duplicate-or-invalid' };
          }
          registry.syncOAuthConnection(providerId, {
            label: spec.label + ' (OAuth)',
            baseUrl: spec.baseUrl,
            accessToken: bundle.accessToken,
            models: spec.models || [],
          });
          return { synced: true };
        } catch { return { synced: false, note: 'sync-failed' }; }
      },
      disconnectProvider: async (providerId) => {
        try {
          if (providerId === 'openrouter') {
            const kid = keyStore.load('oauth-openrouter-kid');
            if (kid) registry.deleteKey('openrouter', kid);
            keyStore.forget('oauth-openrouter-kid');
            return;
          }
          if (registry?.list().providers.some(p => p.id === providerId && p.kind === 'live')) {
            await registry.revoke(providerId);
          }
        } catch {}
      },
    } });
    const providerAdmin = require('./provider-admin-routes.cjs').createProviderAdminRoutes({ registry, router: providerRouter, gateway, budget: liveBudget });
    // Agent turns: Core's real agent loop with host workspace tools under real Core authority grants (see workspace-*.cjs).
    const PROTECTED = [path.resolve('C:/Workspace/Damar'), path.resolve(__dirname, '../../../../ui-prototypes') /* Owner-approved UI design prototypes */, path.resolve('C:/Workspace/damar-uix-control-center-v2'),
      path.join(SCRATCH, 'fidelity-v53-20261113-204927'), path.dirname(CANDIDATE), directory, SNAPSHOT, ...(DATA_ROOT ? [DATA_ROOT] : [])];
    const { isProtected } = require('./workspace-tools.cjs');
    const settingsFile = process.env.DAMAR_CORE_SETTINGS_FILE && insideScratch(process.env.DAMAR_CORE_SETTINGS_FILE)
      ? process.env.DAMAR_CORE_SETTINGS_FILE : path.join(directory, 'core-settings.json');
    // Voice FX bridge: the voice runtime reads canonical/configs/voice.json (its
    // JsonStore), staged by this host exactly like configs/providers.json above.
    // Copy the Core settings voice section there at startup and on every voice
    // save (core-settings onVoiceSettings hook -> voice-runtime-config.cjs).
    const voiceRuntimeConfigFile = path.join(directory, 'canonical', 'configs', 'voice.json');
    const syncVoiceRuntimeConfig = voice => { try { require('./voice-runtime-config.cjs').writeVoiceRuntimeConfig(voiceRuntimeConfigFile, voice); } catch (error) { console.error('VOICE_RUNTIME_CONFIG_SYNC_FAILED ' + error.message); } };
    coreSettings = require('./core-settings.cjs').createCoreSettings({ file: settingsFile, isProtected: p => isProtected(p, PROTECTED), onVoiceSettings: syncVoiceRuntimeConfig, onCouncilOff: () => team.cancelAutonomous() });
    // Restore the Owner's persisted provider selection (core-settings
    // lastSelection) so a Core restart does not silently disable live
    // inference: connections and grants are durable, but the registry's
    // executable selection is per-process. select() re-verifies the grant
    // for the exact model; failure leaves the provider non-executable
    // (reported honestly) and never blocks boot.
    // Boot provider-restore notice: set by the restore fallback below when it
    // fires (applied or impossible); surfaced on GET /api/r9/provider and in
    // Control under the provider picker's health strip.
    const restoreNotice = { current: null };
    // Fallback for a STALE stored selection: its provider id resolves to no
    // registry connection, or its model is no longer offered, so the primary
    // restore below can never succeed. The fallback re-applies an EXISTING
    // granted selection (never invents a provider, never creates a grant),
    // then heals the stored selection through recordSelection (the same
    // writer the Owner route uses). Every outcome is boot-logged and noted.
    const runRestoreFallback = (sel, trigger) => {
      (async () => {
        const note = (restored, reason) => { restoreNotice.current = { at: new Date().toISOString(), stored: { provider: sel.provider, model: sel.model }, restored, reason }; };
        const stale = now => !!now && now.provider === sel.provider && now.model === sel.model;
        try {
          const candidates = registry.list().providers.filter(p => p.kind === 'live' && !p.virtual && p.configured && p.grantStatus === 'granted');
          let usageRows = [];
          try { usageRows = require('./r9-routes.cjs').readJsonl(usageLedgerFile); } catch {}
          const fallbackOrder = Array.isArray(coreSettings.view().providerFallbackOrder) ? coreSettings.view().providerFallbackOrder : [];
          const preferOther = trigger === 'PROVIDER_AUTH_REQUIRED' || trigger === 'PROVIDER_UNREACHABLE' || trigger === 'PROVIDER_METADATA_TIMEOUT';
          const chosen = selectRestoreFallbackCandidate(candidates, { ...sel, preferOther }, { fallbackOrder, usageRows });
          if (!chosen) {
            const reason = 'NO_GRANTED_CONNECTION';
            console.warn('DAMAR provider selection restore fallback impossible:', reason, '(stored ' + sel.provider + '/' + sel.model + ')');
            note(null, reason); return;
          }
          // Deterministic model choice for the fallback connection: the
          // grant's own model when it names one; else the most recent SETTLED
          // usage-ledger model this connection actually offers (the product's
          // own record of what the Owner dispatched); else the stored model
          // when this connection offers it; else refuse to guess.
          let model = null;
          if (chosen.grant && chosen.grant.model && chosen.grant.model !== '*') model = chosen.grant.model;
          if (!model) {
            let offered = null;
            try { offered = await registry.models(chosen.id); } catch { offered = null; }
            if (!offered) { console.warn('DAMAR provider selection restore fallback impossible: MODEL_LIST_UNAVAILABLE (stored ' + sel.provider + '/' + sel.model + ')'); note(null, 'MODEL_LIST_UNAVAILABLE'); return; }
            try { const rows = require('./r9-routes.cjs').readJsonl(usageLedgerFile); for (let i = rows.length - 1; i >= 0 && !model; i--) { const r = rows[i]; if (r && r.event === 'SETTLED' && r.provider === chosen.id && offered.includes(r.model)) model = r.model; } } catch {}
            if (!model && sel.model && offered.includes(sel.model)) model = sel.model;
          }
          if (!model) { console.warn('DAMAR provider selection restore fallback impossible: NO_MODEL_DETERMINED (stored ' + sel.provider + '/' + sel.model + ')'); note(null, 'NO_MODEL_DETERMINED'); return; }
          const delays = [1000, 2000, 4000, 8000, 15000, 15000, 15000];
          for (let attempt = 0; attempt <= delays.length; attempt++) {
            if (!stale(coreSettings.view().lastSelection)) { console.log('DAMAR provider selection restore fallback superseded by a newer selection; stopping.'); return; }
            const a = registry.active();
            if (a && a.id === chosen.id && a.model === model && a.executable) { console.log('DAMAR provider selection restored by fallback:', chosen.id + '/' + model, '(stored was ' + sel.provider + '/' + sel.model + ')'); break; }
            try { await registry.select(chosen.id, model); console.log('DAMAR provider selection restored by fallback:', chosen.id + '/' + model, '(stored was ' + sel.provider + '/' + sel.model + ')'); break; }
            catch (e) {
              if (attempt === delays.length) { console.warn('DAMAR provider selection restore fallback failed after retries:', e.code || e.message); note(null, 'FALLBACK_SELECT_FAILED'); return; }
              console.warn('DAMAR provider selection restore fallback attempt ' + (attempt + 1) + ' failed (' + (e.code || e.message) + '); retrying.');
              await new Promise(r => setTimeout(r, delays[attempt]));
            }
          }
          try { if (stale(coreSettings.view().lastSelection)) coreSettings.recordSelection(chosen.id, model); } catch {}
          note({ provider: chosen.id, model }, trigger);
        } catch (e) { console.warn('DAMAR provider selection restore fallback skipped:', e.code || e.message); }
      })().catch(() => {});
    };
    try {
      const sel = coreSettings.view().lastSelection;
      const entry = sel ? registry.list().providers.find(p => p.id === sel.provider) : null;
      if (sel && !entry) runRestoreFallback(sel, 'PROVIDER_NOT_IN_REGISTRY');
      if (sel && entry && !entry.executable) {
        // The provider behind the saved selection may still be warming up when the Core boots (a local
        // router builds its model list inside its own process), so a single immediate select() can fail
        // with MODEL_NOT_OFFERED_BY_PROVIDER even though the selection becomes valid seconds later.
        // Retry with backoff; stop as soon as the selection is applied by any path, and never override
        // a newer selection the Owner makes in the meantime.
        const delays = [1000, 2000, 4000, 8000, 15000, 15000, 15000];
        (async () => {
          for (let attempt = 0; attempt <= delays.length; attempt++) {
            const now = coreSettings.view().lastSelection;
            if (!now || now.provider !== sel.provider || now.model !== sel.model) { console.log('DAMAR provider selection restore superseded by a newer selection; stopping.'); return; }
            const a = registry.active();
            if (a && a.id === sel.provider && a.model === sel.model && a.executable) { console.log('DAMAR provider selection restored:', sel.provider + '/' + sel.model); return; }
            try { await registry.select(sel.provider, sel.model); console.log('DAMAR provider selection restored:', sel.provider + '/' + sel.model); return; }
            catch (e) {
              const code = String(e.code || e.message || '');
              if (attempt === delays.length) {
                console.warn('DAMAR provider selection restore failed after retries:', code);
                if (FALLBACK_TRIGGER_ERRORS.has(code)) runRestoreFallback(sel, code);
                return;
              }
              console.warn('DAMAR provider selection restore attempt ' + (attempt + 1) + ' failed (' + code + '); retrying.');
              await new Promise(r => setTimeout(r, delays[attempt]));
            }
          }
        })().catch(() => {});
      }
    } catch (e) { console.warn('DAMAR provider selection restore skipped:', e.code || e.message); }
    syncVoiceRuntimeConfig(coreSettings.voice().voice);
    const authority = require('./workspace-authority.cjs').createWorkspaceAuthority({ coreSrc: path.join(copyRoot, 'src'), dataDir: path.join(directory, 'workspace-authority'),
      // Authority audit is profile-scoped (append-only, next to the Owner settings) so it survives session pruning.
      auditDir: path.join(path.dirname(settingsFile), 'authority-audit') });
    let r9 = null;
    shutdownTurns = () => Promise.all([turns.shutdown(), team.shutdown()]);
    require('./agent-turns.cjs').installTurnFetch(u => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(u));
    // Persistent SQLite MemoryService + live conversation consolidator (outside per-session directory).
    const memoryService = require(path.join(copyRoot, 'src/memory/services/MemoryService.js'));
    const memoryEngine = require(path.join(copyRoot, 'src/memory/core/MemoryEngine.js'));
    try { await memoryService.start(); } catch (e) { console.warn('DAMAR memoryService start warning:', e.message); }
    const memoryConsolidator = require('./memory-consolidator.cjs').createMemoryConsolidator({ memoryEngine, memoryService, settings: coreSettings });
    await memoryConsolidator.syncOwnerProfile().catch(() => {});
    // Werkudara unified activity journal (Owner mandate 2026-12-05): one profile-scoped,
    // append-only record of Damar turns, Pandawa discussions and MCP worker traffic, so the
    // supervisor layer sees everything every agent does in a single place.
    const activityJournal = require('./activity-journal.cjs').createActivityJournal({ file: path.join(path.dirname(settingsFile), 'activity.jsonl'), appendDurable: require('./r9-routes.cjs').appendDurable, readJsonl: require('./r9-routes.cjs').readJsonl });
    // Werkudara direction review (Owner mandate 2026-12-05): a bounded reviewer over the
    // unified journal. Directives return into each agent's own working context: Damar's next
    // turn, a Pandawa member's next prompt, or an MCP worker's delegation queue (the hub is
    // bound after the MCP server exists; reviews only run later, on the timer or the route).
    const mcpHubRef = { hub: null };
    const werkudaraComplete = providerRuntime ? async ({ messages, maxTokens }) => {
      let targets = [];
      try { const ref = coreSettings.pandawa?.()?.models?.werkudara; if (ref) { const i = ref.indexOf('/'); if (i > 0) targets = registry.targets(ref.slice(0, i), ref.slice(i + 1)); } } catch {}
      if (!targets.length) { const a = registry.active(); if (a && a.kind === 'live' && a.model) targets = registry.targets(a.id, a.model); }
      if (!targets.length) throw Error('REVIEW_MODEL_UNAVAILABLE');
      const r = await providerRouter.dispatch({ targets, body: { messages, max_tokens: maxTokens }, extra: { source: 'werkudara-review' }, signal: AbortSignal.timeout(90000) });
      const data = r?.value?.data;
      if (!r?.ok || !data) throw Error('REVIEW_MODEL_ERROR');
      return data.choices?.[0]?.message?.content ?? '';
    } : null;
    const werkudaraReview = werkudaraComplete ? require('./werkudara-review.cjs').createWerkudaraReview({ journal: activityJournal, stateFile: path.join(path.dirname(settingsFile), 'werkudara-review.json'), complete: werkudaraComplete,
      delegateToWorker: (sessionId, text) => { try { if (!mcpHubRef.hub) return false; mcpHubRef.hub.createDelegation({ sessionId, task: 'TEGURAN WERKUDARA: ' + text, requestedBy: 'werkudara', priority: 'high' }); return true; } catch { return false; } } }) : null;
    const turns = require('./agent-turns.cjs').createAgentTurns({ aiRuntime, isProtectedRoot: p => isProtected(p, PROTECTED),
      recordUsage: e => r9.recordTurnUsage(e), activeProvider: () => registry.active(),
      // Werkudara escalation candidate: a grant-covered catalog model that is
      // not the active one and not a speed-class variant (ultrafast/mini/lite),
      // preferring the active connection; null when the catalog has none.
      escalationModel: () => {
        try {
          const cur = registry.active();
          const curModel = cur?.model || '';
          const cat = (registry.catalog() || []).filter(e => e && e.model && e.connection && !e.upstreamMissing && e.model !== curModel);
          const speedClass = /ultrafast|ultra-fast|flash|mini|lite|haiku/i;
          // Family first: the exact-stem sibling of the active model (the
          // bare flagship once the speed suffix is stripped), then any
          // non-speed sibling, then a strong model on the active connection,
          // then any strong model. Returns the route { connection, model }
          // the provider router dispatches on.
          const stem = curModel.replace(/(ultrafast|ultra-fast|flash|fast|turbo|mini|lite)+$/i, '').replace(/[-_/]+$/, '');
          const exact = cat.find(e => stem && e.model === stem);
          const family = cat.filter(e => stem && e.model.startsWith(stem) && !speedClass.test(e.model));
          const strong = cat.filter(e => !speedClass.test(e.model));
          const pick = exact || family[0] || strong.find(e => e.connection === cur?.id) || strong[0] || null;
          return pick ? { connection: pick.connection, model: pick.model } : null;
        } catch { return null; }
      },
      // AUDIT3-011: a CLI turn offers the same governed surface the chat path composes: workspace tools, computer use,
      // skill_search/skill_load, and the plugin bridge as gated by gatePluginBridge (consequential plugin tools are the
      // Authority Gate wrappers; read-only ones keep the registry's effect gate). No tool here bypasses its own gate.
      // Only what the task needs rides along (tool-selection.cjs): offering
      // every schema each model call burned 615k tokens in one demo turn.
      offeredTools: text => require('./tool-selection.cjs').selectTools([...tools, ...cuTools, ...skillTools, ...aiRuntime.bridgePluginTools()], text || ''),
      authorize: (session, client) => r9.sessions.requireAttached(session, client), settings: coreSettings,
      holds: (session, client) => r9.sessions.holds(session, client),
      historyFile: path.join(directory, 'agent-turn-history.jsonl'), journalFile: path.join(directory, 'agent-turns.jsonl'), activityJournal, supervisorNotes: () => (werkudaraReview ? werkudaraReview.takeDirectives('damar') : []),
      // Approval record is profile-scoped (append-only) so it survives restarts and session pruning.
      approvalFile: path.join(path.dirname(settingsFile), 'approvals.jsonl'), projectMemory: { select: (...a) => projectMemory.select(...a) }, memoryConsolidator, appendDurable: require('./r9-routes.cjs').appendDurable, readJsonl: require('./r9-routes.cjs').readJsonl, deadlines });
    harnessRefs.turns = turns;
    // Project memory is profile-scoped (next to the Owner settings) so it survives crash recovery; the session file is imported once.
    const projectMemory = require('./project-memory.cjs').createProjectMemory({ file: path.join(path.dirname(settingsFile), 'project-memory.jsonl'), legacyFile: path.join(directory, 'project-memory.jsonl'), appendDurable: require('./r9-routes.cjs').appendDurable, readJsonl: require('./r9-routes.cjs').readJsonl });
    // Host context joins Core's system prompt (never replaces it) + reply-language directive; Core's MemoryService reads persistent + project memory.
    require('./cognitive.cjs').installAssemble({ aiRuntime, settings: coreSettings });
    require('./cognitive.cjs').installMemoryBridge({ memoryService, projectMemory, settings: coreSettings });
    // Core's consciousness singleton: scoped per CLI session and switchable (cognitive.mind).
    require('./cognitive.cjs').installMind({ mind: require(path.join(copyRoot, 'src/consciousness')), settings: coreSettings,
      sessionOf: () => { const t = require('./agent-turns.cjs').turnContext.getStore(); return t ? turns.get(t.id)?.cliSession ?? null : null; } });
    const checkpoints = require('./checkpoints.cjs').createCheckpoints({ file: path.join(directory, 'checkpoints.jsonl'), appendDurable: require('./r9-routes.cjs').appendDurable, readJsonl: require('./r9-routes.cjs').readJsonl,
      writeFile: require('./workspace-tools.cjs').writeFile, authority, protectedRoots: PROTECTED, node: process.execPath });
    const sys = process.env.SystemRoot || 'C:\\Windows', home = path.join(directory, 'home');
    const python = process.env.DAMAR_PYTHON && path.isAbsolute(process.env.DAMAR_PYTHON) ? process.env.DAMAR_PYTHON : null;
    const childEnv = { SystemRoot: sys, PATH: [python && path.dirname(python), `${sys}\\System32`].filter(Boolean).join(';'), TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'),
      USERPROFILE: home, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONIOENCODING: 'utf-8' };
    // Agent commands and file writes run in the Job Object + no-capability AppContainer; grants recorded per Core session.
    require('./workspace-tools.cjs').configureSandbox({ python, ledger: path.join(directory, 'sandbox-grants.jsonl'), scratch: directory });
    // Grant lifecycle: sweep the grants of Cores that died (crash recovery), register this one, revoke on stop.
    sandboxLifecycle = require('./sandbox-lifecycle.cjs').createSandboxLifecycle({ ledger: path.join(directory, 'sandbox-grants.jsonl'),
      registry: process.env.DAMAR_SANDBOX_REGISTRY && path.isAbsolute(process.env.DAMAR_SANDBOX_REGISTRY) ? process.env.DAMAR_SANDBOX_REGISTRY : path.join(SCRATCH, 'damar-sandbox-registry.jsonl') });
    const swept = sandboxLifecycle.register();
    fs.writeFileSync(path.join(directory, 'sandbox-sweep.json'), JSON.stringify({ t: new Date().toISOString(), ...swept }));
    const discussionToolContexts = new Map();
    const sharedBroker = {
      context: id => turns.broker.context(id) || discussionToolContexts.get(id) || null,
    };
    const tools = require('./workspace-tools.cjs').createWorkspaceTools({ AITool: require(path.join(copyRoot, 'src/ai/models/AITool.js')),
      authority, broker: sharedBroker, protectedRoots: PROTECTED, exes: { python, node: process.execPath }, childEnv, checkpoints, projectMemory, settings: coreSettings, pandawa: { workers: require('./r9-routes.cjs').WORKERS, start: (x, opts) => r9.pandawa.start(x, opts), view: id => r9.pandawa.view(id), cancel: id => r9.pandawa.cancel(id) },
      usage: x => r9.usageForTurn(x) });
    // F-P1 (Owner 2026-11-30): consequential Core plugin tools reach the agent only through the Authority Gate wrapper.
    require('./workspace-tools.cjs').gatePluginBridge({ aiRuntime, tools, coreSrc: path.join(copyRoot, 'src') });
    // Computer-Use: the shared Core-owned desktop broker (same authority bridge as the workspace tools).
    // Fail closed: without the sandbox python there is no desktop helper and no computer use.
    require('./computer-use.cjs').configureComputerUse({ python, scratch: path.join(directory, 'cu'), browserExe: null });
    const cuTools = require('./computer-use.cjs').createComputerUseTools({ AITool: require(path.join(copyRoot, 'src/ai/models/AITool.js')),
      authority, broker: turns.broker, settings: coreSettings,
      visionCapable: () => { try { return registry.active()?.capabilities?.imageInput === 'verified'; } catch { return false; } },
      // computer_use_plan repair/vision rung: bounded completions on the active connection through the
      // router (metered, grant-covered targets only); no live connection -> no plan model (reported).
      planModel: providerRuntime ? { complete: async ({ messages, maxTokens, signal = null }) => {
        const a = registry.active();
        const targets = a && a.kind === 'live' && a.model ? registry.targets(a.id, a.model) : [];
        if (!targets.length) throw Error('PLAN_MODEL_UNAVAILABLE');
        // signal: the plan's per-call abort (tool time limit / cancel) cancels the upstream request too.
        const r = await providerRouter.dispatch({ targets, body: { messages, max_tokens: maxTokens }, extra: { source: 'computer-use-plan' }, ...(signal ? { signal } : {}) });
        const data = r?.value?.data;
        if (!r?.ok || !data) throw Error('PLAN_MODEL_ERROR');
        return { text: data.choices?.[0]?.message?.content ?? '', usage: data.usage || null };
      } } : null });
    // Skills: built-in catalog shipped with Damar + the Owner's own skills, reached through skill_search / skill_load.
    const skillCatalog = require('./skill-catalog.cjs').createSkillCatalog({ settings: coreSettings });
    const skillTools = require('./skill-catalog.cjs').createSkillTools({ AITool: require(path.join(copyRoot, 'src/ai/models/AITool.js')), catalog: skillCatalog, broker: sharedBroker });
    const nativeTools = aiRuntime.nativeTools.bind(aiRuntime);
    aiRuntime.nativeTools = () => [...nativeTools(), ...tools, ...cuTools, ...skillTools];
    aiRuntime.ensure(); aiRuntime.refreshTools();
    // External MCP client servers (profile registry, e.g. the Composio
    // bridge) start with Core, not only when Control saves them: spawn them
    // under this Core process and refresh the bridged tool registry.
    // A failing server records its own lastError and never blocks boot.
    try {
      const mcpClientManager = require(path.join(copyRoot, 'src/mcp/mcpClientManager.js'));
      mcpClientManager.restart({ spawnProcess: spawn })
        .then(() => { try { aiRuntime.refreshTools(); } catch {} })
        .catch(e => console.warn('MCP client servers start warning:', e.message));
    } catch (e) { console.warn('MCP client servers unavailable:', e.message); }
    // PRE-01 / PRE-03 / FIX-06 / JANAKATURN: observe every tool call of Core's executor (failed-call count, policy-denial journal),
    // apply each tool's own declared time limit instead of the snapshot's single 120 s limit, fix the parallel lastFingerprint
    // race in TurnController (and raise untouched default tool cap to 64), and harden Pandawa sub-agent delegation.
    harness.installTurnControllerPatch({
      TurnController: require(path.join(copyRoot, 'src/ai/tools/TurnController.js')).TurnController,
      ArgumentValidator: require(path.join(copyRoot, 'src/ai/tools/ArgumentValidator.js')),
    });
    harness.installLoopGuardScopePatch({
      ToolExecutor: require(path.join(copyRoot, 'src/ai/tools/ToolExecutor.js')),
      toolGuard: require(path.join(copyRoot, 'src/core/safety/toolGuard.js')),
      loopGuard: require(path.join(copyRoot, 'src/core/safety/loopGuard.js')),
      turnContext: require('./agent-turns.cjs').turnContext,
      broker: sharedBroker,
    });
    harness.installSubagentDelegationPatch({
      hub,
      aiRuntime,
      Authorization: require(path.join(copyRoot, 'src/ai/tools/Authorization.js')),
      Pipeline: require(path.join(copyRoot, 'src/ai/tools/Pipeline.js')),
      agentTools: require(path.join(copyRoot, 'src/agent/agentTools.js')),
      turnContext: require('./agent-turns.cjs').turnContext,
    });
    harness.installExecutorInstrumentation({ RuntimeExecutor: require(path.join(copyRoot, 'src/ai/executors/RuntimeExecutor.js')), turnContext: require('./agent-turns.cjs').turnContext,
      onToolResult: o => harnessRefs.turns?.noteToolResult(o),
      timeoutFor: (name, args) => { const t = [...tools, ...cuTools, ...skillTools].find(x => x.name === name); return typeof t?.timeoutMs === 'function' ? t.timeoutMs(args || {}) : null; } });
    await authority.init();
    // Pandawa team: per-member models (pandawa.models.*) and DAMAR-led discussions with governed research/read tools.
    const identity = require(path.join(copyRoot, 'src/services/pandawaIdentity.js'));
    const pandawaMemory = require('./pandawa-memory.cjs').createPandawaMemory({ file: path.join(path.dirname(settingsFile), 'pandawa-memory.jsonl'), appendDurable: require('./r9-routes.cjs').appendDurable, readJsonl: require('./r9-routes.cjs').readJsonl });
    const councilMod = require('./council-engine.cjs');
    const discussionToolExecutor = councilMod.createDiscussionToolExecutor({
      getTools: () => [...tools, ...skillTools, ...aiRuntime.bridgePluginTools()],
      settings: coreSettings,
      registerContext: (k, c) => discussionToolContexts.set(k, c),
      unregisterContext: k => discussionToolContexts.delete(k),
      defaultRoot: INSTALL_ROOT,
      onDenial: d => { try { turns.recordDenial({ turnId: null, category: d.category, tool: d.tool, args: d.args, rule: d.rule, layer: 'discussion', actor: d.actor, mode: d.mode }); } catch {} },
    });
    let councilEngine = null;
    const discussionsFile = path.join(path.dirname(settingsFile), 'discussions.jsonl');
    const legacyDiscussionFiles = (() => {
      const candidates = [];
      const sessionsRoot = path.dirname(directory);
      if (path.basename(sessionsRoot).toLowerCase() === 'sessions' && fs.existsSync(sessionsRoot)) {
        try {
          for (const entry of fs.readdirSync(sessionsRoot).sort()) {
            const f = path.join(sessionsRoot, entry, 'discussions.jsonl');
            if (fs.existsSync(f)) candidates.push(f);
          }
        } catch {}
      }
      const curSessionFile = path.join(directory, 'discussions.jsonl');
      if (fs.existsSync(curSessionFile) && !candidates.includes(curSessionFile)) candidates.push(curSessionFile);
      return candidates;
    })();
    const team = require('./pandawa-team.cjs').createPandawaTeam({ registry, router: providerRuntime ? providerRouter : null, settings: coreSettings, projectMemory, file: discussionsFile, legacyFiles: legacyDiscussionFiles,
      appendDurable: require('./r9-routes.cjs').appendDurable, readJsonl: require('./r9-routes.cjs').readJsonl, activity: a => turns.noteActivity(a), activityJournal, supervisorNotes: member => (werkudaraReview ? werkudaraReview.takeDirectives(member) : []), memberMemory: pandawaMemory,
      toolExecutor: discussionToolExecutor,
      onDiscussionComplete: (disc, synText) => { try { councilEngine?.createProposalFromDiscussion(disc, synText); } catch {} },
      roleOf: m => m === 'damar' ? { label: 'DAMAR (Ketua & Penentu Keputusan)', mandate: 'Anda memimpin Pandawa Council sebagai Ketua: ajukan pertanyaan penantang paling tajam di setiap siklus, tolak suara kosong atau opini tanpa bukti/hipotesis ilmiah, panggil selaan (interjection) di luar urutan bila ada klaim keliru, dan tutup dengan keputusan serta sisa perbedaan pendapat yang jujur.' } : identity.roleProfile(m) });
    const mediaSession = require('./media-session.cjs').createMediaSession({});
    // First-run onboarding interview (branch A): bounded completions through the router; template branch needs nothing here.
    const onboardingChat = require('./onboarding-chat.cjs').createOnboardingChat({ registry, router: providerRouter });
    const repoVoiceEnginesPath = path.resolve(CANDIDATE, '..', '..', 'src', 'voice', 'local', 'engines.js');
    const voiceEngines = fs.existsSync(repoVoiceEnginesPath)
      ? require(repoVoiceEnginesPath)
      : require(path.join(copyRoot, 'src/voice/local/engines.js'));
    activeVoiceEngines = voiceEngines;
    const { computeEnvelope } = require(path.join(copyRoot, 'src/voice/providers/speechEnvelope.js'));
    // OE-19: local whisper.cpp STT for Presence mic input; OE-14 & BRIEF-VOICE3: per-turn Supertonic M1..M5 TTS trace in core.log & voice-tts.jsonl.
    const voiceTrace = require('./voice-stt.cjs');
    const localVoiceStt = voiceTrace.createVoiceStt({ engines: voiceEngines });
    const voiceTtsJournalPath = path.join(directory, 'voice-tts.jsonl');
    const recordVoiceTtsJournal = entry => {
      try { fs.appendFileSync(voiceTtsJournalPath, JSON.stringify({ t: Date.now(), at: new Date().toISOString(), ...entry }) + '\n', 'utf8'); } catch {}
    };
    const localVoiceTts = {
      async synthesize(text, opts = {}) {
        const cfg = coreSettings.voice().voice || {};
        const voice = voiceTrace.resolveDamarSupertonicVoice(opts?.voice, cfg.preset);
        const synthesisSource = voiceTrace.formatSupertonicIdentity(voice);
        const preset = voiceTrace.supertonicPresetShort(voice);
        const turnId = typeof opts?.turnId === 'string' && opts.turnId.trim() ? opts.turnId.trim().slice(0, 80) : null;
        const chunkIndex = Number.isInteger(opts?.chunkIndex) && opts.chunkIndex >= 0 ? opts.chunkIndex : null;
        const surface = typeof opts?.surface === 'string' && opts.surface.trim() ? opts.surface.trim().slice(0, 32) : null;
        const wantRecover = opts?.recover === true;
        const pitch = typeof opts?.pitchSemitones === 'number' && Number.isFinite(opts.pitchSemitones) ? opts.pitchSemitones : (Number(cfg.pitchSemitones) || 0);
        const style = opts?.style === 'jarvis' || opts?.style === 'normal' ? opts.style : (cfg.style === 'jarvis' ? 'jarvis' : 'normal');
        const steps = Number.isInteger(opts?.steps) && opts.steps >= 3 && opts.steps <= 8 ? opts.steps : 5;
        const fx = (pitch === 0 && style === 'normal') ? null : {
          pitch_semitones: pitch,
          style,
          fx: {
            pitch_semitones: cfg.jarvisPitchSemitones ?? -2,
            ring_hz: cfg.jarvisRingModHz ?? 32,
            ring_depth: cfg.jarvisRingModDepth ?? 0.4,
            reverb_wet: cfg.jarvisReverbWet ?? 0.15,
            reverb_decay_ms: cfg.jarvisReverbDecayMs ?? 110,
            eq_low_db: cfg.jarvisEqLowDb ?? 2,
            eq_presence_db: cfg.jarvisEqPresenceDb ?? 3,
            eq_high_db: cfg.jarvisEqHighDb ?? 2,
          },
        };
        if (process.env.DAMAR_VOICE_FORCE_SUPERTONIC_UNAVAILABLE === '1') {
          const forcedMsg = 'SUPERTONIC_FORCED_UNAVAILABLE: Supertonic sengaja dinonaktifkan dalam uji terkendali';
          voiceTrace.logTts({ turnId, chunkIndex, surface, requested: voice, speechHeld: true, recoveryAttempted: true, error: forcedMsg });
          recordVoiceTtsJournal({ ok: false, turnId, chunkIndex, surface, engine: 'supertonic-3', synthesisSource, preset, voice, speechHeld: true, recoveryAttempted: true, error: forcedMsg });
          const err = new Error(forcedMsg);
          err.code = 'SUPERTONIC_FORCED_UNAVAILABLE';
          throw err;
        }
        const tTts = Date.now();
        let out;
        let recovered = false;
        if (wantRecover && typeof voiceEngines.recoverSupertonicServer === 'function') {
          try { await voiceEngines.recoverSupertonicServer(); recovered = true; } catch {}
        }
        try {
          out = await voiceEngines.synthesize(text, { voice, steps, fx });
        } catch (firstErr) {
          // BRIEF-VOICE3 Bagian 2: coba pulihkan jalur Supertonic sekali sebelum menyatakan kegagalan sintesis.
          try {
            if (typeof voiceEngines.recoverSupertonicServer === 'function') {
              await voiceEngines.recoverSupertonicServer();
            } else if (typeof voiceEngines.ensureSupertonicServer === 'function') {
              await voiceEngines.ensureSupertonicServer();
            }
            out = await voiceEngines.synthesize(text, { voice, steps, fx });
            recovered = true;
          } catch (recoverErr) {
            const errMsg = recoverErr?.message || firstErr?.message || 'VOICE_SYNTHESIS_FAILED';
            voiceTrace.logTts({ turnId, chunkIndex, surface, requested: voice, speechHeld: true, recoveryAttempted: true, error: errMsg });
            recordVoiceTtsJournal({ ok: false, turnId, chunkIndex, surface, engine: 'supertonic-3', synthesisSource, preset, voice, speechHeld: true, recoveryAttempted: true, error: errMsg });
            throw recoverErr || firstErr;
          }
        }
        const totalMs = Date.now() - tTts;
        voiceTrace.logTts({ turnId, chunkIndex, surface, requested: voice, out, text, totalMs, recovered });
        recordVoiceTtsJournal({ ok: true, turnId, chunkIndex, surface, engine: 'supertonic-3', synthesisSource, preset, voice: out.voice, recovered, chars: String(text || '').length, synthMs: out.ms, fxMs: out.fxMs || 0, totalMs });
        let env = null;
        try { env = computeEnvelope(out.audio, { frameMs: 40 }); } catch {}
        return {
          wavBase64: out.audio.toString('base64'),
          engine: 'supertonic-3',
          voice: out.voice,
          preset,
          synthesisSource,
          turnId,
          chunkIndex,
          recovered,
          loggedTurnTrace: true,
          pitchSemitones: pitch,
          style,
          synthMs: out.ms,
          fxMs: out.fxMs || 0,
          durationMs: env ? Math.round(env.durationMs) : null,
          envelope: env ? { frameMs: env.frameMs, frames: env.frames } : null,
        };
      },
    };
    // WS3: Voice router retained for provider/auto STT; BRIEF-VOICE3 locks Damar's spoken TTS output strictly to local Supertonic M1..M5.
    const voiceRouter = require('./voice-provider.cjs').createVoiceRouter({
      localTts: localVoiceTts,
      localStt: localVoiceStt,
      registry,
      getSettings: () => coreSettings.voice().voice || {},
      computeEnvelope,
    });
    const voiceTts = localVoiceTts;
    const voiceStt = voiceRouter.stt;
    const mcpManager = require('./mcp-manager.cjs').createMcpManager({ getSessions: () => r9.sessions, turns, workRoot: process.env.DAMAR_USER_USERPROFILE || require('node:os').homedir(), activityJournal });
    const coreMcp = require('./core-mcp.cjs').createCoreMcpServer({
      dataRoot: DATA_ROOT,
      scratch: SCRATCH,
      port: PORT,
      installRoot: INSTALL_ROOT,
      copyRoot,
      activityJournal,
      manager: mcpManager,
    });
    mcpHubRef.hub = coreMcp.hub;
    if (werkudaraReview) { const wt = setInterval(() => { werkudaraReview.reviewNow().catch(() => {}); }, 5 * 60 * 1000); wt.unref?.(); }
    const mcpProductivity = require('./mcp-productivity.cjs').createMcpProductivityBinding({
      copyRoot,
      installRoot: INSTALL_ROOT,
      dataDir: path.join(path.dirname(settingsFile), 'mcp-productivity'),
      stateFile: path.join(path.dirname(settingsFile), 'mcp-productivity', 'state.json'),
    });
    const cyberBinding = require('./cyber.cjs').createCyberBinding({ installRoot: INSTALL_ROOT });
    let latestCyberPosture = null;
    const refreshCyberCache = () => cyberBinding.daemonPosture().then(p => { if (p && typeof p === 'object') latestCyberPosture = p; }).catch(() => {});
    refreshCyberCache();
    councilEngine = councilMod.createCouncilEngine({
      activityJournal,
      cyberProvider: () => latestCyberPosture,
      team,
      settings: coreSettings,
      proposalsFile: path.join(path.dirname(settingsFile), 'council-proposals.jsonl'),
      projectsFile: path.join(path.dirname(settingsFile), 'council-projects.jsonl'),
      stateFile: path.join(path.dirname(settingsFile), 'council-state.json'),
      appendDurable: require('./r9-routes.cjs').appendDurable,
      readJsonl: require('./r9-routes.cjs').readJsonl,
      isProtectedRoot: p => isProtected(p, PROTECTED),
      defaultRoot: INSTALL_ROOT,
    });
    cyberBinding.setPatrolEnabled(coreSettings.automation().werkudaraPatrol).catch(() => {});
    const councilTimer = setInterval(() => { if (!coreSettings.automation().councilAuto) return; refreshCyberCache().finally(() => { try { councilEngine.tickAutonomous(); } catch {} }); }, 2 * 60 * 1000);
    councilTimer.unref?.();
    r9 = require('./r9-routes.cjs').createR9Routes({
      directory, discussionsFile, credentials: runtime.credentials, hub, registry, turns, checkpoints, settings: coreSettings, restoreNotice, modelGrants, providerAdmin, team, council: councilEngine, media: mediaSession, oauthLogin, onboardingChat, voiceTts, voiceStt, skillCatalog, mcpProductivity, activityJournal, werkudaraReview, keyStore,
      // Tahap 0: sabotage test hooks (PRE-04) and workspace access for delegated sub-agents (Bagian 8).
      sabotage, toolContexts: discussionToolContexts, turnContext: require('./agent-turns.cjs').turnContext, subagentTools: require('./workspace-tools.cjs').SUBAGENT_WORKSPACE_TOOLS,
      parallelRuns: Number(process.env.DAMAR_PANDAWA_PARALLEL || 3),
      // Damar Cyber binding (F9): read-only DCD posture projection from the
      // canonical daemon (the single detection-engine owner). Composition
      // only; the engine itself is never composed here.
      cyber: cyberBinding,
      cyberActions: require('./cyber-actions.cjs').createCyberActions({
        root: fixturesEnabled ? path.join(directory, 'cyber-actions') : path.join(path.dirname(settingsFile), 'cyber-actions'),
      }),
      // Otomasi binding (F10): read-only status projection of the daemon's
      // single automation service (the daily WhatsApp brief). Composition
      // only; the service itself is never composed here.
      otomasi: require('./otomasi.cjs').createOtomasiBinding({ installRoot: INSTALL_ROOT }),
      // Finance organ: profile-scoped local ledger beside the Owner settings.
      finance: require('./finance.cjs').createFinanceLedger({ file: fixturesEnabled ? path.join(directory, 'finance-ledger.json') : path.join(SCRATCH, 'profile', 'finance-ledger.json') }),
      // Norma constitution: Owner-adjustable CRUD, persisted profile copy
      // seeded from the ratified constitution; same file the cognition
      // layer reads each turn, so Control edits apply on the next turn.
      norma: require('./cognition-v5/norma-store.cjs').createNormaStore(),
      // Core-owned MCP server (Fondasi24 WS1): single source of truth on port 29623 (/mcp),
      // using persistent MCP token stored in the main data root.
      mcpWorkers: require('./mcp-workers.cjs').createMcpWorkersBinding({ installRoot: INSTALL_ROOT, coreMcp }),
      // Pusat Kapabilitas binding: guided Add flows over the canonical MCP
      // registry + client manager, the canonical plugin loader, and the
      // profile skills directory. Composition only; those owners stay single.
      kapabilitas: require('./kapabilitas.cjs').createKapabilitasBinding({ copyRoot, settingsFile, settings: coreSettings, skillCatalog }),
      mataDewa: require('../mata-dewa/index.cjs').createMataDewa({ proactiveAutostart: true, settings: coreSettings, keyStore, cacheFile: path.join(directory, 'mata-dewa-cache.json'), profileDir: path.join(path.dirname(settingsFile), 'mata-dewa'), python, alprDir: path.join(SCRATCH, 'alpr'), // installed: %LOCALAPPDATA%\DAMAR\alpr
        dinov3Dir: path.join(SCRATCH, 'dinov3'), // installed: %LOCALAPPDATA%\DAMAR\dinov3 (DINOv3 change-detection engine, ALPR pattern)
        // VLM verification for DINOv3 change candidates: bounded vision completions through the provider router;
        // only a confirmed verdict lets an imagery-change alert fire (the engine proposes, DAMAR disposes).
        imageryVerifier: require('./imagery-verify.cjs').createImageryVerifier({ registry, router: providerRouter }).verify,
        // ALPR watchlist hits join the redacted activity feed (requester: camera label only; owner: plate in `detail`).
        onAlert: a => turns.noteActivity({ kind: 'alert', source: 'mata-dewa', label: String(a.cameraName).slice(0, 40) + ' · watchlist match', detail: a.plate }),
        // Proactive Mata Dewa alerts join the same activity feed, so the Notch
        // reacts to them exactly like ALPR hits (label carries the key point;
        // the full composed message rides in `detail` for the Owner surfaces).
        notchChannel: { send: async (alert) => { turns.noteActivity({ kind: 'alert', source: 'mata-dewa', label: String(alert.message || 'Peringatan Mata Dewa').slice(0, 80), detail: String(alert.message || '').slice(0, 300) }); } } }),
      lifecycle: lifecycleBridge, jobSnapshot: () => {
        try {
          const state = JSON.parse(fs.readFileSync(path.join(directory, 'jobs.json'), 'utf8'));
          if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
          return { jobs: Array.isArray(state.jobs) ? state.jobs : [], plans: Array.isArray(state.plans) ? state.plans : null };
        } catch { return null; }
      },
      budget: liveBudget,
      memory: { store: projectMemory, validRoot: r => typeof r === 'string' && path.isAbsolute(r) && fs.existsSync(r) && fs.statSync(r).isDirectory() && !isProtected(r, PROTECTED) },
      sandbox: () => ({ workspace: 'the directory DAMAR was launched from', protectedRoots: PROTECTED.length + ' protected locations + the Owner profile, Windows and Program Files',
        writes: 'one file per approved request, through the separate writer process (no links, no junctions, no hard links)',
        commands: ['node --test [files] | --check <file> | <file.js> [args] | -e|-p <code> | --version', 'python -m pytest|py_compile|unittest | <file.py> [args] | -c <code> | --version', 'time limit ' + (require('./workspace-tools.cjs').RUN_MS / 1000) + ' s; npm/npx/pip/git/cmd/pwsh go through workspace_shell'],
        containment: python ? 'No-capability Windows AppContainer inside a Job Object (32 processes, 1 GiB); on medium-integrity workspaces/interpreters without WRITE_DAC, honest fallback to Windows Job Object + UI restrictions + allowlist/anti-reparse writer (reported via containment: job-object-fallback)' : 'UNAVAILABLE: commands refused (python not found)',
        computerUse: python ? 'Core-owned desktop broker (screen capture, input, browser automation): every target asks the Owner, operations are serialized and instantly stoppable via computer_use_stop; agent subprocesses keep zero desktop access' : 'UNAVAILABLE (python not found)',
        network: 'DENIED by AppContainer for agent commands and file writer (job-object-fallback enforces Job Object + UI restrictions + allowlist)',
        approvals: 'Authority Gate mode (' + require('./agent-turns.cjs').gateMode(coreSettings.autonomy()) + '): Mandat asks only for credentials/deletions/outbound/payments/computer-use; Tanya asks every consequential call; Nonaktif logs automatically without card' }),
      canonicalUsageToday: () => { try { return usageService.today(); } catch { return null; } },
    });
    const server = runtime.server;
    const original = bootOriginal;
    const control = require('../control/serve.cjs'); // DAMAR Control static files (non-secret; data stays behind r9/console auth)
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const oauthCb = url.pathname.match(/^\/oauth\/([a-z0-9-]+)\/callback$/);
      if (oauthCb) return oauthLogin.handleCallbackHttp(req, res, url, oauthCb[1]);
      const mcpProdCb = url.pathname.match(/^\/oauth\/mcp-productivity\/([a-z0-9-]+)\/callback$/);
      if (mcpProdCb) return mcpProductivity.handleCallbackHttp(req, res, url, mcpProdCb[1]);
      if (url.pathname === '/mcp' || url.pathname === '/mcp/health') {
        coreMcp.handleHttp(req, res, url).catch(() => { if (!res.headersSent) { res.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: false, error: 'MCP_ERROR' })); } });
        return;
      }
    if (control.isControlPath(url.pathname)) return control.serveControl(req, res, url);
      if (LEGACY_UI.test(url.pathname)) return retired(res);
      const ours = url.pathname.startsWith('/api/v1/console') || url.pathname.startsWith('/api/r9/');
      if (!ours) { for (const l of original) l.call(server, req, res); return; }
      const host = `127.0.0.1:${req.socket.localPort}`;
      const send = (status, error) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ success: false, error })); };
      if (req.socket.localAddress !== '127.0.0.1' || req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`) || req.headers['sec-fetch-site'] === 'cross-site') return send(403, 'ORIGIN_DENIED');
      // Same-origin loopback Control session recovery (Workstream 3): allows an already-open DAMAR Control tab
      // whose in-memory token was rejected with 401 after a Core session rotation to recover fresh in-memory
      // credentials without writing tokens to disk. Guards are at least as strict as launch.cjs: loopback only,
      // exact Host & Origin match, custom header, Sec-Fetch-Site same-origin when present, POST only, no-store.
      if (url.pathname === '/api/r9/control/session-recover') {
        if (req.method !== 'POST') return send(405, 'METHOD_NOT_ALLOWED');
        const remote = req.socket.remoteAddress;
        const loopbackPeer = remote === '127.0.0.1' || remote === '::ffff:127.0.0.1';
        const secFetch = req.headers['sec-fetch-site'];
        if (!loopbackPeer || req.headers.origin !== `http://${host}` || req.headers['x-damar-control-recover'] !== '1' || (secFetch && secFetch !== 'same-origin')) {
          return send(403, 'CONTROL_RECOVER_ORIGIN_DENIED');
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ success: true, data: { owner: runtime.credentials.owner, console: process.env.DAMAR_TOKEN } }));
      }
      if (url.pathname.startsWith('/api/r9/')) {
        if (url.pathname.startsWith('/api/r9/voice/')) { req.setTimeout(70000); res.setTimeout(70000); }
        r9(req, res, url).catch(() => { if (!res.headersSent) send(503, 'R9_UNAVAILABLE'); });
        return;
      }
      if (url.pathname === '/api/v1/console/mcp/productivity/health' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ success: true, data: mcpProductivity.healthSummary() }));
      }
      const pathMounts = MOUNT_PATTERNS.filter(m => m.pattern.test(url.pathname));
      const patternMount = pathMounts.find(m => m.method === req.method);
      if ((!READ_ROUTES.includes(url.pathname) && !pathMounts.length) || (url.search && !(patternMount && patternMount.query))) return send(404, 'ROUTE_NOT_MOUNTED_IN_ISOLATED_CORE');
      if (!pathMounts.length && req.method !== 'GET') return send(405, 'READ_ONLY_ROUTE');
      if (pathMounts.length && !patternMount) return send(404, 'ROUTE_NOT_MOUNTED_IN_ISOLATED_CORE');
      // Memory-entry writes carry Owner authority decided at this front door
      // (see memoryEntriesGate); the canonical app is then reached with the
      // console token it knows. Every other route is forwarded untouched.
      const memGate = memoryEntriesGate(req.method, url.pathname, req.headers.authorization, runtime.credentials.owner, process.env.DAMAR_TOKEN);
      if (!memGate.ok) return send(403, memGate.error);
      if (memGate.authorization !== undefined) req.headers.authorization = memGate.authorization;
      app(req, res);
    });
    // The embedded app does not run src/server.js. Own its admission lifecycle here.
    consoleLifecycle = require(path.join(copyRoot, 'src/serverLifecycle.js'));
    consoleLifecycle.transitionLifecycle(consoleLifecycle.LIFECYCLE_STATES.RUNNING);
    const info = { address: runtime.address, readRoutes: READ_ROUTES, canonicalFiles: copy.length, snapshotAggregate: snapshotManifest.src.aggregate, providers: Object.keys(providers), pid: process.pid, resumed: resume, recovered };
    fs.writeFileSync(path.join(directory, 'core-host.json'), JSON.stringify(info));
    console.log(JSON.stringify({ status: 'READY', ...info, directory, readRoutes: READ_ROUTES.length, supervisor: 'OFF', liveInference: false }));
    lifecycleBridge.ready();
    // Pre-warm local Supertonic TTS service, skill registry index, and async provider catalog sync after READY.
    shutdownCatalogSync = () => { registry.stopCatalogSync(); oauthLogin.stopAutoRefresh?.(); };
    setImmediate(() => {
      try {
        if (typeof skillCatalog.warmIndexAsync === 'function') skillCatalog.warmIndexAsync().catch(() => {});
        else skillCatalog.warmIndex();
      } catch {}
    });
    if (process.env.DAMAR_CORE_TEST_FIXTURES !== '1') {
      setImmediate(() => {
        try { voiceEngines.ensureSupertonicServer?.().catch(() => {}); } catch {}
        try { localVoiceStt.warm?.().catch(() => {}); } catch {}
      });
      registry.startCatalogSync();
      oauthLogin.startAutoRefresh?.();
    }
    process.on('exit', () => { try { fs.writeFileSync(path.join(directory, 'egress-denied.json'), JSON.stringify({ count: egressDenied.length, denied: egressDenied.slice(0, 64) })); } catch {} });
  } catch (error) { await runtime.stop(); for (const p of Object.values(providers)) await p.close().catch(() => {}); throw error; }
  // Running agent turns end INTERRUPTED (CORE_STOPPED, resumable with /continue) before the providers close.
  const releaseGrants = () => { try { const r = sandboxLifecycle?.release(); if (r) fs.writeFileSync(path.join(directory, 'sandbox-release.json'), JSON.stringify({ t: new Date().toISOString(), ...r })); } catch {} sandboxLifecycle = null; };
  const stopVoice = () => {
    try { localVoiceStt?.close?.(); } catch {}
    try { activeVoiceEngines?.stopSupertonicServers?.(); } catch {}
    try { require(path.join(directory, 'canonical/src/voice/local/engines.js')).stopSupertonicServers?.(); } catch {}
  };
  process.on('exit', releaseGrants);
  process.on('exit', () => require('./computer-use.cjs').closeBrowser());
  process.on('exit', stopVoice);
  let stopping;
  const closeServerSockets = () => { try { runtime.server?.closeIdleConnections?.(); runtime.server?.closeAllConnections?.(); } catch {} };
  const stop = () => stopping ||= Promise.resolve().then(() => {
    consoleLifecycle.transitionLifecycle(consoleLifecycle.LIFECYCLE_STATES.SHUTTING_DOWN);
    return shutdownTurns().catch(() => {});
  })
    .then(() => { try { shutdownCatalogSync(); } catch {} })
    .then(() => shutdownGateway().catch(() => {}))
    .then(() => { stopVoice(); releaseGrants(); closeServerSockets(); })
    .then(() => runtime.stop())
    .then(() => consoleLifecycle.transitionLifecycle(consoleLifecycle.LIFECYCLE_STATES.STOPPED))
    .then(() => Promise.all(Object.values(providers).map(p => p.close())))
    .then(() => { if (process.connected) process.disconnect(); setTimeout(() => process.exit(0), 120); });
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  process.on('message', m => { if (m?.type === 'R7R3_STOP') stop(); });
  process.once('disconnect', stop); // launcher died: never leave an orphaned authority.
}

// Temuan 11: deterministic restore fallback candidate selection across multiple granted connections.
const FALLBACK_TRIGGER_ERRORS = new Set([
  'MODEL_NOT_OFFERED_BY_PROVIDER',
  'PROVIDER_AUTH_REQUIRED',
  'PROVIDER_UNREACHABLE',
  'PROVIDER_METADATA_TIMEOUT',
]);

function selectRestoreFallbackCandidate(candidates, sel, { fallbackOrder = [], usageRows = [] } = {}) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  if (candidates.length === 1) return candidates[0];
  // 1. Prefer the stored provider itself if it is still granted (and not failing auth/unreachable)
  const storedId = sel?.provider || null;
  const same = storedId ? candidates.find(p => p.id === storedId) : null;
  if (same && sel?.preferOther !== true) return same;
  const pool = sel?.preferOther ? candidates.filter(p => p.id !== storedId) : candidates;
  const effective = pool.length ? pool : candidates;
  // 2. Explicit configured fallback order (providerFallbackOrder)
  if (Array.isArray(fallbackOrder) && fallbackOrder.length) {
    for (const id of fallbackOrder) {
      const hit = effective.find(p => p.id === id);
      if (hit) return hit;
    }
  }
  // 3. Most recently settled connection from usage ledger
  if (Array.isArray(usageRows) && usageRows.length) {
    for (let i = usageRows.length - 1; i >= 0; i--) {
      const r = usageRows[i];
      if (r && r.event === 'SETTLED' && r.provider) {
        const hit = effective.find(p => p.id === r.provider);
        if (hit) return hit;
      }
    }
  }
  // 4. Deterministic fallback: prefer executable, then lexicographical by id
  const sorted = [...effective].sort((a, b) => (Number(!!b.executable) - Number(!!a.executable)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted[0] || null;
}

if (require.main === module) {
  const directory = process.argv[2] && path.resolve(process.argv[2]);
  const resume = process.argv.includes('--resume');
  const from = process.argv.indexOf('--recover-from');
  const recoverFrom = from > 0 ? process.argv[from + 1] : null;
  const run = process.env.DAMAR_CORE_HOST_CHILD === '1' ? child(directory, resume, process.argv.includes('--recovered')) : Promise.resolve().then(() => parent(directory, resume, recoverFrom));
  run.catch(error => { console.error(error.code === 'EADDRINUSE' ? 'CORE_ENDPOINT_IN_USE_NOT_TOUCHED' : (error.code || error.message)); process.exitCode = 1; if (process.connected) process.disconnect(); }); // startup failure: release the IPC channel so the process exits
}
module.exports = { READ_ROUTES, MOUNT_PATTERNS, cleanEnvironment, insideScratch, hashTree, installEgressGuard, selectRestoreFallbackCandidate, FALLBACK_TRIGGER_ERRORS, memoryEntriesGate, ensureNormalPriority };
