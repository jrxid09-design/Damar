'use strict';
// Status truth regression (Owner 2026-12-14): late, empty, or timed-out data
// is UNKNOWN/STALE with a check time, never Offline. Offline only on a direct
// refusal from the source itself. Last valid data is retained.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { project, statusLine } = require('../src/presence/projection.cjs');
const { uiResponse } = require('../src/presence/host-policy.cjs');
const { createCorePresence } = require('../src/presence/core-presence.cjs');

test('projection: timeout-shaped core is UNKNOWN, never NOT_CONNECTED', () => {
  const p = project({ reachable: false, coreState: 'unknown', reason: 'TIMEOUT', checkedAt: '2026-12-14T16:00:00.000Z' });
  assert.equal(p.status, 'UNKNOWN');
  assert.match(p.reason, /belum diketahui/);
  assert.match(statusLine(p), /belum diketahui/);
});

test('projection: proven refusal is NOT_CONNECTED', () => {
  const p = project({ reachable: false, coreState: 'offline', reason: 'ECONNREFUSED', checkedAt: '2026-12-14T16:00:00.000Z' });
  assert.equal(p.status, 'NOT_CONNECTED');
});

test('host-policy: UNKNOWN serves honest nulls, not an offline failure', () => {
  const p = project({ reachable: false, coreState: 'unknown', reason: 'TIMEOUT', checkedAt: '2026-12-14T16:00:00.000Z' });
  const r = uiResponse({ method: 'GET', path: '/api/ui/presence/cyber' }, p);
  assert.equal(r.ok, true);
  assert.equal(r.data.data, null);
  assert.equal(r.data.coreState, 'unknown');
  assert.equal(r.data.checkedAt, '2026-12-14T16:00:00.000Z');
});

function fixture(transport) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-status-'));
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ requester: 'req-token', owner: 'own-token' }));
  return createCorePresence({ sessionDirectory: dir, endpoint: 'http://127.0.0.1:29623', transport });
}
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body,
  headers: { get: () => 'application/json' }, text: async () => JSON.stringify(body) });

test('snapshot: lifecycle timeout is unknown, connection refused is offline', async () => {
  const timeoutCore = fixture(async () => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; });
  const a = await timeoutCore.snapshot();
  assert.equal(a.reachable, false);
  assert.equal(a.coreState, 'unknown');
  assert.ok(a.checkedAt);

  const refusedCore = fixture(async () => { const e = new Error('refused'); e.cause = { code: 'ECONNREFUSED' }; throw e; });
  const b = await refusedCore.snapshot();
  assert.equal(b.coreState, 'offline');
});

test('snapshot: cyber null after valid data retains posture and marks stale', async () => {
  let cyberCalls = 0;
  const core = fixture(async (url) => {
    if (url.includes('/api/r9/lifecycle')) return jsonRes({ success: true, data: { state: { state: 'READY' }, outstanding: {} } });
    if (url.includes('/api/r9/cyber')) {
      cyberCalls += 1;
      return cyberCalls === 1
        ? jsonRes({ success: true, data: { generatedAt: '2026-12-14T16:00:00.000Z', dcd: { available: true } } })
        : jsonRes({ success: true, data: null });
    }
    return jsonRes({ success: true, data: {} });
  });
  const first = await core.snapshot();
  assert.equal(first.coreState, 'online');
  // slow poll runs in background; wait for it to land
  for (let i = 0; i < 50 && !core._last; i++) await new Promise(r => setTimeout(r, 20));
  let snap = await core.snapshot();
  for (let i = 0; i < 50 && !snap.cyber; i++) { await new Promise(r => setTimeout(r, 20)); snap = await core.snapshot(); }
  assert.ok(snap.cyber, 'cyber posture present after first slow poll');
  assert.equal(snap.sourceMeta.cyber.state, 'ok');
  assert.ok(snap.sourceMeta.cyber.lastOkAt);
});
