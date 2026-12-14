'use strict';
// Core-side Pandawa run lifecycle + durable per-session usage receipts for the isolated host.
// Runs execute the canonical agentHub worker path (no local orchestrator); the only provider is the
// offline fixture. Mutations need the Owner credential; reads accept requester or owner.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

const WORKERS = Object.freeze(['puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa']);
const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN']);
const MAX_RUNS = 256, MAX_QUEUE = 8;

function appendDurable(file, row) {
  const fd = fs.openSync(file, 'a+');
  try {
    // After a crash mid-append the file can end in a torn line; start a fresh line so this row is not glued onto it.
    const size = fs.fstatSync(fd).size, last = Buffer.alloc(1);
    const torn = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
    fs.writeSync(fd, (torn ? '\n' : '') + JSON.stringify(row) + '\n'); fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}
// A torn final line (crash mid-append) is ignored; corruption anywhere else fails closed.
function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const last = lines[lines.length - 1] === '' ? lines.length - 2 : lines.length - 1;
  const rows = [];
  lines.forEach((line, i) => {
    if (!line) return;
    try { rows.push(JSON.parse(line)); } catch { if (i !== last) throw Error('CORRUPT_DURABLE_LEDGER'); }
  });
  return rows;
}
// COREFIX: append-only journals grow for days (activity.jsonl alone reached 3.1 MB); a full
// readFileSync + JSON.parse of every row per hot poll (Control Logs page every 5 s, presence
// every 1 s) blocked the Core event loop for 0.4-2 s and read as watchdog ECONNRESET/TIMEOUT
// misses. Bounded tail read: only the last maxBytes are parsed; the first partial line in the
// window is skipped (it may be cut mid-JSON), torn final lines are ignored like readJsonl.
function readJsonlTail(file, maxBytes = 262144) {
  let st = null;
  try { st = fs.statSync(file); } catch { return []; }
  if (!st.isFile() || st.size === 0) return [];
  const want = Math.min(st.size, maxBytes), start = st.size - want;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(want);
    let off = 0;
    while (off < want) {
      const n = fs.readSync(fd, buf, off, want - off, start + off);
      if (!n) break;
      off += n;
    }
    const text = buf.toString('utf8', 0, off).replace(/^\r?\n/, '');
    const lines = text.split('\n');
    const last = lines[lines.length - 1] === '' ? lines.length - 2 : lines.length - 1;
    const rows = [];
    lines.forEach((line, i) => {
      if (!line) return;
      try { rows.push(JSON.parse(line)); } catch { if (i !== last) { /* partial first line at the cut: skip */ } }
    });
    return rows;
  } finally { fs.closeSync(fd); }
}
const tokenEq = (a, b) => typeof a === 'string' && typeof b === 'string' && crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
const clean = (s, n) => String(s ?? '').replace(/[\x00-\x1f\x7f-\x9f‪-‮⁦-⁩]/g, ' ').slice(0, n);
const cleanMultiline = (s, n) => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f‪-‮⁦-⁩]/g, '').slice(0, n);

