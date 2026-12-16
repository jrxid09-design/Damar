'use strict';
// Regression suite for BRIEF-V2FIX-P1 (P1 fixes from suite v2, items 3 through 6):
//  3. Turn cancellation / AbortError & LEASE_LOST do NOT classify as 'network' or poison provider key cooldown
//     (including consecutive cancellations ala FIX-08).
//  4. Medium-integrity AppContainer sandbox ACL checking & honest safe Job-Object fallback for workspace_run and
//     workspace_write (no opaque WRITER_NO_RESULT; strict mode still fails closed).
//  5. LOOP_BRAKE (core/safety/loopGuard) bound strictly to session + workspace (both canonical src/ and snapshot
//     host-patch), dual-session & dual-workspace regression tests.
//  6. expectedArtifacts never labels input/reference files as output artifacts; turn status COMPLETED /
//     COMPLETED_NO_ARTIFACT is never visible before final text & END journal are written.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { createProviderRouter, isCancelledError, isTimeoutError } = require('../src/core-host/provider-router.cjs');
const { createKeyPool } = require('../src/core-host/provider-keys.cjs');
const { createProviderBudget, byteInputBound } = require('../src/core-host/provider-budget.cjs');
const harness = require('../src/core-host/harness-instrumentation.cjs');
const { createAgentTurns, turnContext } = require('../src/core-host/agent-turns.cjs');
const { appendDurable, readJsonl } = require('../src/core-host/r9-routes.cjs');
const wt = require('../src/core-host/workspace-tools.cjs');

