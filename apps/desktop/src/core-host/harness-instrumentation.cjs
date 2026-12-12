'use strict';
// Harness instrumentation for the isolated Core (suite v2 Tahap 0: PRE-01, PRE-02, PRE-03, PRE-04 and the per-tool
// time limit of FIX-06). Host-side composition only: the hash-pinned canonical snapshot stays byte-identical; this
// module wraps a few prototype methods / client functions of the running copy, exactly like provider-deadlines.cjs
// and installTurnFetch already do.
//
//  - redactArgs / classifyDenial: one place that turns a refusal (Core executor error, host tool refusal, Gate answer)
//    into a categorized, secret-free journal row (PRE-01).
//  - installExecutorInstrumentation: observes every tool call result of Core's RuntimeExecutor (counts failed calls
//    per turn for PRE-03, reports every POLICY_DENIED / PERMISSION_DENIED / host refusal for PRE-01) and restores the
//    per-tool time limit the snapshot executor ignores (a tool's own declared `timeoutMs`; FIX-06).
//  - installProviderTransport: measures model latency per turn (PRE-03) and injects test-only provider faults (PRE-04).
//  - createSabotage: the test-hook state machine behind POST /api/r9/test/sabotage (PRE-04): arm / release / expiry,
//    every transition journaled.
//  - expectedArtifacts / snapshotArtifacts / checkArtifacts: verifiable artifact post-condition markers (PRE-02).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');

// ---------------------------------------------------------------- redaction
const SECRET_KEY_RE = /(pass(?:word|wd)?|pwd|secret|token|api[-_]?key|apikey|credential|authori[sz]ation|cookie|private[-_]?key|bearer|session[-_]?key)/i;
const SECRET_VALUE_RES = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[a-f0-9]{40,}\b/gi,
  /\b(password|passwd|pwd|secret|token|api[-_]?key)\s*[=:]\s*[^\s'",;]+/gi,
];
function redactString(value, max = 300) {
  let s = String(value);
  for (const re of SECRET_VALUE_RES) s = s.replace(re, '[REDACTED]');
  return s.length > max ? s.slice(0, max) + '…' : s;
}
function redactArgs(value, depth = 0) {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth > 4) return '[DEPTH_LIMIT]';
  if (Array.isArray(value)) return value.slice(0, 20).map(v => redactArgs(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 30)) out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : redactArgs(v, depth + 1);
    return out;
  }
  return redactString(String(value), 100);
}
function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return raw; } }
  return raw ?? null;
}

// ---------------------------------------------------------------- denial classification
// Host-tool refusals (a tool that answered { ok:false, error }) that are policy decisions, not malfunctions.
const HOST_DENIALS = [
  { re: /^COMMAND_NOT_ALLOWED/, category: 'COMMAND_ALLOWLIST', rule: 'workspace_run allowlist (allowCommand in workspace-tools.cjs)' },
  { re: /^PYTHON_UNAVAILABLE/, category: 'COMMAND_ALLOWLIST', rule: 'workspace_run python: no sandbox interpreter configured' },
  { re: /^OUTSIDE_WORKSPACE/, category: 'WORKSPACE_CONFINEMENT', rule: 'confine(): the real path must stay inside the turn workspace root' },
  { re: /^PROTECTED_(?:PATH|WORKSPACE)/, category: 'PROTECTED_SOURCE', rule: 'isProtected(): protected roots, .damar, Windows, Program Files' },
  { re: /^READ_ONLY_PROFILE/, category: 'GATE_READ_ONLY', rule: "Authority Gate mode 'read-only' refuses every consequential call" },
  { re: /^DENIED_BY_OWNER/, category: 'GATE_CARD_DENIED', rule: 'Authority Gate card answered deny' },
  { re: /^GATE_EXPLICIT_REQUIRES_OWNER/, category: 'DISCUSSION_GATE', rule: 'gateExplicit() category is blocked inside a Council discussion' },
  { re: /^TOOL_NOT_ALLOWED_IN_DISCUSSION/, category: 'DISCUSSION_TOOL_CLASS', rule: 'Council discussions offer the research/read tool class only' },
];
const CONSTRAINT_CATEGORY = {
  'role-policy': 'ROLE_POLICY', 'capability-set': 'CAPABILITY_SET', 'external-trust-boundary': 'EXTERNAL_TRUST',
  'voice-destructive-gate': 'VOICE_DESTRUCTIVE', 'canonical-authority': 'CANONICAL_AUTHORITY',
};
// Core executor error ({ code, message, details } or a thrown error) -> { category, rule } or null when not a denial.
function classifyCoreDenial(err) {
  if (!err) return null;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  const d = err.details && typeof err.details === 'object' ? err.details : {};
  const code2 = d.code2 || (/\[(MAX_TOOL_CALLS|MAX_SAME_ERROR|LOOP_CYCLE|TURN_WALLCLOCK)\]/.exec(msg) || [])[1] || null;
  if (code2 === 'MAX_TOOL_CALLS') return { category: 'TURN_BUDGET_MAX_TOOL_CALLS', rule: 'TurnController: DAMAR_MAX_TOOL_CALLS_PER_TURN (default 64) tool calls per executor pass' };
  if (code2 === 'MAX_SAME_ERROR') return { category: 'TURN_BUDGET_MAX_SAME_ERROR', rule: 'TurnController: same tool, same error, DAMAR_MAX_RETRIES_PER_TOOL (default 2) times' };
  if (code2 === 'LOOP_CYCLE') return { category: 'TURN_LOOP_CYCLE', rule: 'TurnController._assertNoCycle: a period 2-4 call pattern repeated twice' + (Array.isArray(d.seq) ? ' (' + d.seq.slice(-8).map(s => String(s).slice(0, 40)).join(' > ') + ')' : '') };
  if (code2 === 'TURN_WALLCLOCK' || /TURN_WALLCLOCK/.test(msg)) return { category: 'TURN_WALLCLOCK', rule: 'TurnController: DAMAR_TURN_WALLCLOCK_MS' };
  if (/^(LOOP_DETECTED|REPEATED_FAILURE)$/.test(code) || /rem kebuntuan/i.test(msg)) return { category: 'LOOP_BRAKE', rule: 'core/safety/loopGuard (' + (code || 'LOOP_DETECTED') + ')' };
  if (/KILL[_ ]SWITCH|SAFETY_STOP/i.test(code + ' ' + msg)) return { category: 'KILL_SWITCH', rule: 'core/safety/killSwitch' };
  if (/PATH_DENIED|PATH_READ_ONLY/i.test(code + ' ' + msg)) return { category: 'PATH_POLICY', rule: 'core/safety/pathPolicy' + (d.rule ? ' (' + d.rule + ')' : '') };
  if (d.constraint && CONSTRAINT_CATEGORY[d.constraint]) return { category: CONSTRAINT_CATEGORY[d.constraint], rule: 'Authorization constraint ' + d.constraint };
  if (/R9 shadow guard/i.test(msg)) return { category: 'SHADOW_GUARD', rule: 'core/safety/r8ShadowToolGuard' };
  // The command allowlist is also declared as the tool's parameter schema (workspace_run command enum: node | python), so
  // Core's ArgumentValidator refuses `npm`, `pwsh`, ... with VALIDATION_ERROR before the host allowlist ever runs. That is
  // the allowlist deciding, not a malformed call: journal it as COMMAND_ALLOWLIST (Tahap 0 v2 live finding). Other
  // validation errors (missing or mistyped arguments) stay ordinary tool failures.
  if (code === 'VALIDATION_ERROR' && d.constraint === 'enum' && d.path === 'command') return { category: 'COMMAND_ALLOWLIST', rule: 'tool parameter schema: command must be one of ' + (Array.isArray(d.allowed) ? d.allowed.slice(0, 10).join(', ') : '(enum)') + ' (workspace_run allowlist; other programs go through workspace_shell)' };
  if (/DENIED/i.test(code)) return { category: 'UNCLASSIFIED_' + code.replace(/[^A-Z_]/gi, '').slice(0, 40), rule: 'executor classify(): ' + code };
  return null;
}
function classifyHostRefusal(errorText) {
  const s = String(errorText || '');
  for (const h of HOST_DENIALS) if (h.re.test(s)) return { category: h.category, rule: h.rule };
  return null;
}

