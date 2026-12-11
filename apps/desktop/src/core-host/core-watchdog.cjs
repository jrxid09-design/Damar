'use strict';
// DAMAR Core Watchdog: self-healing supervisor policy + lightweight loopback HTTP health probe.
// Pure Node (no extra dependencies). Enforces:
// - Tiered restart backoff: 1s, 3s, 10s, max 30s; resets after 60s of stable READY uptime.
// - Circuit breaker: 5 consecutive failures within 5 minutes pauses rapid retries and retries once every 5 minutes.
// - Periodic health check: every 15s on 127.0.0.1:<port>; 5 consecutive misses (8s probe
//   timeout each, plus a fresh confirmation probe before any kill) kills ONLY supervisor-owned
//   PIDs. A Core that is merely slow under load (event loop blocked 0.4-2s per poll) answers
//   within the 8s timeout and is never killed; only a truly dead Core is recovered.
// - Port conflict safety: if another Core already answers HTTP on the port, treat as healthy and never spawn/kill.
// - Shutdown & AUDIT5-001 fixture isolation guards: never restart during intentional shutdown or unsafe fixture mode.
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const BACKOFF_STEPS_MS = Object.freeze([1000, 3000, 10000, 30000]);
const STABLE_RESET_MS = 60 * 1000;
const CIRCUIT_MAX_FAILURES = 5;
const CIRCUIT_WINDOW_MS = 5 * 60 * 1000;
const CIRCUIT_RETRY_MS = 5 * 60 * 1000;
const HEALTH_INTERVAL_MS = 15 * 1000;
// COREFIX: 3s timeout + 3 misses killed a live-but-slow Core (the journal full-parse blocked the
// event loop for 0.4-2s per poll; three ECONNRESET/TIMEOUT misses in 45s triggered kills at
// 16:23/16:29/16:30 WIB on 2026-12-11). A slow-but-alive Core must survive; only a dead one dies.
const HEALTH_TIMEOUT_MS = 8 * 1000;
const HEALTH_MAX_MISSES = 5;
// Before any kill, one fresh confirmation probe with a longer timeout: a Core that answers it is
// slow, not dead, and is left running (misses reset; it will be re-checked next interval).
const KILL_CONFIRM_TIMEOUT_MS = 10 * 1000;
const STARTUP_GRACE_MS = 45 * 1000;

function prodDataRoot(env = process.env) {
  const base = env.DAMAR_USER_LOCALAPPDATA || env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.resolve(base, 'DAMAR').toLowerCase();
}

// AUDIT5-001: fixture mode must never spawn Core against the production data root (or an unset root).
function isFixturesBlockedOnProdRoot(env = process.env) {
  if (env.DAMAR_CORE_TEST_FIXTURES !== '1') return false;
  const effective = env.DAMAR_DATA_ROOT && path.isAbsolute(env.DAMAR_DATA_ROOT)
    ? path.resolve(env.DAMAR_DATA_ROOT).toLowerCase()
    : null;
  return !effective || effective === prodDataRoot(env);
}

// Lightweight HTTP probe on loopback: any HTTP status (401/200/503/404) proves the Core HTTP server
// event loop is alive and answering on the port, without needing credentials.
function probeCorePort({ host = '127.0.0.1', port = 29623, reqPath = '/api/r9/lifecycle', timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    let settled = false;
    const done = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let req;
    try {
      req = http.request({ host, port, path: reqPath, method: 'GET', timeout: timeoutMs, headers: { connection: 'close' } }, res => {
        const statusCode = res.statusCode || 0;
        res.resume();
        res.destroy();
        done(statusCode > 0 ? { ok: true, statusCode } : { ok: false, reason: 'EMPTY_HTTP_STATUS' });
      });
    } catch (err) {
      done({ ok: false, reason: err?.code || err?.message || 'PROBE_INIT_ERROR' });
      return;
    }
    req.on('timeout', () => {
      req.destroy();
      done({ ok: false, reason: 'TIMEOUT' });
    });
    req.on('error', err => {
      done({ ok: false, reason: err?.code || err?.message || 'PROBE_ERROR' });
    });
    req.end();
  });
}

