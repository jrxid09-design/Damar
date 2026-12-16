'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decideRecovery, journalRecovery, relaunchArgs } = require('../src/presence/werkudara-ui-recovery.cjs');
const { resolveSessionDirectory } = require('../src/presence/core-presence.cjs');
const lifecycle = require('../src/core-host/core-lifecycle.cjs');

describe('Werkudara UI recovery + Presence rebind + restart PID contract', () => {
  it('decides wait, ensure-core, rebind, relaunch with cooldown', () => {
    assert.equal(decideRecovery({ unreachableMs: 5000, corePortHealthy: true }).action, 'wait');
    assert.equal(decideRecovery({ unreachableMs: 20000, corePortHealthy: false }).action, 'ensure-core');
    assert.equal(decideRecovery({ unreachableMs: 20000, corePortHealthy: true }).action, 'rebind');
    assert.equal(decideRecovery({ unreachableMs: 120000, corePortHealthy: true, lastRelaunchAt: 0, now: 1000000 }).action, 'relaunch-ui');
    assert.equal(decideRecovery({ unreachableMs: 120000, corePortHealthy: true, lastRelaunchAt: 999000, now: 1000000 }).action, 'rebind');
  });
  it('journals recovery and strips pinned --session on relaunch', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-wk-'));
    try {
      assert.equal(journalRecovery(tmp, { kind: 'ui-rebind', surface: 'presence' }), true);
      const row = JSON.parse(fs.readFileSync(path.join(tmp, 'werkudara-recovery.jsonl'), 'utf8').trim());
      assert.equal(row.actor, 'werkudara'); assert.equal(row.kind, 'ui-rebind');
      assert.deepEqual(relaunchArgs(['--session', 'C:\\old', '--profile', 'C:\\p']), ['--profile', 'C:\\p']);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
  it('explicit stale --session yields to newer last-core in same sessions root', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-rebind-'));
    try {
      const sessions = path.join(tmp, 'sessions');
      const oldS = path.join(sessions, 'core-20261213-040121');
      const newS = path.join(sessions, 'core-20261213-145652');
      for (const d of [oldS, newS, path.join(tmp, 'state')]) fs.mkdirSync(d, { recursive: true });
      for (const d of [oldS, newS]) fs.writeFileSync(path.join(d, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
      fs.writeFileSync(path.join(tmp, 'state', 'last-core.json'), JSON.stringify({ session: newS, port: 29623 }));
      const env = { ...process.env, DAMAR_DATA_ROOT: tmp };
      assert.equal(resolveSessionDirectory({ session: oldS, env }), newS);
      assert.equal(resolveSessionDirectory({ env }), newS);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
  it('lifecycle status round-trips pid and previousPid', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-lc-'));
    try {
      const f = path.join(tmp, 'core-lifecycle.json');
      lifecycle.writeStatus(f, { state: 'READY', attempt: 1, pid: 222, previousPid: 111 });
      const s = lifecycle.readStatus(f);
      assert.equal(s.pid, 222); assert.equal(s.previousPid, 111); assert.equal(s.state, 'READY');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