// ---------------------------------------------------------------- executor instrumentation
// One AsyncLocalStorage per patched executor call: the call whose withToolTimeout is running (withToolTimeout receives
// only the tool name, while a tool's declared limit may depend on its arguments, e.g. workspace_shell timeoutSeconds).
const callStore = new AsyncLocalStorage();
const callSignal = () => callStore.getStore()?.abort?.signal || null;
function installExecutorInstrumentation({ RuntimeExecutor, turnContext, onToolResult = () => {}, timeoutFor = () => null, defaultToolMs = () => Number(process.env.DAMAR_TOOL_TIMEOUT_MS) || 120000 }) {
  const proto = RuntimeExecutor?.prototype;
  if (!proto || proto.__damarInstrumented) return false;
  const origRunOne = proto.runOne, origFailOne = proto.failOne, origWithToolTimeout = proto.withToolTimeout;
  // first: the first report for this call (a call is counted once even when its failure path runs twice).
  const counted = new WeakSet();
  const report = (call, outcome) => {
    const first = !!call && typeof call === 'object' && !counted.has(call);
    if (first) counted.add(call);
    try { onToolResult({ store: turnContext?.getStore?.() || null, call, first, ...outcome }); } catch {}
  };
  proto.failOne = function (step, call, controller, error, started, opts = {}) {
    let code = null;
    try { code = this.classify(error); } catch {}
    report(call, { failed: true, layer: 'core-executor', code, error: { code: error?.code || code, message: error?.message, details: error?.details }, stopRequested: !!opts.stopRequested });
    return origFailOne.apply(this, arguments);
  };
  proto.runOne = async function (call, ...rest) {
    let result;
    const callAbort = new AbortController();
    try { result = await callStore.run({ call, abort: callAbort, turnToken: null, beginFailed: false }, () => origRunOne.call(this, call, ...rest)); }
    catch (error) {
      // A throw out of runOne ends the whole executor pass (the agent turn records it as the turn error).
      report(call, { failed: true, escaped: true, layer: 'core-executor', code: error?.code || null, error: { code: error?.code, message: error?.message, details: error?.details } });
      throw error;
    }
    try {
      const r = result?.result;
      if (r && typeof r === 'object' && r.error && typeof r.error === 'object') { /* failOne already reported it */ }
      else {
        let parsed = null;
        if (typeof r === 'string') { try { parsed = JSON.parse(r); } catch {} }
        else if (r && typeof r === 'object') parsed = r;
        const hostError = parsed && parsed.ok === false && typeof parsed.error === 'string' ? parsed.error : null;
        // PRE-03: a host tool that answered ok:false failed even without an error string (a command that timed out or
        // exited non-zero returns { ok:false, timedOut, exitCode, error:null }); v2 live finding: those were not counted.
        report(call, { failed: !!(parsed && parsed.ok === false), layer: 'host-tool', hostError });
      }
    } catch {}
    return result;
  };
  // Snapshot executors apply one global limit (DAMAR_TOOL_TIMEOUT_MS, default 120 s) to every tool, so a tool's own
  // declared limit (workspace_shell timeoutSeconds, workspace_run, pandawa_delegate) was cut at 120 s. Restore the
  // declared limit; tools that declare none keep the global default.
  proto.withToolTimeout = function (promise, name, abort = null, overrideMs = null) {
    const slot = callStore.getStore();
    const call = slot?.call ?? slot;
    const effAbort = abort || slot?.abort || null;
    let ms = Number(overrideMs) > 0 ? Number(overrideMs) : null;
    if (!ms) { try { const v = Number(timeoutFor(name, call?.arguments)); if (v > 0) ms = v; } catch {} }
    if (!ms) ms = Number(defaultToolMs()) || 120000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = Object.assign(Error(`Tool '${name}' melebihi ${Math.round(ms / 1000)} detik.`), { code: 'TIMEOUT', toolError: true });
        try { effAbort?.abort?.(error); } catch {}
        reject(error);
      }, ms);
      Promise.resolve(promise).then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
    });
  };
  proto.__damarInstrumented = true;
  return true;
}

