'use strict';
// Regression tests for BRIEF-JANAKA-TURN:
//  1. Janaka / Pandawa sub-agent delegation: non-stream explicit stream:false + SSE reassembly in provider-router,
//     removal of contradictory opencode_run directive when opencode_run is absent, signal forwarding, honest
//     EMPTY_SUBAGENT_OUTPUT failure, and 5 real delegated runs with recorded subagent_tool_calls > 0 and non-empty output.
//  2. TurnController parallel lastFingerprint race fix (both snapshot host-patch & canonical src/), raised default
//     tool budget (64) without breaking env/explicit overrides, long multi-tool turns free of false LOOP_CYCLE, and
//     genuine cycles (A-B-A-B, A-B-C-A-B-C, A-A-A-A, alternating errors) still caught.
//  3. Turn cancellation / AbortError does NOT poison provider key cooldown or trigger failover.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createProviderRouter, parseJsonOrSse, isCancelledError } = require('../src/core-host/provider-router.cjs');
const { createKeyPool } = require('../src/core-host/provider-keys.cjs');
const { createProviderBudget, byteInputBound } = require('../src/core-host/provider-budget.cjs');
const harness = require('../src/core-host/harness-instrumentation.cjs');
const { createR9Routes, appendDurable, readJsonl } = require('../src/core-host/r9-routes.cjs');
const { createAgentTurns, turnContext } = require('../src/core-host/agent-turns.cjs');
const wt = require('../src/core-host/workspace-tools.cjs');
const OpenRouterMapper = require('../core-snapshot/src/ai/providers/openrouter/OpenRouterMapper.js');
const { TurnController: CanonicalTurnController } = require('../../../src/ai/tools/TurnController.js');
const CanonicalRuntimeExecutor = require('../../../src/ai/executors/RuntimeExecutor.js');
const { createInternalGrantDomain } = require('../../../src/ai/tools/internalGrant.js');