function createR9Routes({ directory, discussionsFile = null, credentials, hub, registry, canonicalUsageToday, turns = null, sandbox = () => null, checkpoints = null, memory = null, settings = null, budget = null, lifecycle = null, jobSnapshot = () => null, modelGrants = null, mataDewa = null, team = null, council = null, providerAdmin = null, media = null, oauthLogin = null, onboardingChat = null, cyber = null, cyberActions = null, otomasi = null, finance = null, norma = null, mcpWorkers = null, mcpProductivity = null, kapabilitas = null, voiceTts = null, voiceStt = null, skillCatalog = null, restoreNotice = null, parallelRuns = 3, activityJournal = null, werkudaraReview = null, keyStore = null, sabotage = null, toolContexts = null, turnContext = null, subagentTools = null }) {
  if (!Number.isSafeInteger(parallelRuns) || parallelRuns < 1 || parallelRuns > 3) throw Error('PANDAWA_PARALLEL_INVALID');
  const runsFile = path.join(directory, 'pandawa-runs.jsonl'), receiptsFile = path.join(directory, 'usage-receipts.jsonl');
  const runs = new Map(), byRequest = new Map(), receipts = new Map();
  const apply = ev => {
    const r = runs.get(ev.runId) || { createdAt: ev.t };
    const { t, ...patch } = ev; Object.assign(r, patch, { updatedAt: t }); runs.set(ev.runId, r);
    if (r.requestId) byRequest.set(r.requestId, ev.runId);
  };
  const record = (runId, patch) => { const ev = { t: Date.now(), runId, ...patch }; appendDurable(runsFile, ev); apply(ev); };
  for (const ev of readJsonl(runsFile)) apply(ev);
  for (const r of readJsonl(receiptsFile)) {
    const prev = receipts.get(r.receiptId);
    if (prev && JSON.stringify(prev) !== JSON.stringify(r)) throw Error('CONFLICTING_DURABLE_RECEIPT');
    receipts.set(r.receiptId, r);
  }
  // No replay after restart: an interrupted run's outcome is unknown, never re-dispatched.
  for (const [id, r] of runs) if (!TERMINAL.has(r.state)) record(id, { state: 'OUTCOME_UNKNOWN', reason: 'HOST_RESTARTED_DURING_RUN' });

  // Parallel sub-agents: up to PARALLEL runs at once (bounded queue of MAX_QUEUE outstanding). Provider usage is attributed
  // per request, not by position: a Pandawa run claims the ledger entries whose request carried its task (no tools), an
  // agent turn claims its own tool-bearing entries, and a claimed entry is never counted twice.
  const PARALLEL = parallelRuns, claimed = new Set();
  let running = 0, queued = 0; const waiting = [];
  const pump = () => { while (running < PARALLEL && waiting.length) { const { fn, resolve, reject } = waiting.shift(); running++; Promise.resolve().then(fn).then(resolve, reject).finally(() => { running--; queued--; pump(); }); } };
  const enqueue = fn => new Promise((resolve, reject) => { queued++; waiting.push({ fn, resolve, reject }); pump(); });
  // Delegated runs that carry the delegating turn's workspace (pandawa_delegate). In memory only: after a restart an
  // unfinished run is OUTCOME_UNKNOWN anyway and its workspace context is gone with its turn.
  const workspaces = new Map();
  const SUBAGENT_NOTE = root => '\n\n[Konteks delegasi dari DAMAR Core] Workspace kerjamu: ' + root + '\nAlat berkas yang tersedia untukmu di delegasi ini (path relatif terhadap workspace itu): ' + (subagentTools || []).join(', ')
    + '. Kerjakan baca/tulis berkas langsung dengan alat ini (opencode_run tidak tersedia di delegasi ini), lalu laporkan hasilnya apa adanya, termasuk isi berkas bila diminta. Jangan mengaku sudah mengubah berkas bila alat menolak atau gagal.';

  async function execute(runId) {
    const run = runs.get(runId);
    if (run.cancelRequested) return record(runId, { state: 'CANCELLED', reason: 'CANCELLED_BEFORE_START' });
    const provider = registry.active(), start = provider.ledger.length;
    // A queued run whose provider was switched to a live one is refused, never dispatched.
    if (!provider.executable) return record(runId, { state: 'FAILED', provider: provider.id, model: provider.model, error: 'LIVE_INFERENCE_NOT_AUTHORIZED', attempts: 0 });
    // Per-member model (pandawa.models.<worker>), agent identity, and the session's workspace for memory: scoped to this run (cognitive.runScope).
    const route = team?.routeFor?.(run.worker) || null, scope = { route, worker: run.worker, agent: run.worker, lang: require('./cognitive.cjs').detectLanguage(run.task), root: (() => { try { return sessions.get(run.cliSession)?.cwd || null; } catch { return null; } })() };
    // The member route is applied by the provider router ONLY for a live selection (provider-router installCanonical);
    // otherwise the run uses the active selection. Record what is actually used, and the assignment it replaced.
    const applied = route && provider.kind === 'live' ? route : null;
    record(runId, { state: 'RUNNING', provider: applied?.connection || provider.id, model: applied?.model || provider.model,
      assignedModel: route ? route.connection + '/' + route.model : null, modelFallback: route && !applied ? 'PENUGASAN_TIDAK_DIPAKAI_PROVIDER_AKTIF_TIDAK_LIVE' : null });
    let result;
    // Workspace access for a delegated sub-agent (Tahap 0 Bagian 8). v1 dispatched every run with capabilitySet
    // ['__none__'] (zero tools) and no workspace context, so a Pandawa member could not touch a single file. A run that
    // carries the delegating turn's workspace now gets exactly the workspace file tools (no shell, no commands, no further
    // delegation, no computer use), a tool context bound to that turn's root, cancel signal and Authority Gate answers,
    // and runs as the Owner's delegate (the restriction set, not the role, bounds what it can do).
    const ws = workspaces.get(runId);
    const ctxKey = ws ? `${run.pandawaSession}>worker:${run.worker}` : null;
    const exec = ws && toolContexts && Array.isArray(subagentTools) && subagentTools.length
      ? { role: 'superadmin', sessionId: run.pandawaSession, workspace: ws.root, capabilitySet: [...subagentTools] }
      : { role: 'user', sessionId: run.pandawaSession, capabilitySet: ['__none__'] };
    const task = exec.role === 'superadmin' ? run.task + SUBAGENT_NOTE(ws.root) : run.task;
    if (exec.role === 'superadmin') {
      ws.runAbort = new AbortController();
      const signal = AbortSignal.any([ws.signal, ws.runAbort.signal].filter(Boolean));
      ws.ctxSignal = signal;
      toolContexts.set(ctxKey, { root: ws.root, cliSession: ws.cliSession, turnId: ws.parentTurnId, signal, sessionEndsAt: Date.now() + 15 * 60 * 1000,
        // The sub-agent's file steps appear on the delegating turn (journal STEP rows + CLI), marked with the member name.
        emit: e => { try { if (e && ['tool', 'diff', 'run'].includes(e.type)) ws.emit?.({ ...e, ...(e.target ? { target: run.worker + ': ' + String(e.target) } : {}), ...(e.type === 'diff' ? { path: e.path, badge: e.badge } : {}), actor: run.worker }); } catch {} },
        requestPermission: card => (signal.aborted ? Promise.resolve('deny') : ws.requestPermission({ ...card, scope: String(card?.scope || 'Current workspace') + ' (sub-agent ' + run.worker + ')' })) });
      record(runId, { workspaceRoot: ws.root, parentTurnId: ws.parentTurnId, capabilitySet: [...subagentTools] });
    }
    try {
      const go = () => require('./cognitive.cjs').runScope.run(scope, () => hub.run(run.worker, task, { exec, signal: ws?.ctxSignal || null }));
      result = exec.role === 'superadmin' && turnContext
        ? await turnContext.run({ id: ws.parentTurnId, signal: ws.ctxSignal, cliSession: ws.cliSession, sessionKey: ctxKey, root: ws.root, subagent: { worker: run.worker, runId } }, go)
        : await go();
    }
    catch { result = { ok: false, error: 'WORKER_EXCEPTION' }; }
    finally { if (ctxKey) toolContexts?.delete(ctxKey); workspaces.delete(runId); }
    const mine = provider.ledger.slice(start).filter(e => !claimed.has(e.responseId) && (e.subagentRunId === runId || (!e.tools && !e.subagentRunId && String(e.lastUser || '').includes(run.task.slice(0, 120)))));
    for (const e of mine) claimed.add(e.responseId);
    for (const e of mine) {
      const confirmed = e.usageReported && Number.isSafeInteger(e.promptTokens) && Number.isSafeInteger(e.completionTokens);
      const receipt = { receiptId: `${e.provider}:${e.responseId}`, runId, requestId: run.requestId, cliSession: run.cliSession, provider: applied?.connection || e.provider, model: applied?.model || e.model,   // the meter row names the selection; a member route served the call
        status: confirmed ? 'CONFIRMED' : e.estimated ? 'ESTIMATED' : e.status === 'COMPLETED' ? 'UNKNOWN_USAGE' : 'NO_USAGE_' + e.status, estimated: !!e.estimated,   // estimated: conservative meter estimate (model reports no usage)
        inputTokens: confirmed || e.estimated ? e.promptTokens : null, outputTokens: confirmed || e.estimated ? e.completionTokens : null, totalTokens: confirmed || e.estimated ? e.promptTokens + e.completionTokens : null };
      if (!receipts.has(receipt.receiptId)) { appendDurable(receiptsFile, receipt); receipts.set(receipt.receiptId, receipt); }
    }
    const attempts = mine.length;
    // Cancelled while running: the provider call could not be aborted (canonical agentHub takes no signal), so its result
    // is discarded and the run ends CANCELLED; the tokens it used are still receipted above.
    if (runs.get(runId).cancelRequested) record(runId, { state: 'CANCELLED', reason: 'CANCELLED_WHILE_RUNNING_RESULT_DISCARDED', attempts });
    else if (result.ok) {
      const fullOutput = cleanMultiline(result.output, 16000);
      if (!fullOutput) record(runId, { state: 'FAILED', error: 'EMPTY_SUBAGENT_OUTPUT', attempts });
      else record(runId, { state: 'COMPLETED', outputPreview: clean(result.output, 240), output: fullOutput, attempts });
    }
    else record(runId, { state: 'FAILED', error: clean(result.error, 120), attempts });
  }

  const view = r => ({ runId: r.runId, requestId: r.requestId, worker: r.worker, entityId: 'pandawa:' + r.worker, state: r.state, cancelRequested: !!r.cancelRequested,
    reason: r.reason || null, provider: r.provider || null, model: r.model || null, outputPreview: r.outputPreview || null, output: r.output || r.outputPreview || null, error: r.error || null,
    engine: r.engine || null, modelSource: r.modelSource || null, llmError: r.llmError || null,
    assignedModel: r.assignedModel || null, modelFallback: r.modelFallback || null,
    attempts: r.attempts ?? null, createdAt: r.createdAt, updatedAt: r.updatedAt });
  function usageFor(cliSession) {
    const rows = [...[...receipts.values()].filter(r => r.cliSession === cliSession), ...(team?.receiptsFor?.(cliSession) || [])];   // + Pandawa discussion receipts
    const confirmed = rows.filter(r => r.status === 'CONFIRMED'), unknown = rows.filter(r => r.status === 'UNKNOWN_USAGE');
    const pending = [...runs.values()].filter(r => r.cliSession === cliSession && !TERMINAL.has(r.state)).length;
    const unknownRuns = [...runs.values()].filter(r => r.cliSession === cliSession && r.state === 'OUTCOME_UNKNOWN').length;
    const sum = k => confirmed.reduce((n, r) => n + r[k], 0);
    const byProvider = {};
    for (const r of confirmed) { const k = r.provider + '/' + r.model; const b = byProvider[k] ||= { inputTokens: 0, outputTokens: 0, receipts: 0 }; b.inputTokens += r.inputTokens; b.outputTokens += r.outputTokens; b.receipts++; }
    const byMember = {}; for (const r of confirmed) { const m = r.member || (runs.get(r.runId)?.worker) || null; if (!m) continue; const b = byMember[m] ||= { inputTokens: 0, outputTokens: 0, receipts: 0 }; b.inputTokens += r.inputTokens; b.outputTokens += r.outputTokens; b.receipts++; }
    return { cliSession, source: 'core-durable-receipts', inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), totalTokens: sum('totalTokens'),
      confirmedReceipts: confirmed.length, unknownUsageReceipts: unknown.length, attemptsWithoutUsage: rows.length - confirmed.length - unknown.length,
      pendingRuns: pending, unknownOutcomeRuns: unknownRuns, complete: unknown.length === 0 && pending === 0 && unknownRuns === 0, byProvider, byMember,
      estimated: false, cost: 'UNAVAILABLE_NO_RATE_PROVENANCE', provider: 'offline-fixture-only' };
  }

  // CLI session history: same ledger contract, same directory, same authentication; usage and runs joined by cliSession.
  const runsFor = id => [...runs.values()].filter(r => r.cliSession === id).map(view);
  const lifecycleCounts = () => {
    const turnCounts = turns?.counts?.() || { running: 0, pendingPermissions: 0 };
    const snapshot = jobSnapshot();
    const jobs = Array.isArray(snapshot?.jobs) ? snapshot.jobs : null;
    const plans = Array.isArray(snapshot?.plans) ? snapshot.plans : null;
    const rows = [...(jobs || []), ...(plans || [])];
    const done = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'REVOKED', 'REJECTED', 'EXPIRED', 'VERIFIED', 'DENIED']);
    const activeJobs = rows.filter(row => !done.has(String(row.status || '').toUpperCase())).length;
    return { activeTurns: turnCounts.running, pendingPermissions: turnCounts.pendingPermissions,
      activePandawaRuns: [...runs.values()].filter(row => !TERMINAL.has(row.state)).length,
      queuedPandawaRuns: queued, activeDiscussions: team?.counts?.().running || 0, activeJobs, jobStateAvailable: !!snapshot && (jobs !== null || plans !== null) };
  };
  // Transcript binding for surfaces whose conversation lives in the agent-turn journal (Presence): history rows
  // carry no timestamp of their own, so each message takes the START time of its turn from agent-turns.jsonl.
  // Cached incrementally: only newly appended bytes are parsed on poll (COREFIX: the full re-read of both
  // journals on every mtime change blocked the event loop when Control/presence polled /api/r9/sessions).
  const turnHistoryCache = { starts: new Map(), bySession: new Map(), parsed: new Map() };
  const appendParsedRows = (file, reset, apply) => {
    let st = null;
    try { st = fs.statSync(file); } catch { return; }
    if (st.size === 0) return;
    const state = turnHistoryCache.parsed.get(file) || { size: 0, carry: '' };
    if (st.size < state.size) { state.size = 0; state.carry = ''; reset(); }
    if (st.size === state.size) return;
    const want = st.size - state.size;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(want);
      let off = 0;
      while (off < want) {
        const n = fs.readSync(fd, buf, off, want - off, state.size + off);
        if (!n) break;
        off += n;
      }
      state.size += off;
      const text = state.carry + buf.toString('utf8', 0, off);
      const nl = text.lastIndexOf('\n');
      if (nl < 0) { state.carry = text; return; }
      state.carry = text.slice(nl + 1);
      for (const line of text.slice(0, nl).split('\n')) {
        if (!line) continue;
        try { apply(JSON.parse(line)); } catch { /* torn or corrupt line: skipped */ }
      }
    } finally { fs.closeSync(fd); }
    turnHistoryCache.parsed.set(file, state);
  };
  const turnHistoryFor = id => {
    try {
      const hf = path.join(directory, 'agent-turn-history.jsonl'), jf = path.join(directory, 'agent-turns.jsonl');
      appendParsedRows(jf, () => turnHistoryCache.starts.clear(), r => { if (r && r.type === 'START' && r.turnId) turnHistoryCache.starts.set(r.turnId, r.t || null); });
      appendParsedRows(hf, () => turnHistoryCache.bySession.clear(), r => {
        if (!r || typeof r.session !== 'string' || !['user', 'assistant'].includes(r.role) || typeof r.content !== 'string') return;
        const arr = turnHistoryCache.bySession.get(r.session) || []; arr.push({ t: turnHistoryCache.starts.get(r.turnId) ?? null, role: r.role, text: r.content }); turnHistoryCache.bySession.set(r.session, arr);
      });
      return turnHistoryCache.bySession.get(id) || [];
    } catch { return []; }
  };
  const sessions = require('./cli-sessions.cjs').createSessionStore({ file: path.join(directory, 'cli-sessions.jsonl'), appendDurable, runsFor, usageFor, turnHistoryFor });

  // Agent-turn token receipts: the provider's own ledger entries for the turn, keyed by the CLI session (same ledger).
  function recordTurnUsage({ turnId, cliSession, entries }) {
    for (const e of entries.filter(x => (x.turnId === turnId || x.tools > 0) && !x.subagentRunId && !claimed.has(x.responseId))) {
      claimed.add(e.responseId);
      const confirmed = e.usageReported && Number.isSafeInteger(e.promptTokens) && Number.isSafeInteger(e.completionTokens);
      const receipt = { receiptId: `${e.provider}:${e.responseId}`, runId: turnId, requestId: turnId, cliSession, provider: e.provider, model: e.model,
        status: confirmed ? 'CONFIRMED' : e.estimated ? 'ESTIMATED' : e.status === 'COMPLETED' ? 'UNKNOWN_USAGE' : 'NO_USAGE_' + e.status, estimated: !!e.estimated,   // estimated: conservative meter estimate (model reports no usage)
        inputTokens: confirmed || e.estimated ? e.promptTokens : null, outputTokens: confirmed || e.estimated ? e.completionTokens : null, totalTokens: confirmed || e.estimated ? e.promptTokens + e.completionTokens : null };
      if (!receipts.has(receipt.receiptId)) { appendDurable(receiptsFile, receipt); receipts.set(receipt.receiptId, receipt); }
    }
  }

  async function body(req, max = 8192) {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw Object.assign(Error('JSON_REQUIRED'), { status: 415 });
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > max) throw Object.assign(Error('BODY_TOO_LARGE'), { status: 413 }); chunks.push(c); }
    try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; return v; } catch { throw Object.assign(Error('INVALID_JSON'), { status: 400 }); }
  }
  const role = req => { const h = req.headers.authorization || ''; const t = h.startsWith('Bearer ') ? h.slice(7) : ''; return tokenEq(t, credentials.owner) ? 'owner' : tokenEq(t, credentials.requester) ? 'requester' : null; };

  // One Owner-approved Pandawa run through Core agentHub (used by the route and by the agent's pandawa_delegate tool).
  function startRun(input, opts = {}) {
    const { requestId, cliSession, worker, task } = input || {};
    if (Object.keys(input || {}).sort().join() !== 'cliSession,requestId,task,worker' || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId || '') || !/^[a-f0-9]{64}$/.test(cliSession || '') ||
        !WORKERS.includes(worker) || typeof task !== 'string' || !task.trim() || task.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(task)) return { status: 400, body: { success: false, error: 'INVALID_SUBAGENT_REQUEST' } };
    const digest = crypto.createHash('sha256').update(JSON.stringify([cliSession, worker, task])).digest('hex');
    if (byRequest.has(requestId)) {
      const existing = runs.get(byRequest.get(requestId));
      if (existing.digest !== digest) return { status: 409, body: { success: false, error: 'REQUEST_ID_CONFLICT' } };
      return { status: 200, body: { success: true, duplicate: true, data: view(existing) } };
    }
    if (!registry.active().executable) return { status: 409, body: { success: false, error: 'LIVE_INFERENCE_NOT_AUTHORIZED', data: { provider: registry.active().id } } };
    if (runs.size >= MAX_RUNS) return { status: 429, body: { success: false, error: 'RUN_LIMIT' } };
    if (queued >= MAX_QUEUE) return { status: 429, body: { success: false, error: 'QUEUE_FULL' } };
    const runId = 'run_' + crypto.randomUUID().replace(/-/g, '');
    const pandawaSession = 'ses_' + runId;
    hub.createPandawaSession({ sessionId: pandawaSession, targetEntity: worker, ownerUserId: 'owner', surface: 'cli', channel: 'cli' });
    record(runId, { requestId, cliSession, worker, task, digest, pandawaSession, state: 'ACCEPTED' });
    const w = opts?.workspace;
    if (w && typeof w.root === 'string' && path.isAbsolute(w.root) && typeof w.requestPermission === 'function' && w.cliSession === cliSession) workspaces.set(runId, { ...w });
    enqueue(() => execute(runId)).catch(() => { if (!TERMINAL.has(runs.get(runId).state)) record(runId, { state: 'OUTCOME_UNKNOWN', reason: 'HOST_EXECUTION_ERROR' }); });
    return { status: 202, body: { success: true, data: view(runs.get(runId)) } };
  }
  function cancelRun(runId) { const r = runs.get(runId); if (r && !TERMINAL.has(r.state) && !r.cancelRequested) record(runId, { cancelRequested: true }); try { workspaces.get(runId)?.runAbort?.abort(); } catch {} }

  let lastRaiseSpawnAt = 0;
  async function handle(req, res, url) {
    if (!url.pathname.startsWith('/api/r9/')) return false;
    const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); return true; };
    const who = role(req);
    if (!who) return json(401, { success: false, error: 'AUTHENTICATION_REQUIRED' });
    try {
      const p = url.pathname;
      // PRE-04 sabotage test hooks (suite v2 harness only): revoke the model grant, cut the token budget to almost zero,
      // or force the next provider response(s) malformed / 429 / timeout, all without a Core restart. Owner credential
      // AND a loopback peer are both required; every arm / fire / release / expiry is journaled; `release` (or the TTL)
      // restores the normal state.
      if (p === '/api/r9/test/sabotage') {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress || '')) return json(403, { success: false, error: 'LOOPBACK_REQUIRED' });
        if (!sabotage) return json(503, { success: false, error: 'SABOTAGE_HOOKS_UNAVAILABLE' });
        if (req.method === 'GET' && !url.search) return json(200, { success: true, data: sabotage.view() });
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        const input = await body(req, 2048);
        try {
          if (input.action === 'arm') return json(200, { success: true, data: sabotage.arm(input) });
          if (input.action === 'release') return json(200, { success: true, data: sabotage.release(input.vector || 'all') });
          return json(400, { success: false, error: 'SABOTAGE_ACTION_INVALID' });
        } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
      }
      // Mata Dewa: public feeds read by requester or owner; keys, own cameras and ALPR are Owner-only (enforced in the module).
      if (mataDewa && p.startsWith('/api/r9/mata-dewa/')) return await mataDewa.handle(req, res, url, json, { who, body });
      // Pandawa team discussions (pandawa-team.cjs): Owner writes with the CLI lease; requester reads are redacted.
      // Werkudara unified activity journal (Owner mandate 2026-12-05): the supervisor's single
      // read over Damar turns, Pandawa discussions and MCP worker traffic. Owner only.
      if (p === '/api/r9/werkudara/activity' && req.method === 'GET') {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const lim = Number(url.searchParams.get('limit'));
        return json(200, { success: true, data: activityJournal ? activityJournal.recent(Number.isSafeInteger(lim) && lim > 0 ? lim : 100) : [] });
      }
      // Werkudara direction review on demand (Owner mandate 2026-12-05): one bounded
      // review pass over the unified journal; the 5-minute timer in core-host is the
      // standing cadence. Owner only.
      if (p === '/api/r9/werkudara/review' && req.method === 'POST') {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!werkudaraReview) return json(503, { success: false, error: 'WERKUDARA_REVIEW_UNAVAILABLE' });
        return json(200, { success: true, data: await werkudaraReview.reviewNow() });
      }
      // Cloudflare Radar token for the Cybersec threat-intel flows (Owner order 2026-12-04):
      // write-only into the DPAPI provider vault (id cybersec-radar); routes report only
      // whether a token is stored, never its value. The Presence bridge reads the vault
      // on every threat-intel refresh cycle, so a saved token applies without a restart.
      if (p === '/api/r9/cyber/radar-key') {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!keyStore) return json(503, { success: false, error: 'KEY_STORE_UNAVAILABLE' });
        if (req.method === 'GET') return json(200, { success: true, data: { configured: !!keyStore.has('cybersec-radar') } });
        if (req.method === 'DELETE') { keyStore.forget('cybersec-radar'); return json(200, { success: true, data: { configured: false } }); }
        if (req.method === 'POST') {
          const b = (await body(req)) || {};
          if (b.forget === true) { keyStore.forget('cybersec-radar'); return json(200, { success: true, data: { configured: false } }); }
          const token = typeof b.token === 'string' ? b.token.trim() : '';
          if (token.length < 20 || token.length > 200) return json(400, { success: false, error: 'RADAR_TOKEN_INVALID' });
          keyStore.save('cybersec-radar', token);
          return json(200, { success: true, data: { configured: true } });
        }
      }
      if (team && p.startsWith('/api/r9/pandawa/discussions')) return await team.handle(req, res, url, { who, json, body, sessions });
      if (council && (p.startsWith('/api/r9/pandawa/cases') || p.startsWith('/api/r9/pandawa/proposals') || p.startsWith('/api/r9/pandawa/projects'))) {
        const handled = await council.handle(req, res, url, { who, json, body, sessions });
        if (handled !== false) return handled;
      }
      // Router-grade provider admin (keys, rotation, tests, catalog, combos) and the DAMAR /v1 gateway admin: Owner only.
      if (providerAdmin && (p.startsWith('/api/r9/provider-admin/') || p === '/api/r9/gateway')) return await providerAdmin.handle(req, res, url, { who, json, body, enqueue });
      // OAuth account login for providers (OpenRouter PKCE + 9router subscription parity): Owner only.
      if (oauthLogin && p.startsWith('/api/r9/oauth')) return await oauthLogin.handleR9(req, res, url, { who, json, body });
      // MCP Productivity suite (WS2 + Temuan 1): Core-owned read & write routes under Owner auth.
      if (mcpProductivity && p.startsWith('/api/r9/mcp/productivity')) return await mcpProductivity.handleR9(req, res, url, { who, json, body });
      if (p === '/api/r9/provider/model-grant' ||p === '/api/r9/provider/model-grant/revoke') {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!modelGrants) return json(503, { success: false, error: 'MODEL_GRANT_UNAVAILABLE' });
        if (!url.search && req.method === 'GET' && !p.endsWith('/revoke')) return json(200, { success: true, data: modelGrants.view() });
        if (url.search || req.method !== 'POST') return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        const input = await body(req);
        const data = await enqueue(() => {
          const { expectedVersion, ...grant } = input;
          if (!expectedVersion || expectedVersion !== registry.list().configurationVersion) throw Object.assign(Error('PROVIDER_CONFIGURATION_CHANGED'), { status: 409 });
          if (p.endsWith('/revoke')) {
            // provider (optional): revoke only that connection's grant.
            if (!['approval', 'approval,provider'].includes(Object.keys(grant).sort().join())) throw Object.assign(Error('MODEL_GRANT_REQUEST_INVALID'), { status: 400 });
            return modelGrants.revoke(grant.approval, grant.provider);
          }
          return modelGrants.grant(grant);
        });
        return json(200, { success: true, data });
      }
      if (p === '/api/r9/lifecycle' && req.method === 'GET' && !url.search) {
        return json(200, { success: true, data: { state: lifecycle?.status?.() || { state: 'UNMANAGED' }, outstanding: lifecycleCounts(), restartLimit: 3, restartWindowSeconds: 600 } });
      }
      // Core session logs for Control's Log page (Owner 2026-11-28): the data
      // always existed as journals in this session directory; this route
      // serves a bounded, cleaned tail of them so the page shows the real
      // record instead of claiming logs are unavailable. Owner only.
      if (p === '/api/r9/logs' && req.method === 'GET' && !url.search) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const entries = [];
        const logSources = [
          ['agent-turns.jsonl', path.join(directory, 'agent-turns.jsonl')],
          ['agent-turn-history.jsonl', path.join(directory, 'agent-turn-history.jsonl')],
          ['voice-tts.jsonl', path.join(directory, 'voice-tts.jsonl')],
          ['discussions.jsonl', discussionsFile || path.join(directory, 'discussions.jsonl')],
          ['usage-receipts.jsonl', path.join(directory, 'usage-receipts.jsonl')],
          ['cli-sessions.jsonl', path.join(directory, 'cli-sessions.jsonl')],
        ];
        // COREFIX: bounded tail read per source. This route is polled every 5 s by the
        // Control Logs page; a full journal parse blocked the event loop (see readJsonlTail).
        for (const [f, fullPath] of logSources) {
          let rows = [];
          try { rows = readJsonlTail(fullPath, 262144).slice(-60); } catch {}
          for (const r of rows) {
            const ts = typeof r.t === 'number' ? r.t : (r.t ? Date.parse(r.t) || 0 : 0);
            // A bounded structured projection rides along so Control can render a human line per record
            // instead of raw JSON; `text` stays for older clients.
            const row = {}; for (const [k, v] of Object.entries(r || {})) row[k] = typeof v === 'string' ? clean(v, 400) : (typeof v === 'number' || typeof v === 'boolean' || v === null ? v : undefined);
            entries.push({ file: f, t: ts, text: clean(JSON.stringify(r), 300), row });
          }
        }
        entries.sort((a, b) => a.t - b.t);
        return json(200, { success: true, data: { entries: entries.slice(-200) } });
      }
      // Damar Cyber (F9): Werkudara's real defensive record for the Presence
      // portal and the Control Cyber page. Two genuine sources only: this
      // Core's durable Pandawa run registry (Werkudara runs; a run whose
      // task carries the PATROLI marker is a patrol) and the DCD posture
      // projection read from the canonical daemon, which owns the single
      // detection engine. The desktop Core composes no second engine.
      // Owner only, like the other posture reads. Categories without real
      // records stay empty here and render as honest empty states.
      // Cybersec defense/offense actions: owner only. Defense acts on the
      // owner's host; offense is bounded inside cyber-actions.cjs to owned,
      // written-authorized, or loopback/private lab targets.
      if (p === '/api/r9/cyber/actions/state' || p === '/api/r9/cyber/actions') {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!cyberActions) return json(503, { success: false, error: 'CYBER_ACTIONS_UNAVAILABLE' });
        try {
          if (p.endsWith('/state')) {
            if (req.method !== 'GET' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
            return json(200, { success: true, data: await cyberActions.state() });
          }
          if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
          const input = await body(req, 262144);
          if (input?.action === 'patrol-set') {
            if (input.confirm !== true) return json(428, { success: false, error: 'KONFIRMASI_OWNER_WAJIB' });
            if (!settings || !cyber?.setPatrolEnabled) return json(503, { success: false, error: 'PATROL_CONTROL_UNAVAILABLE' });
            const enabled = input.enabled === true;
            const data = settings.update({ automation: { werkudaraPatrol: enabled } });
            const patrol = await cyber.setPatrolEnabled(data.automation.werkudaraPatrol).catch(() => ({ ok: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }));
            const entry = cyberActions.recordExternal('patrol-set', patrol.ok === true, { enabled, patrol });
            return json(patrol.ok ? 200 : 502, { success: patrol.ok === true, data: { enabled, automation: data.automation, patrol, journalId: entry.id }, ...(patrol.ok ? {} : { error: 'PATROL_SYNC_FAILED' }) });
          }
          const out = await cyberActions.execute(input || {});
          return json(200, { success: true, data: out });
        } catch (e) {
          return json(e.status || 500, { success: false, error: e.code || e.message || 'CYBER_ACTION_FAILED', detail: e.detail || null });
        }
      }
      if (p === '/api/r9/cyber' && req.method === 'GET' && !url.search) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const wk = [...runs.values()].filter(r => r.worker === 'werkudara')
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        const row = r => ({ ...view(r), task: clean(r.task, 300) });
        // Patrols are the continuous activity of this surface (Owner
        // 2026-11-28): a Core run whose task opens with the PATROLI marker
        // is a patrol; PATROLI SISTEM / PATROLI JARINGAN classify the kind
        // from the task text itself. Since the patrol-loop build the
        // canonical daemon also runs Werkudara patrols continuously on
        // its own timers (composition layer) and records them in its
        // durable journal; those records arrive inside the posture
        // projection (dcd.patroli, source 'daemon-otomatis') and merge
        // here by real timestamp. The patrol mode is derived from the
        // loop's reported state: 'berkala' only while the daemon reports
        // its loop running, otherwise 'atas-permintaan' for the manual
        // registry patrols. No cadence is invented on this side; the
        // schedule numbers come from the loop state itself.
        const patrolKind = r => { const m = /^\s*PATROLI\s+(SISTEM|JARINGAN)\b/i.exec(String(r.task || '')); return m ? m[1].toLowerCase() : (/^\s*PATROLI\b/i.test(String(r.task || '')) ? 'umum' : null); };
        const dcd = cyber ? await cyber.daemonPosture().catch(() => ({ available: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }))
          : { available: false, reason: 'BINDING_TIDAK_TERSEDIA' };
        const daemonPatrols = (dcd.available && Array.isArray(dcd.patroli) ? dcd.patroli : [])
          .filter(r => r && typeof r === 'object' && ['sistem', 'jaringan', 'umum'].includes(r.kind));
        const kindOf = r => r.kind || patrolKind(r);
        const patrols = [...wk.filter(r => patrolKind(r)), ...daemonPatrols]
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        const latestOf = kind => { const hit = patrols.find(r => kindOf(r) === kind); return hit ? { ...row(hit), ...(hit.source ? { source: hit.source } : {}) } : null; };
        const loopState = dcd.available && dcd.patrolLoop && typeof dcd.patrolLoop === 'object' ? dcd.patrolLoop : null;
        const modePatroli = loopState && loopState.mode === 'berkala' ? 'berkala' : 'atas-permintaan';
        const jadwalPatroli = modePatroli === 'berkala' ? {
          sistemMenit: Number.isSafeInteger(loopState.sistem?.intervalMs) ? Math.round(loopState.sistem.intervalMs / 60000) : null,
          jaringanMenit: Number.isSafeInteger(loopState.jaringan?.intervalMs) ? Math.round(loopState.jaringan.intervalMs / 60000) : null,
          sistemBerikutnya: Number.isSafeInteger(loopState.sistem?.nextRunAt) ? loopState.sistem.nextRunAt : null,
          jaringanBerikutnya: Number.isSafeInteger(loopState.jaringan?.nextRunAt) ? loopState.jaringan.nextRunAt : null } : null;
        const actionState = cyberActions ? await Promise.race([cyberActions.state().catch(() => null), new Promise(resolve => setTimeout(() => resolve(null), 2500))]) : null;
        return json(200, { success: true, data: {
          connections: actionState?.connections || [],
          listeners: actionState?.listeners || [],
          assets: actionState?.assets || [],
          defense: actionState ? {
            firewallRules: actionState.firewallRules,
            quarantine: actionState.quarantine,
            targets: actionState.targets,
            journal: actionState.journal,
            boundary: actionState.boundary,
          } : null,
          werkudara: { runs: wk.slice(0, 20).map(row), totalRuns: wk.length,
            completed: wk.filter(r => r.state === 'COMPLETED').length,
            failed: wk.filter(r => r.state === 'FAILED').length,
            lastRunAt: wk.length ? wk[0].createdAt : null },
          patroli: patrols.slice(0, 12).map(r => ({ ...row(r), kind: kindOf(r), ...(r.source ? { source: r.source } : {}) })),
          patroliTerbaru: { sistem: latestOf('sistem'), jaringan: latestOf('jaringan'), umum: latestOf('umum') },
          modePatroli,
          jadwalPatroli,
          dcd, generatedAt: Date.now() } });
      }
      // Otomasi (F10): the daemon automation service's real record for the
      // Presence portal and the Control Otomasi page: the daily brief's
      // config state (enabled, time), the scheduler's running state, the
      // last processed day, and the brief outcomes the service published to
      // the daemon's telemetry buffer. One genuine source only: the
      // canonical daemon's own projection, read through the Core binding.
      // The desktop Core composes no second service. Reads project the
      // daemon's record; writes (config save + run-now, directly below)
      // forward to the daemon's token-guarded write seam through the same
      // binding. Owner only, like the other posture reads and every other
      // configuration write in this layer.
      if (p === '/api/r9/otomasi' && req.method === 'GET' && !url.search) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const data = otomasi ? await otomasi.daemonStatus().catch(() => ({ available: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }))
          : { available: false, reason: 'BINDING_TIDAK_TERSEDIA' };
        return json(200, { success: true, data: { ...data, generatedAt: Date.now() } });
      }
      // Otomasi writes: saving the brief schedule and running the brief are
      // ordinary Owner configuration steps, so these routes add no approval
      // prompt; they forward to the daemon's token-guarded write seam
      // through the Core binding, and the install token never leaves the
      // Core process. A caller who is not the Owner is refused before
      // anything is forwarded, so a denied attempt changes nothing.
      if ((p === '/api/r9/otomasi/config' || p === '/api/r9/otomasi/run') && req.method === 'POST' && !url.search) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!otomasi) return json(503, { success: false, error: 'OTOMASI_BINDING_UNAVAILABLE' });
        try {
          const input = await body(req, 1024);
          const data = p === '/api/r9/otomasi/config'
            ? await otomasi.daemonConfigure({ enabled: input.enabled, time: input.time }).catch(() => ({ available: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }))
            : await otomasi.daemonRunNow().catch(() => ({ available: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }));
          return json(200, { success: true, data: { ...data, generatedAt: Date.now() } });
        } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
      }
      // Finance organ: Core-local ledger (finance.cjs), owner-only full CRUD
      // over the real persisted store. GET status+entries, POST create,
      // POST /entries/:id/update|delete (Control helpers are get/post only),
      // plus PUT/PATCH/DELETE on /entries/:id for API clients. Totals are
      // computed from recorded entries only; an empty ledger says so.
      if (p === '/api/r9/finance' || p.startsWith('/api/r9/finance/')) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!finance) return json(503, { success: false, error: 'FINANCE_UNAVAILABLE' });
        try {
          if (p === '/api/r9/finance' && req.method === 'GET' && !url.search) return json(200, { success: true, data: finance.status() });
          if (p === '/api/r9/finance/entries' && req.method === 'POST' && !url.search) {
            const input = await body(req, 4096);
            return json(201, { success: true, data: { entry: finance.create(input), ...finance.status() } });
          }
          const m = /^\/api\/r9\/finance\/entries\/([A-Za-z0-9_-]+)(\/(update|delete))?$/.exec(p);
          if (m && !url.search) {
            const id = m[1], action = m[3] || null;
            if ((action === 'delete' && req.method === 'POST') || (!action && req.method === 'DELETE')) {
              return json(200, { success: true, data: { ...finance.remove(id), ...finance.status() } });
            }
            if ((action === 'update' && req.method === 'POST') || (!action && (req.method === 'PUT' || req.method === 'PATCH'))) {
              const input = await body(req, 4096);
              return json(200, { success: true, data: { entry: finance.update(id, input), ...finance.status() } });
            }
          }
          return json(404, { success: false, error: 'ROUTE_NOT_FOUND' });
        } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
      }
      // Norma constitution: Owner-adjustable CRUD over the persisted profile
      // store (norma-store.cjs), seeded from the ratified constitution.
      // GET status+norms, POST create, POST /norms/:id/update|delete,
      // POST /reset, plus PUT/PATCH/DELETE on /norms/:id for API clients.
      if (p === '/api/r9/norma' || p.startsWith('/api/r9/norma/')) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!norma) return json(503, { success: false, error: 'NORMA_UNAVAILABLE' });
        try {
          if (p === '/api/r9/norma' && req.method === 'GET' && !url.search) return json(200, { success: true, data: norma.status() });
          if (p === '/api/r9/norma/norms' && req.method === 'POST' && !url.search) {
            const input = await body(req, 16384);
            return json(201, { success: true, data: { norma: norma.create(input), ...norma.status() } });
          }
          if (p === '/api/r9/norma/reset' && req.method === 'POST' && !url.search) {
            return json(200, { success: true, data: { ...norma.reset(), ...norma.status() } });
          }
          const m = /^\/api\/r9\/norma\/norms\/([A-Za-z0-9_-]+)(\/(update|delete))?$/.exec(p);
          if (m && !url.search) {
            const id = decodeURIComponent(m[1]), action = m[3] || null;
            if ((action === 'delete' && req.method === 'POST') || (!action && req.method === 'DELETE')) {
              return json(200, { success: true, data: { ...norma.remove(id), ...norma.status() } });
            }
            if ((action === 'update' && req.method === 'POST') || (!action && (req.method === 'PUT' || req.method === 'PATCH'))) {
              const input = await body(req, 16384);
              return json(200, { success: true, data: { norma: norma.update(id, input), ...norma.status() } });
            }
          }
          return json(404, { success: false, error: 'ROUTE_NOT_FOUND' });
        } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
      }
      // MCP Workers (ADDENDUM-14 / OE-22): live MCP worker sessions, T5
      // notifications, and Damar -> worker delegations bridged from the
      // canonical daemon. Owner only, like Cyber and Otomasi.
      if (p === '/api/r9/mcp/workers' && req.method === 'GET' && !url.search) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const data = mcpWorkers ? await mcpWorkers.daemonWorkers().catch(() => ({ available: false, reason: 'DAEMON_TIDAK_TERJANGKAU', sessions: [], notifications: [], delegations: [], agentBindings: [] }))
          : { available: false, reason: 'BINDING_TIDAK_TERSEDIA', sessions: [], notifications: [], delegations: [], agentBindings: [] };
        return json(200, { success: true, data: { ...data, generatedAt: Date.now() } });
      }
      if (p === '/api/r9/mcp/harnesses' && req.method === 'GET' && !url.search) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!mcpWorkers || typeof mcpWorkers.harnessCatalog !== 'function') return json(503, { success: false, error: 'MCP_HARNESS_CATALOG_UNAVAILABLE' });
        try {
          const data = await mcpWorkers.harnessCatalog();
          return json(200, { success: true, data: { ...data, generatedAt: Date.now() } });
        } catch (e) {
          return json(500, { success: false, error: e && e.message ? e.message : 'HARNESS_CATALOG_ERROR' });
        }
      }
      if ((p === '/api/r9/mcp/workers/delegate' || p === '/api/r9/mcp/workers/notifications/ack') && req.method === 'POST' && !url.search) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!mcpWorkers) return json(503, { success: false, error: 'MCP_WORKERS_BINDING_UNAVAILABLE' });
        try {
          const input = await body(req, 8192);
          const data = p === '/api/r9/mcp/workers/delegate'
            ? await mcpWorkers.daemonDelegate(input).catch(() => ({ available: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }))
            : await mcpWorkers.daemonAckNotifications(input).catch(() => ({ available: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }));
          return json(200, { success: true, data: { ...data, generatedAt: Date.now() } });
        } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
      }
      // Pusat Kapabilitas (Owner order 2026-11-27: the capability center must
      // not stay read-only): guided Add flows for MCP client servers, plugins
      // and skills. Every write goes through the kapabilitas binding, which
      // composes the canonical owners in this process (MCP configStore +
      // mcpClientManager, the plugin loader, the profile skills directory);
      // nothing here invents a second registry or bypasses those owners.
      // Owner only, like every other configuration write in this layer.
      // Core Skill Registry (Fondasi24 WS2): exposes indexed built-in bundle + user skill-library + profile/workspace skills
      // without duplicating SKILL.md bodies (metadata + references only; supports q/source/limit/offset pagination).
      if (p === '/api/r9/skills' && skillCatalog) {
        if (req.method !== 'GET') return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        const q = url.searchParams.get('q') || '';
        const source = url.searchParams.get('source') || 'all';
        const limit = Number(url.searchParams.get('limit') || 100);
        const offset = Number(url.searchParams.get('offset') || 0);
        return json(200, { success: true, data: skillCatalog.registryList(null, { query: q, source, limit, offset }) });
      }
      if (p === '/api/r9/kapabilitas' || p.startsWith('/api/r9/kapabilitas/')) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!kapabilitas) return json(503, { success: false, error: 'KAPABILITAS_BINDING_UNAVAILABLE' });
        try {
          if (p === '/api/r9/kapabilitas' && req.method === 'GET' && !url.search) return json(200, { success: true, data: kapabilitas.state() });
          if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
          const input = await body(req, 16384);
          if (p === '/api/r9/kapabilitas/mcp/test') return json(200, { success: true, data: await kapabilitas.mcpTest(input.entry || {}) });
          if (p === '/api/r9/kapabilitas/mcp/save') return json(200, { success: true, data: await kapabilitas.mcpSave(input.entry || {}) });
          if (p === '/api/r9/kapabilitas/mcp/remove') return json(200, { success: true, data: await kapabilitas.mcpRemove(input.id) });
          if (p === '/api/r9/kapabilitas/plugins/install') return json(200, { success: true, data: await kapabilitas.pluginInstall(input) });
          if (p === '/api/r9/kapabilitas/plugins/enabled') return json(200, { success: true, data: await kapabilitas.pluginSetEnabled(input.id, input.enabled === true) });
          if (p === '/api/r9/kapabilitas/plugins/remove') return json(200, { success: true, data: await kapabilitas.pluginRemove(input.id) });
          if (p === '/api/r9/kapabilitas/skills/import') return json(200, { success: true, data: await kapabilitas.skillImport(input) });
          if (p === '/api/r9/kapabilitas/skills/remove') return json(200, { success: true, data: await kapabilitas.skillRemove(input.name) });
          return json(404, { success: false, error: 'ROUTE_NOT_FOUND' });
        } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
      }
      if (p === '/api/r9/lifecycle/restart') {
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const input = await body(req, 1024);
        if (Object.keys(input).length) return json(400, { success: false, error: 'INVALID_RESTART_REQUEST' });
        if (!lifecycle?.reserve || !lifecycle?.commit) return json(503, { success: false, error: 'CORE_LIFECYCLE_UNAVAILABLE' });
        if (typeof lifecycle.canRestart === 'function' && !lifecycle.canRestart()) return json(409, { success: false, error: 'CORE_RESTART_SUPERVISOR_UNAVAILABLE' });
        const outstanding = lifecycleCounts();
        if (!outstanding.jobStateAvailable || outstanding.activeTurns || outstanding.pendingPermissions || outstanding.activePandawaRuns || outstanding.queuedPandawaRuns || outstanding.activeDiscussions || outstanding.activeJobs)
          return json(409, { success: false, error: 'CORE_RESTART_BLOCKED_OUTSTANDING_WORK', data: outstanding });
        const requestId = await lifecycle.reserve();
        if (!requestId) return json(429, { success: false, error: 'CORE_RESTART_RATE_LIMIT_OR_SUPERVISOR_UNAVAILABLE' });
        res.setHeader('connection', 'close');
        res.once('finish', () => lifecycle.commit(requestId));
        return json(202, { success: true, data: { state: 'RESTART_ACCEPTED' } });
      }
      // Windows media session (Fase 3a): SMTC now-playing for the Notch music pill. Read = any
      // authenticated role; control = Owner only (it drives the owner's own desktop playback).
      if (p === '/api/r9/media') {
        if (req.method === 'GET' && !url.search) {
          return json(200, { success: true, data: media ? await media.getSession() : { available: false, reason: 'MEDIA_NOT_COMPOSED' } });
        }
        if (req.method === 'POST' && !url.search) {
          if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
          if (!media) return json(503, { success: false, error: 'MEDIA_NOT_COMPOSED' });
          const input = await body(req, 1024);
          try {
            const result = await media.control(input.action);
            return json(200, { success: true, data: result });
          } catch (e) {
            return json(400, { success: false, error: e && e.code ? e.code : 'MEDIA_CONTROL_FAILED' });
          }
        }
        return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
      }
      // Workspace sandbox policy for /sandbox (read-only description of the enforced boundary).
      if (req.method === 'GET' && p === '/api/r9/sandbox' && !url.search) return json(200, { success: true, data: sandbox() });
      // Idle Presence / Notch config (read-only; requester or owner). Written only by Owner via /settings action 'update' values.presence.
      if (p === '/api/r9/presence/settings' && settings?.presence) {
        if (req.method !== 'GET' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        return json(200, { success: true, data: settings.presence() });
      }
      // Local Supertonic TTS synthesis for Presence and Control (Owner only).
      if (p === '/api/r9/voice/synthesize') {
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!voiceTts) return json(503, { success: false, error: 'VOICE_TTS_UNAVAILABLE' });
        const input = await body(req, 16384);
        const textToSpeak = typeof input?.text === 'string' ? input.text.trim() : '';
        if (!textToSpeak || textToSpeak.length > 2000) return json(400, { success: false, error: 'VOICE_TEXT_INVALID' });
        try {
          const out = await voiceTts.synthesize(textToSpeak, input);
          return json(200, { success: true, data: out });
        } catch (e) {
          return json(502, { success: false, error: e.code || e.message || 'VOICE_SYNTHESIS_FAILED', speechHeld: true });
        }
      }
      // Voice STT readiness status for Presence idle wake-word diagnostics (Owner or requester).
      if (p === '/api/r9/voice/status') {
        if (req.method !== 'GET' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        if (!voiceStt) return json(200, { success: true, data: { stt: { engine: 'whisper.cpp', ready: false, reason: 'VOICE_STT_UNAVAILABLE' } } });
        return json(200, { success: true, data: { stt: voiceStt.status ? voiceStt.status() : { ready: true } } });
      }
      // Local whisper.cpp speech-to-text for the Presence microphone (OE-19, Owner only).
      // Body: { wavBase64: PCM16 WAV, language?: id|en|auto, prompt?: string }. The transcript is returned, never logged.
      if (p === '/api/r9/voice/transcribe') {
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!voiceStt) return json(503, { success: false, error: 'VOICE_STT_UNAVAILABLE' });
        const input = await body(req, 8 * 1024 * 1024 + 4096);
        try {
          return json(200, { success: true, data: await voiceStt.transcribe(input) });
        } catch (e) {
          return json(e.status || 502, { success: false, error: e.code || 'VOICE_TRANSCRIBE_FAILED' });
        }
      }
      // Show/focus Idle Presence (Control's surface button): drop a raise signal into the session directory -
      // the Presence main process watches it and brings its window forward - and, when no Presence is running,
      // start it through the canonical launcher (which itself refuses to spawn a second one). Owner only,
      // bound to the caller's attached session like every other Control action.
      if (p === '/api/r9/presence/raise') {
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const input = await body(req, 1024);
        sessions.requireAttached(input.cliSession, input.client);
        try { fs.writeFileSync(path.join(directory, 'presence-raise.json'), JSON.stringify({ at: Date.now() })); } catch {}
        if (Date.now() - lastRaiseSpawnAt > 10000) {
          lastRaiseSpawnAt = Date.now();
          try { require('node:child_process').spawn(process.execPath, [path.resolve(__dirname, '..', '..', 'release', 'damar.cjs'), 'presence'], { detached: true, stdio: 'ignore' }).unref(); } catch {}
        }
        return json(200, { success: true, data: { raised: true } });
      }
      // Open one of Damar's organs on the Owner's screen (organ_open tool):
      // drop the UI action into the session directory; the Presence main
      // process watches it and executes the exact surface action. Owner
      // only; an attached session, when named, must really be attached.
      if (p === '/api/r9/presence/open-organ') {
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const input = await body(req, 1024);
        const action = require('./organ-open.cjs').organAction(String(input?.organ || ''),
          typeof input?.id === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(input.id) ? input.id : 'ui-' + Date.now());
        if (!action) return json(400, { success: false, error: 'ORGAN_UNKNOWN' });
        if (input?.cliSession || input?.client) sessions.requireAttached(input.cliSession, input.client);
        fs.writeFileSync(path.join(directory, 'presence-ui-action.json'), JSON.stringify({ ...action, at: Date.now() }));
        return json(200, { success: true, data: { opened: action.organ, id: action.id } });
      }
      // First-run onboarding (Presence, Owner only). Save: the confirmed answers land in the same centralized
      // settings store Control reads; the completion flag is composed here server-side (never accepted from
      // the client) and a completed onboarding cannot be saved twice. Chat: one branch-A interview turn via
      // Core's onboarding service (fixed system prompt, granted live model only; 409 -> template fallback).
      if (p === '/api/r9/presence/onboarding' || p === '/api/r9/presence/onboarding/chat' || p === '/api/r9/presence/onboarding/probe') {
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (!settings) return json(503, { success: false, error: 'SETTINGS_UNAVAILABLE' });
        const input = await body(req, 16384);
        if (p.endsWith('/chat')) {
          if (!onboardingChat) return json(503, { success: false, error: 'ONBOARDING_CHAT_UNAVAILABLE' });
          try { return json(200, { success: true, data: await onboardingChat.chat(input?.messages) }); }
          catch (e) { return json(e.status || 502, { success: false, error: e.message || 'ONBOARDING_CHAT_FAILED' }); }
        }
        // V2 step-0 probing: the service probes the active connection's catalog (capability-first
        // policy) and returns the brain/reflex pair; the Presence client then selects the brain.
        if (p.endsWith('/probe')) {
          if (!onboardingChat?.probeAll) return json(503, { success: false, error: 'ONBOARDING_PROBE_UNAVAILABLE' });
          try { return json(200, { success: true, data: await onboardingChat.probeAll() }); }
          catch (e) { return json(e.status || 502, { success: false, error: e.message || 'ONBOARDING_PROBE_FAILED' }); }
        }
        const allowed = ['displayName', 'salutation', 'voiceEnabled', 'language'];
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !allowed.includes(k))
          || (input.displayName !== undefined && typeof input.displayName !== 'string')
          || (input.salutation !== undefined && typeof input.salutation !== 'string')
          || (input.voiceEnabled !== undefined && typeof input.voiceEnabled !== 'boolean')
          || (input.language !== undefined && !['id', 'en'].includes(input.language)))
          return json(400, { success: false, error: 'ONBOARDING_REQUEST_INVALID' });
        if (settings.presence().presence.onboardingCompleted === true) return json(409, { success: false, error: 'ONBOARDING_ALREADY_COMPLETED', data: settings.presence() });
        try {
          const presence = { onboardingCompleted: true };
          for (const k of ['displayName', 'salutation', 'voiceEnabled']) if (input[k] !== undefined) presence[k] = input[k];
          const values = { presence };
          if (input.language !== undefined) values.cli = { language: input.language };
          settings.update(values);
          return json(200, { success: true, data: settings.presence() });
        } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
      }
      // DAMAR CLI appearance + last accepted provider/model (read-only; requester or owner). Owner writes: /settings values.cli.
      if (p === '/api/r9/cli/settings' && settings?.cli) {
        if (req.method !== 'GET' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        return json(200, { success: true, data: settings.cli() });
      }
      if (p === '/api/r9/settings' && settings) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        const input = await body(req, 16384);
        if (!/^[a-f0-9]{64}$/.test(input.cliSession || '')) return json(400, { success: false, error: 'CLI_SESSION_REQUIRED' });
        sessions.requireAttached(input.cliSession, input.client);
        const root = sessions.get(input.cliSession).cwd;
        try {
          if (input.action === 'read') return json(200, { success: true, data: { ...settings.view(), plugins: settings.plugins(root), availableSkills: settings.skills(root).map(({ body, ...metadata }) => metadata) } });
          if (input.action === 'update') {
            const data = settings.update(input.values || {});
            if (input.values?.automation?.werkudaraPatrol !== undefined && cyber?.setPatrolEnabled) {
              const patrol = await cyber.setPatrolEnabled(data.automation.werkudaraPatrol).catch(() => ({ ok: false }));
              return json(200, { success: true, data: { ...data, patrolSync: patrol } });
            }
            return json(200, { success: true, data });
          }
          if (input.action === 'trust-plugin') return json(200, { success: true, data: settings.trustPlugin(root, input.key, input.trusted === true) });
          return json(400, { success: false, error: 'ACTION_INVALID' });
        } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
      }
      if (req.method === 'GET' && p === '/api/r9/pandawa/runs' && !url.search) return json(200, { success: true, data: { runs: [...runs.values()].slice(-32).map(view), workers: WORKERS, queued } });
      if (req.method === 'GET' && p === '/api/r9/pandawa/runs') {
        const s = url.searchParams.get('cliSession');
        if (!/^[a-f0-9]{64}$/.test(s || '') || [...url.searchParams.keys()].length !== 1) return json(400, { success: false, error: 'CLI_SESSION_REQUIRED' });
        return json(200, { success: true, data: { runs: runsFor(s).slice(-32), workers: WORKERS, queued } });
      }
      // Session history: the single local operator's own CLI credential (requester or owner) reads and appends.
      if (p === '/api/r9/sessions' || p.startsWith('/api/r9/sessions/')) {
        if (url.search) return json(400, { success: false, error: 'NO_QUERY_ALLOWED' });
        const m = /^\/api\/r9\/sessions(?:\/([a-f0-9]{64})(?:\/(attach|events|close))?)?$/.exec(p);
        if (!m) return json(404, { success: false, error: 'SESSION_NOT_FOUND' });
        const [, id, action] = m;
        if (req.method === 'GET' && !action) return json(200, { success: true, data: id ? sessions.get(id) : { sessions: sessions.list(), ledger: sessions.disclosure() } });
        if (req.method !== 'POST' || (!id && action) || (id && !action)) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        const input = await body(req, action === 'events' ? 262144 : 8192);
        if (!id) return json(201, { success: true, data: sessions.create(input) });
        return json(200, { success: true, data: sessions[action === 'events' ? 'append' : action](id, input) });
      }
      if (req.method === 'GET' && p === '/api/r9/usage') {
        const s = url.searchParams.get('cliSession');
        if (!/^[a-f0-9]{64}$/.test(s || '') || [...url.searchParams.keys()].length !== 1) return json(400, { success: false, error: 'CLI_SESSION_REQUIRED' });
        return json(200, { success: true, data: { ...usageFor(s), canonicalUsageToday: canonicalUsageToday() } });
      }
      if (req.method === 'GET' && p === '/api/r9/provider' && !url.search) { const l = registry.list(), a = registry.active(); return json(200, { success: true, data: { ...l, model: a.model, executable: a.executable, liveInference: l.liveInferenceAuthorized, restoreNotice: restoreNotice?.current ?? null } }); }
      if (req.method === 'GET' && p === '/api/r9/provider/budget' && !url.search) return json(200, { success: true, data: budget?.view() || { mode: 'offline-test-fixture', attempts: 0, totalTokens: 0, blocked: false } });
      if (req.method === 'GET' && p === '/api/r9/models') {
        const id = url.searchParams.get('provider');
        if (!/^[a-z0-9-]{1,32}$/.test(id || '') || [...url.searchParams.keys()].length !== 1) return json(400, { success: false, error: 'PROVIDER_REQUIRED' });
        const models = await registry.models(id);
        return json(200, { success: true, data: {
          provider: id,
          models,
          entries: typeof registry.catalogEntries === 'function' ? registry.catalogEntries(id) : models.map(m => ({ id: m, source: 'upstream', upstreamMissing: false })),
          catalogSync: typeof registry.catalogStatus === 'function' ? registry.catalogStatus(id) : null,
          metadataOnly: true,
        } });
      }
      // Session-bound agent services (Owner credential + the session lease): undo/redo checkpoints, interrupted turns.
      if ((p === '/api/r9/checkpoints' && checkpoints) || (p === '/api/r9/turns/interrupted' && turns) || (p === '/api/r9/memory' && memory)) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        const input = await body(req);
        if (!/^[a-f0-9]{64}$/.test(input.cliSession || '')) return json(400, { success: false, error: 'CLI_SESSION_REQUIRED' });
        sessions.requireAttached(input.cliSession, input.client);
        if (p === '/api/r9/memory') {
          if (!memory.validRoot(input.root)) return json(400, { success: false, error: 'WORKSPACE_INVALID' });
          if (input.action === 'list') return json(200, { success: true, data: memory.store.list(input.root) });
          try {
            if (input.action === 'add') return json(200, { success: true, data: memory.store.add(input.root, input.text) });
            if (input.action === 'forget') return json(200, { success: true, data: memory.store.forget(input.root, input.id) });
            if (input.action === 'clear') return json(200, { success: true, data: memory.store.clear(input.root) });   // privacy: delete all notes of the workspace
            if (input.action === 'export') return json(200, { success: true, data: memory.store.exportAll() });       // privacy: every workspace's notes
          } catch (e) { if (e.status) return json(e.status, { success: false, error: e.message }); throw e; }
          return json(400, { success: false, error: 'ACTION_INVALID' });
        }
        if (p === '/api/r9/turns/interrupted') {
          if (input.action === 'get') return json(200, { success: true, data: turns.interrupted(input.cliSession) });
          return json(200, { success: true, data: turns.resolveInterrupted(input.cliSession, input.turnId, input.action) });
        }
        if (input.action === 'list') return json(200, { success: true, data: checkpoints.list(input.cliSession) });
        if (!['undo', 'redo'].includes(input.kind)) return json(400, { success: false, error: 'KIND_INVALID' });
        if (input.action === 'preview') return json(200, { success: true, data: checkpoints.preview(input.cliSession, input.kind) });
        if (input.action === 'run') {
          try { return json(200, { success: true, data: await checkpoints.run(input.cliSession, input.kind, input.turnId) }); }
          catch (e) { if (e.status) return json(e.status, { success: false, error: e.message, files: e.files || undefined }); throw e; }
        }
        return json(400, { success: false, error: 'ACTION_INVALID' });
      }
      // Redacted activity of agent turns (requester or owner; command/prompt text only for owner). Read-only.
      if (turns && p === '/api/r9/activity') {
        if (req.method !== 'GET') return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        const keys = [...url.searchParams.keys()], from = url.searchParams.get('from') ?? '0';
        if (keys.some(k => k !== 'from') || !/^\d{1,9}$/.test(from)) return json(400, { success: false, error: 'FROM_INVALID' });
        return json(200, { success: true, data: turns.activity(Number(from), who) });
      }
      // Agent turns (Owner credential only): start, live events (SSE, replay from ?from=N), permission answer, cancel.
      if (turns && (p === '/api/r9/turns' || p.startsWith('/api/r9/turns/'))) {
        if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
        const m = /^\/api\/r9\/turns(?:\/(turn-[a-f0-9-]{36})(?:\/(events|permission|cancel))?)?$/.exec(p);
        if (!m) return json(404, { success: false, error: 'TURN_NOT_FOUND' });
        const [, id, action] = m;
        // Turn status for reconciliation (live turn or durable journal).
        if (req.method === 'GET' && id && !action) {
          if (url.search) return json(400, { success: false, error: 'QUERY_NOT_ALLOWED' });
          return json(200, { success: true, data: turns.status(id) });
        }
        if (req.method === 'GET' && action === 'events') {
          const keys = [...url.searchParams.keys()], from = url.searchParams.get('from') ?? '0';
          if (keys.some(k => k !== 'from') || !/^\d{1,5}$/.test(from)) return json(400, { success: false, error: 'FROM_INVALID' });
          turns.stream(id, Number(from), res); return true;
        }
        if (req.method !== 'POST' || url.search || action === 'events' || (id && !action)) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
        const input = await body(req, 16384);
        if (!id) return json(202, { success: true, data: turns.start({ cliSession: input.cliSession, client: input.client, text: input.text, cwd: input.cwd, owner: true, expectArtifacts: input.expectArtifacts }) });
        // `surface: 'notch'`: Owner decision from the desktop notch (no CLI lease); any other surface value is refused.
        if (action === 'permission') {
          if (input.surface !== undefined && input.surface !== 'notch') return json(400, { success: false, error: 'SURFACE_INVALID' });
          return json(200, { success: true, data: turns.answer(id, input.permissionId, input.decision, input.client, input.surface === 'notch' ? 'notch' : null) });
        }
        return json(200, { success: true, data: turns.cancel(id, ['CLI_EXITED'].includes(input.reason) ? input.reason : null) });
      }
      if (req.method !== 'POST') return json(404, { success: false, error: 'NOT_FOUND' });
      if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
      const input = await body(req);
      if (p === '/api/r9/provider') {
        const keys = Object.keys(input).sort().join();
        if (!['provider', 'model,provider', 'expectedVersion,model,provider'].includes(keys) || typeof input.provider !== 'string' || (input.model !== undefined && typeof input.model !== 'string') || (input.expectedVersion !== undefined && typeof input.expectedVersion !== 'string')) return json(400, { success: false, error: 'PROVIDER_SELECTION_INVALID' });
        if (queued >= MAX_QUEUE) return json(429, { success: false, error: 'QUEUE_FULL' });
        const selected = await enqueue(() => registry.select(input.provider, input.model, input.expectedVersion));
        try { if (selected.model) settings?.recordSelection?.(selected.id, selected.model); } catch {}  // remembered for the next session; never blocks the selection
        return json(200, { success: true, data: { active: selected.id, model: selected.model, executable: selected.executable, reason: selected.reason } });
      }
      if (p === '/api/r9/provider/revoke') {
        if (Object.keys(input).sort().join() !== 'provider' || typeof input.provider !== 'string') return json(400, { success: false, error: 'PROVIDER_REVOCATION_INVALID' });
        const result = await enqueue(() => registry.revoke(input.provider));
        return json(200, { success: true, data: result });
      }
      if (p === '/api/r9/connect') {
        const allowed = ['apiKey', 'baseUrl', 'provider', 'remember', 'model', 'expectedVersion', 'label', 'injectedTokens'];
        if (typeof input.provider !== 'string' || Object.keys(input).some(k => !allowed.includes(k))) return json(400, { success: false, error: 'CONNECT_REQUEST_INVALID' });
        const connected = await enqueue(() => registry.connect(input.provider, { label: input.label, baseUrl: input.baseUrl, apiKey: input.apiKey, remember: input.remember, model: input.model, expectedVersion: input.expectedVersion, injectedTokens: input.injectedTokens }));
        return json(200, { success: true, data: connected });
      }
      // Delete a user-defined provider connection (and its remembered key).
      if (p === '/api/r9/provider/remove') {
        const keys = Object.keys(input).sort().join();
        if (!['provider', 'expectedVersion,provider'].includes(keys) || typeof input.provider !== 'string') return json(400, { success: false, error: 'PROVIDER_REMOVAL_INVALID' });
        return json(200, { success: true, data: await enqueue(() => registry.remove(input.provider, input.expectedVersion)) });
      }
      if (p === '/api/r9/pandawa/runs') { const r = startRun(input); return json(r.status, r.body); }
      const cancel = /^\/api\/r9\/pandawa\/runs\/(run_[a-f0-9]{32})\/cancel$/.exec(p);
      if (cancel) {
        const r = runs.get(cancel[1]);
        if (!r) return json(404, { success: false, error: 'RUN_NOT_FOUND' });
        if (Object.keys(input).length) return json(400, { success: false, error: 'INVALID_BODY' });
        if (TERMINAL.has(r.state)) return json(409, { success: false, error: 'ALREADY_TERMINAL', data: view(r) });
        if (!r.cancelRequested) record(r.runId, { cancelRequested: true });
        return json(202, { success: true, data: { ...view(runs.get(r.runId)), interruptible: r.state === 'ACCEPTED', note: r.state === 'RUNNING' ? 'RUNNING: the provider call finishes, its result is discarded and the run ends CANCELLED' : 'CANCELLED_BEFORE_START_WHEN_DEQUEUED' } });
      }
      return json(404, { success: false, error: 'NOT_FOUND' });
    } catch (error) { if (res.headersSent) { res.end(); return true; } return json(error.status || 503, { success: false, error: error.status ? error.message : 'R9_UNAVAILABLE' }); }
  }
  handle.recordTurnUsage = recordTurnUsage;
  handle.usageFor = usageFor;
  // PRE-06: what the agent may read about its own session (session_token_usage tool): the durable receipts of this CLI
  // session plus the settled calls of the running turn (receipted when that turn ends), with the same filter receipts use.
  handle.usageForTurn = ({ cliSession, turnId }) => {
    if (!/^[a-f0-9]{64}$/.test(cliSession || '')) throw Error('CLI_SESSION_REQUIRED');
    const s = usageFor(cliSession);
    const curAll = (registry.active().ledger || []).filter(e => e.turnId === turnId && !e.subagentRunId && !claimed.has(e.responseId) && Number.isSafeInteger(e.promptTokens) && Number.isSafeInteger(e.completionTokens));
    const cur = curAll.filter(e => !e.estimated);
    const inputTokens = cur.reduce((n, e) => n + e.promptTokens, 0), outputTokens = cur.reduce((n, e) => n + e.completionTokens, 0);
    return { source: 'core-durable-receipts', session: { inputTokens: s.inputTokens, outputTokens: s.outputTokens, totalTokens: s.totalTokens, confirmedReceipts: s.confirmedReceipts,
        unknownUsageReceipts: s.unknownUsageReceipts, attemptsWithoutUsage: s.attemptsWithoutUsage, complete: s.complete, byProvider: s.byProvider, byMember: s.byMember },
      currentTurn: { turnId, modelCalls: cur.length, inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, estimatedCalls: curAll.length - cur.length,
        note: 'settled calls of this turn so far; Core receipts them when the turn ends' },
      totalTokensIncludingCurrentTurn: s.totalTokens + inputTokens + outputTokens, cost: s.cost,
      costNote: 'Core tidak pernah mengestimasi biaya uang/rupiah tanpa rate provenance resmi (UNAVAILABLE_NO_RATE_PROVENANCE); laporkan angka token dari receipt apa adanya dan jangan mengarang konversi rupiah.' };
  };
  handle.sessions = sessions;
  handle.pandawa = { start: startRun, view: id => (runs.has(id) ? view(runs.get(id)) : null), cancel: cancelRun, workers: WORKERS };
  return handle;
}
module.exports = { createR9Routes, readJsonl, readJsonlTail, appendDurable, WORKERS };