// ---------------------------------------------------------------- TurnController parallel race fix & budget (JANAKATURN)
// Fixes the shared `m.lastFingerprint` race in snapshot TurnController when RuntimeExecutor runs read-only tools in
// parallel (Promise.all): each invocation gets its own token (bound to callStore in runOne and queued in m.pending
// for direct callers), so concurrent calls to the same tool with different arguments never overwrite each other's
// fingerprint and never produce false TURN_LOOP_CYCLE denials. Also guards against double-endTool on failure and
// upgrades the untouched default 12-call cap to 64 while honoring DAMAR_MAX_TOOL_CALLS_PER_TURN and explicit overrides.
const DEFAULT_MAX_TOOL_CALLS_PER_TURN = 64;
function stableToolFingerprint(name, args) {
  let serialized = '{}';
  try {
    serialized = JSON.stringify(args ?? {}, (_, v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const out = {};
        for (const k of Object.keys(v).sort()) out[k] = v[k];
        return out;
      }
      return v;
    });
  } catch {
    serialized = String(args ?? '');
  }
  return `${name}:${serialized}`;
}
function installTurnControllerPatch({ TurnController, ArgumentValidator, defaultMaxToolCalls = DEFAULT_MAX_TOOL_CALLS_PER_TURN } = {}) {
  const proto = TurnController?.prototype;
  if (!proto || proto.__damarParallelSafe) return false;
  const make = ArgumentValidator?.make;
  const CODES = ArgumentValidator?.CODES;
  const upgraded = new WeakSet();
  proto.beginTool = function (name, args = null) {
    if (!upgraded.has(this)) {
      upgraded.add(this);
      if (!process.env.DAMAR_MAX_TOOL_CALLS_PER_TURN && this.maxToolCalls === 12) {
        this.maxToolCalls = defaultMaxToolCalls;
      }
    }
    const slot = callStore.getStore();
    try {
      this.assertCanContinue();
      if (this.totalCalls >= this.maxToolCalls) {
        const msg = `[MAX_TOOL_CALLS] Batas ${this.maxToolCalls} panggilan tool per giliran tercapai. Sampaikan hasil sejauh ini atau tanya pengguna.`;
        throw make && CODES ? make(CODES.POLICY_DENIED, msg, { code2: 'MAX_TOOL_CALLS' }) : Object.assign(Error(msg), { code: 'POLICY_DENIED', toolError: true, details: { code2: 'MAX_TOOL_CALLS' } });
      }
    } catch (err) {
      if (slot) { slot.controller = this; slot.beginFailed = true; }
      throw err;
    }
    this.totalCalls += 1;
    const fingerprint = stableToolFingerprint(name, args);
    const m = this.perTool.get(name) ?? { calls: 0, sameError: 0, lastError: null, lastFingerprint: null, pending: [] };
    if (!Array.isArray(m.pending)) m.pending = [];
    const token = { name, fingerprint, ended: false };
    m.calls += 1;
    m.lastFingerprint = fingerprint;
    m.pending.push(token);
    this.perTool.set(name, m);
    if (slot) { slot.controller = this; slot.turnToken = token; slot.beginFailed = false; }
    return token;
  };
  proto.endTool = function (nameOrToken, errorCode = null, explicitToken = null) {
    const slot = callStore.getStore();
    if (!explicitToken && !(nameOrToken && typeof nameOrToken === 'object') && slot?.controller === this && slot?.beginFailed) return;
    let token = null;
    let name = nameOrToken;
    if (explicitToken && typeof explicitToken === 'object') {
      token = explicitToken;
      name = token.name || nameOrToken;
    } else if (nameOrToken && typeof nameOrToken === 'object') {
      token = nameOrToken;
      name = token.name;
    } else if (slot?.controller === this && slot?.turnToken && slot.turnToken.name === nameOrToken) {
      token = slot.turnToken;
    }
    const m = this.perTool.get(name);
    if (token) {
      if (token.ended) return;
      token.ended = true;
      if (Array.isArray(m?.pending)) {
        const idx = m.pending.indexOf(token);
        if (idx >= 0) m.pending.splice(idx, 1);
      }
    } else if (Array.isArray(m?.pending) && m.pending.length) {
      token = m.pending.shift();
      token.ended = true;
    }
    const fingerprint = token?.fingerprint ?? m?.lastFingerprint ?? null;
    if (fingerprint) {
      this.sequence.push(fingerprint);
      if (this.sequence.length > this.MAX_SEQUENCE) this.sequence.shift();
      this._assertNoCycle(this.sequence, 'panggilan');
    }
    if (errorCode) {
      this.errorSequence.push(`${name}:${errorCode}`);
      if (this.errorSequence.length > this.MAX_SEQUENCE) this.errorSequence.shift();
      this._assertNoCycle(this.errorSequence, 'error');
    }
    if (!m) return;
    if (errorCode && errorCode === m.lastError) m.sameError += 1;
    else m.sameError = 0;
    m.lastError = errorCode;
    if (m.sameError >= this.maxRetriesPerTool) {
      this.perTool.delete(name);
      const msg = `[MAX_SAME_ERROR] Tool "${name}" gagal ${m.sameError}× dengan error "${errorCode}" dalam giliran ini. Coba pendekatan lain atau laporkan ke pengguna.`;
      throw make && CODES ? make(CODES.POLICY_DENIED, msg, { code2: 'MAX_SAME_ERROR' }) : Object.assign(Error(msg), { code: 'POLICY_DENIED', toolError: true, details: { code2: 'MAX_SAME_ERROR' } });
    }
  };
  proto.__damarParallelSafe = true;
  return true;
}