function createCoreWatchdog({
  port = 29623,
  env = process.env,
  backoffStepsMs = BACKOFF_STEPS_MS,
  stableResetMs = STABLE_RESET_MS,
  circuitMaxFailures = CIRCUIT_MAX_FAILURES,
  circuitWindowMs = CIRCUIT_WINDOW_MS,
  circuitRetryMs = CIRCUIT_RETRY_MS,
  healthIntervalMs = HEALTH_INTERVAL_MS,
  healthMaxMisses = HEALTH_MAX_MISSES,
  startupGraceMs = STARTUP_GRACE_MS,
  killConfirmTimeoutMs = KILL_CONFIRM_TIMEOUT_MS,
  killConfirmProbe = () => probeCorePort({ port, timeoutMs: killConfirmTimeoutMs }),
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  probePort = () => probeCorePort({ port }),
  spawnCore,
  killOwnedPids,
  isStopRequested = () => false,
  onLog = line => console.log(line),
} = {}) {
  if (typeof spawnCore !== 'function') throw Error('WATCHDOG_SPAWN_CORE_REQUIRED');
  let shuttingDown = false;
  let stopped = false;
  let activeChild = null;
  let ready = false;
  let startedAt = 0;
  let readyAt = 0;
  let externalHealthy = false;
  let consecutiveFailures = 0;
  let failureTimestamps = [];
  let circuitOpen = false;
  let lastError = null;
  let missedHealthChecks = 0;
  let restartTimer = null;
  let stabilityTimer = null;
  let healthTimer = null;
  let spawning = false;
  const ownedPids = new Set();

  function log(level, msg) {
    try { onLog(`${new Date(now()).toISOString()} [core-watchdog] ${level} ${msg}`); } catch {}
  }

  function clearStabilityTimer() {
    if (stabilityTimer) { clearTimer(stabilityTimer); stabilityTimer = null; }
  }

  function clearRestartTimer() {
    if (restartTimer) { clearTimer(restartTimer); restartTimer = null; }
  }

  function clearHealthTimer() {
    if (healthTimer) { clearIntervalFn(healthTimer); healthTimer = null; }
  }

  function computeNextDelay(ts = now()) {
    failureTimestamps = failureTimestamps.filter(t => ts - t < circuitWindowMs);
    if (circuitOpen || (consecutiveFailures >= circuitMaxFailures && failureTimestamps.length >= circuitMaxFailures)) {
      return { delayMs: circuitRetryMs, circuitOpen: true };
    }
    const idx = Math.min(Math.max(0, consecutiveFailures - 1), backoffStepsMs.length - 1);
    return { delayMs: backoffStepsMs[idx], circuitOpen: false };
  }

  function scheduleRestart(reasonLabel, code, signal, errMsg) {
    if (shuttingDown || stopped || isStopRequested()) return { restarted: false, reason: 'shutdown' };
    const ts = now();
    consecutiveFailures += 1;
    failureTimestamps.push(ts);
    lastError = errMsg || (signal ? `SIGNAL_${signal}` : `EXIT_${code ?? 'null'}`);
    const decision = computeNextDelay(ts);
    circuitOpen = decision.circuitOpen;
    if (circuitOpen) {
      log('ERROR', `${reasonLabel} (code=${code ?? 'null'}, signal=${signal || 'none'}, lastError=${lastError}). Circuit breaker tripped after ${failureTimestamps.length} failures within ${Math.round(circuitWindowMs / 60000)}m; retrying once every ${Math.round(decision.delayMs / 60000)}m.`);
    } else {
      log('WARN', `${reasonLabel} (code=${code ?? 'null'}, signal=${signal || 'none'}, attempt=${consecutiveFailures}); scheduling restart in ${Math.round(decision.delayMs / 1000)}s.`);
    }
    clearRestartTimer();
    restartTimer = setTimer(() => {
      restartTimer = null;
      ensureRunning('restart-backoff').catch(() => {});
    }, decision.delayMs);
    restartTimer?.unref?.();
    return { restarted: true, delayMs: decision.delayMs, circuitOpen, consecutiveFailures };
  }

  async function ensureRunning(reason = 'ensure') {
    if (shuttingDown || stopped || isStopRequested()) return { action: 'skip-shutdown' };
    if (isFixturesBlockedOnProdRoot(env)) {
      lastError = 'FIXTURES_REQUIRE_ISOLATED_TEST_ENVIRONMENT';
      log('ERROR', 'Refusing to spawn Core: FIXTURES_REQUIRE_ISOLATED_TEST_ENVIRONMENT (AUDIT5-001).');
      return { action: 'blocked-fixtures', error: lastError };
    }
    if (activeChild || spawning) return { action: 'already-owned' };
    clearRestartTimer();
    spawning = true;
    try {
      const probe = await probePort();
      if (shuttingDown || stopped || isStopRequested()) return { action: 'skip-shutdown' };
      if (probe && probe.ok) {
        if (!externalHealthy) {
          externalHealthy = true;
          log('INFO', `Port 127.0.0.1:${port} is already served by a live Core (HTTP ${probe.statusCode}); skipping duplicate spawn.`);
        }
        missedHealthChecks = 0;
        return { action: 'external-healthy', statusCode: probe.statusCode };
      }
      externalHealthy = false;
      const handle = spawnCore({ reason, attempt: consecutiveFailures + 1 });
      if (!handle) {
        spawning = false;
        scheduleRestart('Core spawn returned no child handle', 1, null, 'SPAWN_EMPTY');
        return { action: 'spawn-failed' };
      }
      activeChild = handle;
      ready = false;
      startedAt = now();
      readyAt = 0;
      missedHealthChecks = 0;
      ownedPids.clear();
      if (Number.isInteger(handle.pid) && handle.pid > 0) ownedPids.add(handle.pid);
      log('INFO', `Core spawned (reason=${reason}, pid=${handle.pid ?? 'unknown'}, attempt=${consecutiveFailures + 1}).`);
      return { action: 'spawned', pid: handle.pid ?? null };
    } catch (err) {
      const msg = err?.code || err?.message || 'SPAWN_FAILED';
      if (msg === 'FIXTURES_REQUIRE_ISOLATED_TEST_ENVIRONMENT') {
        lastError = msg;
        log('ERROR', `Core spawn blocked by AUDIT5-001: ${msg}`);
        return { action: 'blocked-fixtures', error: msg };
      }
      spawning = false;
      scheduleRestart('Core spawn threw an error', 1, null, msg);
      return { action: 'spawn-failed', error: msg };
    } finally {
      spawning = false;
    }
  }

  function registerOwnedPid(pid) {
    if (!activeChild) return false;
    if (!Number.isInteger(pid) || pid <= 0) return false;
    ownedPids.add(pid);
    return true;
  }

  function onReady() {
    if (!activeChild || shuttingDown || stopped) return;
    ready = true;
    readyAt = now();
    missedHealthChecks = 0;
    clearStabilityTimer();
    stabilityTimer = setTimer(() => {
      stabilityTimer = null;
      if (!activeChild || !ready || shuttingDown || stopped) return;
      if (consecutiveFailures > 0 || circuitOpen || failureTimestamps.length > 0) {
        log('INFO', `Core stable for ${Math.round(stableResetMs / 1000)}s; resetting backoff and failure counters.`);
      }
      consecutiveFailures = 0;
      failureTimestamps = [];
      circuitOpen = false;
      lastError = null;
    }, stableResetMs);
    stabilityTimer?.unref?.();
  }

  function onChildExit({ code = null, signal = null, error = null } = {}) {
    clearStabilityTimer();
    activeChild = null;
    ready = false;
    missedHealthChecks = 0;
    ownedPids.clear();
    if (shuttingDown || stopped || isStopRequested()) {
      log('INFO', `Core exited during intentional stop (code=${code ?? 'null'}, signal=${signal || 'none'}); no restart scheduled.`);
      return { restarted: false, reason: 'shutdown' };
    }
    return scheduleRestart('Core exited unexpectedly', code, signal, error);
  }

  async function runHealthCheck() {
    if (shuttingDown || stopped || isStopRequested()) return { status: 'shutdown' };
    if (spawning) return { status: 'spawning' };
    if (!activeChild) {
      const probe = await probePort();
      if (shuttingDown || stopped || isStopRequested()) return { status: 'shutdown' };
      if (probe && probe.ok) {
        clearRestartTimer();
        if (!externalHealthy) {
          externalHealthy = true;
          log('INFO', `External Core detected healthy on 127.0.0.1:${port} (HTTP ${probe.statusCode}); standing by without duplicate spawn.`);
        }
        return { status: 'external-healthy', statusCode: probe.statusCode };
      }
      if (restartTimer) return { status: 'waiting-backoff' };
      if (externalHealthy) {
        externalHealthy = false;
        log('WARN', `External Core on 127.0.0.1:${port} stopped answering; starting managed Core.`);
      }
      const res = await ensureRunning('health-missing-core');
      return { status: 'starting-missing', result: res };
    }
    const probe = await probePort();
    if (shuttingDown || stopped || !activeChild) return { status: 'changed' };
    if (probe && probe.ok) {
      missedHealthChecks = 0;
      return { status: 'healthy', statusCode: probe.statusCode };
    }
    if (!ready && (now() - startedAt) < startupGraceMs) {
      return { status: 'starting-grace' };
    }
    missedHealthChecks += 1;
    log('WARN', `Core health check missed (${missedHealthChecks}/${healthMaxMisses}, reason=${probe?.reason || 'no-response'}, pid=${activeChild.pid ?? 'unknown'}).`);
    if (missedHealthChecks >= healthMaxMisses) {
      // Double confirmation before any kill: one fresh probe with a longer timeout. A Core that
      // answers it is slow under load, not dead; killing it would rotate the session and strand
      // the presence bridge (the exact incident this policy now prevents).
      const confirm = await killConfirmProbe();
      if (shuttingDown || stopped || !activeChild) return { status: 'changed' };
      if (confirm && confirm.ok) {
        missedHealthChecks = 0;
        log('WARN', `Core answered the kill-confirmation probe (HTTP ${confirm.statusCode}) after ${healthMaxMisses} slow checks; treated as slow-not-dead, leaving it running.`);
        return { status: 'slow-but-alive', statusCode: confirm.statusCode };
      }
      const pids = [...ownedPids];
      const targetChild = activeChild;
      missedHealthChecks = 0;
      log('ERROR', `Core unresponsive for ${healthMaxMisses} consecutive health checks and the kill-confirmation probe also failed (reason=${confirm?.reason || 'no-response'}); terminating owned PID(s) [${pids.join(', ')}] for restart.`);
      if (typeof killOwnedPids === 'function') {
        try { await killOwnedPids(pids, targetChild); } catch {}
      }
      return { status: 'killed-unresponsive', pids };
    }
    return { status: 'unhealthy', misses: missedHealthChecks };
  }

  function start() {
    if (stopped || shuttingDown) return Promise.resolve({ action: 'skip-shutdown' });
    clearHealthTimer();
    healthTimer = setIntervalFn(() => { runHealthCheck().catch(() => {}); }, healthIntervalMs);
    healthTimer?.unref?.();
    return ensureRunning('initial-start');
  }

  function requestShutdown() {
    shuttingDown = true;
    clearRestartTimer();
    clearStabilityTimer();
    clearHealthTimer();
  }

  function stop() {
    stopped = true;
    requestShutdown();
  }

  function snapshot() {
    return {
      shuttingDown,
      stopped,
      ready,
      startedAt,
      readyAt,
      externalHealthy,
      consecutiveFailures,
      failureWindowCount: failureTimestamps.length,
      circuitOpen,
      lastError,
      missedHealthChecks,
      ownedPids: [...ownedPids],
      hasRestartTimer: Boolean(restartTimer),
      hasActiveChild: Boolean(activeChild),
    };
  }

  return {
    start,
    stop,
    requestShutdown,
    ensureRunning,
    registerOwnedPid,
    onReady,
    onChildExit,
    runHealthCheck,
    computeNextDelay,
    snapshot,
  };
}

module.exports = {
  BACKOFF_STEPS_MS,
  STABLE_RESET_MS,
  CIRCUIT_MAX_FAILURES,
  CIRCUIT_WINDOW_MS,
  CIRCUIT_RETRY_MS,
  HEALTH_INTERVAL_MS,
  HEALTH_TIMEOUT_MS,
  HEALTH_MAX_MISSES,
  KILL_CONFIRM_TIMEOUT_MS,
  STARTUP_GRACE_MS,
  prodDataRoot,
  isFixturesBlockedOnProdRoot,
  probeCorePort,
  createCoreWatchdog,
};
