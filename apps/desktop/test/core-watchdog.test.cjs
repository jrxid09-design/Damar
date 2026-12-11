'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');

const {
  BACKOFF_STEPS_MS,
  STABLE_RESET_MS,
  CIRCUIT_MAX_FAILURES,
  CIRCUIT_WINDOW_MS,
  CIRCUIT_RETRY_MS,
  HEALTH_INTERVAL_MS,
  HEALTH_MAX_MISSES,
  isFixturesBlockedOnProdRoot,
  probeCorePort,
  createCoreWatchdog,
} = require('../src/core-host/core-watchdog.cjs');
const hostPolicy = require('../src/presence/host-policy.cjs');

function createFakeClock(startMs = 1_700_000_000_000) {
  let current = startMs;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => current,
    advance(ms) { current += ms; },
    setTimer(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, delay, at: current + delay, kind: 'timeout' });
      return { id, unref() {} };
    },
    clearTimer(handle) {
      if (handle && timers.has(handle.id)) timers.delete(handle.id);
    },
    setIntervalFn(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, delay, at: current + delay, kind: 'interval' });
      return { id, unref() {} };
    },
    clearIntervalFn(handle) {
      if (handle && timers.has(handle.id)) timers.delete(handle.id);
    },
    fireDue() {
      const due = [...timers.entries()].filter(([, t]) => t.at <= current).sort((a, b) => a[1].at - b[1].at);
      for (const [id, t] of due) {
        if (!timers.has(id)) continue;
        if (t.kind === 'timeout') timers.delete(id);
        else t.at = current + t.delay;
        t.fn();
      }
    },
    pendingTimeouts: () => [...timers.values()].filter(t => t.kind === 'timeout'),
  };
}