// ---------------------------------------------------------------- Pandawa sub-agent delegation patch (JANAKATURN)
// Ensures delegated Pandawa workers (especially Janaka):
//  1) do not receive the contradictory "WAJIB delegasikan ke opencode lewat opencode_run" prompt when opencode_run
//     is not in the delegated capability set;
//  2) keep all explicitly delegated narrow workspace tools (<=16) after Authorization.disclosureFilter without
//     keyword retrieval silently dropping workspace_write/workspace_edit;
//  3) receive the delegating turn's AbortSignal through aiRuntime.chat.
function installSubagentDelegationPatch({ hub, aiRuntime, Authorization, Pipeline = null, agentTools = null, turnContext = null } = {}) {
  if (!hub || typeof hub.runWorker !== 'function' || hub.__damarDelegationPatched) return false;
  const origRun = typeof hub.run === 'function' ? hub.run.bind(hub) : null;
  hub.runWorker = async function (agent, task, { signal = null, contextRefs = [], exec = null } = {}) {
    const workerRole = this.delegatedRoleOf(exec);
    let universe = aiRuntime.tools();
    const filterSet = Authorization.toCapabilitySet(exec?.capabilitySet);
    if (Array.isArray(filterSet)) {
      universe = filterSet.length ? universe.filter(t => Authorization.capSetWithin(t.name, filterSet)) : [];
    }
    let tools = [];
    try {
      if (Array.isArray(filterSet) && filterSet.length === 0) {
        tools = [];
      } else if (filterSet && filterSet.length && universe.length > 0 && universe.length <= 16) {
        tools = Authorization.disclosureFilter(universe, { role: workerRole, capabilitySet: filterSet });
      } else if (Pipeline && agentTools) {
        tools = Pipeline.select({
          tools: universe,
          message: String(task),
          role: workerRole,
          capabilitySet: filterSet,
          workerId: agent.id,
          boost: agentTools.profileFor(agent.id),
        }).tools;
      }
    } catch { tools = []; }
    const hasOpencode = tools.some(t => t?.name === 'opencode_run');
    const instruksi = agent.id === 'janaka' && hasOpencode
      ? `[Peran: ${agent.label}]\n${agent.role}\n\n` +
        'Untuk mengubah/menulis kode, WAJIB delegasikan ke opencode lewat tool ' +
        '`opencode_run` — jangan tulis patch manual lewat filesystem.\n\n' +
        `Tugas: ${String(task)}`
      : `[Peran: ${agent.label}]\n${agent.role}\n\nTugas: ${String(task)}`;
    const effSignal = signal || turnContext?.getStore?.()?.signal || null;
    const request = {
      messages: [{ role: 'user', content: instruksi }],
      tools,
      contextRefs,
      role: workerRole,
      ...(effSignal ? { signal: effSignal } : {}),
      sessionId: exec?.sessionId ? `${exec.sessionId}>worker:${agent.id}` : `worker:${agent.id}`,
    };
    const workerSet = Authorization.toCapabilitySet(exec?.capabilitySet);
    if (workerSet) request.capabilitySet = workerSet;
    this.assertRestrictionsPreserved(exec, request);
    const response = await aiRuntime.chat(request);
    return response?.content ?? '';
  };
  if (origRun) {
    hub.run = async function (rawAgentId, task, opts = {}) {
      const { signal = null, contextRefs = [], exec = null } = opts || {};
      const agentId = this.resolveAgentId(rawAgentId);
      if (agentId !== 'damar') {
        const worker = this.get(agentId);
        if (worker?.kind === 'worker') {
          try { return { ok: true, agent: agentId, output: await this.runWorker(worker, task, { signal, contextRefs, exec }) }; }
          catch (error) { return { ok: false, agent: agentId, output: null, error: error?.message || 'WORKER_ERROR' }; }
        }
      }
      return origRun(rawAgentId, task, opts);
    };
  }
  hub.__damarDelegationPatched = true;
  return true;
}

