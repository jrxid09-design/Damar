'use strict';
// Self-check for the persistent desktop helper in computer-use.cjs (runs without a desktop:
// only observe(capture:false) is used, which needs the window list + foreground ops).
// Asserts: many tool calls share ONE broker process; a killed broker is respawned on the
// next call; emergency stop refuses further work and kills the broker.
// Usage: node scripts/cu-bench/cu-helper-selfcheck.cjs
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');
const cu = require('../../apps/desktop/src/core-host/computer-use.cjs');

const PY = execSync('python -c "import sys;print(sys.executable)"', { encoding: 'utf8' }).trim();
cu.configureComputerUse({ python: PY, scratch: path.join(os.tmpdir(), 'cu-helper-selfcheck') });
const ctx = { root: os.tmpdir(), sessionEndsAt: Date.now() + 60000, requestPermission: async () => 'session', emit: () => {} };
const authority = { evaluate: async () => ({ allowed: false }), grant: async () => {}, consume: async () => {},
  execute: async ({ driver, verify }) => { await driver({}); const v = await verify(); return { outcome: v.checks.every(c => c.passed) ? 'EXECUTED_VERIFIED' : 'VERIFICATION_FAILED' }; } };
const tools = cu.createComputerUseTools({ AITool: class { constructor(s) { Object.assign(this, s); } }, authority, broker: { context: () => ctx } });
const t = Object.fromEntries(tools.map(x => [x.name, x]));
const exec = (name, args) => t[name].execute(args, { ingress: { sessionId: 's' } }).then(JSON.parse);

(async () => {
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) assert.strictEqual((await exec('computer_use_observe', { capture: false })).ok, true);
  const s1 = cu.helperStats();
  assert.strictEqual(s1.spawns, 1, 'five observes must share one broker process');
  assert.strictEqual(s1.commands, 10, 'observe(capture:false) = windows + foreground');
  const warmMs = Date.now() - t0;
  process.kill(s1.pid);
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual((await exec('computer_use_observe', { capture: false })).ok, true, 'killed broker must be respawned');
  assert.strictEqual(cu.helperStats().spawns, 2);
  const pid = cu.helperStats().pid;
  assert.strictEqual((await exec('computer_use_stop', {})).ok, true);
  assert.strictEqual(cu.helperStats().pid, null, 'stop must kill the broker');
  assert.strictEqual((await exec('computer_use_observe', { capture: false })).error, 'DESKTOP_STOPPED');
  let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
  assert.strictEqual(alive, false, 'broker process must be gone after stop');
  console.log('cu-helper-selfcheck OK', JSON.stringify({ warm5ObservesMs: warmMs, spawns: cu.helperStats().spawns }));
})().catch(e => { console.error('cu-helper-selfcheck FAIL', e); process.exit(1); });
