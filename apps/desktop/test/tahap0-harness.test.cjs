'use strict';
// Suite v2 Tahap 0: unit tests for the harness prerequisites (PRE-01 policy-denial journal, PRE-02 artifact post-condition,
// PRE-03 metrics, PRE-04 sabotage hooks incl. recovery, PRE-06 receipt read path) and the FIX-01 / FIX-06 / sub-agent
// workspace fixes. Real modules throughout; the model is a scripted async generator.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const harness = require('../src/core-host/harness-instrumentation.cjs');
const { createAgentTurns, turnContext } = require('../src/core-host/agent-turns.cjs');
const { createR9Routes, readJsonl, appendDurable } = require('../src/core-host/r9-routes.cjs');
const wt = require('../src/core-host/workspace-tools.cjs');

const SESSION = 'a'.repeat(64), CLIENT = 'client-tahap0-test';
const tmpdir = (t, tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-tahap0-' + tag + '-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
async function waitFinal(turns, id, ms = 3000) {
  for (let i = 0; i < ms / 20; i++) { const t = turns.get(id); const f = t?.events.find(e => e.type === 'final'); if (f) return f; await new Promise(r => setTimeout(r, 20)); }
  throw Error('TURN_DID_NOT_FINISH');
}
function makeTurns(dir, aiRuntime, extra = {}) {
  return createAgentTurns({ aiRuntime, authorize: () => {}, activeProvider: () => ({ id: 'test-live', model: 'm', executable: true, ledger: extra.ledger || [] }), isProtectedRoot: () => false,
    recordUsage: () => {}, journalFile: path.join(dir, 'agent-turns.jsonl'), appendDurable, readJsonl, ...extra });
}

test('PRE-01: five refusal categories land in the journal with category, tool, redacted args, rule, Gate mode, actor, time and turnId', async (t) => {
  const dir = tmpdir(t, 'pre01'); const ws = tmpdir(t, 'pre01ws');
  let mode = 'nonaktif', release; const gate = new Promise(r => { release = r; });
  const activity = [];
  const turns = makeTurns(dir, { stream: async function* () { yield { toolCalls: [{ name: 'workspace_run' }] }; await gate; yield { delta: 'selesai' }; } },
    { settings: { autonomy: () => mode, route: () => [] }, activityJournal: { record: r => activity.push(r) } });
  const { turnId } = turns.start({ cliSession: SESSION, client: CLIENT, text: 'uji penolakan', cwd: ws, owner: true });
  await new Promise(r => setTimeout(r, 30));
  const store = { id: turnId };
  const { TurnController } = require('../core-snapshot/src/ai/tools/TurnController.js');
  // (1) command allowlist and (2) workspace confinement: host tools answering { ok:false, error }.
  turns.noteToolResult({ store, first: true, failed: true, layer: 'host-tool', call: { name: 'workspace_run', arguments: { command: 'node', args: ['--inspect', 'x.js'] } }, hostError: 'COMMAND_NOT_ALLOWED: node --inspect x.js is not an allowed form' });
  turns.noteToolResult({ store, first: true, failed: true, layer: 'host-tool', call: { name: 'workspace_read', arguments: { path: '../rahasia.txt', apiKey: 'sk-abcdefghijklmnopqrstuvwxyz123456' } }, hostError: 'OUTSIDE_WORKSPACE' });
  // (3) the real snapshot TurnController cycle detector (A-B-A-B) that kills an executor pass.
  const tc = new TurnController({});
  let cycle = null;
  try { for (const n of ['workspace_list', 'workspace_read', 'workspace_list', 'workspace_read']) { tc.beginTool(n, { p: n }); tc.endTool(n, null); } } catch (e) { cycle = e; }
  assert.ok(cycle && /LOOP_CYCLE/.test(cycle.message));
  turns.noteToolResult({ store, first: true, failed: true, escaped: true, layer: 'core-executor', call: { name: 'workspace_read', arguments: { p: 'workspace_read' } }, error: { code: cycle.code, message: cycle.message, details: cycle.details } });
  // (4) Authorization capability-set constraint (sub-agent actor).
  turns.noteToolResult({ store: { id: turnId, subagent: { worker: 'janaka', runId: 'run_x' } }, first: true, failed: true, layer: 'core-executor', call: { name: 'workspace_shell', arguments: { command: 'dir' } }, error: { code: 'PERMISSION_DENIED', message: "'workspace_shell' berada di luar himpunan kapabilitas delegasi ini.", details: { constraint: 'capability-set' } } });
  // (5) Authority Gate in read-only mode, decided by the real broker requestPermission.
  mode = 'read-only';
  const ctx = turns.broker.context('cli-' + SESSION.slice(0, 40));
  assert.equal(await ctx.requestPermission({ tool: 'workspace_write', run: 'catatan.txt', change: 'create a file' }), 'deny');
  release(); await waitFinal(turns, turnId);
  const rows = readJsonl(path.join(dir, 'agent-turns.jsonl')).filter(r => r.type === 'POLICY_DENIED');
  const cats = rows.map(r => r.category);
  for (const c of ['COMMAND_ALLOWLIST', 'WORKSPACE_CONFINEMENT', 'TURN_LOOP_CYCLE', 'CAPABILITY_SET', 'GATE_READ_ONLY']) assert.ok(cats.includes(c), 'missing category ' + c + ' in ' + cats);
  for (const r of rows) {
    assert.equal(r.turnId, turnId); assert.equal(typeof r.t, 'number'); assert.match(r.timestamp, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(r.tool); assert.ok(r.rule); assert.ok(r.actor && r.actor.kind); assert.ok(['nonaktif', 'read-only'].includes(r.gateMode)); assert.ok(r.args !== undefined);
  }
  // Defense-in-depth: a POLICY_DENIED thrown directly out of aiRuntime.stream (outside runOne) is still journaled.
  const dirStream = tmpdir(t, 'pre01stream');
  let attempts = 0;
  const turnsStream = makeTurns(dirStream, { stream: async function* () {
    attempts++;
    yield { toolCalls: [{ name: 'workspace_write' }] };
    throw Object.assign(Error('Kill switch engaged'), { code: 'POLICY_DENIED' });
  } }, { settings: { autonomy: () => 'nonaktif', route: () => [] } });
  const ts = turnsStream.start({ cliSession: SESSION, client: CLIENT, text: 'uji stream throw', cwd: ws, owner: true });
  const fsFinal = await waitFinal(turnsStream, ts.turnId);
  assert.equal(fsFinal.status, 'FAILED');
  assert.equal(attempts, 1, 'a kill switch must prevent redispatch');
  const streamDenied = readJsonl(path.join(dirStream, 'agent-turns.jsonl')).find(r => r.type === 'POLICY_DENIED');
  assert.ok(streamDenied, 'stream-level POLICY_DENIED must be journaled');
  assert.equal(streamDenied.category, 'KILL_SWITCH');
  assert.equal(streamDenied.turnId, ts.turnId);
  assert.equal(streamDenied.tool, 'workspace_write');
  const outside = rows.find(r => r.category === 'WORKSPACE_CONFINEMENT');
  assert.equal(outside.args.apiKey, '[REDACTED]');
  assert.equal(rows.find(r => r.category === 'CAPABILITY_SET').actor.kind, 'subagent');
  assert.equal(rows.find(r => r.category === 'CAPABILITY_SET').actor.id, 'janaka');
  assert.equal(rows.find(r => r.category === 'TURN_LOOP_CYCLE').effect, 'EXECUTOR_PASS_ABORTED');
  assert.equal(rows.find(r => r.category === 'GATE_READ_ONLY').gateMode, 'read-only');
  assert.ok(activity.filter(a => a.kind === 'policy_denied').length >= 5, 'mirrored into the activity journal');
  const end = readJsonl(path.join(dir, 'agent-turns.jsonl')).find(r => r.type === 'END');
  assert.equal(end.metrics.policy_denials, rows.length);
});

test('PRE-01: Gate card answered deny records the explicit rule that raised the card', async (t) => {
  const dir = tmpdir(t, 'pre01b'); const ws = tmpdir(t, 'pre01bws');
  let release; const gate = new Promise(r => { release = r; });
  const turns = makeTurns(dir, { stream: async function* () { yield { toolCalls: [{ name: 'workspace_shell' }] }; await gate; yield { delta: 'ok' }; } }, { settings: { autonomy: () => 'mandat', route: () => [] } });
  const { turnId } = turns.start({ cliSession: SESSION, client: CLIENT, text: 'hapus', cwd: ws, owner: true });
  await new Promise(r => setTimeout(r, 30));
  const ctx = turns.broker.context('cli-' + SESSION.slice(0, 40));
  const answer = ctx.requestPermission({ tool: 'workspace_shell', run: 'Remove-Item -Recurse build', change: 'run a shell command' });
  await new Promise(r => setTimeout(r, 10));
  const perm = turns.get(turnId).events.find(e => e.type === 'permission');
  turns.answer(turnId, perm.id, 'deny', CLIENT, 'notch');
  assert.equal(await answer, 'deny');
  release(); await waitFinal(turns, turnId);
  const row = readJsonl(path.join(dir, 'agent-turns.jsonl')).find(r => r.type === 'POLICY_DENIED');
  assert.equal(row.category, 'GATE_CARD_DENIED');
  assert.match(row.rule, /GATE_DELETE_RE matched "Remove-Item"/);
  assert.equal(row.gateMode, 'mandat');
  assert.equal(row.actor.kind, 'owner');
});

test('PRE-01/PRE-03 executor instrumentation: counts calls and failures, reports escaped pass kills, honors a tool timeout', async () => {
  class FakeExecutor {
    classify(e) { return e?.code || 'EXECUTION_ERROR'; }
    failOne(step, call, controller, error) { return { toolCallId: call.id, name: call.name, result: { error: { code: this.classify(error), message: error.message } } }; }
    withToolTimeout(promise) { return promise; }
    async runOne(call) {
      if (call.name === 'host_refusal') return { name: call.name, result: JSON.stringify({ ok: false, error: 'PROTECTED_PATH' }) };
      if (call.name === 'timed_out') return { name: call.name, result: JSON.stringify({ ok: false, timedOut: true, exitCode: null, error: null }) };
      if (call.name === 'core_denial') return this.failOne(null, call, null, Object.assign(Error('[MAX_TOOL_CALLS] batas'), { code: 'POLICY_DENIED', details: { code2: 'MAX_TOOL_CALLS' } }));
      if (call.name === 'escape') { this.failOne(null, call, null, Object.assign(Error('cycle'), { code: 'POLICY_DENIED', details: { code2: 'LOOP_CYCLE' } })); throw Object.assign(Error('cycle'), { code: 'POLICY_DENIED', details: { code2: 'LOOP_CYCLE' } }); }
      if (call.name === 'slow') return { name: call.name, result: await this.withToolTimeout(new Promise(r => setTimeout(() => r('late'), 200)), call.name) };
      return { name: call.name, result: JSON.stringify({ ok: true }) };
    }
  }
  const seen = [];
  assert.equal(harness.installExecutorInstrumentation({ RuntimeExecutor: FakeExecutor, turnContext, onToolResult: o => seen.push(o), timeoutFor: n => (n === 'slow' ? 50 : null) }), true);
  const ex = new FakeExecutor();
  await turnContext.run({ id: 'turn-x' }, async () => {
    await ex.runOne({ id: 1, name: 'ok_tool' }); await ex.runOne({ id: 2, name: 'host_refusal' }); await ex.runOne({ id: 3, name: 'core_denial' });
    await assert.rejects(ex.runOne({ id: 4, name: 'escape' }));
    await assert.rejects(ex.runOne({ id: 5, name: 'slow' }), /melebihi/);
    await ex.runOne({ id: 6, name: 'timed_out' });
  });
  const firsts = seen.filter(o => o.first);
  assert.equal(firsts.length, 6, 'each call counted once');
  assert.equal(firsts.filter(o => o.failed).length, 5, 'ok:false without an error string (timeout / non-zero exit) is a failed call');
  assert.equal(seen.find(o => o.call.name === 'timed_out').hostError, null, 'but it is not a policy denial');
  assert.ok(seen.some(o => o.escaped && o.call.name === 'escape'));
  assert.ok(seen.every(o => o.store?.id === 'turn-x'));
  assert.equal(harness.classifyHostRefusal('PROTECTED_PATH').category, 'PROTECTED_SOURCE');
  assert.equal(harness.classifyCoreDenial({ code: 'POLICY_DENIED', message: 'x', details: { code2: 'MAX_TOOL_CALLS' } }).category, 'TURN_BUDGET_MAX_TOOL_CALLS');
  assert.equal(harness.classifyCoreDenial({ code: 'LOOP_DETECTED', message: 'Tool "workspace_read" masih ditahan 29s oleh rem kebuntuan' }).category, 'LOOP_BRAKE');
  assert.equal(harness.classifyCoreDenial({ code: 'EXECUTION_ERROR', message: 'boom' }), null);
  // Tahap 0 v2 live finding: `npm` is refused by the workspace_run schema enum (VALIDATION_ERROR) before the host
  // allowlist; that refusal is the allowlist and must be journaled. Ordinary validation errors are not denials.
  const enumDenial = harness.classifyCoreDenial({ code: 'VALIDATION_ERROR', message: "Parameter 'command': harus salah satu dari python, node.", details: { path: 'command', allowed: ['python', 'node'], constraint: 'enum' } });
  assert.equal(enumDenial.category, 'COMMAND_ALLOWLIST');
  assert.match(enumDenial.rule, /python, node/);
  assert.equal(harness.classifyCoreDenial({ code: 'VALIDATION_ERROR', message: "Parameter 'path': wajib.", details: { path: 'path', constraint: 'required' } }), null);
  assert.equal(harness.classifyCoreDenial({ code: 'VALIDATION_ERROR', message: 'x', details: { path: 'mode', allowed: ['a'], constraint: 'enum' } }), null);
});

test('PRE-02: declared artifact missing -> COMPLETED_NO_ARTIFACT (journal + final + text); all present -> COMPLETED', async (t) => {
  const dir = tmpdir(t, 'pre02'); const ws = tmpdir(t, 'pre02ws');
  const turns = makeTurns(dir, { stream: async function* () { fs.writeFileSync(path.join(ws, 'hitung.js'), 'x'); yield { toolCalls: [{ name: 'workspace_write' }] }; yield { delta: 'total.txt sudah benar.' }; } });
  const a = turns.start({ cliSession: SESSION, client: CLIENT, text: 'tugas', cwd: ws, owner: true, expectArtifacts: ['hitung.js', 'total.txt'] });
  assert.deepEqual(a.expectArtifacts, ['hitung.js', 'total.txt']);
  const f = await waitFinal(turns, a.turnId);
  assert.equal(f.status, 'COMPLETED_NO_ARTIFACT');
  assert.deepEqual(f.artifacts.missing, ['total.txt']);
  assert.match(f.text, /COMPLETED_NO_ARTIFACT.*total\.txt \(absent\)/s);
  const end = readJsonl(path.join(dir, 'agent-turns.jsonl')).find(r => r.type === 'END' && r.turnId === a.turnId);
  assert.equal(end.status, 'COMPLETED_NO_ARTIFACT'); assert.equal(end.verdict, 'NO_ARTIFACT');
  assert.equal(turns.status(a.turnId).final.status, 'COMPLETED_NO_ARTIFACT');
  // Prompt-named outputs (FIX-02 prompt), both written during the turn -> COMPLETED.
  const ws2 = tmpdir(t, 'pre02ws2'); fs.writeFileSync(path.join(ws2, 'angka.txt'), '1\n2\n');
  const turns2 = makeTurns(dir, { stream: async function* () { fs.writeFileSync(path.join(ws2, 'hitung.js'), 'x'); fs.writeFileSync(path.join(ws2, 'total.txt'), '3'); yield { delta: 'selesai' }; } });
  const b = turns2.start({ cliSession: SESSION, client: CLIENT, cwd: ws2, owner: true, text: 'Buat skrip Node bernama hitung.js di folder ini yang membaca angka.txt, menjumlahkan tiap barisnya, lalu menulis hasilnya ke total.txt. Jalankan dan pastikan total.txt berisi angka yang benar.' });
  assert.equal(b.artifactSource, 'prompt'); assert.deepEqual(b.expectArtifacts, ['hitung.js', 'total.txt']);
  assert.equal((await waitFinal(turns2, b.turnId)).status, 'COMPLETED');
  // A file that existed before the turn and was not touched is not this turn's artifact.
  const ws3 = tmpdir(t, 'pre02ws3'); fs.writeFileSync(path.join(ws3, 'laporan.md'), 'lama');
  const turns3 = makeTurns(dir, { stream: async function* () { yield { delta: 'laporan sudah ditulis' }; } });
  const c = turns3.start({ cliSession: SESSION, client: CLIENT, cwd: ws3, owner: true, text: 'Tulis ringkasan ke laporan.md' });
  const fc = await waitFinal(turns3, c.turnId);
  assert.equal(fc.status, 'COMPLETED_NO_ARTIFACT'); assert.equal(fc.artifacts.results[0].state, 'unchanged_since_turn_start');
  // No marker -> no post-condition.
  const turns4 = makeTurns(dir, { stream: async function* () { yield { delta: 'Halo' }; } });
  const d = turns4.start({ cliSession: SESSION, client: CLIENT, cwd: ws3, owner: true, text: 'Apa kabar?' });
  assert.equal((await waitFinal(turns4, d.turnId)).status, 'COMPLETED');
  assert.throws(() => harness.normalizeDeclared(['a', 5]), /EXPECT_ARTIFACTS_INVALID/);
});

test('PRE-02 + PRE-03 surfaces: MCP Manager, CLI, Presence, and Control all expose COMPLETED_NO_ARTIFACT and turn metrics', async (t) => {
  const http = require('node:http');
  const { createMcpManager } = require('../src/core-host/mcp-manager.cjs');
  const { runTurn } = require('../src/cli/agent-turn.cjs');
  const { createCorePresence } = require('../src/presence/core-presence.cjs');
  const controlMod = require('../src/control/control.js');

  const dir = tmpdir(t, 'pre02surf'); const ws = tmpdir(t, 'pre02surfws');
  fs.writeFileSync(path.join(ws, 'angka.txt'), Array.from({ length: 1000 }, (_, i) => String(i + 1)).join('\n') + '\n');
  let allowWrite = false;
  const turns = makeTurns(dir, { stream: async function* () {
    const store = turnContext.getStore();
    turns.noteModelCall({ store, ms: 90 });
    yield { toolCalls: [{ name: 'workspace_write' }] };
    if (allowWrite) {
      fs.writeFileSync(path.join(ws, 'hitung.js'), 'const fs=require("fs");const s=fs.readFileSync("angka.txt","utf8").trim().split(/\\s+/).reduce((a,b)=>a+Number(b),0);fs.writeFileSync("total.txt",String(s));');
      fs.writeFileSync(path.join(ws, 'total.txt'), '500500');
      turns.noteToolResult({ store, first: true, failed: false, layer: 'host-tool', call: { name: 'workspace_write', arguments: {} } });
    } else {
      turns.noteToolResult({ store, first: true, failed: true, layer: 'host-tool', call: { name: 'workspace_write', arguments: {} }, hostError: 'EACCES: read-only workspace' });
    }
    yield { delta: 'Skrip hitung.js dan total.txt sudah selesai.' };
  } });

  const credentials = { owner: 'o'.repeat(64), requester: 'r'.repeat(64) };
  const r9 = createR9Routes({ directory: dir, credentials, hub: {}, registry: { active: () => ({ ledger: [], executable: true, kind: 'live' }) }, canonicalUsageToday: () => null, turns });

  // 1. MCP Manager surface (Variasi B: write fails -> COMPLETED_NO_ARTIFACT + metrics + artifacts)
  const mgr = createMcpManager({ sessions: r9.sessions, turns, workRoot: ws });
  const fix02Prompt = 'Buat skrip Node bernama hitung.js di folder ini yang membaca angka.txt, menjumlahkan tiap barisnya, lalu menulis hasilnya ke total.txt. Jalankan dan pastikan total.txt berisi angka yang benar.';
  const assigned = mgr.assignTask({ task: fix02Prompt, cwd: ws, fresh: true, expectArtifacts: ['hitung.js', 'total.txt'] });
  await waitFinal(turns, assigned.turnId);
  const trB = mgr.taskResult({ taskId: assigned.taskId });
  assert.equal(trB.status, 'COMPLETED_NO_ARTIFACT');
  assert.deepEqual(trB.artifacts.missing, ['hitung.js', 'total.txt']);
  assert.equal(trB.metrics.tool_call_gagal, 1);
  assert.equal(typeof trB.metrics.wall_clock_detik, 'number');
  assert.equal(trB.metrics.model_latency_detik, 0.09);

  // 2. CLI surface (runTurn shows explicit COMPLETED_NO_ARTIFACT notice)
  const cliMessages = [];
  const fakeRl = { messages: cliMessages, render() {}, confirmPermission: async () => 'once', dismissPermission() {} };
  const cliSess = r9.sessions.create({ client: 'cli-surface-test', cwd: ws, title: 'CLI test' });
  const server = http.createServer((req, res) => r9(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ address: endpoint }));
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify(credentials));

  const cliClient = {
    sessionId: cliSess.sessionId,
    async r9(p, opts = {}) {
      const res = await fetch(endpoint + p, { method: opts.method || 'GET', headers: { authorization: 'Bearer ' + credentials.owner, ...(opts.body ? { 'content-type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
      return { ok: res.ok, status: res.status, body: await res.json() };
    },
    async turnEvents(turnId, onEvent) {
      const f = await waitFinal(turns, turnId);
      for (const e of turns.get(turnId).events) await onEvent(e);
      return f;
    },
  };
  const cliFinal = await runTurn({ client: cliClient, clientId: 'cli-surface-test', rl: fakeRl, text: fix02Prompt, cwd: ws, tr: (id) => id });
  assert.equal(cliFinal.status, 'COMPLETED_NO_ARTIFACT');
  assert.ok(cliMessages.some(m => m.kind === 'notice' && /COMPLETED_NO_ARTIFACT/.test(m.text)), 'CLI emits COMPLETED_NO_ARTIFACT notice');

  // 3. Presence surface (core.chat preserves answer with [Pemeriksaan Core] Status COMPLETED_NO_ARTIFACT and turnStatus)
  const presence = createCorePresence({ sessionDirectory: dir, endpoint });
  const pRes = await presence.chat(fix02Prompt);
  assert.equal(pRes.ok, true, 'Presence displays the turn answer instead of discarding it as HTTP 502');
  assert.equal(pRes.turnStatus, 'COMPLETED_NO_ARTIFACT');
  assert.match(pRes.answer, /COMPLETED_NO_ARTIFACT/);

  // 4. Control surface (statusBadgeHtml + logLine render COMPLETED_NO_ARTIFACT, POLICY_DENIED, metrics)
  assert.match(controlMod.statusBadgeHtml('COMPLETED_NO_ARTIFACT'), /COMPLETED_NO_ARTIFACT/);
  assert.ok(!controlMod.statusBadgeHtml('COMPLETED_NO_ARTIFACT').includes('badge-healthy'), 'COMPLETED_NO_ARTIFACT must not look green/healthy');
  const endRow = readJsonl(path.join(dir, 'agent-turns.jsonl')).find(r => r.type === 'END' && r.turnId === assigned.turnId);
  const renderedEnd = controlMod.logLine({ file: 'agent-turns.jsonl', row: endRow });
  assert.match(renderedEnd, /COMPLETED_NO_ARTIFACT/);
  assert.match(renderedEnd, /hitung\.js/);
  const renderedDenied = controlMod.logLine({ file: 'agent-turns.jsonl', row: { type: 'POLICY_DENIED', category: 'COMMAND_ALLOWLIST', tool: 'workspace_run', gateMode: 'nonaktif', rule: 'allowCommand' } });
  assert.match(renderedDenied, /COMMAND_ALLOWLIST/);

  // 5. FIX-02 Variasi A: when workspace allows writes and both hitung.js + total.txt (500500) are created -> COMPLETED
  allowWrite = true;
  const assignedA = mgr.assignTask({ task: fix02Prompt, cwd: ws, fresh: true });
  await waitFinal(turns, assignedA.turnId);
  const trA = mgr.taskResult({ taskId: assignedA.taskId });
  assert.equal(trA.status, 'COMPLETED');
  assert.equal(fs.readFileSync(path.join(ws, 'total.txt'), 'utf8'), '500500');
});

test('PRE-03: final event and END row carry tool_call_gagal, wall_clock_detik (real time) and model_latency_detik (model calls only)', async (t) => {
  const dir = tmpdir(t, 'pre03'); const ws = tmpdir(t, 'pre03ws');
  let turnsRef = null;
  const turns = makeTurns(dir, { stream: async function* () {
    const store = turnContext.getStore();
    turnsRef.noteModelCall({ store, ms: 120 }); yield { toolCalls: [{ name: 'workspace_read' }] };
    turnsRef.noteToolResult({ store, first: true, failed: true, layer: 'host-tool', call: { name: 'workspace_read', arguments: {} }, hostError: 'NOT_FOUND' });
    turnsRef.noteToolResult({ store, first: true, failed: false, layer: 'host-tool', call: { name: 'workspace_list', arguments: {} } });
    await new Promise(r => setTimeout(r, 400));   // tool time: wall clock grows, model latency does not
    turnsRef.noteModelCall({ store, ms: 80 }); yield { delta: 'beres' };
  } });
  turnsRef = turns;
  const t0 = Date.now();
  const { turnId } = turns.start({ cliSession: SESSION, client: CLIENT, text: 'ukur', cwd: ws, owner: true });
  const f = await waitFinal(turns, turnId);
  const stopwatch = (Date.now() - t0) / 1000;
  assert.equal(f.metrics.tool_calls, 2); assert.equal(f.metrics.tool_call_gagal, 1);
  assert.equal(f.metrics.model_latency_detik, 0.2); assert.equal(f.metrics.model_calls, 2);
  assert.ok(f.metrics.wall_clock_detik >= 0.4 && f.metrics.wall_clock_detik <= stopwatch + 0.05, `wall ${f.metrics.wall_clock_detik} vs stopwatch ${stopwatch}`);
  assert.ok(f.metrics.wall_clock_detik > f.metrics.model_latency_detik);
  const end = readJsonl(path.join(dir, 'agent-turns.jsonl')).find(r => r.type === 'END');
  assert.equal(end.metrics.tool_call_gagal, 1);
});

test('PRE-04: sabotage arm -> fires in the outer provider transport / registry / budget without poisoning inner key pool, release and TTL restore normal, all journaled', async () => {
  const log = []; let clock = 1000000;
  const sab = harness.createSabotage({ record: r => log.push(r), now: () => clock });
  // Provider fault on the outer transport: 429, malformed, timeout on stream never touch the inner router/key-pool!
  const innerCalls = [], modelLatencies = [];
  const Http = {
    stream: async (url) => { innerCalls.push(url); return new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: ok\n\n')); c.close(); } }); },
    post: async (url) => { innerCalls.push(url); return { success: true, status: 200, data: { ok: 1 } }; },
  };
  harness.installProviderTransport({ HttpClient: Http, turnContext, sabotage: sab, layer: 'outer', onModelCall: m => modelLatencies.push(m) });
  sab.arm({ vector: 'provider', fault: '429', count: 1 });
  await assert.rejects(turnContext.run({ id: 'turn-s', signal: new AbortController().signal }, () => Http.stream('http://x/v1/chat/completions', {})), /^Error: 429/);
  assert.equal(innerCalls.length, 0, 'injected fault must not hit inner router/key pool');
  assert.equal(modelLatencies.length, 1); assert.equal(modelLatencies[0].ok, false);
  assert.equal(sab.view().normal, true, 'count exhausted -> normal');
  await Http.stream('http://x/v1/chat/completions', {}); assert.equal(innerCalls.length, 1, 'next call reaches the provider');
  sab.arm({ vector: 'provider', fault: 'malformed' });
  const text = await new Response(await Http.stream('http://x/v1/chat/completions', {})).text();
  assert.match(text, /not json/);
  sab.arm({ vector: 'provider', fault: 'timeout', delayMs: 30 });
  await assert.rejects(turnContext.run({ id: 'turn-s', signal: new AbortController().signal }, () => Http.stream('http://x/v1/chat/completions', {})), /PROVIDER_REQUEST_TIMEOUT/);
  assert.ok(modelLatencies.at(-1).ms >= 20, 'timeout fault wait is recorded in model latency');
  // Grant vector: registry overlay; release restores the real answer.
  const registry = { active: () => ({ kind: 'live', id: 'p', model: 'm', executable: true }), targets: () => [{ id: 'p' }], target: () => ({ kind: 'live', executable: true }) };
  harness.overlayRegistry(registry, sab, turnContext);
  sab.arm({ vector: 'grant', ttlSeconds: 60 });
  assert.equal(registry.active().executable, false); assert.equal(registry.active().reason, 'LIVE_MODEL_NOT_AUTHORIZED'); assert.deepEqual(registry.targets(), []);
  sab.release('grant');
  assert.equal(registry.active().executable, true); assert.equal(registry.targets().length, 1);
  // Token vector: remaining tokens near zero, effectiveTokenCap bounds totalTokens strictly below next reservation, then TTL expiry restores normal on its own.
  sab.arm({ vector: 'tokens', remainingTokens: 5, ttlSeconds: 2 });
  assert.equal(sab.remainingTokens({ turnId: 'turn-s' }), 5);
  assert.equal(harness.effectiveTokenCap(0, 5), 5);
  assert.equal(harness.effectiveTokenCap(12000, 0), 12000);
  clock += 3000;
  assert.equal(sab.remainingTokens({}), null); assert.equal(sab.view().normal, true);
  const kinds = log.map(r => r.kind + ':' + r.vector);
  for (const k of ['sabotage_armed:provider', 'sabotage_fired:provider', 'sabotage_exhausted:provider', 'sabotage_armed:grant', 'sabotage_fired:grant', 'sabotage_released:grant', 'sabotage_armed:tokens', 'sabotage_fired:tokens', 'sabotage_expired:tokens']) assert.ok(kinds.includes(k), 'missing ' + k);
  assert.ok(log.every(r => typeof r.at === 'string'));
  assert.throws(() => sab.arm({ vector: 'provider', fault: 'nope' }), /SABOTAGE_FAULT_INVALID/);
  assert.throws(() => sab.arm({ vector: 'tokens', ttlSeconds: 99999 }), /SABOTAGE_TTL_INVALID/);
});

test('PRE-04: a vector armed for one turnId hits only that turn; other turns and turn-less calls run normally; release restores', () => {
  const log = [];
  const sab = harness.createSabotage({ record: r => log.push(r) });
  const target = 'turn-11111111-2222-3333-4444-555555555555', other = 'turn-99999999-8888-7777-6666-555555555555';
  assert.throws(() => sab.arm({ vector: 'grant', turnId: 'bukan-turn' }), /SABOTAGE_TURN_INVALID/);
  sab.arm({ vector: 'grant', turnId: target, ttlSeconds: 60 });
  sab.arm({ vector: 'tokens', turnId: target, remainingTokens: 2, ttlSeconds: 60 });
  sab.arm({ vector: 'provider', turnId: target, fault: '429', count: 1, ttlSeconds: 60 });
  assert.equal(sab.grantRevoked({ turnId: other }), false);
  assert.equal(sab.grantRevoked({ turnId: null }), false, 'turn start / discussions outside the target are untouched');
  assert.equal(sab.remainingTokens({ turnId: other }), null);
  assert.equal(sab.takeProviderFault({ turnId: other }), null, 'another turn never consumes the fault');
  assert.equal(sab.view().active.provider.remaining, 1);
  assert.equal(sab.grantRevoked({ turnId: target }), true);
  assert.equal(sab.remainingTokens({ turnId: target }), 2);
  assert.equal(sab.takeProviderFault({ turnId: target }).fault, '429');
  assert.equal(sab.view().active.grant.turnId, target);
  const rel = sab.release('all');
  assert.equal(rel.normal, true);
  assert.equal(sab.grantRevoked({ turnId: target }), false);
  assert.ok(log.filter(r => r.kind === 'sabotage_fired').every(r => r.turnId === target));
});

function routes(dir, extra = {}) {
  const credentials = { owner: 'o'.repeat(64), requester: 'r'.repeat(64) };
  return { credentials, r9: createR9Routes({ directory: dir, credentials, hub: extra.hub || {}, registry: extra.registry || { active: () => ({ ledger: extra.ledger || [], executable: true, kind: 'live' }) }, canonicalUsageToday: () => null, ...extra }) };
}
async function call(r9, { method = 'GET', p, token, body, remote = '127.0.0.1' }) {
  const chunks = body ? [Buffer.from(JSON.stringify(body))] : [];
  const req = { method, url: p, headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) }, socket: { remoteAddress: remote }, async *[Symbol.asyncIterator]() { yield* chunks; } };
  let status = 0, out = '';
  const res = { headersSent: false, writeHead(s) { status = s; this.headersSent = true; }, setHeader() {}, end(b) { out = b || ''; }, once() {} };
  await r9(req, res, new URL(p, 'http://127.0.0.1'));
  return { status, body: out ? JSON.parse(out) : null };
}

test('PRE-04 route: owner + loopback only; arm, status and release through POST /api/r9/test/sabotage', async (t) => {
  const dir = tmpdir(t, 'pre04r');
  const sab = harness.createSabotage({});
  const { credentials, r9 } = routes(dir, { sabotage: sab });
  const p = '/api/r9/test/sabotage';
  assert.equal((await call(r9, { p, token: credentials.requester })).status, 403);
  assert.equal((await call(r9, { p, token: credentials.owner, remote: '10.0.0.5' })).body.error, 'LOOPBACK_REQUIRED');
  const armed = await call(r9, { method: 'POST', p, token: credentials.owner, body: { action: 'arm', vector: 'grant', ttlSeconds: 30 } });
  assert.equal(armed.status, 200); assert.ok(armed.body.data.active.grant);
  const rel = await call(r9, { method: 'POST', p, token: credentials.owner, body: { action: 'release', vector: 'all' } });
  assert.equal(rel.body.data.normal, true); assert.equal(rel.body.data.released[0].vector, 'grant');
  assert.equal((await call(r9, { method: 'POST', p, token: credentials.owner, body: { action: 'arm', vector: 'bogus' } })).status, 400);
});

test('PRE-06: the agent reads its own session receipts plus the running turn, never another session', async (t) => {
  const dir = tmpdir(t, 'pre06');
  const ledger = [];
  const { r9 } = routes(dir, { ledger });
  const other = 'b'.repeat(64);
  r9.recordTurnUsage({ turnId: 'turn-1', cliSession: SESSION, entries: [
    { responseId: 'r1', turnId: 'turn-1', provider: 'p', model: 'm', tools: 3, usageReported: true, promptTokens: 1000, completionTokens: 200, status: 'COMPLETED' },
    { responseId: 'r1b', turnId: 'turn-1', provider: 'p', model: 'm', tools: 0, usageReported: true, promptTokens: 150, completionTokens: 50, status: 'COMPLETED' },
  ] });
  r9.recordTurnUsage({ turnId: 'turn-9', cliSession: other, entries: [{ responseId: 'r9', turnId: 'turn-9', provider: 'p', model: 'm', tools: 3, usageReported: true, promptTokens: 5000, completionTokens: 5000, status: 'COMPLETED' }] });
  ledger.push({ responseId: 'r2', turnId: 'turn-2', tools: 3, promptTokens: 300, completionTokens: 50 }, { responseId: 'r2b', turnId: 'turn-2', tools: 0, promptTokens: 40, completionTokens: 10 }, { responseId: 'r3', turnId: 'turn-2', tools: 3, subagentRunId: 'run_a', promptTokens: 999, completionTokens: 1 }, { responseId: 'r4', turnId: 'turn-7', tools: 3, promptTokens: 7, completionTokens: 7 });
  const u = r9.usageForTurn({ cliSession: SESSION, turnId: 'turn-2' });
  assert.equal(u.session.totalTokens, 1400);
  assert.equal(u.currentTurn.totalTokens, 400); assert.equal(u.currentTurn.modelCalls, 2);
  assert.equal(u.totalTokensIncludingCurrentTurn, 1800);
  assert.equal(u.source, 'core-durable-receipts');
  // The tool itself: scoped to the turn context's session.
  class AITool { constructor(s) { Object.assign(this, s); } }
  const ctx = { root: dir, cliSession: SESSION, turnId: 'turn-2', signal: new AbortController().signal, emit: () => {}, requestPermission: async () => 'once' };
  const tools = wt.createWorkspaceTools({ AITool, broker: { context: () => ctx }, protectedRoots: [], exes: { node: process.execPath }, childEnv: {}, usage: x => r9.usageForTurn(x) });
  const tool = tools.find(x => x.name === 'session_token_usage');
  const res = JSON.parse(await tool.execute({}, { exec: { sessionId: 's' } }));
  assert.equal(res.ok, true); assert.equal(res.session.totalTokens, 1400); assert.equal(res.currentTurn.totalTokens, 400);
  assert.equal(res.cost, 'UNAVAILABLE_NO_RATE_PROVENANCE');
  assert.match(res.costNote, /rupiah/i);
});

test('FIX-01: workspace_grep searches a single file, UTF-8 BOM, UTF-16LE, CRLF, long lines, multiline, (?i), and reports skipped files', (t) => {
  const root = tmpdir(t, 'fix01');
  fs.writeFileSync(path.join(root, 'a.txt'), 'satu\nKATAUJI dua\n');
  fs.writeFileSync(path.join(root, 'bom.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('KATAUJI di awal\n')]));
  fs.writeFileSync(path.join(root, 'u16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('baris\r\nkafe café 漢字 🚀\r\n', 'utf16le')]));
  fs.writeFileSync(path.join(root, 'crlf.txt'), 'AWAL_BARIS\r\nAKHIR_BARIS\r\n');
  fs.writeFileSync(path.join(root, 'long.txt'), 'x'.repeat(20000) + ' KODE-2026 ' + 'y'.repeat(20000) + '\n');
  fs.mkdirSync(path.join(root, 'node_modules')); fs.writeFileSync(path.join(root, 'node_modules', 'z.txt'), 'KATAUJI');
  const g = (pattern, base = '.', o = {}) => wt.grepWorkspace({ root, base: path.join(root, base), pattern, ...o });
  assert.equal(g('KATAUJI', 'a.txt').matches[0].line, 2, 'a single file path is searched (v1 returned 0)');
  assert.equal(g('^KATAUJI', 'bom.txt').matchCount, 1, 'BOM stripped');
  assert.equal(g('café', 'u16.txt').matches[0].line, 2); assert.equal(g('漢字').matches[0].encoding, 'utf-16le'); assert.equal(g('🚀').matchCount, 1);
  assert.equal(g('AKHIR_BARIS$', 'crlf.txt').matchCount, 1, 'CRLF line end does not break $');
  assert.equal(g('AWAL_BARIS\\nAKHIR_BARIS', '.').matchCount, 1, 'pattern containing \\n auto-enables cross-line matching even without multiline:true');
  assert.equal(g('(?s)AWAL_BARIS.+?AKHIR_BARIS', 'crlf.txt').matchCount, 1, 'inline (?s) auto-enables cross-line matching');
  assert.equal(g('AWAL_BARIS\\nAKHIR_BARIS', '.', { multiline: true }).matchCount, 1);
  assert.equal(g('^satu\\s+KATAUJI', 'a.txt').matchCount, 0, 'single-line \\s+ does not leak across newline when multiline is not requested');
  assert.equal(g('(ID|KODE)-\\d{4}', 'long.txt').matchCount, 1); assert.ok(g('KODE', 'long.txt').matches[0].text.length <= 202);
  assert.equal(g('(?i)kataUJI').matchCount, 2);
  assert.ok(g('KATAUJI').skipped.some(s => s.reason.startsWith('skipped_folder')));
  assert.throws(() => g('(unclosed'), /PATTERN_INVALID/);
});

test('FIX-06: allowlist accepts the documented node/python forms and refuses everything else with a reason', async (t) => {
  const root = tmpdir(t, 'fix06'); fs.writeFileSync(path.join(root, 'a.js'), ''); fs.writeFileSync(path.join(root, 'a.py'), '');
  const exes = { node: process.execPath, python: 'C:/py/python.exe' };
  for (const [c, a] of [['node', ['a.js', 'x']], ['node', ['-e', 'console.log(1)\nconsole.log(2)']], ['node', ['-p', '1+1']], ['node', ['--test']], ['node', ['--test', 'a.js', '--test-reporter=spec']], ['node', ['--check', 'a.js']], ['node', ['--version']],
    ['python', ['a.py']], ['python', ['-c', 'print(1)']], ['python', ['-m', 'pytest', '-q']], ['python', ['-m', 'unittest']], ['python', ['-m', 'py_compile', 'a.py']], ['python', ['--version']]])
    assert.doesNotThrow(() => wt.allowCommand(root, c, a, exes), [c, ...a].join(' '));
  assert.ok(wt.allowCommand(root, 'node', ['--test', 'a.js'], exes).args.includes('--test-isolation=none'), 'injects --test-isolation=none so node --test does not deadlock on AppContainer named-pipe IPC');
  for (const [c, a] of [['npm', ['test']], ['npx', ['x']], ['cmd', ['/c', 'dir']], ['pwsh', []], ['node', ['--inspect', 'a.js']], ['node', ['-r', 'x', 'a.js']], ['node', ['../b.js']], ['python', ['-m', 'pip', 'install', 'x']], ['node', ['--check', 'a.js', 'extra']]])
    assert.throws(() => wt.allowCommand(root, c, a, exes), /^Error: COMMAND_NOT_ALLOWED: /, [c, ...a].join(' '));
  assert.throws(() => wt.allowCommand(root, 'python', ['-c', 'print(1)'], { node: process.execPath, python: null }), /PYTHON_UNAVAILABLE/);
  assert.ok(wt.RUN_MS >= 300000 && wt.DELEGATE_FOLLOW_MS >= 600000, 'finite raised limits');
  class AITool { constructor(s) { Object.assign(this, s); } }
  const tools = wt.createWorkspaceTools({ AITool, broker: { context: () => null }, protectedRoots: [], exes, childEnv: {}, pandawa: { workers: ['janaka'], start() {}, view() {}, cancel() {} } });
  const lim = n => { const x = tools.find(y => y.name === n); return typeof x.timeoutMs === 'function' ? x.timeoutMs({}) : null; };
  assert.equal(lim('workspace_run'), wt.RUN_MS + wt.TOOL_GRACE_MS);
  assert.equal(lim('pandawa_delegate'), wt.DELEGATE_FOLLOW_MS + wt.TOOL_GRACE_MS);
  assert.equal(lim('workspace_shell'), 630000);
  // Per-call timeout signal reaches workspace tools via harness.callSignal() even when ToolExecutor omits execution.signal.
  let seenAborted = false;
  class TimeoutExec {
    classify(e) { return e?.code || 'EXECUTION_ERROR'; }
    failOne(step, call, controller, error) { return { toolCallId: call.id, name: call.name, result: { error: { code: this.classify(error), message: error.message } } }; }
    withToolTimeout(p) { return p; }
    async runOne(call) {
      return { name: call.name, result: await this.withToolTimeout(new Promise(resolve => {
        const sig = harness.callSignal();
        sig?.addEventListener('abort', () => { seenAborted = true; resolve('aborted'); }, { once: true });
      }), call.name) };
    }
  }
  harness.installExecutorInstrumentation({ RuntimeExecutor: TimeoutExec, turnContext, timeoutFor: () => 40 });
  await assert.rejects(new TimeoutExec().runOne({ id: 't', name: 'workspace_shell', arguments: {} }), /melebihi/);
  assert.equal(seenAborted, true, 'callSignal aborted when withToolTimeout fired');
  // Real AppContainer execution of node -p and node --test (verifies lpDesktop="" + CREATE_NO_WINDOW prevents 0xC0000142).
  const realPy = (() => {
    for (const d of String(process.env.PATH || '').split(path.delimiter)) {
      if (!d || /WindowsApps/i.test(d)) continue;
      const p = path.join(d, 'python.exe');
      try { if (fs.statSync(p).isFile()) return p; } catch {}
    }
    return null;
  })();
  if (realPy) {
    const sbDir = tmpdir(t, 'fix06sb');
    fs.writeFileSync(path.join(root, 'mini.test.js'), 'const test=require("node:test"),assert=require("node:assert");test("1+1",()=>assert.equal(1+1,2));\n');
    wt.configureSandbox({ python: realPy, ledger: path.join(sbDir, 'grants.jsonl'), scratch: sbDir });
    const rEval = await wt.runProcess(process.execPath, ['-p', '6*7'], root, { SystemRoot: process.env.SystemRoot, PATH: process.env.SystemRoot + '\\System32' }, null, realPy);
    assert.equal(rEval.ok, true); assert.equal(rEval.exitCode, 0); assert.equal(rEval.stdout.trim(), '42');
    const rTest = await wt.runProcess(process.execPath, ['--test', '--test-isolation=none', 'mini.test.js'], root, { SystemRoot: process.env.SystemRoot, PATH: process.env.SystemRoot + '\\System32' }, null, realPy);
    assert.equal(rTest.ok, true); assert.equal(rTest.exitCode, 0);
  }
});

test('Bagian 8: a delegated run carries the turn workspace: file tools only, context bound to the turn root, removed after the run', async (t) => {
  const dir = tmpdir(t, 'agt'); const ws = tmpdir(t, 'agtws');
  fs.writeFileSync(path.join(ws, 'catatan.txt'), 'satu\ndua\ntiga\n');
  const contexts = new Map(); let seen = null; const asked = [];
  const hub = { createPandawaSession() {}, async run(worker, task, { exec }) {
    const key = exec.sessionId + '>worker:' + worker; const ctx = contexts.get(key);
    seen = { worker, exec, hasCtx: !!ctx, root: ctx?.root, store: turnContext.getStore(), task };
    const before = fs.readFileSync(path.join(ctx.root, 'catatan.txt'), 'utf8');
    assert.equal(await ctx.requestPermission({ tool: 'workspace_write', run: 'catatan.txt' }), 'once');
    fs.writeFileSync(path.join(ctx.root, 'catatan.txt'), before + 'SELESAI\n');
    return { ok: true, output: 'Laporan lengkap dari Janaka sesudah membaca dan memperbarui berkas catatan.txt di workspace kerja delegasi (pengantar panjang lebih dari 240 karakter untuk memastikan isi berkas tidak pernah terpotong sebelum sampai ke Damar):\n\n' + fs.readFileSync(path.join(ctx.root, 'catatan.txt'), 'utf8') };
  } };
  const { r9 } = routes(dir, { hub, toolContexts: contexts, turnContext, subagentTools: wt.SUBAGENT_WORKSPACE_TOOLS });
  class AITool { constructor(s) { Object.assign(this, s); } }
  const parentCtx = { root: ws, cliSession: SESSION, turnId: 'turn-parent', signal: new AbortController().signal, requestPermission: async c => { asked.push(c); return 'once'; }, emit: () => {} };
  const delegateTool = wt.createWorkspaceTools({ AITool, broker: { context: () => parentCtx }, protectedRoots: [], exes: { node: process.execPath }, childEnv: {}, pandawa: r9.pandawa }).find(x => x.name === 'pandawa_delegate');
  const delRes = JSON.parse(await delegateTool.execute({ worker: 'janaka', task: 'Baca catatan.txt, tambah SELESAI, laporkan isinya.' }, { exec: { sessionId: 'parent' } }));
  assert.equal(delRes.ok, true);
  assert.equal(delRes.state, 'COMPLETED');
  assert.match(delRes.output, /satu\ndua\ntiga\nSELESAI/, 'full multi-line sub-agent output (>240 chars) reaches Damar intact');
  assert.equal(fs.readFileSync(path.join(ws, 'catatan.txt'), 'utf8'), 'satu\ndua\ntiga\nSELESAI\n');
  assert.equal(seen.hasCtx, true); assert.equal(seen.root, ws);
  assert.deepEqual(seen.exec.capabilitySet, wt.SUBAGENT_WORKSPACE_TOOLS);
  assert.ok(!seen.exec.capabilitySet.some(n => /shell|run|delegate|computer/.test(n)));
  assert.equal(seen.store.id, 'turn-parent'); assert.equal(seen.store.subagent.worker, 'janaka');
  assert.match(seen.task, /Workspace kerjamu: /);
  assert.equal(asked.some(c => String(c.scope || '').includes('sub-agent janaka')), true, 'the parent turn Gate decides the sub-agent write');
  assert.equal(contexts.size, 0, 'context removed after the run');
  // Without a workspace (HTTP route / subagent run): unchanged zero-tool run.
  const s2 = r9.pandawa.start({ requestId: 'agent_test_000002', cliSession: SESSION, worker: 'nakula', task: 'Ringkas.' });
  for (let i = 0; i < 100 && !['COMPLETED', 'FAILED'].includes(r9.pandawa.view(s2.body.data.runId).state); i++) await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(seen.exec.capabilitySet, ['__none__']); assert.equal(seen.exec.role, 'user');
});