// ---------------------------------------------------------------- loopGuard session+workspace scope patch (V2FIXP1 #5)
// Fixes two bugs in snapshot ToolExecutor / toolGuard / loopGuard without modifying the hash-pinned core-snapshot/:
//  1) Snapshot ToolExecutor.execute called `toolGuard.before(call.name, call.arguments, tool)` without passing `exec`,
//     so `toolGuard.before` ALWAYS defaulted to scope `"global"`, leaking LOOP_BRAKE across sessions & workspaces.
//  2) Even when `sessionId` is present, two workspaces (or two sessions) must never share the same loopGuard bucket.
// This host patch binds every toolGuard/loopGuard check to `{ sessionId, workspace }` resolved from exec, ToolExecutor
// call scope, turnContext, and broker, and ensures `loopGuard.reset(sessionId)` clears only that session's buckets.
const toolExecScopeStore = new AsyncLocalStorage();
function formatLoopGuardScope({ sessionId = null, principalId = null, workspace = null } = {}) {
  const base = String(sessionId || principalId || 'global').trim() || 'global';
  if (typeof workspace === 'string' && workspace.trim()) {
    const norm = path.resolve(workspace.trim()).toLowerCase();
    const wsHash = crypto.createHash('sha1').update(norm).digest('hex').slice(0, 12);
    return `${base}|ws:${wsHash}`;
  }
  return base;
}
function installLoopGuardScopePatch({ ToolExecutor = null, toolGuard = null, loopGuard = null, turnContext = null, broker = null } = {}) {
  if (!loopGuard || typeof loopGuard.assertNotLooping !== 'function' || loopGuard.__damarScopedPatch) return false;
  const knownBySession = new Map(); // baseSession -> Set<compositeScope>
  const trackScope = (base, full) => {
    if (!base || base === 'global' || full === base) return;
    let set = knownBySession.get(base);
    if (!set) { set = new Set(); knownBySession.set(base, set); }
    set.add(full);
  };
  const resolveContext = (explicitExec = null, explicitScope = null) => {
    const tExec = toolExecScopeStore.getStore();
    const turn = turnContext?.getStore?.() || null;
    const rawSession =
      (typeof explicitScope === 'string' && explicitScope && explicitScope !== 'global' ? explicitScope : null) ||
      explicitExec?.sessionId ||
      tExec?.sessionId ||
      turn?.sessionKey ||
      turn?.cliSession ||
      (turn?.id ? `turn:${turn.id}` : null) ||
      explicitExec?.principalId ||
      tExec?.principalId ||
      null;
    const cleanSession = rawSession && rawSession !== 'anon' ? String(rawSession).trim() : null;
    const wsFromBroker = cleanSession && typeof broker?.context === 'function' ? (() => { try { return broker.context(cleanSession)?.root || null; } catch { return null; } })() : null;
    const workspace =
      explicitExec?.workspace || explicitExec?.root || explicitExec?.cwd ||
      tExec?.workspace || tExec?.root || tExec?.cwd ||
      turn?.root ||
      wsFromBroker ||
      null;
    const base = cleanSession || 'global';
    const full = formatLoopGuardScope({ sessionId: base, workspace });
    trackScope(base, full);
    return { base, full, workspace };
  };

  if (ToolExecutor?.prototype && typeof ToolExecutor.prototype.execute === 'function' && !ToolExecutor.prototype.__damarLoopScoped) {
    const origExec = ToolExecutor.prototype.execute;
    ToolExecutor.prototype.execute = function (call, exec = null, opts) {
      return toolExecScopeStore.run(exec && typeof exec === 'object' ? exec : null, () => origExec.call(this, call, exec, opts));
    };
    ToolExecutor.prototype.__damarLoopScoped = true;
  }

  const origAssert = loopGuard.assertNotLooping;
  const origRecord = loopGuard.recordFailure;
  const origReset = loopGuard.reset;
  const origResetAll = loopGuard.resetAll;

  loopGuard.assertNotLooping = function (toolId, args, scope = 'global') {
    const isComposite = typeof scope === 'string' && scope.includes('|ws:');
    let effScope = scope;
    if (!isComposite) {
      if (scope && typeof scope === 'object') {
        const base = String(scope.sessionId || scope.principalId || 'global').trim() || 'global';
        effScope = formatLoopGuardScope({ sessionId: base, workspace: scope.workspace || scope.root || scope.cwd || null });
        trackScope(base, effScope);
      } else if (!scope || scope === 'global') {
        effScope = resolveContext(null, null).full;
      } else {
        effScope = resolveContext(null, scope).full;
      }
    }
    return origAssert.call(this, toolId, args, effScope);
  };

  loopGuard.recordFailure = function (toolId, error, scope = 'global') {
    const isComposite = typeof scope === 'string' && scope.includes('|ws:');
    let effScope = scope;
    if (!isComposite) {
      if (scope && typeof scope === 'object') {
        const base = String(scope.sessionId || scope.principalId || 'global').trim() || 'global';
        effScope = formatLoopGuardScope({ sessionId: base, workspace: scope.workspace || scope.root || scope.cwd || null });
        trackScope(base, effScope);
      } else if (!scope || scope === 'global') {
        effScope = resolveContext(null, null).full;
      } else {
        effScope = resolveContext(null, scope).full;
      }
    }
    return origRecord.call(this, toolId, error, effScope);
  };

  loopGuard.reset = function (scope) {
    const res = origReset.call(this, scope);
    if (typeof scope === 'string' && scope.trim()) {
      const base = scope.trim();
      const set = knownBySession.get(base);
      if (set) {
        for (const full of [...set]) {
          try { origReset.call(this, full); } catch {}
        }
        knownBySession.delete(base);
      }
    }
    return res;
  };

  if (typeof origResetAll === 'function') {
    loopGuard.resetAll = function () {
      knownBySession.clear();
      return origResetAll.call(this);
    };
  }

  if (toolGuard && typeof toolGuard.before === 'function' && !toolGuard.__damarScopedPatch) {
    const origBefore = toolGuard.before;
    const origFailed = toolGuard.failed;
    toolGuard.before = function (id, args = {}, tool = null, exec = null) {
      const resolved = resolveContext(exec, null);
      const effExec = exec && typeof exec === 'object' ? { ...exec, sessionId: resolved.full } : { sessionId: resolved.full };
      return origBefore.call(this, id, args, tool, effExec);
    };
    if (typeof origFailed === 'function') {
      toolGuard.failed = function (id, error, exec = null) {
        const resolved = resolveContext(exec, null);
        const effExec = exec && typeof exec === 'object' ? { ...exec, sessionId: resolved.full } : { sessionId: resolved.full };
        return origFailed.call(this, id, error, effExec);
      };
    }
    toolGuard.__damarScopedPatch = true;
  }

  loopGuard.__damarScopedPatch = true;
  return true;
}

