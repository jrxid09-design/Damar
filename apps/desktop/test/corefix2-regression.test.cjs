'use strict';
// COREFIX2 regression suite (2026-12-12 incident):
// 1. Task Scheduler (/RL LIMITED) launches damar.cjs & core-host.cjs at Priority=7 (BelowNormal,
//    BasePriority 6), causing Windows CPU starvation (0.000s CPU for 85-110s in ThreadState=Ready)
//    whenever Normal/AboveNormal processes saturate host logical CPUs.
// 2. Presence canonicalAdapter was Object.freeze()'d while assigning `this._retry`, silently failing
//    in sloppy mode and spawning an unbounded pile of parallel 5s retry chains (1300+ IPC/s, 80 MB
//    presence-bridge.log, 100% renderer CPU, and thundering herd on Core recovery).
// 3. watchCore() lacked in-flight overlap guards and snapshot() fanned out 6 parallel HTTP requests
//    even while Core was unreachable/starting, piling up 200+ CloseWait/Established sockets into
//    Core's loopback TCP backlog until watchdog probes received ECONNREFUSED.
// 4. presence/main.cjs rebound on 401/403 with zero cooldown and fell through to owner reads even
//    while unreachable.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { ensureNormalPriority: coreEnsureNormalPriority } = require('../src/core-host/core-host.cjs');
const { ensureNormalPriority: damarEnsureNormalPriority } = require('../release/damar.cjs');
const { createCorePresence, watchCore } = require('../src/presence/core-presence.cjs');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'damar-corefix2-'));

describe('COREFIX2: Normal priority self-promotion prevents Task Scheduler BelowNormal starvation', () => {
  for (const [label, fn] of [
    ['core-host.ensureNormalPriority', coreEnsureNormalPriority],
    ['damar.ensureNormalPriority', damarEnsureNormalPriority],
  ]) {
    it(`${label} promotes BelowNormal/Low to Normal and never downgrades Normal/AboveNormal`, () => {
      const constants = { priority: { PRIORITY_LOW: 19, PRIORITY_BELOW_NORMAL: 10, PRIORITY_NORMAL: 0, PRIORITY_ABOVE_NORMAL: -7, PRIORITY_HIGH: -14 } };
      const calls = [];
      const mockOs = cur => ({
        constants,
        getPriority: pid => { assert.equal(pid, 0); return cur; },
        setPriority: (pid, pri) => { calls.push([pid, pri]); },
      });

      assert.equal(fn(mockOs(10)), true);
      assert.deepEqual(calls, [[0, 0]]);
      calls.length = 0;

      assert.equal(fn(mockOs(19)), true);
      assert.deepEqual(calls, [[0, 0]]);
      calls.length = 0;

      assert.equal(fn(mockOs(0)), false);
      assert.equal(fn(mockOs(-7)), false);
      assert.equal(fn(mockOs(-14)), false);
      assert.deepEqual(calls, []);

      // Swallows OS permission errors gracefully
      assert.equal(fn({
        constants,
        getPriority: () => 10,
        setPriority: () => { throw Error('EACCES'); },
      }), false);
    });
  }
});

describe('COREFIX2: core-presence single-probe unreachable gate & watchCore overlap guard', () => {
  it('snapshot() sends only /api/r9/lifecycle while unreachable, then fans out once healthy, and returns to single-probe on failure', async () => {
    const dir = tmpDir();
    try {
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
      fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ owner: 'owner_tok_c2', requester: 'req_tok_c2' }));

      let mode = 'starting';
      const seen = [];
      const core = createCorePresence({
        sessionDirectory: dir,
        endpoint: 'http://127.0.0.1:29623',
        transport: async (url) => {
          const route = new URL(url).pathname;
          seen.push(route);
          if (mode === 'starting') return { ok: false, status: 503, text: async () => JSON.stringify({ success: false, error: 'CORE_STARTING' }) };
          if (mode === 'down') throw Object.assign(Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });
          return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: {} }) };
        },
      });

      // 1. Unreachable initial probe: ONLY 1 request (/api/r9/lifecycle), never 6
      const s1 = await core.snapshot();
      assert.equal(s1.reachable, false);
      assert.equal(s1.status, 503);
      assert.deepEqual(seen, ['/api/r9/lifecycle']);

      // 2. Core becomes healthy: /api/r9/lifecycle succeeds, then fetches the remaining 5 routes
      seen.length = 0;
      mode = 'ready';
      const s2 = await core.snapshot();
      assert.equal(s2.reachable, true);
      assert.equal(seen[0], '/api/r9/lifecycle');
      assert.ok(seen.includes('/api/r9/sessions'));
      assert.ok(seen.includes('/api/r9/provider'));

      // 3. Core goes down: transition fails, and subsequent poll returns to single-probe mode
      mode = 'down';
      const s3 = await core.snapshot();
      assert.equal(s3.reachable, false);

      // Drain background slow/council polls triggered during step 2 before asserting step 4 routes.
      await new Promise(r => setTimeout(r, 20));
      seen.length = 0;
      const s4 = await core.snapshot();
      assert.equal(s4.reachable, false);
      const snapRoutes = seen.filter(r => ['/api/r9/lifecycle', '/api/r9/sessions', '/api/r9/pandawa/runs', '/api/r9/activity', '/api/r9/media', '/api/r9/provider'].includes(r));
      assert.deepEqual(snapRoutes, ['/api/r9/lifecycle'], 'subsequent unreachable poll must not fan out 6 snapshot requests');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('watchCore() never overlaps in-flight snapshot() or settings() ticks when Core is slow', async () => {
    let activeSnap = 0, maxSnap = 0, totalSnap = 0;
    let activeSet = 0, maxSet = 0, totalSet = 0;
    let releaseSnap = null, releaseSet = null;
    const timers = [];
    const fakeCore = {
      snapshot: () => {
        totalSnap += 1;
        activeSnap += 1;
        maxSnap = Math.max(maxSnap, activeSnap);
        return new Promise(resolve => {
          releaseSnap = () => { activeSnap -= 1; resolve({ reachable: false, status: 503 }); };
        });
      },
      settings: () => {
        totalSet += 1;
        activeSet += 1;
        maxSet = Math.max(maxSet, activeSet);
        return new Promise(resolve => {
          releaseSet = () => { activeSet -= 1; resolve({ source: 'defaults-unavailable' }); };
        });
      },
    };
    const w = watchCore(fakeCore, {
      setTimer: fn => { timers.push(fn); return timers.length; },
      clearTimer: () => {},
      onState: () => {},
      onSettings: () => {},
    });
    // Fire 10 interval ticks while the first snapshot and settings calls are still pending
    for (let i = 0; i < 10; i++) {
      timers[0]();
      timers[1]();
    }
    assert.equal(totalSnap, 1, 'overlapping state ticks must be skipped while snapshot() is in flight');
    assert.equal(maxSnap, 1);
    assert.equal(totalSet, 1, 'overlapping settings ticks must be skipped while settings() is in flight');
    assert.equal(maxSet, 1);

    releaseSnap();
    releaseSet();
    await w.ready;

    // After completion, the next tick runs cleanly
    timers[0]();
    assert.equal(totalSnap, 2);
    releaseSnap();
    w.stop();
  });
});