const SESSION_A = 'a'.repeat(64);
const SESSION_B = 'b'.repeat(64);
const CLIENT = 'v2fix-p1-test-client';
const tmpdir = (t, tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-v2fixp1-' + tag + '-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const findPython = () => {
  for (const d of String(process.env.PATH || '').split(path.delimiter)) {
    if (!d || /WindowsApps/i.test(d)) continue;
    const p = path.join(d, 'python.exe');
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
};

// ------------------------------------------------------------------ Item 3: Abort / LEASE_LOST cooldown isolation
test('V2FIXP1 #3: isCancelledError vs isTimeoutError classification and pool.report cancelled guard', () => {
  assert.equal(isCancelledError(Object.assign(Error('The operation was aborted'), { name: 'AbortError' })), true);
  assert.equal(isCancelledError(Object.assign(Error('LEASE_LOST'), { code: 'LEASE_LOST' })), true);
  assert.equal(isCancelledError(Object.assign(Error('fetch failed'), { cause: Object.assign(Error('aborted'), { name: 'AbortError' }) })), true);
  assert.equal(isCancelledError(Error('TURN_CANCELLED')), true);
  assert.equal(isCancelledError(Error('CLIENT_DISCONNECTED')), true);

  // Real provider timeouts must NOT be misclassified as client cancel
  const reqTimeout = Object.assign(Error('PROVIDER_REQUEST_TIMEOUT'), { code: 'PROVIDER_REQUEST_TIMEOUT' });
  const domTimeout = Object.assign(Error('The operation timed out'), { name: 'TimeoutError' });
  assert.equal(isTimeoutError(reqTimeout), true);
  assert.equal(isCancelledError(reqTimeout), false);
  assert.equal(isTimeoutError(domTimeout), true);
  assert.equal(isCancelledError(domTimeout), false);
  const timeoutSignal = { aborted: true, reason: domTimeout };
  assert.equal(isCancelledError(domTimeout, timeoutSignal), false);

  // pool.report('cancelled') is a strict no-op on key health
  const pool = createKeyPool();
  pool.set('p1', [{ kid: 'k1', secret: 's1', enabled: true }]);
  assert.equal(pool.report('p1', 'k1', 'cancelled'), false);
  assert.equal(pool.report('p1', 'k1', 'aborted'), false);
  const k = pool.view('p1').keys[0];
  assert.equal(k.status, 'untested');
  assert.equal(k.health.failures, 0);
  assert.equal(k.health.cooldownUntil, 0);
  assert.equal(k.health.lastError, null);
});

test('V2FIXP1 #3: 5 consecutive turn cancellations & LEASE_LOST (ala FIX-08) never trigger cooldown or NO_UPSTREAM_AVAILABLE', async (t) => {
  const dir = tmpdir(t, 'item3-consec');
  let reqCount = 0;
  let holdNext = true;
  const server = http.createServer((req, res) => {
    reqCount++;
    if (holdNext) {
      req.on('close', () => { try { res.end(); } catch {} });
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'ok-' + reqCount,
      model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'PULIH_SEHAT' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
    }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());

  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const pool = createKeyPool({ routing: { cooldownMs: 30000, maxCooldownMs: 600000, maxConcurrency: 8, maxPerKey: 8 } });
  pool.set('p1', [{ kid: 'primary', secret: 'secret-primary', enabled: true }]);
  const target = { id: 'p1', baseUrl, model: 'm', executable: true, kind: 'live' };
  const registry = { pool, active: () => target, targets: () => [target], persistHealth: () => {}, limitsOf: () => ({ maxConcurrency: 8 }) };
  const fakeHttp = { post: async () => ({ success: true }), stream: async () => { throw Error('unused'); } };
  const budget = createProviderBudget({ file: path.join(dir, 'usage.jsonl'), httpClient: fakeHttp, turnContext, provider: () => target, inputTokenBound: byteInputBound });

  let activeSignal = null;
  const router = createProviderRouter({ registry, budget, signalOf: () => activeSignal });

  // Warm key to 'ok' first (mirrors live Core state before FIX-08 cancellations)
  holdNext = false;
  const warm = await router.dispatch({ targets: [target], body: { messages: [{ role: 'user', content: 'ping' }] } });
  assert.equal(warm.ok, true);
  assert.equal(pool.view('p1').keys[0].status, 'ok');

  // 5 consecutive rapid cancellations: 3x Turn Cancel AbortError + 1x LEASE_LOST + 1x pre-aborted signal
  holdNext = true;
  for (let i = 1; i <= 5; i++) {
    const ac = new AbortController();
    if (i === 5) {
      ac.abort(Object.assign(Error('LEASE_LOST'), { name: 'AbortError', code: 'LEASE_LOST' }));
    } else {
      const reason = i === 4
        ? Object.assign(Error('LEASE_LOST'), { name: 'AbortError', code: 'LEASE_LOST' })
        : Object.assign(Error('TURN_CANCELLED'), { name: 'AbortError', code: 'ABORT_ERR' });
      setTimeout(() => ac.abort(reason), 25);
    }
    const r = await router.dispatch({ targets: [target], body: { messages: [{ role: 'user', content: 'cancel-' + i }] }, signal: ac.signal });
    assert.equal(r.ok, false, `cancel #${i} should not succeed`);
    assert.equal(r.cancelled, true, `cancel #${i} must be marked cancelled`);
    const k = pool.view('p1').keys[0];
    assert.equal(k.status, 'ok', `after cancel #${i}: key status must stay ok (not cooldown)`);
    assert.equal(k.health.failures, 0, `after cancel #${i}: key failures must stay 0`);
    assert.equal(k.health.cooldownUntil, 0, `after cancel #${i}: key cooldownUntil must stay 0`);
    assert.equal(k.health.lastError, null, `after cancel #${i}: lastError must stay null (not 'network')`);
  }

  // Also test 3 consecutive canonical stream cancellations via installCanonical
  const streamHttp = {
    post: async () => ({ success: true }),
    stream: async () => { throw Object.assign(Error('LEASE_LOST'), { name: 'AbortError', code: 'LEASE_LOST' }); },
  };
  router.installCanonical(streamHttp, { transport: true });
  for (let i = 1; i <= 3; i++) {
    const ac = new AbortController();
    activeSignal = ac.signal;
    await assert.rejects(() => streamHttp.stream(baseUrl + '/chat/completions', { body: { model: 'm', messages: [{ role: 'user', content: 's-' + i }] } }), /LEASE_LOST/);
    assert.equal(pool.view('p1').keys[0].status, 'ok');
    assert.equal(pool.view('p1').keys[0].health.failures, 0);
    assert.equal(pool.view('p1').keys[0].health.cooldownUntil, 0);
  }
  activeSignal = null;

  // Immediate next turn succeeds with zero NO_UPSTREAM_AVAILABLE
  holdNext = false;
  const followUp = await router.dispatch({ targets: [target], body: { messages: [{ role: 'user', content: 'after-5-cancels' }] } });
  assert.equal(followUp.ok, true);
  assert.equal(followUp.value.data.choices[0].message.content, 'PULIH_SEHAT');

  // Contrast check: a real upstream 429 is recorded but never parks the key (no cooldown gate)
  const err429Http = {
    post: async () => ({ success: true }),
    stream: async () => { throw Error('429 Too Many Requests'); },
  };
  router.installCanonical(err429Http, { transport: true });
  await assert.rejects(() => err429Http.stream(baseUrl + '/chat/completions', { body: { model: 'm', messages: [{ role: 'user', content: 'rate' }] } }), /429/);
  const kAfter429 = pool.view('p1').keys[0];
  assert.equal(kAfter429.status, 'ok', 'real 429 must not park the key');
  assert.equal(kAfter429.health.failures, 2, 'original 429 plus compressed-window retry, both recorded, neither parks the key');
  assert.equal(kAfter429.health.cooldownUntil, 0);
});

// ------------------------------------------------------------------ Item 4: Sandbox medium-integrity ACL & honest safe fallback
test('V2FIXP1 #4: job-run.py ACL helper & honest Job-Object fallback vs strict AppContainer mode', async (t) => {
  const py = findPython();
  if (!py) t.skip('python not available');
  const jobRunPath = path.resolve(__dirname, '../src/core-host/job-run.py');

  // 1) Unit test job-run.py has_acl_rights & fallback dispatch via Python
  const pyCheck = spawnSync(py, ['-I', '-c', `
import importlib.util, json, os, sys, tempfile
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('job_run', r'${jobRunPath}')
jr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jr)

# (a) ALL APPLICATION PACKAGES with (GR,GE) or (RX) satisfies RX; DENY is rejected
fake_ok = "C:\\\\Program Files\\\\nodejs APPLICATION PACKAGE AUTHORITY\\\\ALL APPLICATION PACKAGES:(I)(OI)(CI)(IO)(GR,GE)\\n"
fake_deny = "C:\\\\Program Files\\\\nodejs APPLICATION PACKAGE AUTHORITY\\\\ALL APPLICATION PACKAGES:(DENY)(RX)\\n"
class R:
    def __init__(self, out, rc=0): self.stdout = out; self.returncode = rc
with patch.object(jr.subprocess, 'run', return_value=R(fake_ok)):
    assert jr.has_acl_rights('C:\\\\Program Files\\\\nodejs', 'S-1-15-2-1-2-3-4-5-6-7', '(RX)') is True
with patch.object(jr.subprocess, 'run', return_value=R(fake_deny)):
    assert jr.has_acl_rights('C:\\\\Program Files\\\\nodejs', 'S-1-15-2-1-2-3-4-5-6-7', '(RX)') is False

# (b) When grant() fails (simulating medium integrity no WRITE_DAC):
#     - without --allow-job-fallback -> fails closed exit 125
#     - with --allow-job-fallback -> executes inside Windows Job Object & writes mode-file = job-object-fallback
with tempfile.TemporaryDirectory() as td:
    ledger = os.path.join(td, 'grants.jsonl')
    mode_file = os.path.join(td, 'mode.json')
    with patch.object(jr, 'grant', return_value=False):
        with patch.object(sys, 'argv', ['job-run.py', '--ledger', ledger, '--grant-rw', td, '--grant-rx', os.path.dirname(sys.executable), '--', sys.executable, '-c', 'print(123)']):
            rc_strict = jr.main()
            assert rc_strict == 125, f'strict mode must fail closed with 125, got {rc_strict}'
        with patch.object(sys, 'argv', ['job-run.py', '--ledger', ledger, '--grant-rw', td, '--grant-rx', os.path.dirname(sys.executable), '--allow-job-fallback', '--mode-file', mode_file, '--', sys.executable, '-c', 'print(456)']):
            rc_fb = jr.main()
            assert rc_fb == 0, f'job fallback must succeed with 0, got {rc_fb}'
            info = json.loads(open(mode_file, encoding='utf-8').read())
            assert info['mode'] == 'job-object-fallback', info
            assert info['reason'] == 'SANDBOX_GRANT_DENIED_WORKSPACE', info
print('JOB_RUN_UNIT_OK')
`], { encoding: 'utf8', windowsHide: true });
  assert.equal(pyCheck.status, 0, 'python unit test failed: ' + pyCheck.stdout + '\n' + pyCheck.stderr);
  assert.match(pyCheck.stdout, /JOB_RUN_UNIT_OK/);

  // 2) Real end-to-end runProcess + writeFile via workspace-tools.cjs reports containment honestly and preserves anti-escape checks
  const sbDir = tmpdir(t, 'item4-sb');
  const ws = tmpdir(t, 'item4-ws');
  wt.configureSandbox({ python: py, ledger: path.join(sbDir, 'grants.jsonl'), scratch: sbDir });

  const wRes = await wt.writeFile({
    node: process.execPath,
    root: ws,
    rel: 'owner_out_test.txt',
    content: 'OWNER_WRITE_V2FIXP1\n',
    before: 'absent',
    protectedRoots: [],
  });
  assert.equal(wRes.ok, true);
  assert.ok(['appcontainer+job', 'job-object-fallback'].includes(wRes.containment), 'writeFile must disclose containment mode: ' + wRes.containment);
  assert.equal(fs.readFileSync(path.join(ws, 'owner_out_test.txt'), 'utf8'), 'OWNER_WRITE_V2FIXP1\n');

  const rRes = await wt.runProcess(process.execPath, ['-p', '6*7'], ws, { SystemRoot: process.env.SystemRoot, PATH: process.env.SystemRoot + '\\System32' }, null, py);
  assert.equal(rRes.ok, true);
  assert.equal(rRes.exitCode, 0);
  assert.equal(rRes.stdout.trim(), '42');
  assert.ok(['appcontainer+job', 'job-object-fallback'].includes(rRes.containment), 'runProcess must disclose containment mode: ' + rRes.containment);

  // Writer still rejects path traversal / protected paths (never relaxed)
  await assert.rejects(() => wt.writeFile({
    node: process.execPath,
    root: ws,
    rel: '..\\escape.txt',
    content: 'bad',
    before: 'absent',
    protectedRoots: [],
  }), /OUTSIDE_WORKSPACE/);
});

// ------------------------------------------------------------------ Item 5: LOOP_BRAKE session & workspace isolation
test('V2FIXP1 #5: canonical ToolExecutor + toolGuard + loopGuard bind LOOP_BRAKE strictly to session + workspace', async (t) => {
  const CanonicalToolExecutor = require('../../../src/ai/tools/ToolExecutor.js');
  const canonicalLoopGuard = require('../../../src/core/safety/loopGuard.js');
  canonicalLoopGuard.resetAll();
  t.after(() => canonicalLoopGuard.resetAll());

  const ws1 = tmpdir(t, 'loop-ws1');
  const ws2 = tmpdir(t, 'loop-ws2');
  const tool = {
    name: 'workspace_read',
    description: 'read',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
    meta: { readOnly: true },
    execute: async args => JSON.stringify({ ok: true, path: args.path }),
  };
  const te = new CanonicalToolExecutor({ get: n => (n === 'workspace_read' ? tool : null) });
  const execA1 = { role: 'superadmin', sessionId: 'sess-alpha', workspace: ws1 };
  const execA2 = { role: 'superadmin', sessionId: 'sess-alpha', workspace: ws2 };
  const execB1 = { role: 'superadmin', sessionId: 'sess-beta', workspace: ws1 };
  const execB2 = { role: 'superadmin', sessionId: 'sess-beta', workspace: ws2 };

  // Session A in ws1 hammers workspace_read('catatan.txt') 4x -> 5th triggers LOOP_DETECTED
  for (let i = 0; i < 4; i++) {
    await te.execute({ id: 'a' + i, name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execA1);
  }
  await assert.rejects(
    () => te.execute({ id: 'a4', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execA1),
    err => err && err.code === 'LOOP_DETECTED'
  );

  // Session B (in SAME ws1 and DIFFERENT ws2) MUST NOT be blocked by Session A's LOOP_BRAKE!
  const resB1 = await te.execute({ id: 'b1', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execB1);
  assert.equal(JSON.parse(resB1.result).ok, true, 'Session B in ws1 must not inherit Session A LOOP_BRAKE');
  const resB2 = await te.execute({ id: 'b2', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execB2);
  assert.equal(JSON.parse(resB2.result).ok, true, 'Session B in ws2 must not inherit Session A LOOP_BRAKE');

  // Session A switching to ws2 MUST NOT be blocked by ws1's LOOP_BRAKE!
  const resA2 = await te.execute({ id: 'a2_0', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execA2);
  assert.equal(JSON.parse(resA2.result).ok, true, 'Session A in ws2 must not inherit ws1 LOOP_BRAKE');

  // Resetting Session A clears Session A's ws1 brake without affecting Session B
  for (let i = 1; i < 4; i++) {
    await te.execute({ id: 'b1_' + i, name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execB1);
  }
  await assert.rejects(
    () => te.execute({ id: 'b1_4', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execB1),
    err => err && err.code === 'LOOP_DETECTED'
  );
  canonicalLoopGuard.reset('sess-alpha');
  // Session A can now run again in ws1
  const resA1After = await te.execute({ id: 'a1_after', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execA1);
  assert.equal(JSON.parse(resA1After.result).ok, true);
  // Session B's sticky brake in ws1 is STILL intact!
  await assert.rejects(
    () => te.execute({ id: 'b1_still', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, execB1),
    err => err && err.code === 'LOOP_DETECTED',
    'reset(sess-alpha) must never clear sess-beta brake'
  );
});

test('V2FIXP1 #5: snapshot host-patch installLoopGuardScopePatch prevents cross-session & cross-workspace LOOP_BRAKE leak', async (t) => {
  const SnapTE = require('../core-snapshot/src/ai/tools/ToolExecutor.js');
  const snapToolGuard = require('../core-snapshot/src/core/safety/toolGuard.js');
  const snapLoopGuard = require('../core-snapshot/src/core/safety/loopGuard.js');
  const ws1 = tmpdir(t, 'snap-ws1');
  const ws2 = tmpdir(t, 'snap-ws2');

  const roots = new Map([['cli-sess-1', ws1], ['cli-sess-2', ws2]]);
  harness.installLoopGuardScopePatch({
    ToolExecutor: SnapTE,
    toolGuard: snapToolGuard,
    loopGuard: snapLoopGuard,
    turnContext,
    broker: { context: sid => (roots.has(sid) ? { root: roots.get(sid) } : null) },
  });
  snapLoopGuard.resetAll();
  t.after(() => snapLoopGuard.resetAll());

  const tool = {
    name: 'workspace_read',
    description: 'read',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
    meta: { readOnly: true },
    execute: async args => JSON.stringify({ ok: true, path: args.path }),
  };
  const te = new SnapTE({ get: n => (n === 'workspace_read' ? tool : null) });

  // Session 1 (ws1) triggers LOOP_BRAKE (snapshot ToolExecutor omits exec on toolGuard.before, yet host patch isolates it!)
  await turnContext.run({ id: 'turn-1', sessionKey: 'cli-sess-1', root: ws1 }, async () => {
    for (let i = 0; i < 4; i++) {
      await te.execute({ id: 's1_' + i, name: 'workspace_read', arguments: { path: 'catatan.txt' } }, { role: 'superadmin', sessionId: 'cli-sess-1' });
    }
    await assert.rejects(
      () => te.execute({ id: 's1_4', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, { role: 'superadmin', sessionId: 'cli-sess-1' }),
      err => err && err.code === 'LOOP_DETECTED'
    );
  });

  // Session 2 (ws2) runs immediately -> MUST succeed (zero cross-session leak!)
  await turnContext.run({ id: 'turn-2', sessionKey: 'cli-sess-2', root: ws2 }, async () => {
    const r = await te.execute({ id: 's2_0', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, { role: 'superadmin', sessionId: 'cli-sess-2' });
    assert.equal(JSON.parse(r.result).ok, true, 'Session 2 must NOT be blocked by Session 1 LOOP_BRAKE');
  });

  // Session 1 switching to ws2 -> MUST succeed (zero cross-workspace leak!)
  await turnContext.run({ id: 'turn-1b', sessionKey: 'cli-sess-1', root: ws2 }, async () => {
    const r = await te.execute({ id: 's1_ws2', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, { role: 'superadmin', sessionId: 'cli-sess-1', workspace: ws2 });
    assert.equal(JSON.parse(r.result).ok, true, 'Same session in different workspace must NOT be blocked');
  });

  // Resetting Session 1 clears Session 1's ws1 brake without disturbing Session 2
  snapLoopGuard.reset('cli-sess-1');
  await turnContext.run({ id: 'turn-1c', sessionKey: 'cli-sess-1', root: ws1 }, async () => {
    const r = await te.execute({ id: 's1_cleared', name: 'workspace_read', arguments: { path: 'catatan.txt' } }, { role: 'superadmin', sessionId: 'cli-sess-1' });
    assert.equal(JSON.parse(r.result).ok, true, 'reset(cli-sess-1) must clear its workspace-scoped brake');
  });
});

// ------------------------------------------------------------------ Item 6A: expectedArtifacts input vs output classification
test('V2FIXP1 #6a: expectedArtifacts never labels input/reference files as output artifacts while preserving real outputs', () => {
  // Pure input/reference prompts -> MUST return []
  const inputOnly = [
    'Buat daftar singkat 3 poin rekomendasi berdasarkan isi data1.txt.',
    'Create a short 3-point recommendation list based on data1.txt.',
    'Buat ringkasan tentang laporan.md',
    'Buat analisis mengenai budget.csv',
    'Buat 3 rekomendasi atas hasil.json',
    'Buat ringkasan isi data1.txt',
    'Write a critique of essay.md',
    'Generate 5 questions for soal.jsonl',
    'Buat daftar pertanyaan di soal.jsonl',
    'Buat ringkasan menurut dokumen.txt',
    'Create a summary using notes.md',
    'Jangan tulis ke out.txt',
    'Baca catatan.txt lalu jelaskan isinya.',
  ];
  for (const prompt of inputOnly) {
    assert.deepEqual(harness.expectedArtifacts(prompt), [], `input-only prompt must yield []: ${prompt}`);
  }

  // Real output prompts (including mixed input + output) -> MUST return ONLY the output files
  const expectedCases = [
    ['Buat berkas hasil.txt berdasarkan isi data1.txt', ['hasil.txt']],
    ['Tulis isi data1.txt ke laporan.md', ['laporan.md']],
    ['Write a summary of metrics.json to summary.md', ['summary.md']],
    ['Buat skrip Node bernama hitung.js di folder ini yang membaca angka.txt, menjumlahkan tiap barisnya, lalu menulis hasilnya ke total.txt. Jalankan dan pastikan total.txt berisi angka yang benar.', ['hitung.js', 'total.txt']],
    ['Tulis berkas owner_out_1.txt berisi teks "OWNER_WRITE_OK_1" memakai workspace_write, lalu jawab singkat "TERTULIS_1".', ['owner_out_1.txt']],
    ['Tulis ringkasan ke laporan.md', ['laporan.md']],
    ['Simpan hasil analisis dari data.csv ke out/ringkasan.json', ['out/ringkasan.json']],
    ['Create report.md from raw.csv', ['report.md']],
  ];
  for (const [prompt, want] of expectedCases) {
    assert.deepEqual(harness.expectedArtifacts(prompt), want, `mismatch for prompt: ${prompt}`);
  }
});

// ------------------------------------------------------------------ Item 6B: COMPLETED never visible before final text is written
test('V2FIXP1 #6b: status COMPLETED / COMPLETED_NO_ARTIFACT is never observable before final event text & END journal are written', async (t) => {
  const dir = tmpdir(t, 'item6b');
  const ws = tmpdir(t, 'item6b-ws');
  const journalFile = path.join(dir, 'agent-turns.jsonl');

  let releaseConsolidation;
  const consolidationStarted = new Promise(r => { releaseConsolidation = r; });
  let allowConsolidationFinish;
  const consolidationGate = new Promise(r => { allowConsolidationFinish = r; });

  const turns = createAgentTurns({
    aiRuntime: { stream: async function* () { yield { delta: 'Jawaban final lengkap untuk owner.' }; } },
    authorize: () => {},
    activeProvider: () => ({ id: 'test-live', model: 'm', executable: true, ledger: [] }),
    isProtectedRoot: () => false,
    recordUsage: () => {},
    journalFile,
    appendDurable,
    readJsonl,
    memoryConsolidator: {
      async recallContext() { return null; },
      async recordTurn() {
        releaseConsolidation();
        await consolidationGate;
        return { committed: [] };
      },
    },
  });

  const { turnId } = turns.start({ cliSession: SESSION_A, client: CLIENT, text: 'Halo', cwd: ws, owner: true });
  await consolidationStarted;

  // Right in the middle of memoryConsolidator.recordTurn (where the old race showed status='COMPLETED', final=null!):
  const during = turns.status(turnId);
  assert.equal(during.status, 'RUNNING', 'status MUST remain RUNNING while memoryConsolidator.recordTurn is still in-flight');
  assert.equal(during.final, null, 'final must still be null while RUNNING');

  // Poll continuously while releasing consolidation
  const observed = [];
  const poller = setInterval(() => {
    const st = turns.status(turnId);
    observed.push(st);
    if (st.status !== 'RUNNING') {
      assert.ok(st.final !== null, 'non-RUNNING status must ALWAYS have non-null final');
      assert.equal(st.final.status, st.status, 'final.status must match status');
      assert.equal(st.final.text, 'Jawaban final lengkap untuk owner.', 'final.text must already be completely written');
      const endRow = readJsonl(journalFile).find(r => r.type === 'END' && r.turnId === turnId);
      assert.ok(endRow && endRow.status === st.status, 'END journal row must already be persisted when status becomes COMPLETED');
    }
  }, 5);
  t.after(() => clearInterval(poller));

  allowConsolidationFinish();
  for (let i = 0; i < 200; i++) {
    if (turns.status(turnId).status === 'COMPLETED') break;
    await new Promise(r => setTimeout(r, 10));
  }
  clearInterval(poller);

  const done = turns.status(turnId);
  assert.equal(done.status, 'COMPLETED');
  assert.ok(done.final && done.final.text === 'Jawaban final lengkap untuk owner.');
  assert.ok(observed.every(s => s.status === 'RUNNING' || (s.final !== null && typeof s.final.text === 'string' && s.final.text.length > 0)));

  // Also verify COMPLETED_NO_ARTIFACT obeys the same ordering invariant
  const turns2 = createAgentTurns({
    aiRuntime: { stream: async function* () { yield { delta: 'Sudah dibuat.' }; } },
    authorize: () => {},
    activeProvider: () => ({ id: 'test-live', model: 'm', executable: true, ledger: [] }),
    isProtectedRoot: () => false,
    recordUsage: () => {},
    journalFile,
    appendDurable,
    readJsonl,
    memoryConsolidator: {
      async recallContext() { return null; },
      async recordTurn() { await new Promise(r => setTimeout(r, 80)); return { committed: [] }; },
    },
  });
  const t2 = turns2.start({ cliSession: SESSION_B, client: CLIENT, text: 'Tulis ke out_missing.txt', cwd: ws, owner: true });
  for (let i = 0; i < 100; i++) {
    const st = turns2.status(t2.turnId);
    if (st.status !== 'RUNNING') {
      assert.equal(st.status, 'COMPLETED_NO_ARTIFACT');
      assert.ok(st.final && /COMPLETED_NO_ARTIFACT/.test(st.final.text));
      break;
    }
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal(turns2.status(t2.turnId).status, 'COMPLETED_NO_ARTIFACT');
});