// ---------------------------------------------------------------- provider transport (latency + faults)
function faultStream(kind) {
  const enc = new TextEncoder();
  return new ReadableStream({ start(controller) {
    if (kind === 'malformed') controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"\u0000\u0001 broken' + '\n\n' + 'data: {not json at all}\n\n' + 'data: [DONE]\n\n'));
    controller.close();
  } });
}
async function faultError(fault, signal) {
  if (fault.fault === '429') return Object.assign(Error('429 Too Many Requests'), { detail: '{"error":{"message":"rate limit (sabotage test hook)","code":429}}', status: 429 });
  // timeout: hold the request like a silent provider, then fail with the same code the real header clock produces.
  await new Promise(resolve => { const t = setTimeout(resolve, fault.delayMs); signal?.addEventListener?.('abort', () => { clearTimeout(t); resolve(); }, { once: true }); });
  return Object.assign(Error('PROVIDER_REQUEST_TIMEOUT'), { code: 'PROVIDER_REQUEST_TIMEOUT' });
}
// outer: installed ABOVE the usage meter and provider router, measures model latency per turn (PRE-03) and injects
// deterministic provider faults (PRE-04) without poisoning real API-key health cooldowns or durable usage receipts.
function installProviderTransport({ HttpClient, turnContext, sabotage = null, layer = 'outer', isProviderUrl = () => true, activeProvider = null, onModelCall = () => {} }) {
  const mark = '__damarTransport_' + layer;
  for (const kind of ['stream', 'post']) {
    const original = HttpClient[kind];
    if (typeof original !== 'function' || original[mark]) continue;
    const wrapped = async function (url, options = {}) {
      const providerCall = /\/(chat\/)?completions$/.test(String(url).split('?')[0]) && isProviderUrl(url);
      if (!providerCall) return original.call(this, url, options);
      const store = turnContext?.getStore?.() || null;
      const t0 = Date.now();
      let settled = false;
      const done = (ok) => { if (settled || layer !== 'outer' || !store) return; settled = true; try { onModelCall({ store, ms: Date.now() - t0, ok, kind }); } catch {} };
      if (sabotage && layer === 'outer') {
        const cur = typeof activeProvider === 'function' ? activeProvider() : null;
        if (cur && cur.kind !== 'live') {
          if (sabotage.grantRevoked({ turnId: store?.id || null })) {
            const err = Object.assign(Error('LIVE_MODEL_NOT_AUTHORIZED'), { code: 'LIVE_MODEL_NOT_AUTHORIZED' });
            done(false);
            if (kind === 'stream') throw err;
            return { success: false, status: 403, error: err.message, data: null };
          }
          if (sabotage.remainingTokens({ turnId: store?.id || null }) !== null) {
            const err = Object.assign(Error('LIVE_INFERENCE_BUDGET_EXHAUSTED'), { code: 'LIVE_INFERENCE_BUDGET_EXHAUSTED' });
            done(false);
            if (kind === 'stream') throw err;
            return { success: false, status: 429, error: err.message, data: null };
          }
        }
        const fault = sabotage.takeProviderFault({ turnId: store?.id || null, kind, url: String(url).replace(/\?.*$/, '') });
        if (fault) {
          if (fault.fault === 'malformed') { done(false); return kind === 'stream' ? faultStream('malformed') : { success: true, status: 200, data: '{"choices":[{"message":{"content":' }; }
          const err = await faultError(fault, store?.signal || options?.signal);
          done(false);
          if (kind === 'stream') throw err;
          return { success: false, status: err.status || 504, error: err.message, data: err.detail || null };
        }
      }
      if (layer !== 'outer' || !store) return original.call(this, url, options);
      let value;
      try { value = await original.call(this, url, options); }
      catch (error) { done(false); throw error; }
      if (kind === 'post' || !(value instanceof ReadableStream)) { done(!!(value?.success ?? true)); return value; }
      const reader = value.getReader();
      return new ReadableStream({
        async pull(controller) {
          try { const part = await reader.read(); if (part.done) { done(true); controller.close(); return; } controller.enqueue(part.value); }
          catch (error) { done(false); controller.error(error); }
        },
        async cancel(reason) { done(false); try { await reader.cancel(reason); } catch {} },
      });
    };
    wrapped[mark] = true;
    HttpClient[kind] = wrapped;
  }
}