const SESSION = 'b'.repeat(64);
const tmpdir = (t, tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-janakaturn-' + tag + '-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

// ------------------------------------------------------------------ 1. provider-router SSE & stream:false
test('provider-router: parseJsonOrSse reassembles SSE text, tool_calls, reasoning, and usage into OpenAI completion JSON', () => {
  const sse = [
    'data: {"id":"chatcmpl-1","model":"ag/gemini-4-hydrogen-medium","created":1700000000,"choices":[{"index":0,"delta":{"role":"assistant","reasoning":"cek berkas"}}]}',
    '',
    'data: {"id":"chatcmpl-1","model":"ag/gemini-4-hydrogen-medium","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"workspace_read","arguments":"{\\"path\\":\\""}}]}}]}',
    '',
    'data: {"id":"chatcmpl-1","model":"ag/gemini-4-hydrogen-medium","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"catatan.txt\\"}"}}]}}]}',
    '',
    'data: {"id":"chatcmpl-1","model":"ag/gemini-4-hydrogen-medium","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":25,"total_tokens":145}}',
    '',
    'data: [DONE]',
    '',
  ].join('\n');
  const parsed = parseJsonOrSse(sse, 'text/event-stream');
  assert.equal(parsed.id, 'chatcmpl-1');
  assert.equal(parsed.model, 'ag/gemini-4-hydrogen-medium');
  assert.equal(parsed.choices.length, 1);
  assert.equal(parsed.choices[0].message.role, 'assistant');
  assert.equal(parsed.choices[0].message.reasoning, 'cek berkas');
  assert.equal(parsed.choices[0].message.tool_calls.length, 1);
  assert.equal(parsed.choices[0].message.tool_calls[0].id, 'call_1');
  assert.equal(parsed.choices[0].message.tool_calls[0].function.name, 'workspace_read');
  assert.deepEqual(JSON.parse(parsed.choices[0].message.tool_calls[0].function.arguments), { path: 'catatan.txt' });
  assert.equal(parsed.choices[0].finish_reason, 'tool_calls');
  assert.deepEqual(parsed.usage, { prompt_tokens: 120, completion_tokens: 25, total_tokens: 145 });

  // OpenRouterMapper consumes the reassembled payload and produces real AIToolCall(s) + usage.
  const mapped = new OpenRouterMapper().toResponse(parsed);
  assert.equal(mapped.toolCalls.length, 1);
  assert.equal(mapped.toolCalls[0].name, 'workspace_read');
  assert.deepEqual(mapped.toolCalls[0].arguments, { path: 'catatan.txt' });
  assert.equal(mapped.usage.promptTokens, 120);
  assert.equal(mapped.usage.completionTokens, 25);

  // Multiple distinct tool calls in separate SSE chunks without `index` (keyed by `id`) must not collide
  const sseNoIdx = [
    'data: {"id":"chatcmpl-2","model":"m","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"id":"call_a","type":"function","function":{"name":"workspace_read","arguments":"{\\"path\\":\\"a.txt\\"}"}}]}}]}',
    'data: {"id":"chatcmpl-2","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"id":"call_b","type":"function","function":{"name":"workspace_read","arguments":"{\\"path\\":\\"b.txt\\"}"}}]}}]}',
    'data: [DONE]',
  ].join('\n');
  const parsedNoIdx = parseJsonOrSse(sseNoIdx, 'text/event-stream');
  const mappedNoIdx = new OpenRouterMapper().toResponse(parsedNoIdx);
  assert.equal(mappedNoIdx.toolCalls.length, 2);
  assert.deepEqual(mappedNoIdx.toolCalls.map(c => c.arguments.path), ['a.txt', 'b.txt']);
});

test('provider-router: installCanonical non-stream POST stamps stream:false and tolerates SSE replies without empty output', async (t) => {
  const seenBodies = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenBodies.push({ url: req.url, body });
      if (seenBodies.length === 1) {
        // Simulate a router that returns SSE even when stream:false was sent
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end([
          'data: {"id":"sse-1","model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"Halo "}}]}\n\n',
          'data: {"id":"sse-1","model":"m","choices":[{"index":0,"delta":{"content":"Janaka!"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}\n\n',
          'data: [DONE]\n\n',
        ].join(''));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'json-2', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const pool = createKeyPool();
  pool.set('p1', [{ kid: 'k1', secret: 'secret-1', enabled: true }]);
  const target = { id: 'p1', baseUrl, model: 'm', executable: true, kind: 'live' };
  const registry = { pool, active: () => target, targets: () => [target], persistHealth: () => {}, limitsOf: () => ({ maxConcurrency: 4 }) };
  const router = createProviderRouter({ registry });
  const fakeHttp = { post: async () => { throw Error('should use transport'); }, stream: async () => { throw Error('unused'); } };
  router.installCanonical(fakeHttp, { transport: true });

  const r1 = await fakeHttp.post(baseUrl + '/chat/completions', { body: { model: 'm', messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(r1.success, true);
  assert.equal(seenBodies[0].body.stream, false, 'non-stream completion POST explicitly sends stream:false');
  assert.equal(r1.data.choices[0].message.content, 'Halo Janaka!');
  assert.equal(r1.data.usage.total_tokens, 14);

  const r2 = await fakeHttp.post(baseUrl + '/chat/completions', { body: { model: 'm', messages: [{ role: 'user', content: 'hi2' }] } });
  assert.equal(r2.success, true);
  assert.equal(seenBodies[1].body.stream, false);
  assert.equal(r2.data.choices[0].message.content, 'OK');
});

// ------------------------------------------------------------------ 2. Turn cancellation does NOT poison cooldown
test('provider-router: turn cancellation (AbortError) does NOT poison key cooldown or trigger failover', async (t) => {
  const dir = tmpdir(t, 'cancel-cooldown');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    if (requests === 1) {
      // Hold open until client aborts
      req.on('close', () => { try { res.end(); } catch {} });
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'ok-after-cancel', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'SEHAT' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const pool = createKeyPool();
  pool.set('p1', [{ kid: 'primary', secret: 'sec', enabled: true }]);
  const target = { id: 'p1', baseUrl, model: 'm', executable: true, kind: 'live' };
  const registry = { pool, active: () => target, targets: () => [target], persistHealth: () => {}, limitsOf: () => ({ maxConcurrency: 4 }) };
  const fakeHttp = { post: async () => ({ success: true }), stream: async () => { throw Error('unused'); } };
  const budget = createProviderBudget({ file: path.join(dir, 'usage.jsonl'), httpClient: fakeHttp, turnContext, provider: () => target, inputTokenBound: byteInputBound });
  const streamAc = new AbortController();
  const router = createProviderRouter({ registry, budget, signalOf: () => streamAc.signal });

  const ac = new AbortController();
  setTimeout(() => ac.abort(Object.assign(Error('LEASE_LOST'), { name: 'AbortError' })), 40);
  const cancelled = await router.dispatch({ targets: [target], body: { messages: [{ role: 'user', content: 'slow' }] }, signal: ac.signal });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);

  // Key must remain healthy with zero cooldown!
  let k = pool.view('p1').keys[0];
  assert.equal(k.status, 'untested', 'key must not enter cooldown/error after dispatch cancellation');
  assert.equal(k.health.cooldownUntil, 0, 'key cooldownUntil must stay 0 after dispatch cancellation');

  // Immediate next request must succeed (no NO_UPSTREAM_AVAILABLE)
  const next = await router.dispatch({ targets: [target], body: { messages: [{ role: 'user', content: 'fast' }] } });
  assert.equal(next.ok, true);
  assert.equal(next.value.data.choices[0].message.content, 'SEHAT');
  assert.equal(isCancelledError(Object.assign(Error('The operation was aborted'), { name: 'AbortError' })), true);

  // Also verify installCanonical stream cancellation does NOT poison cooldown!
  const streamHttp = {
    post: async () => ({ success: true }),
    stream: async () => {
      streamAc.abort(Object.assign(Error('LEASE_LOST'), { name: 'AbortError' }));
      throw Object.assign(Error('The operation was aborted'), { name: 'AbortError' });
    },
  };
  router.installCanonical(streamHttp, { transport: true });
  await assert.rejects(() => streamHttp.stream(baseUrl + '/chat/completions', { body: { model: 'm', messages: [{ role: 'user', content: 'cancel-stream' }] } }), /aborted/i);
  k = pool.view('p1').keys[0];
  assert.equal(k.status, 'ok', 'key status must stay ok after canonical stream cancellation');
  assert.equal(k.health.cooldownUntil, 0, 'key cooldownUntil must stay 0 after canonical stream cancellation');
});

// ------------------------------------------------------------------ 3. TurnController race fix & budget
test('TurnController (snapshot host patch + canonical): parallel read calls with distinct args never trigger false LOOP_CYCLE', async () => {
  // Fresh isolated TurnController class matching snapshot shape (default 12 + shared lastFingerprint)
  const SnapshotTCPath = require.resolve('../core-snapshot/src/ai/tools/TurnController.js');
  const SnapshotAV = require('../core-snapshot/src/ai/tools/ArgumentValidator.js');
  delete require.cache[SnapshotTCPath];
  const { TurnController: SnapshotTC } = require(SnapshotTCPath);
  harness.installTurnControllerPatch({ TurnController: SnapshotTC, ArgumentValidator: SnapshotAV });

  for (const [label, TC] of [['snapshot-patched', SnapshotTC], ['canonical-src', CanonicalTurnController]]) {
    const tc = new TC({});
    // (a) Out-of-order concurrent invocations of the same tool with 8 distinct files (using explicit tokens)
    const tokens = [];
    for (let i = 1; i <= 8; i++) tokens.push(tc.beginTool('workspace_read', { path: `fakta-${i}.txt` }));
    assert.equal(tc.maxToolCalls, 64, `${label}: untouched default upgraded to 64`);
    // Finish in scrambled order (reverse) — previously all 8 pushed fakta-8.txt -> false LOOP_CYCLE on 4th
    for (const tok of [...tokens].reverse()) {
      assert.doesNotThrow(() => tc.endTool('workspace_read', null, tok), `${label}: out-of-order parallel distinct read must not cycle`);
    }

    // (b) Legacy callers (no explicit token passed): FIFO m.pending still tracks per-call fingerprints
    const tc2 = new TC({});
    for (let i = 1; i <= 6; i++) tc2.beginTool('skill_search', { query: `req-${i}` });
    for (let i = 1; i <= 6; i++) {
      assert.doesNotThrow(() => tc2.endTool('skill_search', null), `${label}: legacy parallel distinct skill_search must not cycle`);
    }

    // (c) Long multi-tool turn (>12 calls, e.g. 24 distinct tool calls) succeeds cleanly without false budget/cycle stop
    const tcLong = new TC({});
    for (let i = 1; i <= 24; i++) {
      const tok = tcLong.beginTool(i % 2 === 0 ? 'workspace_read' : 'skill_search', { item: i });
      tcLong.endTool(tok, null);
    }
    assert.equal(tcLong.totalCalls, 24, `${label}: 24 distinct multi-tool calls succeed`);
    assert.ok(!tcLong.stopRequested, `${label}: stopRequested stays false on legitimate multi-tool turn`);

    // (d) Genuine cycles STILL detected!
    // Period 2: A-B-A-B
    const tcP2 = new TC({});
    assert.throws(() => {
      for (const p of ['a.txt', 'b.txt', 'a.txt', 'b.txt']) {
        const tok = tcP2.beginTool('workspace_read', { path: p });
        tcP2.endTool(tok, null);
      }
    }, /LOOP_CYCLE/, `${label}: genuine A-B-A-B cycle still caught`);

    // Period 3: A-B-C-A-B-C
    const tcP3 = new TC({});
    assert.throws(() => {
      for (const p of ['a.txt', 'b.txt', 'c.txt', 'a.txt', 'b.txt', 'c.txt']) {
        const tok = tcP3.beginTool('workspace_read', { path: p });
        tcP3.endTool(tok, null);
      }
    }, /LOOP_CYCLE/, `${label}: genuine A-B-C-A-B-C cycle still caught`);

    // Exact repeat 4x: A-A-A-A
    const tcRepeat = new TC({});
    assert.throws(() => {
      for (let i = 0; i < 4; i++) {
        const tok = tcRepeat.beginTool('workspace_read', { path: 'same.txt' });
        tcRepeat.endTool(tok, null);
      }
    }, /LOOP_CYCLE/, `${label}: genuine A-A-A-A repeat still caught`);

    // Double-endTool on same token is idempotent (failOne catch path cannot double-push or double-throw)
    const tcIdem = new TC({});
    let caught = null;
    for (const p of ['a.txt', 'b.txt', 'a.txt', 'b.txt']) {
      const tok = tcIdem.beginTool('workspace_read', { path: p });
      try { tcIdem.endTool(tok, null); } catch (e) { caught = e; assert.doesNotThrow(() => tcIdem.endTool(tok, 'POLICY_DENIED'), `${label}: second endTool on ended token is a no-op`); }
    }
    assert.ok(caught && /LOOP_CYCLE/.test(caught.message));

    // Explicit maxToolCalls override is still respected
    const tcCap = new TC({});
    tcCap.maxToolCalls = 3;
    for (let i = 0; i < 3; i++) { const tok = tcCap.beginTool('t', { i }); tcCap.endTool(tok, null); }
    assert.throws(() => tcCap.beginTool('t', { i: 4 }), /MAX_TOOL_CALLS/, `${label}: explicit maxToolCalls still enforced`);
  }
});

test('RuntimeExecutor parallel read batch (Promise.all): 16 concurrent reads out-of-order succeed without false LOOP_CYCLE, and real A-B-A-B stops cleanly', async () => {
  const grantDomain = createInternalGrantDomain();
  let round = 0;
  const service = {
    async chat() {
      round++;
      if (round === 1) {
        return {
          content: '',
          toolCalls: Array.from({ length: 8 }, (_, i) => ({ id: `c1_${i}`, name: 'read_item', arguments: { idx: i } })),
        };
      }
      if (round === 2) {
        return {
          content: '',
          toolCalls: Array.from({ length: 8 }, (_, i) => ({ id: `c2_${i}`, name: 'read_item', arguments: { idx: i + 8 } })),
        };
      }
      return { content: 'SEMUA_16_TERBACA', toolCalls: [] };
    },
  };
  const executor = new CanonicalRuntimeExecutor(service, { callTimeout: 5000, grantDomain });
  const delays = [40, 5, 30, 10, 35, 15, 25, 0];
  executor.setToolRegistry({
    get: name => (name === 'read_item' ? {
      name: 'read_item',
      description: 'Read item',
      parameters: { type: 'object', properties: { idx: { type: 'number' } } },
      meta: { readOnly: true },
      execute: async (args) => {
        await new Promise(r => setTimeout(r, delays[args.idx % delays.length]));
        return { ok: true, idx: args.idx };
      },
    } : null),
  });
  const grant = grantDomain.mintCanonicalInternalGrant({ authorizedTools: ['read_item'], role: 'superadmin', provenance: 'test' });
  const res = await executor.execute({ messages: [{ role: 'user', content: 'baca 16 item paralel' }], exec: grant });
  assert.equal(res.content, 'SEMUA_16_TERBACA');

  // Genuine A-B-A-B loop across sequential rounds is still detected and stopped cleanly
  let loopRound = 0;
  const loopService = {
    async chat() {
      loopRound++;
      const idx = loopRound % 2 === 1 ? 1 : 2;
      return { content: '', toolCalls: [{ id: `l_${loopRound}`, name: 'read_item', arguments: { idx } }] };
    },
  };
  const loopExec = new CanonicalRuntimeExecutor(loopService, { callTimeout: 5000, grantDomain });
  loopExec.setToolRegistry({
    get: name => (name === 'read_item' ? {
      name: 'read_item',
      description: 'Read item',
      parameters: { type: 'object', properties: { idx: { type: 'number' } } },
      meta: { readOnly: true },
      execute: async (args) => ({ ok: true, idx: args.idx }),
    } : null),
  });
  const loopRes = await loopExec.execute({ messages: [{ role: 'user', content: 'loop' }], exec: grant });
  assert.match(String(loopRes.content), /LOOP_CYCLE|siklus/i, 'genuine A-B-A-B loop must stop with LOOP_CYCLE reason');
});

test('Snapshot RuntimeExecutor + harness.installTurnControllerPatch + installExecutorInstrumentation: live Core composition passes 16 parallel out-of-order reads and catches real A-B-A-B', async () => {
  const SnapExecPath = require.resolve('../core-snapshot/src/ai/executors/RuntimeExecutor.js');
  const SnapTCPath = require.resolve('../core-snapshot/src/ai/tools/TurnController.js');
  const SnapAVPath = require.resolve('../core-snapshot/src/ai/tools/ArgumentValidator.js');
  const SnapGrant = require('../core-snapshot/src/ai/tools/internalGrant.js');
  const SnapshotRuntimeExecutor = require(SnapExecPath);
  const { TurnController: SnapshotTC } = require(SnapTCPath);
  const SnapshotAV = require(SnapAVPath);
  harness.installTurnControllerPatch({ TurnController: SnapshotTC, ArgumentValidator: SnapshotAV });
  const observed = [];
  harness.installExecutorInstrumentation({
    RuntimeExecutor: SnapshotRuntimeExecutor,
    turnContext,
    onToolResult: o => observed.push(o),
  });

  const grantDomain = SnapGrant.createInternalGrantDomain();
  const grant = grantDomain.mintCanonicalInternalGrant({ authorizedTools: ['workspace_read'], role: 'superadmin', provenance: 'test' });
  const delays = [35, 5, 25, 0, 30, 10, 20, 15];
  let round = 0;
  const exec1 = new SnapshotRuntimeExecutor({
    async chat() {
      round++;
      if (round === 1) return { content: '', toolCalls: Array.from({ length: 8 }, (_, i) => ({ id: `s1_${i}`, name: 'workspace_read', arguments: { path: `fakta-${i}.txt` } })) };
      if (round === 2) return { content: '', toolCalls: Array.from({ length: 8 }, (_, i) => ({ id: `s2_${i}`, name: 'workspace_read', arguments: { path: `fakta-${i + 8}.txt` } })) };
      return { content: 'SNAPSHOT_16_OK', toolCalls: [] };
    },
  }, { callTimeout: 5000, grantDomain });
  exec1.setToolRegistry({
    get: name => name === 'workspace_read' ? {
      name: 'workspace_read',
      description: 'Read workspace file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      meta: { readOnly: true },
      execute: async args => {
        const idx = Number(/(\d+)/.exec(args.path)?.[1] || 0);
        await new Promise(r => setTimeout(r, delays[idx % delays.length]));
        return JSON.stringify({ ok: true, path: args.path });
      },
    } : null,
  });
  const res1 = await exec1.execute({ messages: [{ role: 'user', content: 'baca 16 berkas' }], exec: grant });
  assert.equal(res1.content, 'SNAPSHOT_16_OK');
  assert.equal(observed.filter(o => o.failed).length, 0, 'zero failures / zero false LOOP_CYCLE on 16 parallel reads');

  // Genuine A-B-A-B loop still stopped cleanly on snapshot executor
  let lr = 0;
  const exec2 = new SnapshotRuntimeExecutor({
    async chat() {
      lr++;
      return { content: '', toolCalls: [{ id: `sl_${lr}`, name: 'workspace_read', arguments: { path: lr % 2 === 1 ? 'x.txt' : 'y.txt' } }] };
    },
  }, { callTimeout: 5000, grantDomain });
  exec2.setToolRegistry({
    get: name => name === 'workspace_read' ? {
      name: 'workspace_read',
      description: 'Read workspace file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      meta: { readOnly: true },
      execute: async args => JSON.stringify({ ok: true, path: args.path }),
    } : null,
  });
  const res2 = await exec2.execute({ messages: [{ role: 'user', content: 'loop snapshot' }], exec: grant });
  assert.match(String(res2.content), /LOOP_CYCLE|siklus/i, 'snapshot executor still stops genuine A-B-A-B cycle');
});

// ------------------------------------------------------------------ 4. Sub-agent Janaka delegation patch + 5 real delegations
test('Janaka sub-agent delegation: no contradictory opencode_run prompt, honest EMPTY_SUBAGENT_OUTPUT failure, and 5 real delegations record subagent_tool_calls > 0', async (t) => {
  const dir = tmpdir(t, 'janaka5');
  const ws = tmpdir(t, 'janaka5-ws');
  const Auth = require('../core-snapshot/src/ai/tools/Authorization.js');

  // Fake hub mirroring snapshot agentHub.js runWorker + run contract
  let lastPrompt = null;
  let lastTools = null;
  let lastSignal = null;
  let emptyMode = false;
  const toolLog = [];

  const contexts = new Map();
  class AITool { constructor(s) { Object.assign(this, s); } }
  const wsTools = wt.createWorkspaceTools({
    AITool,
    broker: { context: id => contexts.get(id) || null },
    protectedRoots: [],
    exes: { node: process.execPath },
    childEnv: {},
  });
  const allowedTools = wsTools.filter(x => wt.SUBAGENT_WORKSPACE_TOOLS.includes(x.name));
  const aiRuntime = {
    tools: () => allowedTools.map(x => ({ name: x.name, description: x.description, parameters: x.parameters })),
    async chat(req) {
      lastPrompt = req.messages[0].content;
      lastTools = req.tools.map(x => x.name);
      lastSignal = req.signal || null;
      if (emptyMode) return { content: '' };
      // Execute real workspace_read tool bound to this sub-agent's sessionId (via turnContext + toolContexts)
      const readTool = allowedTools.find(x => x.name === 'workspace_read');
      const m = /file\s+(\S+\.txt)/i.exec(lastPrompt);
      const targetFile = m ? m[1] : 'f1.txt';
      const raw = await readTool.execute({ path: targetFile }, { exec: { sessionId: req.sessionId }, ingress: { sessionId: req.sessionId } });
      const parsed = JSON.parse(raw);
      toolLog.push({ sessionId: req.sessionId, tool: 'workspace_read', path: targetFile, ok: parsed.ok });
      // Record into parent turn metrics via turns.noteToolResult (same observation hook as RuntimeExecutor instrumentation)
      turns.noteToolResult({ store: turnContext.getStore(), first: true, failed: !parsed.ok, layer: 'host-tool', call: { name: 'workspace_read', arguments: { path: targetFile } }, hostError: parsed.ok ? null : parsed.error });
      return { content: `Janaka selesai membaca ${targetFile}: ${parsed.content.trim()}` };
    },
  };
  const hub = {
    createPandawaSession() {},
    resolveAgentId: id => String(id).toLowerCase(),
    get: id => ({ id, kind: 'worker', label: 'Janaka (rekayasa & implementasi)', role: 'Rekayasa & implementasi' }),
    delegatedRoleOf: exec => String(exec?.role || 'user').toLowerCase(),
    assertRestrictionsPreserved: (exec, req) => Auth.assertRestrictionPreserved(exec, req),
    async runWorker() { throw Error('should be patched'); },
    async run() { throw Error('should be patched'); },
  };
  assert.equal(harness.installSubagentDelegationPatch({ hub, aiRuntime, Authorization: Auth, turnContext }), true);

  const ledger = [];
  const activeProv = { id: 'live-test', model: 'm', executable: true, kind: 'live', ledger };
  const turns = createAgentTurns({
    aiRuntime: { stream: async function* () { yield { delta: 'ok' }; } },
    authorize: () => {},
    activeProvider: () => activeProv,
    isProtectedRoot: () => false,
    recordUsage: () => {},
    journalFile: path.join(dir, 'agent-turns.jsonl'),
    appendDurable,
    readJsonl,
  });
  const r9 = createR9Routes({
    directory: dir,
    credentials: { owner: 'o', requester: 'r' },
    hub,
    registry: { active: () => activeProv, list: () => ({ active: 'live-test', providers: [] }), targets: () => [] },
    turns,
    toolContexts: contexts,
    turnContext,
    subagentTools: wt.SUBAGENT_WORKSPACE_TOOLS,
  });

  // Start a parent turn so turns.metrics tracks subagentToolCalls
  const parentTurn = turns.start({ cliSession: SESSION, client: 'test-client', text: 'delegasi 5x', cwd: ws, owner: true });
  const parentCtx = { root: ws, cliSession: SESSION, turnId: parentTurn.turnId, signal: new AbortController().signal, requestPermission: async () => 'once', emit: () => {} };
  const delegateTool = wt.createWorkspaceTools({
    AITool,
    broker: { context: () => parentCtx },
    protectedRoots: [],
    exes: { node: process.execPath },
    childEnv: {},
    pandawa: r9.pandawa,
  }).find(x => x.name === 'pandawa_delegate');

  // Run 5 real delegations to Janaka
  for (let i = 1; i <= 5; i++) {
    const fname = `catatan-${i}.txt`;
    fs.writeFileSync(path.join(ws, fname), `ISI_VALID_${i}\n`);
    const res = JSON.parse(await delegateTool.execute({ worker: 'janaka', task: `Baca file ${fname} lalu laporkan isinya.` }, { exec: { sessionId: 'parent' } }));
    assert.equal(res.ok, true, `delegasi #${i} must succeed`);
    assert.equal(res.state, 'COMPLETED', `delegasi #${i} must reach COMPLETED`);
    assert.match(res.output, new RegExp(`ISI_VALID_${i}`), `delegasi #${i} must return real file content`);
    assert.ok(!/WAJIB delegasikan ke opencode/i.test(lastPrompt), 'must NOT inject contradictory opencode_run directive');
    assert.deepEqual([...lastTools].sort(), [...wt.SUBAGENT_WORKSPACE_TOOLS].sort(), 'all 5 delegated workspace tools offered');
    assert.ok(lastSignal && typeof lastSignal.aborted === 'boolean', 'AbortSignal forwarded to aiRuntime.chat');
  }

  assert.equal(toolLog.length, 5, '5 real workspace_read tool calls executed by Janaka');
  assert.equal(turns.get(parentTurn.turnId).metrics.subagentToolCalls, 5, 'parent turn recorded subagentToolCalls === 5');

  // Empty output must fail honestly as EMPTY_SUBAGENT_OUTPUT (never COMPLETED with output: null)
  emptyMode = true;
  const emptyRes = JSON.parse(await delegateTool.execute({ worker: 'janaka', task: 'Baca file catatan-1.txt' }, { exec: { sessionId: 'parent' } }));
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.state, 'FAILED');
  assert.equal(emptyRes.error, 'EMPTY_SUBAGENT_OUTPUT');
});