describe('COREFIX2: frozen canonicalAdapter retry coalescing & main.cjs 401 cooldown', () => {
  it('idle_present.html canonicalAdapter schedules at most one retry timer across repeated failures and coalesces concurrent refreshes', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'presence', 'renderer', 'idle_present.html'), 'utf8').replace(/\r\n/g, '\n');
    assert.ok(!html.includes('this._retry'), 'canonicalAdapter must not mutate this._retry on an Object.freeze() object');
    assert.ok(html.includes('_canonicalRetryTimer'), 'canonicalAdapter must track retry timer in closure state');
    assert.ok(html.includes('_canonicalRefreshInFlight'), 'canonicalAdapter must coalesce concurrent refresh() calls');

    // Extract canonicalAdapter snippet and execute it in an isolated VM context
    const startIdx = html.indexOf('const presenceTruth = {');
    const endIdx = html.indexOf('    });\n', startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx, 'canonicalAdapter block located');
    const block = html.slice(startIdx, endIdx + 7);

    let scheduledTimers = 0;
    let clearedTimers = 0;
    let runtimeCalls = 0;
    let failMode = true;
    const pendingCallbacks = [];
    const sandbox = {
      performance: { now: () => 100 },
      window: {
        damarDesktop: {
          runtimeRequest: async () => {
            runtimeCalls += 1;
            await Promise.resolve();
            if (failMode) return { ok: false, error: { kind: 'UNAVAILABLE', status: 503, message: 'down' } };
            return { ok: true, status: 200, data: { success: true, data: {} } };
          },
        },
        dispatchEvent: () => {},
      },
      document: { getElementById: () => ({ placeholder: '' }) },
      CustomEvent: function CustomEvent(t, o) { this.type = t; this.detail = o?.detail; },
      currentWorkspace: null,
      setTimeout: (fn, ms) => { scheduledTimers += 1; const id = scheduledTimers; pendingCallbacks.push({ id, fn, ms }); return id; },
      clearTimeout: () => { clearedTimers += 1; },
    };
    vm.runInNewContext(block + '\nthis.__adapter = canonicalAdapter;', sandbox);
    const adapter = sandbox.__adapter;

    // 10 concurrent failing refresh() calls must coalesce into 1 batch (4 IPC routes) and schedule ONLY 1 retry timer
    const results = await Promise.all(Array.from({ length: 10 }, () => adapter.refresh()));
    assert.ok(results.every(r => r === false));
    assert.equal(runtimeCalls, 4, 'concurrent refreshes must coalesce into a single 4-route batch');
    assert.equal(scheduledTimers, 1, 'frozen canonicalAdapter must schedule at most 1 retry timer');

    // 5 more sequential failing refresh() calls while timer is still pending must NOT schedule additional timers
    for (let i = 0; i < 5; i++) await adapter.refresh();
    assert.equal(scheduledTimers, 1, 'subsequent failures while retry is pending must never leak extra retry timers');

    // Recovery clears pending retry timer
    failMode = false;
    const ok = await adapter.refresh();
    assert.equal(ok, true);
    assert.equal(clearedTimers, 1, 'successful refresh clears pending retry timer');
  });

  it('presence/main.cjs enforces 401/403 rebind cooldown, skips owner reads when unreachable, and promotes BelowNormal priority', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'presence', 'main.cjs'), 'utf8');
    assert.ok(src.includes('os.setPriority(0, normal)'), 'main.cjs must promote BelowNormal to Normal');
    assert.ok(src.includes('lastAuthRebindAt'), 'main.cjs must rate-limit 401/403 rebinds');
    assert.ok(src.includes('if (!s.reachable) return;'), 'main.cjs must not fire owner reads when Core is unreachable');
  });
});