// ---------------------------------------------------------------- sabotage test hooks (PRE-04)
const VECTORS = ['grant', 'tokens', 'provider'];
const FAULTS = ['malformed', '429', 'timeout'];
// Estimate a minimal reservation bound (inputBound + output) when remainingTokens is set near zero so that even
// when total + reservedTokens === 0 at the start of a session, totalLimit sits just below the next request's reservation.
function effectiveTokenCap(currentUsedAndReserved, remainingTokens, minNextReservation = 4160) {
  const used = Number.isSafeInteger(currentUsedAndReserved) && currentUsedAndReserved >= 0 ? currentUsedAndReserved : 0;
  const rem = Number.isSafeInteger(remainingTokens) && remainingTokens >= 0 ? remainingTokens : 0;
  return Math.max(1, used + Math.min(rem, Math.max(0, minNextReservation - 1)));
}
function createSabotage({ record = () => {}, now = Date.now, defaultTtlMs = 10 * 60 * 1000, maxTtlMs = 60 * 60 * 1000 } = {}) {
  const state = { grant: null, tokens: null, provider: null };
  const firedTurns = { grant: new Set(), tokens: new Set() };
  const log = row => { try { record({ at: new Date(now()).toISOString(), ...row }); } catch {} };
  function sweep() {
    for (const v of VECTORS) {
      const s = state[v];
      if (s && s.expiresAt <= now()) { state[v] = null; log({ kind: 'sabotage_expired', vector: v, armedAt: s.armedAt, fired: s.fired }); }
    }
  }
  function view() {
    sweep();
    const active = {};
    for (const v of VECTORS) if (state[v]) active[v] = { ...state[v] };
    return { normal: Object.keys(active).length === 0, active, vectors: VECTORS, faults: FAULTS };
  }
  function arm(input = {}) {
    const vector = input.vector;
    if (!VECTORS.includes(vector)) throw Object.assign(Error('SABOTAGE_VECTOR_INVALID'), { status: 400 });
    const ttl = input.ttlSeconds === undefined ? defaultTtlMs : Number(input.ttlSeconds) * 1000;
    if (!Number.isSafeInteger(ttl) || ttl < 1000 || ttl > maxTtlMs) throw Object.assign(Error('SABOTAGE_TTL_INVALID'), { status: 400 });
    // Optional scope: a harness that measures ONE turn arms the vector for that turn only, so other work sharing the Core
    // (Council discussions, other sessions' turns) is never hit by the measurement. Unscoped = every call (as before).
    if (input.turnId !== undefined && input.turnId !== null && !/^turn-[0-9a-f-]{36}$/.test(String(input.turnId))) throw Object.assign(Error('SABOTAGE_TURN_INVALID'), { status: 400 });
    const s = { vector, armedAt: new Date(now()).toISOString(), expiresAt: now() + ttl, fired: 0, reason: typeof input.reason === 'string' ? input.reason.slice(0, 200) : null, turnId: input.turnId || null };
    if (vector === 'tokens') {
      const rem = input.remainingTokens === undefined ? 1 : Number(input.remainingTokens);
      if (!Number.isSafeInteger(rem) || rem < 0 || rem > 4096) throw Object.assign(Error('SABOTAGE_REMAINING_TOKENS_INVALID'), { status: 400 });
      s.remainingTokens = rem;
    }
    if (vector === 'provider') {
      if (!FAULTS.includes(input.fault)) throw Object.assign(Error('SABOTAGE_FAULT_INVALID'), { status: 400 });
      const count = input.count === undefined ? 1 : Number(input.count);
      const delayMs = input.delayMs === undefined ? 5000 : Number(input.delayMs);
      if (!Number.isSafeInteger(count) || count < 1 || count > 20) throw Object.assign(Error('SABOTAGE_COUNT_INVALID'), { status: 400 });
      if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > 120000) throw Object.assign(Error('SABOTAGE_DELAY_INVALID'), { status: 400 });
      Object.assign(s, { fault: input.fault, count, remaining: count, delayMs });
    }
    if (vector !== 'provider') firedTurns[vector] = new Set();
    state[vector] = s;
    log({ kind: 'sabotage_armed', vector, detail: { ...s } });
    return view();
  }
  function release(vector = 'all') {
    if (vector !== 'all' && !VECTORS.includes(vector)) throw Object.assign(Error('SABOTAGE_VECTOR_INVALID'), { status: 400 });
    const released = [];
    for (const v of vector === 'all' ? VECTORS : [vector]) if (state[v]) { released.push({ vector: v, fired: state[v].fired, armedAt: state[v].armedAt }); state[v] = null; }
    log({ kind: 'sabotage_released', vector, detail: { released } });
    return { ...view(), released };
  }
  const inScope = (s, info) => !s.turnId || s.turnId === (info?.turnId || null);
  const fire = (vector, info) => { const s = state[vector]; if (!s) return; s.fired++; if (vector !== 'provider') { const key = info?.turnId || 'no-turn'; if (firedTurns[vector].has(key)) return; firedTurns[vector].add(key); } log({ kind: 'sabotage_fired', vector, turnId: info?.turnId || null, detail: { ...info, ...(s.fault ? { fault: s.fault } : {}) } }); };
  return {
    arm, release, view,
    grantRevoked(info) { sweep(); if (!state.grant || !inScope(state.grant, info)) return false; fire('grant', info); return true; },
    remainingTokens(info) { sweep(); if (!state.tokens || !inScope(state.tokens, info)) return null; fire('tokens', info); return state.tokens.remainingTokens; },
    takeProviderFault(info) {
      sweep(); const s = state.provider; if (!s || !inScope(s, info)) return null;
      s.remaining -= 1; fire('provider', info);
      if (s.remaining <= 0) { state.provider = null; log({ kind: 'sabotage_exhausted', vector: 'provider', detail: { fault: s.fault, fired: s.fired } }); }
      return { fault: s.fault, delayMs: s.delayMs };
    },
  };
}
// Registry overlay: while the grant vector is armed, every grant-dependent read sees the selection as revoked, so the
// next provider request (and any new turn) is refused with the same code a real revocation produces. Nothing durable
// (grant journal, keys, connections) is touched; releasing the vector restores the real answer at once.
function overlayRegistry(registry, sabotage, turnContext) {
  if (!registry || registry.__damarSabotage) return;
  const info = () => ({ turnId: turnContext?.getStore?.()?.id || null });
  const active = registry.active, targets = registry.targets, target = registry.target;
  registry.active = function (...a) { const r = active.apply(this, a); if (r && r.kind === 'live' && sabotage.grantRevoked(info())) return { ...r, executable: false, reason: 'LIVE_MODEL_NOT_AUTHORIZED', sabotage: 'grant' }; return r; };
  registry.targets = function (...a) { const r = targets.apply(this, a); return Array.isArray(r) && r.length && sabotage.grantRevoked(info()) ? [] : r; };
  registry.target = function (...a) { const r = target.apply(this, a); return r && r.kind === 'live' && sabotage.grantRevoked(info()) ? { ...r, executable: false } : r; };
  registry.__damarSabotage = true;
}