test('core-watchdog: tiered backoff 1s -> 3s -> 10s -> 30s and reset after 60s stable READY', async () => {
  const clock = createFakeClock();
  const logs = [];
  let spawns = 0;
  const wd = createCoreWatchdog({
    port: 29623,
    env: {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    probePort: async () => ({ ok: false, reason: 'ECONNREFUSED' }),
    spawnCore: () => ({ pid: 4000 + (++spawns) }),
    onLog: line => logs.push(line),
  });

  await wd.start();
  assert.equal(spawns, 1);

  const delays = [];
  for (let i = 0; i < 4; i++) {
    const res = wd.onChildExit({ code: 1 });
    assert.equal(res.restarted, true);
    assert.equal(res.circuitOpen, false);
    delays.push(res.delayMs);
    clock.advance(res.delayMs);
    clock.fireDue();
    await new Promise(r => setImmediate(r));
  }
  assert.deepEqual(delays, [1000, 3000, 10000, 30000]);
  assert.equal(spawns, 5);
  assert.ok(logs.some(l => l.includes('code=1') && l.includes('scheduling restart in 1s')));

  // Core reaches READY and stays stable for 60s -> backoff resets to 1s.
  wd.onReady();
  clock.advance(STABLE_RESET_MS);
  clock.fireDue();
  assert.equal(wd.snapshot().consecutiveFailures, 0);
  const afterReset = wd.onChildExit({ code: 2 });
  assert.equal(afterReset.delayMs, BACKOFF_STEPS_MS[0]);
  wd.stop();
});

test('core-watchdog: circuit breaker opens on 5 failures within 5m and retries once every 5m', async () => {
  const clock = createFakeClock();
  const logs = [];
  let spawns = 0;
  const wd = createCoreWatchdog({
    port: 29623,
    env: {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    probePort: async () => ({ ok: false, reason: 'ECONNREFUSED' }),
    spawnCore: () => ({ pid: 5000 + (++spawns) }),
    onLog: line => logs.push(line),
  });

  await wd.start();
  for (let i = 1; i <= CIRCUIT_MAX_FAILURES; i++) {
    const res = wd.onChildExit({ code: 137, error: 'CRASH_' + i });
    if (i < CIRCUIT_MAX_FAILURES) {
      assert.equal(res.circuitOpen, false);
      clock.advance(res.delayMs);
      clock.fireDue();
      await new Promise(r => setImmediate(r));
    } else {
      assert.equal(res.circuitOpen, true);
      assert.equal(res.delayMs, CIRCUIT_RETRY_MS);
    }
  }
  assert.equal(wd.snapshot().circuitOpen, true);
  assert.ok(logs.some(l => l.includes('Circuit breaker tripped') && l.includes('CRASH_5')));

  // Advance 5m: one retry fires; if it fails again, still waits 5m (not rapid loop).
  const beforeRetrySpawns = spawns;
  clock.advance(CIRCUIT_RETRY_MS);
  clock.fireDue();
  await new Promise(r => setImmediate(r));
  assert.equal(spawns, beforeRetrySpawns + 1);
  const nextFail = wd.onChildExit({ code: 1, error: 'STILL_BROKEN' });
  assert.equal(nextFail.delayMs, CIRCUIT_RETRY_MS);
  assert.equal(nextFail.circuitOpen, true);
  assert.equal(CIRCUIT_WINDOW_MS, 5 * 60 * 1000);
  wd.stop();
});

test('core-watchdog: intentional shutdown or stop.request does NOT restart Core', async () => {
  const clock = createFakeClock();
  let stopRequested = false;
  let spawns = 0;
  const wd = createCoreWatchdog({
    port: 29623,
    env: {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    probePort: async () => ({ ok: false }),
    spawnCore: () => ({ pid: 6000 + (++spawns) }),
    isStopRequested: () => stopRequested,
    onLog: () => {},
  });

  await wd.start();
  assert.equal(spawns, 1);
  wd.requestShutdown();
  const res = wd.onChildExit({ code: 0 });
  assert.equal(res.restarted, false);
  assert.equal(res.reason, 'shutdown');
  assert.equal(clock.pendingTimeouts().length, 0);

  // Separate instance: stop.request file appears before exit.
  const wd2 = createCoreWatchdog({
    port: 29623,
    env: {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    probePort: async () => ({ ok: false }),
    spawnCore: () => ({ pid: 6100 + (++spawns) }),
    isStopRequested: () => stopRequested,
    onLog: () => {},
  });
  await wd2.start();
  stopRequested = true;
  const res2 = wd2.onChildExit({ code: 0 });
  assert.equal(res2.restarted, false);
  assert.equal(res2.reason, 'shutdown');
  wd2.stop();
});

test('core-watchdog: 5 consecutive health-check misses kill ONLY owned PIDs after a failed kill-confirmation probe', async () => {
  const clock = createFakeClock();
  let probeOk = true;
  let confirmOk = false;
  let spawns = 0;
  const killedBatches = [];
  const wd = createCoreWatchdog({
    port: 29623,
    env: {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    probePort: async () => (probeOk ? { ok: true, statusCode: 401 } : { ok: false, reason: 'TIMEOUT' }),
    killConfirmProbe: async () => (confirmOk ? { ok: true, statusCode: 401 } : { ok: false, reason: 'TIMEOUT' }),
    spawnCore: () => ({ pid: 7000 + (++spawns) }),
    killOwnedPids: async pids => { killedBatches.push(pids); },
    onLog: () => {},
  });

  // Initial start: port is free (probe false during initial spawn).
  probeOk = false;
  await wd.start();
  assert.equal(spawns, 1);
  wd.registerOwnedPid(7999); // grandchild core-host PID
  wd.onReady();

  // Healthy check resets misses.
  probeOk = true;
  assert.equal((await wd.runHealthCheck()).status, 'healthy');

  // HEALTH_MAX_MISSES consecutive failures, then a failed confirmation probe -> kill ONLY exact owned PIDs [7001, 7999].
  probeOk = false;
  for (let i = 1; i < HEALTH_MAX_MISSES; i++) {
    assert.equal((await wd.runHealthCheck()).status, 'unhealthy');
  }
  assert.equal(killedBatches.length, 0);
  const last = await wd.runHealthCheck();
  assert.equal(last.status, 'killed-unresponsive');
  assert.deepEqual(killedBatches, [[7001, 7999]]);
  assert.equal(HEALTH_INTERVAL_MS, 15000);
  assert.equal(HEALTH_MAX_MISSES, 5);
  wd.stop();
});

test('core-watchdog: a slow-but-alive Core answers the kill-confirmation probe and is NOT killed', async () => {
  const clock = createFakeClock();
  let probeOk = false;
  let spawns = 0;
  let kills = 0;
  const wd = createCoreWatchdog({
    port: 29623,
    env: {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    probePort: async () => (probeOk ? { ok: true, statusCode: 401 } : { ok: false, reason: 'TIMEOUT' }),
    // The event loop is blocked under load but eventually answers: the confirmation probe succeeds.
    killConfirmProbe: async () => ({ ok: true, statusCode: 401 }),
    spawnCore: () => ({ pid: 7200 + (++spawns) }),
    killOwnedPids: async () => { kills++; },
    onLog: () => {},
  });
  await wd.start();
  wd.onReady();
  for (let i = 0; i < HEALTH_MAX_MISSES; i++) {
    const res = await wd.runHealthCheck();
    assert.equal(res.status, i < HEALTH_MAX_MISSES - 1 ? 'unhealthy' : 'slow-but-alive');
  }
  assert.equal(kills, 0);
  assert.equal(wd.snapshot().missedHealthChecks, 0); // misses reset after the slow-not-dead verdict
  // A recovery next interval: the core is still there and healthy.
  probeOk = true;
  assert.equal((await wd.runHealthCheck()).status, 'healthy');
  wd.stop();
});

test('core-watchdog: port already served by another live Core skips duplicate spawn and never kills it', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'UNAUTHORIZED' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  let spawns = 0;
  let kills = 0;
  const clock = createFakeClock();
  const wd = createCoreWatchdog({
    port,
    env: {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    setIntervalFn: clock.setIntervalFn,
    clearIntervalFn: clock.clearIntervalFn,
    probePort: () => probeCorePort({ port }),
    spawnCore: () => ({ pid: 8000 + (++spawns) }),
    killOwnedPids: async () => { kills++; },
    onLog: () => {},
  });

  try {
    const startRes = await wd.start();
    assert.equal(startRes.action, 'external-healthy');
    assert.equal(spawns, 0);
    assert.equal(kills, 0);

    const hc = await wd.runHealthCheck();
    assert.equal(hc.status, 'external-healthy');
    assert.equal(spawns, 0);
    assert.equal(kills, 0);

    // Once the external Core stops, the next health check starts managed Core.
    await new Promise(resolve => server.close(resolve));
    const afterStop = await wd.runHealthCheck();
    assert.equal(afterStop.status, 'starting-missing');
    assert.equal(spawns, 1);
    assert.equal(kills, 0);
  } finally {
    wd.stop();
    try { server.close(); } catch {}
  }
});

test('core-watchdog: respects AUDIT5-001 fixture isolation and host-policy allows damar-ensure-core', async () => {
  const prodRoot = path.join(os.homedir(), 'AppData', 'Local', 'DAMAR');
  assert.equal(isFixturesBlockedOnProdRoot({ DAMAR_CORE_TEST_FIXTURES: '1', LOCALAPPDATA: path.join(os.homedir(), 'AppData', 'Local') }), true);
  assert.equal(isFixturesBlockedOnProdRoot({ DAMAR_CORE_TEST_FIXTURES: '1', LOCALAPPDATA: path.join(os.homedir(), 'AppData', 'Local'), DAMAR_DATA_ROOT: prodRoot }), true);
  assert.equal(isFixturesBlockedOnProdRoot({ DAMAR_CORE_TEST_FIXTURES: '1', LOCALAPPDATA: path.join(os.homedir(), 'AppData', 'Local'), DAMAR_DATA_ROOT: path.join(os.tmpdir(), 'damar-isolated-test') }), false);
  assert.equal(isFixturesBlockedOnProdRoot({ DAMAR_DATA_ROOT: prodRoot }), false);

  let spawns = 0;
  const wd = createCoreWatchdog({
    port: 29623,
    env: { DAMAR_CORE_TEST_FIXTURES: '1', LOCALAPPDATA: path.join(os.homedir(), 'AppData', 'Local'), DAMAR_DATA_ROOT: prodRoot },
    probePort: async () => ({ ok: false }),
    spawnCore: () => ({ pid: 9000 + (++spawns) }),
    onLog: () => {},
  });
  const res = await wd.start();
  assert.equal(res.action, 'blocked-fixtures');
  assert.equal(spawns, 0);
  wd.stop();

  assert.ok(hostPolicy.CHANNELS.invoke.includes('damar-ensure-core'));
});