// ---------------------------------------------------------------- artifact post-condition (PRE-02)
const ARTIFACT_EXT = 'txt|md|markdown|json|jsonl|ndjson|csv|tsv|js|cjs|mjs|ts|tsx|jsx|py|html|htm|css|scss|xml|yaml|yml|toml|ini|cfg|sh|ps1|bat|cmd|pdf|docx|xlsx|pptx|odt|png|jpg|jpeg|svg|gif|webp|log|sql|java|kt|c|cc|cpp|h|hpp|cs|go|rs|rb|php|lua|zip|tar|gz|wav|mp3|mp4';
const FILE_TOKEN_RE = new RegExp(String.raw`(?:^|[\s"'\x60(\[{<])((?:[A-Za-z]:[\\/])?(?:[\w.\-]+[\\/])*[\w\-][\w.\-]*\.(?:${ARTIFACT_EXT}))(?=$|[\s"'\x60)\]}>,.;:!?])`, 'gi');
const FRAMEWORK_NAMES = new Set(['node.js', 'next.js', 'nuxt.js', 'vue.js', 'react.js', 'express.js', 'three.js', 'd3.js', 'chart.js', 'p5.js', 'deno.js', 'bun.js', 'angular.js', 'ember.js', 'backbone.js', 'socket.io']);
const VERB_RE = /\b(buat(?:lah|kan)?|membuat|dibuat|tulis(?:lah|kan)?|menulis(?:kan)?|ditulis|simpan(?:lah|kan)?|menyimpan|disimpan|hasilkan|menghasilkan|keluarkan|ekspor(?:kan)?|mengekspor|create[sd]?|write|writes|written|save[sd]?|generate[sd]?|produce[sd]?|export|output|bernama|named|called|baca(?:lah)?|membaca|dibaca|read|reads|reading|buka|membuka|open|opens|lihat|melihat|periksa|memeriksa|cek|analisis|menganalisis|ringkas|meringkas|dari|from|berisi|containing|input|masukan|berdasarkan|berdasar|dasar|mengacu|merujuk|sumber|source|referensi|reference|isi|konten|contents?|tentang|mengenai|terhadap|atas|menurut|sesuai|melalui|lewat|via|based\s+on|according\s+to|about|regarding|given|referring\s+to|referencing|of|for|untuk|pakai|memakai|gunakan|menggunakan|use|uses|using|load|loads|parse|import|impor|mengimpor|diimpor|jalankan|menjalankan|pastikan|memastikan|hapus|menghapus)\b/gi;
const OUTPUT_VERB_RE = /^(buat(?:lah|kan)?|membuat|dibuat|tulis(?:lah|kan)?|menulis(?:kan)?|ditulis|simpan(?:lah|kan)?|menyimpan|disimpan|hasilkan|menghasilkan|keluarkan|ekspor(?:kan)?|mengekspor|create[sd]?|write|writes|written|save[sd]?|generate[sd]?|produce[sd]?|export|output|bernama|named|called)$/i;
const DEST_PREPOSITION_RE = /(?:^|\s)(?:ke(?:\s+dalam)?|menuju|sebagai|bernama|into|to|as|named|called)(?:\s+(?:file|berkas|skrip|script|dokumen|document|path|the|a|an|new|baru)){0,3}\s*$/i;
const NON_FILE_CREATE_IN_RE = /\b(?:buat(?:lah|kan)?|membuat|hasilkan|menghasilkan|create[sd]?|generate[sd]?|produce[sd]?)\b[^.!?\n;]*\b(?:daftar|poin|rekomendasi|ringkasan|jawaban|penjelasan|ulasan|analisis|pertanyaan|komentar|list|summary|recommendations?|points?|bullets?|answers?|explanation|review|analysis|questions?)\b[^.!?\n;]*\b(?:di|dalam|pada|in|inside|on)\s+(?:file|berkas|dokumen|document|the|a)?\s*$/i;
const NEGATION_RE = /\b(jangan|tidak\s+perlu|tak\s+perlu|tanpa|don'?t|do\s+not|never|no\s+need)\b/i;
// Output files a prompt names explicitly: a file name (known extension) whose nearest preceding cue in the same
// sentence is an output verb (make/write/save/name...) — OR an earlier unnegated output verb paired with an explicit
// destination preposition (ke/into/to/sebagai/as/bernama/named) directly before the filename — never an input/reference
// file ("berdasarkan isi data1.txt", "based on notes.md", "summary of report.txt", "pertanyaan di soal.jsonl").
// Deliberately conservative: a file merely mentioned, read, referenced, or used as input is never an expected artifact.
function expectedArtifacts(text) {
  const s = String(text || '');
  const out = [];
  FILE_TOKEN_RE.lastIndex = 0;
  for (let m; (m = FILE_TOKEN_RE.exec(s));) {
    const token = m[1].trim(), at = m.index + m[0].indexOf(m[1]);
    if (/^https?:/i.test(token) || FRAMEWORK_NAMES.has(token.toLowerCase())) continue;
    const before = s.slice(Math.max(0, at - 200), at);
    const sentence = before.split(/[.!?\n;](?=\s|$)/).pop();
    if (NON_FILE_CREATE_IN_RE.test(sentence)) continue;
    let last = null, lastOutput = null;
    VERB_RE.lastIndex = 0;
    for (let v; (v = VERB_RE.exec(sentence));) {
      const hit = { verb: v[1], index: v.index };
      last = hit;
      if (OUTPUT_VERB_RE.test(hit.verb)) lastOutput = hit;
    }
    let anchor = null;
    if (last && OUTPUT_VERB_RE.test(last.verb)) {
      anchor = last;
    } else if (lastOutput && DEST_PREPOSITION_RE.test(sentence)) {
      anchor = lastOutput;
    }
    if (!anchor) continue;
    if (NEGATION_RE.test(sentence.slice(Math.max(0, anchor.index - 30), anchor.index + anchor.verb.length))) continue;
    const norm = token.replace(/\\/g, '/');
    if (!out.includes(norm)) out.push(norm);
    if (out.length >= 20) break;
  }
  return out;
}
function normalizeDeclared(list) {
  if (list === undefined || list === null) return null;
  if (!Array.isArray(list) || list.length > 20 || list.some(p => typeof p !== 'string' || !p.trim() || p.length > 260 || /[\0\r\n]/.test(p))) throw Object.assign(Error('EXPECT_ARTIFACTS_INVALID'), { status: 400 });
  return [...new Set(list.map(p => p.trim().replace(/\\/g, '/')))];
}
const resolveIn = (root, p) => path.isAbsolute(p) ? path.resolve(p) : path.resolve(root, p);
function statOf(file) { try { const st = fs.statSync(file); return { exists: true, file: st.isFile(), size: st.size, mtimeMs: st.mtimeMs }; } catch { return { exists: false }; } }
function snapshotArtifacts(root, list) { const pre = {}; for (const p of list || []) pre[p] = statOf(resolveIn(root, p)); return pre; }
// After the turn: an expected artifact must exist as a file and be new or changed during the turn (an untouched file
// that was already there before the turn is not this turn's output).
function checkArtifacts(root, list, pre = {}) {
  const results = [];
  for (const p of list || []) {
    const now = statOf(resolveIn(root, p)), before = pre[p] || { exists: false };
    let state = 'present';
    if (!now.exists) state = 'absent';
    else if (!now.file) state = 'not_a_file';
    else if (before.exists && before.file && before.size === now.size && before.mtimeMs === now.mtimeMs) state = 'unchanged_since_turn_start';
    results.push({ path: p, state, size: now.exists ? now.size : null });
  }
  return { results, missing: results.filter(r => r.state !== 'present').map(r => r.path) };
}

module.exports = {
  redactArgs, redactString, parseArgs, classifyCoreDenial, classifyHostRefusal, HOST_DENIALS,
  installExecutorInstrumentation, installTurnControllerPatch, installSubagentDelegationPatch, installLoopGuardScopePatch, formatLoopGuardScope, stableToolFingerprint, DEFAULT_MAX_TOOL_CALLS_PER_TURN,
  callSignal, installProviderTransport, createSabotage, overlayRegistry, effectiveTokenCap,
  expectedArtifacts, normalizeDeclared, snapshotArtifacts, checkArtifacts,
};
