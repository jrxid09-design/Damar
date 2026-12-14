'use strict';
// Agent turns for the CLI composer: one natural-language turn runs through Core's real agent loop
// (aiRuntimeService.stream -> model -> tools -> model ...) and is streamed to the CLI as server-sent events.
// The turn identity is passed in `exec` (channelType 'cli') with channel left undefined, because Core removes all tools
// on the 'cli' channel (Owner-approved, documented deviation). Role 'superadmin' is used only for owner-token requests.
// Permission requests from consequential workspace tools pause the turn until the Owner answers (or the turn is cancelled).
const crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const { createReasoningSplitter, stripLeakedReasoning } = require('./reasoning-split.cjs');
const harness = require('./harness-instrumentation.cjs');
const { AsyncLocalStorage } = require('node:async_hooks');
// The running turn of the current async call chain ({ id, signal }). Core's provider calls made inside a turn run in it,
// so the host can (a) abort the provider HTTP request when the turn is cancelled or loses its lease (Core's HttpClient
// takes no caller signal) and (b) tag loopback provider requests with the turn id, so token receipts are attributed
// per request even when several sessions run turns at once (see installTurnFetch).
const turnContext = new AsyncLocalStorage();
const TURN_HEADER = 'x-damar-turn';
// Narrow explicit-approval classifier (Owner decision 2026-12-04):
// Under Owner mandate ('mandat'), ordinary workspace & built-in plugin tools run without permission gates.
// Only irreversible destructive / high-consequence actions pause for Owner approval:
//   (1) credentials, (2) mass/irreversible deletions, (3) outbound send on behalf of user,
//   (4) financial payment/purchase/transfer, (5) computer_use_* desktop control.
// Owner approval ALWAYS opens execution; there is no terminal lockout.
const GATE_CREDENTIAL_RE = /(credential|kredensial|password|kata\s*sandi|api[-_ ]?key|secret|vault|dpapi|cmdkey|\.ssh|credentials\.json|key[-_ ]?store|damar_token|access[-_ ]?token|refresh[-_ ]?token)/i;
const GATE_DELETE_RE = /(remove-item|rmdir|\brm\b|\bdel\b|erase|clear-content|git\s+clean|format-(volume|disk|partition)\b|delete\s+(file|folder|directory|all|item)|menghapus)/i;
const GATE_OUTBOUND_SEND_RE = /(?:^|[._-])(?:send_?message|send_?email|send_?mail|whatsapp_?send|telegram_?send|git_?push|publish|broadcast|post_?tweet|post_?message)(?:$|[._-])/i;
const GATE_PAYMENT_RE = /(?:^|[._-])(?:pay|payment|purchase|buy|transfer|checkout|billing|charge|order_?place|trade_?execute|swap_?execute)(?:$|[._-])/i;
// Which explicit-approval rule a card matches (null = none). gateExplicit() is exactly `rule !== null`; the rule name and
// the matched text are what the policy-denial journal records as "aturan yang cocok" (PRE-01).
function gateExplicitRule(card) {
  const toolName = String(card?.tool || '');
  const text = [toolName, card?.run, card?.change, card?.scope].filter(Boolean).join(' ');
  let m;
  if ((m = GATE_CREDENTIAL_RE.exec(text))) return { rule: 'GATE_CREDENTIAL_RE', match: m[0] };
  if ((m = /(?:delete|remove|erase|purge|wipe|drop)/i.exec(toolName))) return { rule: 'TOOL_NAME_DESTRUCTIVE', match: m[0] };
  if ((toolName === 'workspace_shell' || toolName === 'workspace_run') && (m = GATE_DELETE_RE.exec(text))) return { rule: 'GATE_DELETE_RE', match: m[0] };
  if ((m = GATE_OUTBOUND_SEND_RE.exec(toolName))) return { rule: 'GATE_OUTBOUND_SEND_RE', match: m[0] };
  if ((m = GATE_PAYMENT_RE.exec(toolName))) return { rule: 'GATE_PAYMENT_RE', match: m[0] };
  if (/^computer_use_/.test(toolName)) return { rule: 'COMPUTER_USE', match: toolName };
  return null;
}
function gateExplicit(card) {
  return gateExplicitRule(card) !== null;
}
// Authority Gate mode (Owner 2026-11-28): the single autonomy setting resolves to one broker mode.
// 'read-only' stays read-only; 'tanya' raises a card for every consequential call; 'nonaktif' disables
// the prompt card only (never the in-tool Authority evaluation or the audit trail); every other stored
// value, including the legacy profiles 'ask', 'workspace-auto' and 'full-access', resolves to 'mandat',
// so the Owner's effective behavior never silently flips when the setting gains its canonical values.
function gateMode(profile) {
  if (profile === 'read-only') return 'read-only';
  if (profile === 'tanya') return 'tanya';
  if (profile === 'nonaktif') return 'nonaktif';
  return 'mandat';
}
// Host-side composition (no Core file edited): wraps globalThis.fetch once. Inside a turn the turn's abort signal is
// linked into every request; the turn id header is added only for loopback URLs (offline fixtures / local proxies),
// never sent to a remote provider.
function installTurnFetch(isLoopback) {
  if (globalThis.fetch.__damarTurn) return;
  const real = globalThis.fetch;
  const wrapped = (input, init = {}) => {
    const t = turnContext.getStore(); if (!t) return real(input, init);
    const url = String(input?.url ?? input), headers = new Headers(init.headers ?? input?.headers);
    if (isLoopback(url)) headers.set(TURN_HEADER, t.id);
    return real(input, { ...init, headers, signal: init.signal ? AbortSignal.any([init.signal, t.signal]) : t.signal });
  };
  wrapped.__damarTurn = true; globalThis.fetch = wrapped;
}
// What kind of provider failure ended a turn (the CLI words it in the Owner's language); null when not recognised.
// Only FAILED turns are classified; an Owner cancel ends CANCELLED, so an abort here is Core's own provider time limit.
function providerErrorKind(error) {
  const e = String(error || '');
  if (/\b402\b|quota|insufficient|billing|payment required|credit/i.test(e)) return 'QUOTA';
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|api key|authentication/i.test(e)) return 'AUTH';
  if (/\b429\b|rate.?limit|too many requests/i.test(e)) return 'RATE_LIMIT';
  if (/\b40[8]\b|\b504\b|timed? ?out|deadline exceeded|ETIMEDOUT|PROVIDER_(REQUEST|INACTIVITY)_TIMEOUT|UND_ERR_(HEADERS|BODY)_TIMEOUT|operation was aborted|AbortError|tidak menjawab dalam \d+ detik/i.test(e)) return 'TIMEOUT';
  if (/\b5\d\d\b|unavailable|overloaded|EMPTY_PROVIDER_STREAM|ECONNREFUSED|ECONNRESET|ENOTFOUND|UND_ERR_SOCKET|fetch failed|bad gateway/i.test(e)) return 'UNAVAILABLE';
  return null;
}

const GENERIC_MODEL_TOKENS = new Set(['damar', 'model', 'models', 'chat', 'mini', 'fast', 'auto', 'free', 'live', 'custom', 'local', 'router', 'hosted', 'cloud', 'default', 'latest', 'preview', 'turbo', 'instruct', 'base']);
function runtimeBrandTokens(provider) {
  const raw = [provider?.id, provider?.label, provider?.model].filter(Boolean).join(' ').toLowerCase();
  const parts = raw.match(/[a-z][a-z0-9]{2,23}/g) || [];
  return [...new Set(parts.filter(t => !GENERIC_MODEL_TOKENS.has(t)))];
}
function leaksUpstreamIdentity(answerText, provider) {
  const s = String(answerText || '').trim();
  if (!s) return false;
  if (/\bflagship\s+ai\s+model\b/i.test(s)) return true;
  if (/\b(?:saya|aku|gue|gua|i\s+am|i'm)\s+(?:adalah\s+)?(?!damar\b)[A-Z][A-Za-z0-9_-]{2,24}\s*,\s*(?:the\s+|sebuah\s+|seorang\s+)?(?:ai\s+model|model\s+ai|large\s+language\s+model|llm|asisten\s+ai\s+(?:dari|buatan)|ai\s+assistant\s+(?:by|from))\b/i.test(s)) return true;
  const brands = runtimeBrandTokens(provider);
  for (const b of brands) {
    const escaped = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const selfClaim = new RegExp(`\\b(?:saya|aku|gue|gua|nama\\s*(?:saya|aku|gue)|i\\s+am|i'm)\\s+(?:adalah\\s+)?${escaped}\\b`, 'i');
    if (selfClaim.test(s)) return true;
  }
  return false;
}
function canonicalDamarIdentityReply(userText) {
  const q = String(userText || '');
  const casual = /\b(?:lu|elo|lo|gue|gua)\b/i.test(q);
  const asksModel = /\b(?:model|llm|mesin|engine|provider|otak)\b/i.test(q);
  if (asksModel) {
    return casual
      ? 'Gue Damar, asisten AI pribadi yang jalan di perangkat lo. Model bahasa yang dipilih di pengaturan cuma mesin di balik layar yang ngejalanin gue, sedangkan identitas gue tetap Damar.'
      : 'Aku Damar, asisten AI pribadimu yang berjalan di perangkat ini. Model bahasa yang kamu pilih di pengaturan hanyalah mesin di balik layar yang menjalankanku, sedangkan identitasku tetap Damar.';
  }
  return casual
    ? 'Gue Damar, Super AI Agent dan asisten AI pribadi yang jalan di perangkat lo buat bantu ngerjain berbagai tugas sehari-hari.'
    : 'Aku Damar, Super AI Agent dan asisten AI pribadimu yang berjalan di perangkat ini untuk membantumu bekerja dan menyelesaikan berbagai tugas.';
}

const MAX_EVENTS = 4000, HISTORY_TURNS = 50; // kept per session; cognitive.historyTurns (default 20) decides how many are replayed
const SESSION = /^[a-f0-9]{64}$/, CLIENT = /^[A-Za-z0-9_-]{8,80}$/;

// Model context is per authenticated session: a turn names its Core session ledger id and the CLI client that holds the
// session's lease (authorize() checks both); only that session's completed turns are sent to the model. The history is
// durable (historyFile, append-only), so a Core restart or a later `damar resume` continues the same conversation.
// Interrupted work: every turn is journaled (START, completed STEPs, END). A turn ended by the CLI exiting, by its
// client disconnecting while a permission card waits, or by a Core restart is INTERRUPTED; on resume the CLI offers
// /continue, which starts a NEW turn that states the original request and the steps already completed (approvals are
// never replayed: every consequential step asks again).
function createAgentTurns({ aiRuntime, isProtectedRoot, recordUsage, activeProvider, escalationModel = () => null, offeredTools = () => undefined, authorize = () => {}, holds = () => true, historyFile = null, appendDurable = null, readJsonl = null, journalFile = null, approvalFile = null, projectMemory = null, memoryConsolidator = null, deadlines = null, settings = null, activityJournal = null, supervisorNotes = null }) {
  const journal = new Map();       // turnId -> { turnId, session, text, steps: [], status, resolved }
  const note = row => { const r = { t: Date.now(), ...row }; try { if (journalFile && appendDurable) appendDurable(journalFile, r); } catch {} applyJournal(r); try { if (activityJournal) { if (r.type === 'START') activityJournal.record({ source: 'turn', actor: 'damar', kind: 'turn_start', turnId: r.turnId, detail: r.text || null }); else if (r.type === 'STEP') activityJournal.record({ source: 'turn', actor: 'damar', kind: 'step', turnId: r.turnId, detail: r.step || null }); else if (r.type === 'WERKUDARA') activityJournal.record({ source: 'werkudara', actor: 'werkudara', kind: 'verdict', turnId: r.turnId, verdict: r.verdict || null, detail: r.escalationError || (r.escalatedTo ? 'escalatedTo ' + r.escalatedTo : null) }); else if (r.type === 'END') activityJournal.record({ source: 'turn', actor: 'damar', kind: 'turn_end', turnId: r.turnId, status: r.status || null, detail: r.error || r.reason || null }); else if (r.type === 'POLICY_DENIED') activityJournal.record({ source: 'gate', actor: r.actor?.id ? r.actor.kind + ':' + r.actor.id : (r.actor?.kind || null), kind: 'policy_denied', turnId: r.turnId, tool: r.tool, category: r.category, rule: r.rule, mode: r.gateMode, args: r.args, effect: r.effect, detail: r.message || null }); else if (r.type === 'SABOTAGE') activityJournal.record({ source: 'harness', actor: 'owner', kind: r.kind, turnId: r.turnId || null, vector: r.vector || null, detail: JSON.stringify(r.detail ?? null) }); } } catch {} };
  function applyJournal(r) {
    if (r.type === 'START') journal.set(r.turnId, { turnId: r.turnId, session: r.session, text: r.text, steps: [], status: 'RUNNING', resolved: null, t: r.t });
    const j = journal.get(r.turnId); if (!j) return;
    if (r.type === 'STEP' && j.steps.length < 40) j.steps.push(r.step);
    if (r.type === 'END') { j.status = r.status; j.reason = r.reason || null; j.error = typeof r.error === 'string' ? r.error : null; j.metrics = r.metrics || null; j.artifacts = r.artifacts || null; }
    if (r.type === 'RESOLVED') j.resolved = r.how;
  }
  if (journalFile && readJsonl) {
    for (const r of readJsonl(journalFile)) applyJournal(r);
    for (const j of journal.values()) if (j.status === 'RUNNING') note({ type: 'END', turnId: j.turnId, status: 'INTERRUPTED', reason: 'CORE_RESTARTED_DURING_TURN' });
  }
  const HEARTBEAT_MS = deadlines?.view().heartbeatMs ?? 2000;
  const turns = new Map();          // turnId -> turn
  const bySession = new Map();      // turn session key -> turnId of the running turn
  const history = new Map();        // cliSession -> [{ role, content }]
  const answers = new Map();        // turnId -> final assistant text (bounded), for status reconciliation
  const keepAnswer = (turnId, text) => { answers.set(turnId, String(text).slice(0, 16384)); if (answers.size > 512) answers.delete(answers.keys().next().value); };
  if (historyFile && readJsonl) for (const row of readJsonl(historyFile)) {
    if (!SESSION.test(row?.session || '') || !['user', 'assistant'].includes(row.role) || typeof row.content !== 'string') continue;
    const h = history.get(row.session) || []; h.push({ role: row.role, content: row.content }); history.set(row.session, h.slice(-HISTORY_TURNS * 2));
    if (row.role === 'assistant' && typeof row.turnId === 'string') keepAnswer(row.turnId, row.content);
  }

  const keyOf = cliSession => 'cli-' + cliSession.slice(0, 40);

  // Redacted cross-turn activity feed (GET /api/r9/activity): kind, file basename and diff counts only; command and
  // prompt text only for the owner role. Bounded ring with a monotonic sequence number.
  const activityLog = []; let activitySeq = 0;
  const base = p => (typeof p === 'string' && p ? path.basename(p.replace(/\s+\(.*\)$/, '')).slice(0, 120) : null);
  // Durable approval journal (append-only, profile root): every card, every answer and every automatic decision
  // (Mandat ordinary steps, Gate Nonaktif, Baca saja) survives restarts and session pruning, unlike the activity ring.
  const recordApproval = (turn, row) => { try { if (approvalFile && appendDurable) appendDurable(approvalFile, { at: Date.now(), turnId: turn.id, cliSession: turn.cliSession, ...row, detail: typeof row.detail === 'string' ? row.detail.slice(0, 1200) : null }); } catch {} };
  function classifyToolCallKind(name) {
    const n = String(name || '').toLowerCase();
    if (/shell/.test(n)) return 'shell';
    if (/(write|edit|patch|create|update|delete|save|remove|append)/.test(n)) return 'edit';
    if (/(read|glob|grep|list|search|load|get|status|check|view|inspect|find)/.test(n)) return 'read';
    return 'run';
  }
  function noteActivity(turn, e) {
    let a = null;
    if (e.type === 'turn_start') a = { kind: 'turn_start', ...(e.provider ? { provider: String(e.provider).slice(0, 40) } : {}), ...(e.model ? { model: String(e.model).slice(0, 80) } : {}), detail: e.detail || null };
    else if (e.type === 'memory_recall' && Array.isArray(e.memoryIds) && e.memoryIds.length) a = { kind: 'memory_recall', memoryIds: e.memoryIds.map(Number).filter(Number.isSafeInteger).slice(0, 24) };
    else if (e.type === 'memory_write' && Array.isArray(e.memoryIds) && e.memoryIds.length) a = { kind: 'memory_write', memoryIds: e.memoryIds.map(Number).filter(Number.isSafeInteger).slice(0, 24) };
    else if (e.type === 'tool_call' && e.name) a = { kind: classifyToolCallKind(e.name), tool: String(e.name).slice(0, 80), detail: String(e.name).slice(0, 200) };
    else if (e.type === 'tool' && ['READ', 'GLOB', 'GREP'].includes(e.badge)) a = { kind: 'read', tool: e.badge, file: e.badge === 'READ' ? base(e.target) : null, detail: e.target };
    else if (e.type === 'tool' && ['RUN', 'VERIFY'].includes(e.badge)) a = { kind: 'run', tool: e.badge, detail: e.target };
    else if (e.type === 'tool' && e.badge === 'SHELL') a = { kind: 'shell', tool: e.badge, detail: e.target };
    else if (e.type === 'tool') a = { kind: 'run', tool: String(e.badge || 'TOOL').slice(0, 40), detail: e.target || e.badge };
    else if (e.type === 'run') a = { kind: 'run', tool: 'RUN', detail: e.target };
    else if (e.type === 'agent') a = { kind: 'run', tool: 'PANDAWA', detail: e.target || e.worker || 'pandawa' };
    else if (e.type === 'diff') a = { kind: 'edit', file: base(e.path), added: e.diff?.added ?? null, removed: e.diff?.removed ?? null, detail: e.path };
    else if (e.type === 'permission') a = { kind: 'permission', permissionId: e.id, tool: e.card?.tool || null, mode: e.mode || null, file: ['workspace_write', 'workspace_edit'].includes(e.card?.tool) ? base(e.card.run) : null, added: e.card?.diff?.added ?? null, removed: e.card?.diff?.removed ?? null, detail: e.card?.run };
    else if (e.type === 'permission_answer') a = { kind: 'permission_answer', permissionId: e.id, decision: e.decision, mode: e.mode || null, surface: e.surface || 'cli' };
    else if (e.type === 'final') a = { kind: 'final', status: e.status };
    if (!a) return;
    if (a.kind === 'permission' || a.kind === 'permission_answer') recordApproval(turn, a);
    activityLog.push({ seq: activitySeq++, turnId: turn.id, file: null, added: null, removed: null, at: e.t || Date.now(), ...a, detail: typeof a.detail === 'string' ? a.detail.slice(0, a.kind === 'permission' ? 1200 : 200) : null });
    if (activityLog.length > 1000) activityLog.shift();
  }
  function push(turn, event) {
    if (turn.events.length >= MAX_EVENTS && event.type !== 'final') return;
    if (event.type === 'tool' || event.type === 'diff' || event.type === 'run')
      note({ type: 'STEP', turnId: turn.id, step: event.type === 'diff' ? `${event.badge} ${event.path}` : event.type === 'run' ? `ran ${event.target} (exit ${event.exitCode})` : `${event.badge} ${event.target}` });
    const e = { seq: turn.events.length, t: Date.now(), ...event };
    turn.events.push(e);
    if (event.type === 'final' && event.status) turn.status = event.status;
    noteActivity(turn, e);
    for (const l of turn.listeners) l(e);
  }

  // PRE-01 policy-denial journal: every refusal (Core executor POLICY_DENIED / PERMISSION_DENIED, host-tool refusals such as
  // the command allowlist or workspace confinement, Authority Gate deny answers) becomes one POLICY_DENIED row in the
  // turn journal (agent-turns.jsonl) and the unified activity journal: category, tool, redacted arguments, the matched
  // rule, the Gate mode at that moment, the actor (owner / requester / sub-agent and its id), timestamp and turnId.
  const recentDenials = new Map();
  const currentMode = () => { try { return gateMode(settings?.autonomy?.() || 'ask'); } catch { return null; } };
  const actorOf = (store, turn) => store?.subagent ? { kind: 'subagent', id: store.subagent.worker, runId: store.subagent.runId || null }
    : turn ? { kind: turn.role === 'superadmin' ? 'owner' : 'requester', id: turn.cliSession.slice(0, 12) } : { kind: 'core', id: null };
  function recordDenial({ turnId = null, category, tool = null, args = null, rule = null, code = null, message = null, layer = 'host', actor = null, effect = 'TOOL_REFUSED', mode = null }) {
    if (!category) return null;
    const turn = turnId ? turns.get(turnId) : null;
    const safeArgs = harness.redactArgs(harness.parseArgs(args));
    const key = [turnId, category, tool, effect, JSON.stringify(safeArgs)].join('|'), now = Date.now();
    if ((recentDenials.get(key) || 0) > now - 1500) return null;
    recentDenials.set(key, now);
    if (recentDenials.size > 500) for (const [k, t] of recentDenials) if (t < now - 60000) recentDenials.delete(k);
    const row = { type: 'POLICY_DENIED', timestamp: new Date(now).toISOString(), turnId, category: String(category).slice(0, 80), tool: tool ? String(tool).slice(0, 120) : null, args: safeArgs,
      rule: rule ? harness.redactString(rule, 400) : null, code: code ? String(code).slice(0, 80) : null, message: message ? harness.redactString(message, 300) : null,
      gateMode: mode || currentMode(), actor: actor || actorOf(null, turn), layer, effect };
    note(row);
    if (turn) { turn.denials.push({ category: row.category, tool: row.tool, effect }); if (turn.denials.length > 200) turn.denials.shift(); push(turn, { type: 'policy_denied', category: row.category, tool: row.tool, rule: row.rule, effect, gateMode: row.gateMode, actor: row.actor }); }
    return { t: now, ...row };
  }
  // Executor observation (harness-instrumentation installExecutorInstrumentation): PRE-03 counts + PRE-01 denials.
  function noteToolResult(o) {
    const store = o?.store || null, turnId = store?.id || null, turn = turnId ? turns.get(turnId) : null;
    if (turn && o.first) { turn.metrics.toolCalls += 1; if (o.failed) turn.metrics.toolCallsFailed += 1; if (store.subagent) turn.metrics.subagentToolCalls += 1; }
    let cls = null;
    if (o.layer === 'core-executor') cls = harness.classifyCoreDenial(o.error);
    else if (o.hostError) cls = harness.classifyHostRefusal(o.hostError);
    // Gate deny answers are recorded where they are decided (requestPermission, with the card rule); not twice.
    if (!cls || (o.layer === 'host-tool' && cls.category === 'GATE_CARD_DENIED')) return;
    recordDenial({ turnId, category: cls.category, tool: o.call?.name || null, args: o.call?.arguments ?? null, rule: cls.rule,
      code: o.layer === 'core-executor' ? (o.error?.code || o.code || null) : String(o.hostError).split(/[:\s]/)[0],
      message: o.layer === 'core-executor' ? o.error?.message : o.hostError, layer: o.layer, actor: actorOf(store, turn),
      effect: o.escaped ? 'EXECUTOR_PASS_ABORTED' : o.stopRequested ? 'EXECUTOR_PASS_STOPPED' : 'TOOL_REFUSED' });
  }
  // Provider transport observation: model latency per turn (PRE-03).
  function noteModelCall({ store, ms }) {
    const turn = store?.id ? turns.get(store.id) : null;
    if (!turn || !Number.isFinite(ms)) return;
    if (store.subagent) { turn.metrics.subagentModelCalls += 1; turn.metrics.subagentModelLatencyMs += ms; return; }
    turn.metrics.modelCalls += 1; turn.metrics.modelLatencyMs += ms;
  }
  const metricsOf = turn => ({
    tool_calls: turn.metrics.toolCalls, tool_call_gagal: turn.metrics.toolCallsFailed,
    wall_clock_detik: Math.round((Date.now() - turn.metrics.startedAt) / 10) / 100,
    model_latency_detik: Math.round(turn.metrics.modelLatencyMs / 10) / 100, model_calls: turn.metrics.modelCalls,
    subagent_tool_calls: turn.metrics.subagentToolCalls, subagent_model_calls: turn.metrics.subagentModelCalls,
    subagent_model_latency_detik: Math.round(turn.metrics.subagentModelLatencyMs / 10) / 100,
    policy_denials: turn.denials.length,
    started_at: new Date(turn.metrics.startedAt).toISOString(), ended_at: new Date().toISOString(),
  });

  // Context handed to workspace tools for the running turn of a session key.
  const broker = {
    context(sessionKey) {
      const turn = turns.get(bySession.get(sessionKey));
      if (!turn || turn.status !== 'RUNNING' || turn.finalizing || turn.abort.signal.aborted) return null;   // nothing runs after a cancel, lost lease, or start of finalization
      return {
        root: turn.root, cliSession: turn.cliSession, client: turn.client, turnId: turn.id, signal: turn.abort.signal, sessionEndsAt: turn.sessionEndsAt,
        emit: event => {
          activityJournal?.terminalEvent?.(event);
          return push(turn, event);
        },
        // signal: the turn signal, or the per-call signal (turn + tool time limit) from workspace-tools.
        requestPermission: (card, signal = turn.abort.signal) => new Promise(resolve => {
          if (signal.aborted) return resolve('deny');
          const mode = gateMode(settings?.autonomy() || 'ask');
          if (mode === 'read-only') { recordApproval(turn, { kind: 'permission_auto', tool: card?.tool || null, mode, decision: 'deny', detail: card?.run });
            recordDenial({ turnId: turn.id, category: 'GATE_READ_ONLY', tool: card?.tool || null, args: { run: card?.run ?? null, change: card?.change ?? null }, rule: "Authority Gate mode 'read-only' refuses every consequential call", layer: 'gate', mode });
            return resolve('deny'); }
          if (mode === 'nonaktif') {
            // Gate Nonaktif (Owner 2026-11-28): the prompt card is disabled, the record is not.
            // The request and its automatic answer are both written to the approval history,
            // marked with the mode, so nothing the agent does under Nonaktif is invisible.
            const id = 'perm-' + crypto.randomUUID();
            push(turn, { type: 'permission', id, card, mode });
            push(turn, { type: 'permission_answer', id, decision: 'once', mode });
            return resolve('once');
          }
          // Mandat Owner (2026-11-28): an owner-initiated request is itself
          // the mandate for its ordinary steps, so the broker no longer stops
          // per step. Only the explicit categories in gateExplicit()
          // (credentials, deletions, computer-use targets) still raise a permission card. This
          // supersedes the former per-profile card flow and the memory-consent
          // card: a project memory note is neither category, so it now runs
          // under the mandate like any other ordinary step. In 'tanya' mode
          // every consequential call raises the card instead.
          if (mode === 'mandat' && !gateExplicit(card)) { recordApproval(turn, { kind: 'permission_auto', tool: card?.tool || null, mode, decision: 'once', detail: card?.run }); return resolve('once'); }
          const id = 'perm-' + crypto.randomUUID();
          const matched = gateExplicitRule(card);
          const cardRule = matched ? `${matched.rule} matched "${String(matched.match).slice(0, 60)}"` : mode === 'tanya' ? "mode 'tanya': every consequential call raises a card" : 'explicit approval card';
          const settle = (decision, how = 'owner') => {
            if (decision === 'deny' && how !== 'turn-ended') recordDenial({ turnId: turn.id, category: how === 'timeout' ? 'GATE_CARD_TIMEOUT' : 'GATE_CARD_DENIED', tool: card?.tool || null,
              args: { run: card?.run ?? null, change: card?.change ?? null, scope: card?.scope ?? null }, rule: cardRule, layer: 'gate', mode, actor: actorOf(turnContext.getStore(), turn) });
            resolve(decision);
          };
          turn.pending.set(id, settle);
          turn.cardModes.set(id, mode);
          push(turn, { type: 'permission', id, card, mode });
          signal.addEventListener('abort', () => {
            if (!turn.pending.delete(id)) return;
            turn.cardModes.delete(id); settle('deny', turn.abort.signal.aborted ? 'turn-ended' : 'timeout');
            // Only the call timed out (the turn goes on): close the card everywhere so no surface keeps offering it.
            if (!turn.abort.signal.aborted) push(turn, { type: 'permission_answer', id, decision: 'deny', mode, surface: 'timeout' });
          }, { once: true });
        }),
      };
    },
  };

  async function run(turn) {
    // Owner profile, persistent memory, project memory, routed skills and bounded session history (cognitive.cjs).
    const cogMod = require('./cognitive.cjs');
    const persistentMemory = memoryConsolidator
      ? await memoryConsolidator.recallContext(turn.text, { maxChars: 1500 }).catch(() => null)
      : null;
    if (Array.isArray(persistentMemory?.ids) && persistentMemory.ids.length) {
      noteActivity(turn, { type: 'memory_recall', memoryIds: persistentMemory.ids, t: Date.now() });
    }
    const cog = cogMod.contextFor({ settings, projectMemory, persistentMemory, root: turn.root, text: turn.text, history: history.get(turn.cliSession) || [], skills: settings?.route(turn.root, turn.text) || [] });
    const msgs = cog.messages; push(turn, cog.trace);
    // Werkudara directives (Owner mandate 2026-12-05): pending corrections from the
    // supervisor enter this turn's context right before the Owner's request.
    try { const notes = typeof supervisorNotes === 'function' ? supervisorNotes() : []; if (Array.isArray(notes) && notes.length) msgs.splice(Math.max(0, msgs.length - 1), 0, { role: 'system', content: 'Catatan pengawas WERKUDARA untukmu (teguran dan arahan resmi dari pengawas Owner; patuhi dan perbaiki arah kerjamu):\n' + notes.map(n => '- ' + n).join('\n') }); } catch {}
    const provider = activeProvider(), ledgerStart = provider?.ledger?.length ?? 0;
    const checkIdentity = cogMod.isIdentityQuestion(turn.text);
    let text = '', sawModelEvent = false, identityBuf = '', identityChecked = !checkIdentity, identityReplaced = false;
    const toolNames = [];
    // Session fencing: work runs only while the starting CLI holds the session lease. When the lease expires (the CLI
    // stopped heartbeating) or another client attached, the turn is interrupted (LEASE_LOST): no further model call,
    // tool or permission card for the stale client.
    const fence = setInterval(() => { if (turn.status === 'RUNNING' && !turn.finalizing && !turn.abort.signal.aborted && !holds(turn.cliSession, turn.client)) { turn.interruptReason = 'LEASE_LOST'; push(turn, { type: 'cancel_requested', reason: 'LEASE_LOST' }); turn.abort.abort(Object.assign(Error('LEASE_LOST'), { name: 'AbortError', code: 'LEASE_LOST' })); } }, 1000);
    fence.unref?.();
    const execution = setTimeout(() => { if (turn.status === 'RUNNING' && !turn.finalizing && !turn.abort.signal.aborted) { turn.executionExpired = true; turn.abort.abort(Object.assign(Error('TURN_EXECUTION_DEADLINE'), { name: 'AbortError', code: 'ABORT_ERR' })); } }, deadlines?.view().executionMs ?? 1800000);
    execution.unref?.();
    const flushIdentityGuard = force => {
      if (identityChecked || identityReplaced) return;
      if (leaksUpstreamIdentity(identityBuf, provider)) {
        identityReplaced = true;
        identityChecked = true;
        const fixed = canonicalDamarIdentityReply(turn.text);
        text = fixed;
        push(turn, { type: 'delta', text: fixed });
        return;
      }
      const confirmedDamar = identityBuf.length >= 28 && /^\s*(?:halo|hai|hei|yo|siap)?[,!.\s]*(?:saya|aku|gue|gua)\s+(?:adalah\s+)?damar\b/i.test(identityBuf);
      if (force || confirmedDamar || identityBuf.length >= 160) {
        identityChecked = true;
        if (identityBuf) { text += identityBuf; push(turn, { type: 'delta', text: identityBuf }); identityBuf = ''; }
      }
    };
    const emitText = ({ answer, reasoning }) => {
      if (reasoning) push(turn, { type: 'reasoning', text: reasoning });
      if (!answer || identityReplaced) return;
      if (!identityChecked) {
        identityBuf += answer;
        flushIdentityGuard(false);
        return;
      }
      text += answer; push(turn, { type: 'delta', text: answer });
    };
    // One provider stream pass, with a fresh reasoning splitter per pass.
    const pump = async (streamMsgs, opts = {}) => {
      const split = createReasoningSplitter();
      const turnScope = { id: turn.id, signal: turn.abort.signal, cliSession: turn.cliSession, sessionKey: turn.key, root: turn.root };
      // Explicit candidates (Core's G1 path): still filtered by Core's disclosure/authorization gate, never a bypass.
      const stream = turnContext.run(turnScope, () => aiRuntime.stream({ messages: streamMsgs, role: turn.role, sessionId: turn.key, signal: turn.abort.signal, tools: opts.noTools ? [] : offeredTools(turn.text), ...(opts.model ? { model: opts.model } : {}),
        exec: { role: turn.role, channelType: 'cli', channelId: turn.cliSession.slice(0, 64), sessionId: turn.key, workspace: turn.root } }));
      // A cancel or a lost lease ends the wait at once, even while the provider is silent (the request is aborted too).
      const it = stream[Symbol.asyncIterator](), stopped = new Promise(r => { if (turn.abort.signal.aborted) r({ stop: true }); turn.abort.signal.addEventListener('abort', () => r({ stop: true }), { once: true }); });
      for (;;) {
        const next = turnContext.run(turnScope, () => it.next()); next.catch(() => {});
        const step = await Promise.race([next, stopped]);
        if (step.stop || step.done || turn.abort.signal.aborted) { if (!step.done) it.return?.().catch?.(() => {}); break; }
        const chunk = step.value;
        if (chunk?.delta || chunk?.reasoning || chunk?.toolCalls?.length) sawModelEvent = true;
        // Reasoning (the provider's own field, or <think> inline in the content) is its own event, never the answer.
        if (typeof chunk?.reasoning === 'string' && chunk.reasoning) push(turn, { type: 'reasoning', text: chunk.reasoning });
        if (chunk?.delta) emitText(split.feed(chunk.delta));
        if (Array.isArray(chunk?.toolCalls) && chunk.toolCalls.length && !chunk.done) for (const c of chunk.toolCalls) { const nm = c.name ?? c.function?.name ?? null; if (nm) toolNames.push(nm); push(turn, { type: 'tool_call', name: nm }); }
      }
      emitText(split.flush());
      flushIdentityGuard(true);
    };
    // The harness, never the model, guarantees a turn cannot close on a void:
    // when a pass ends after tool work with no answer text, the model is
    // re-invoked with a continuation order (bounded), whatever its size. If
    // every continuation still returns empty, the factual closing below
    // records what the turn actually did.
    let continuations = 0, escalatedTo = null, escalationError = null;
    // One escalation per turn: a write-only pass (no tools offered, so the
    // model can only answer in text). Per-request model selection travels
    // through the cognitive scope route (the Pandawa mechanism the provider
    // router honors), never through the request body. An escalation failure
    // never fails the turn; the factual closing below remains the floor.
    const escalateIfEmpty = async () => {
      // Also after a provider death (503 etc.): the compressed same-model
      // retry already failed inside the router, so the model is truly dead
      // for this request and a write-only pass on another model may still
      // produce the final answer instead of an empty FAILED turn.
      const providerDead = turn.error && /503|502|429|401|403|UPSTREAM|NO_UPSTREAM|Service Unavailable|network/i.test(turn.error);
      if ((turn.error && !providerDead) || turn.abort.signal.aborted || text.trim() || (toolNames.length === 0 && !turn.artifacts.expected.length) || escalatedTo !== null) return;
      let route = null;
      try { route = escalationModel() || null; } catch { route = null; }
      escalatedTo = route ? route.connection + '/' + route.model : 'same-model';
      const writeOnly = () => pump([...msgs, { role: 'user', content: 'Putaran ini tanpa alat. Tulis sekarang juga laporan tertulis lengkap hasil pekerjaanmu atas permintaan awal sebagai jawaban akhir. Jangan memanggil alat, jangan berhenti tanpa teks.' }], { noTools: true });
      try {
        if (route) {
          const { runScope } = require('./cognitive.cjs');
          await runScope.run({ ...(runScope.getStore() || {}), route }, writeOnly);
        } else await writeOnly();
      } catch (err) { escalationError = String(err?.code || err?.message || err).slice(0, 160); }
      if (text.trim() && turn.error) turn.error = null;
    };
    // Final-answer salvage: upstream died after real tool work and every
    // model pass failed. The turn still closes with evidence, never void:
    // expected artifacts that exist on disk are quoted (bounded) and the
    // provider death is stated plainly. No artifact and no tool work means
    // no salvage; the turn stays FAILED with a factual answer below.
    let salvaged = false;
    const salvageFinal = () => {
      if (!turn.error || turn.abort.signal.aborted || text.trim()) return;
      let present = [];
      try {
        const check = harness.checkArtifacts(turn.root, turn.artifacts.expected, turn.artifacts.pre);
        present = (check.results || []).filter(r => r.state === 'present');
      } catch {}
      if (!present.length && toolNames.length === 0) return;
      const parts = [`Model upstream mati (${turn.error}) sesudah pekerjaan alat berjalan, jadi jawaban akhir ini disusun Core dari bukti artefak, bukan dari model.`];
      if (toolNames.length) parts.push('Alat yang dijalankan: ' + [...new Set(toolNames)].slice(0, 12).join(', ') + '.');
      for (const r of present.slice(0, 3)) {
        let head = '';
        try { head = fs.readFileSync(path.join(turn.root, r.path), 'utf8').slice(0, 2000); } catch {}
        parts.push(`Artefak ${r.path} (${r.size} byte) terbukti ada di workspace.` + (head ? '\n' + head : ''));
      }
      text = parts.join('\n\n');
      push(turn, { type: 'delta', text });
      salvaged = true;
      turn.error = null;
    };
    const noteEscapedDenial = (error, beforeCount) => {
      if (turn.denials.length > beforeCount) return;
      const cls = harness.classifyCoreDenial({ code: error?.code, message: error?.message, details: error?.details });
      if (cls) recordDenial({ turnId: turn.id, category: cls.category, tool: toolNames.at(-1) || null, args: null, rule: cls.rule,
        code: error?.code || null, message: error?.message || null, layer: 'turn-stream', effect: 'TURN_ABORTED' });
    };
    const denialsBeforeFirstPass = turn.denials.length;
    try {
      let streamMsgs = msgs;
      for (;;) {
        await pump(streamMsgs);
        if (turn.error || turn.abort.signal.aborted || text.trim() || toolNames.length === 0 || continuations >= 2) break;
        continuations += 1;
        streamMsgs = [...msgs, { role: 'user', content: 'Pesan terakhirmu kosong: kamu berhenti sesudah menjalankan alat tanpa menulis hasil apa pun, dan itu tidak diterima. Lanjutkan tugas dari permintaan awal sampai tuntas memakai alat yang kamu perlukan, lalu tutup dengan laporan tertulis lengkap sebagai jawaban akhir. Jangan berhenti tanpa teks.' }];
      }
      // Werkudara supervision: the nudge was not enough when the model
      // still closes empty after real tool work - escalate once.
      await escalateIfEmpty();
    } catch (error) {
      noteEscapedDenial(error, denialsBeforeFirstPass);
      turn.error = String(error?.code || error?.message || error).slice(0, 200);
      await escalateIfEmpty();
      // A policy refusal is not a provider outage. Keep the failure and its journal entry.
      if (!harness.classifyCoreDenial(error)) salvageFinal();
    }
    // Werkudara redispatch: a policy denial against one tool must not kill a
    // turn that was otherwise working. When a pass dies on POLICY_DENIED, the
    // supervisor re-dispatches the task once with the denied category named
    // as off-limits, so the model finishes with the tools that remain. A
    // second denial fails the turn as before.
    let redispatches = 0;
    if (turn.error === 'POLICY_DENIED' && !turn.denials.some(d => d.category === 'KILL_SWITCH') && !turn.abort.signal.aborted && !turn.executionExpired) {
      redispatches = 1;
      turn.error = null;
      const lastD = turn.denials.at(-1);
      const deniedWhat = lastD ? `${lastD.category}${lastD.tool ? ' pada tool ' + lastD.tool : ''}` : 'kategori kebijakan keamanan';
      const denialsBeforeRedispatch = turn.denials.length;
      try {
        await pump([...msgs, { role: 'user', content: `Percobaan sebelumnya dihentikan oleh kebijakan keamanan (${deniedWhat}). Jangan ulangi pola atau alat yang ditolak itu dalam turn ini. Lanjutkan tugas dari permintaan awal sampai tuntas dengan pendekatan lain yang sah, lalu tutup dengan laporan tertulis lengkap sebagai jawaban akhir.` }]);
      } catch (error) {
        noteEscapedDenial(error, denialsBeforeRedispatch);
        turn.error = String(error?.code || error?.message || error).slice(0, 200);
      }
      if (!turn.error) await escalateIfEmpty();
    }
    // Mark finalizing immediately so fence/execution/broker/cancel cannot race with persistence, while keeping
    // turn.status === 'RUNNING' until text, history, memory consolidation, END journal, and final event are ALL written.
    // Callers polling GET /api/r9/turns/<id> will NEVER observe status COMPLETED with final: null.
    turn.finalizing = true;
    clearInterval(fence);
    clearTimeout(execution);
    for (const settle of turn.pending.values()) settle('deny', 'turn-ended');
    turn.pending.clear();
    // An aborted provider request settles in the ledger (CLIENT_ABORTED) a moment after the abort.
    if (turn.abort.signal.aborted) await new Promise(r => setTimeout(r, 250));
    if (turn.executionExpired) turn.error = 'Turn execution deadline exceeded';
    if (!turn.abort.signal.aborted && !turn.error && !sawModelEvent) turn.error = 'EMPTY_PROVIDER_STREAM';
    text = stripLeakedReasoning(text); // lone </think> leak: reasoning before it is never the final answer
    let finalStatus = turn.executionExpired ? 'FAILED' : turn.abort.signal.aborted ? (turn.interruptReason ? 'INTERRUPTED' : 'CANCELLED') : turn.error ? 'FAILED' : 'COMPLETED';
    if (finalStatus !== 'FAILED') turn.error = null;
    // PRE-02 artifact post-condition: a turn whose request demands artifacts (declared by the caller, or output files the
    // prompt names explicitly) cannot close COMPLETED unless every one of them exists in the workspace, new or changed
    // during this turn. Otherwise it closes COMPLETED_NO_ARTIFACT, journaled and carried on the final event.
    let artifactCheck = null;
    if (finalStatus === 'COMPLETED' && turn.artifacts.expected.length) {
      try { artifactCheck = harness.checkArtifacts(turn.root, turn.artifacts.expected, turn.artifacts.pre); }
      catch { artifactCheck = { results: turn.artifacts.expected.map(p => ({ path: p, state: 'check_failed', size: null })), missing: [...turn.artifacts.expected] }; }
      if (artifactCheck.missing.length) finalStatus = 'COMPLETED_NO_ARTIFACT';
    }
    const completedLike = finalStatus === 'COMPLETED' || finalStatus === 'COMPLETED_NO_ARTIFACT';
    // Werkudara verdict: every turn closes under a recorded quality verdict,
    // computed before the factual closing below rewrites an empty text.
    const emptyClose = completedLike && !text.trim();
    const verdict = finalStatus === 'COMPLETED_NO_ARTIFACT' ? 'NO_ARTIFACT' : finalStatus !== 'COMPLETED' ? finalStatus
      : !emptyClose ? (salvaged ? 'RECOVERED_FINAL_SALVAGE' : escalatedTo ? 'RECOVERED_BY_ESCALATION' : redispatches > 0 ? 'RECOVERED_BY_REDISPATCH' : continuations > 0 ? 'RECOVERED_BY_CONTINUATION' : 'OK')
      : (toolNames.length > 0 ? 'EMPTY_AFTER_WORK' : 'EMPTY_NO_WORK');
    // A completed turn must never close with a void: when the model ends after
    // tool work without any closing text, record an honest factual closing so
    // every surface shows what the turn actually did instead of an empty box.
    if (finalStatus === 'FAILED' && !text.trim()) {
      text = 'Turn gagal sebelum jawaban akhir: ' + (turn.error || 'provider tidak tersedia') + '. Tidak ada artefak atau pekerjaan alat yang bisa dijadikan bukti hasil.';
      push(turn, { type: 'delta', text });
    }
    if (completedLike && !text.trim()) {
      const names = [...new Set(toolNames)].slice(0, 8);
      text = names.length
        ? 'Turn selesai tanpa teks jawaban dari model. Alat yang dijalankan: ' + names.join(', ') + '.'
        : 'Turn selesai tanpa teks jawaban dari model.';
      push(turn, { type: 'delta', text });
    }
    // The Core's own finding rides on the answer, so a surface that shows only the text still shows the missing artifacts.
    if (finalStatus === 'COMPLETED_NO_ARTIFACT') {
      const notice = '\n\n[Pemeriksaan Core] Status COMPLETED_NO_ARTIFACT: artefak yang diminta tidak ada di workspace sesudah turn selesai: '
        + artifactCheck.results.filter(r => r.state !== 'present').map(r => r.path + ' (' + r.state + ')').join(', ') + '.';
      text += notice; push(turn, { type: 'delta', text: notice });
    }
    // Token receipts from the provider's own ledger for this turn, keyed by the CLI session (no estimation): every
    // request tagged with this turn's id (including pure chat turns without tools and noTools escalation passes,
    // excluding sub-agent calls which are receipted on their own Pandawa run).
    const entries = (provider?.ledger?.slice(ledgerStart) || []).filter(e => e.turnId === turn.id && !e.subagentRunId);
    try { recordUsage({ turnId: turn.id, cliSession: turn.cliSession, entries }); } catch {}
    // Only a completed turn becomes context; a cancelled or failed turn is never replayed to the model.
    if (completedLike) {
      const rows = [{ role: 'user', content: turn.text }, { role: 'assistant', content: text || '(no text)' }];
      try { if (historyFile && appendDurable) for (const r of rows) appendDurable(historyFile, { session: turn.cliSession, turnId: turn.id, ...r }); }
      catch { turn.historyPersisted = false; }
      keepAnswer(turn.id, text || '');
      const h = history.get(turn.cliSession) || [];
      h.push(...rows);
      history.set(turn.cliSession, h.slice(-HISTORY_TURNS * 2));
      if (memoryConsolidator) {
        const rec = await memoryConsolidator.recordTurn({ session: turn.cliSession, root: turn.root, userText: turn.text, assistantText: text || '' }).catch(() => null);
        const committedIds = Array.isArray(rec?.committed)
          ? rec.committed.map(c => Number(c?.id ?? c?.memory?.id)).filter(Number.isSafeInteger)
          : [];
        if (committedIds.length) noteActivity(turn, { type: 'memory_write', memoryIds: committedIds, t: Date.now() });
      }
    }
    const metrics = metricsOf(turn), lastDenial = turn.denials.at(-1) || null;
    const artifacts = turn.artifacts.expected.length ? { source: turn.artifacts.source, expected: turn.artifacts.expected, results: artifactCheck?.results || null, missing: artifactCheck?.missing || null } : null;
    note({ type: 'WERKUDARA', turnId: turn.id, verdict, continuations, escalatedTo, escalationError, redispatches });
    note({ type: 'END', turnId: turn.id, status: finalStatus, continuations, verdict, escalatedTo, escalationError, redispatches, reason: turn.interruptReason || null, error: turn.error ? String(turn.error).slice(0, 300) : null,
      ...(turn.error === 'POLICY_DENIED' && lastDenial ? { deniedCategory: lastDenial.category, deniedTool: lastDenial.tool } : {}), metrics, artifacts });
    // Atomic synchronous publication: final event (carrying complete text) lands BEFORE turn.status flips from RUNNING.
    push(turn, { type: 'final', status: finalStatus, text, error: turn.error || null, errorKind: finalStatus === 'FAILED' ? providerErrorKind(turn.error) : null,
      usage: { inputTokens: entries.reduce((n, e) => n + (e.promptTokens || 0), 0), outputTokens: entries.reduce((n, e) => n + (e.completionTokens || 0), 0), modelCalls: entries.length }, metrics, artifacts,
      ...(turn.error === 'POLICY_DENIED' && lastDenial ? { deniedCategory: lastDenial.category } : {}) });
    turn.status = finalStatus;
    bySession.delete(turn.key);
  }

  const api = {
    broker,
    activity(from, role) {
      const rows = activityLog.filter(a => a.seq >= from).slice(0, 200);
      const c = api.counts();
      return { next: activitySeq, activeTurns: c.running, pendingPermissions: c.pendingPermissions, events: role === 'owner' ? rows : rows.map(({ detail, ...a }) => a) };
    },
    // External activity rows (Pandawa discussions: kind 'discussion', ids/round/state only, never text).
    noteActivity(a) { activityLog.push({ seq: activitySeq++, turnId: null, file: null, added: null, removed: null, at: Date.now(), detail: null, ...a }); if (activityLog.length > 1000) activityLog.shift(); },
    counts() { const live = [...turns.values()].filter(t => t.status === 'RUNNING'); return { running: live.length, pendingPermissions: live.reduce((n, t) => n + t.pending.size, 0) }; },
    start({ cliSession, client, text, cwd, owner, expectArtifacts }) {
      if (!SESSION.test(cliSession || '')) throw Object.assign(Error('CLI_SESSION_REQUIRED'), { status: 400 });
      if (!CLIENT.test(client || '')) throw Object.assign(Error('CLIENT_ID_REQUIRED'), { status: 400 });
      authorize(cliSession, client);   // the session exists and this CLI holds its lease (else 404 / 409)
      const selectedProvider = activeProvider();
      if (!selectedProvider?.executable) throw Object.assign(Error(selectedProvider?.reason || 'LIVE_INFERENCE_NOT_AUTHORIZED'), { status: 409 });
      if (typeof text !== 'string' || !text.trim() || text.length > 8000) throw Object.assign(Error('TEXT_REQUIRED'), { status: 400 });
      if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw Object.assign(Error('WORKSPACE_INVALID'), { status: 400 });
      if (isProtectedRoot(cwd)) throw Object.assign(Error('PROTECTED_WORKSPACE'), { status: 403 });
      const key = keyOf(cliSession);
      if (bySession.has(key)) throw Object.assign(Error('TURN_ALREADY_RUNNING'), { status: 409 });
      const declared = harness.normalizeDeclared(expectArtifacts);
      const root = fs.realpathSync.native(cwd);
      const expected = declared ?? harness.expectedArtifacts(text);
      const turn = { id: 'turn-' + crypto.randomUUID(), cliSession, client, key, text, root, role: owner ? 'superadmin' : 'user',
        status: 'RUNNING', finalizing: false, events: [], listeners: new Set(), pending: new Map(), cardModes: new Map(), abort: new AbortController(), sessionEndsAt: Date.now() + 12 * 3600 * 1000, error: null,
        metrics: { startedAt: Date.now(), toolCalls: 0, toolCallsFailed: 0, modelCalls: 0, modelLatencyMs: 0, subagentToolCalls: 0, subagentModelCalls: 0, subagentModelLatencyMs: 0 }, denials: [],
        artifacts: { expected, source: declared ? 'declared' : expected.length ? 'prompt' : null, pre: harness.snapshotArtifacts(root, expected) } };
      turns.set(turn.id, turn); bySession.set(key, turn.id);
      note({ type: 'START', turnId: turn.id, session: cliSession, text: text.slice(0, 2000), ...(expected.length ? { expectArtifacts: expected, artifactSource: turn.artifacts.source } : {}) });
      noteActivity(turn, { type: 'turn_start', t: Date.now(), provider: selectedProvider?.id || null, model: selectedProvider?.model || null, detail: text.slice(0, 120) });
      setImmediate(() => run(turn));
      return { turnId: turn.id, workspace: turn.root, ...(expected.length ? { expectArtifacts: expected, artifactSource: turn.artifacts.source } : {}) };
    },
    get: id => turns.get(id) || null,
    // Harness observation hooks (harness-instrumentation.cjs) and the policy-denial journal (PRE-01).
    recordDenial, noteToolResult, noteModelCall,
    // Journal row written by host test hooks (sabotage arm/fire/release), tagged with the turns running at that moment.
    noteHarness(row) { const running = [...turns.values()].filter(t => t.status === 'RUNNING').map(t => t.id); note({ type: 'SABOTAGE', ...row, turnId: row.turnId || running[0] || null, runningTurns: running }); },
    metrics: id => { const t = turns.get(id); return t ? metricsOf(t) : null; },
    // Core is stopping: running turns end INTERRUPTED (CORE_STOPPED) and are journaled before the providers close.
    async shutdown() {
      const live = [...turns.values()].filter(t => t.status === 'RUNNING');
      for (const t of live) { t.interruptReason = 'CORE_STOPPED'; push(t, { type: 'cancel_requested', reason: 'CORE_STOPPED' }); t.abort.abort(Object.assign(Error('CORE_STOPPED'), { name: 'AbortError', code: 'ABORT_ERR' })); }
      for (let i = 0; i < 40 && live.some(t => t.status === 'RUNNING' || !t.events.some(e => e.type === 'final')); i++) await new Promise(r => setTimeout(r, 50));
    },
    // The latest unresolved interrupted turn of a session (for /continue after resume), with its completed steps.
    interrupted(session) {
      const last = [...journal.values()].filter(j => j.session === session).at(-1);
      return last && last.status === 'INTERRUPTED' && !last.resolved ? { turnId: last.turnId, text: last.text, steps: last.steps, reason: last.reason } : null;
    },
    resolveInterrupted(session, turnId, how) {
      const j = journal.get(turnId);
      if (!j || j.session !== session || j.status !== 'INTERRUPTED' || j.resolved) throw Object.assign(Error('NOTHING_TO_RESOLVE'), { status: 409 });
      if (!['continued', 'dismissed'].includes(how)) throw Object.assign(Error('RESOLUTION_INVALID'), { status: 400 });
      note({ type: 'RESOLVED', turnId, how });
      return { turnId, how, text: j.text, steps: j.steps };
    },
    // surface: 'notch' = an Owner-authenticated decision from the desktop notch (the route has already required the Owner
    // credential); it needs no CLI lease. The permission must still be pending on this turn; the first decision wins.
    answer(id, permissionId, decision, client, surface = null) {
      const turn = turns.get(id); if (!turn) throw Object.assign(Error('TURN_NOT_FOUND'), { status: 404 });
      // Only the CLI that started the turn and still holds the lease may answer its card (a stale window cannot approve).
      if (surface !== 'notch' && (client !== turn.client || !holds(turn.cliSession, client))) throw Object.assign(Error('SESSION_NOT_ATTACHED'), { status: 409 });
      const resolve = turn.pending.get(permissionId); if (!resolve) throw Object.assign(Error('PERMISSION_NOT_PENDING'), { status: 409 });
      if (!['once', 'session', 'deny'].includes(decision)) throw Object.assign(Error('DECISION_INVALID'), { status: 400 });
      turn.pending.delete(permissionId); resolve(decision);
      const cardMode = turn.cardModes.get(permissionId) || null; turn.cardModes.delete(permissionId);
      push(turn, { type: 'permission_answer', id: permissionId, decision, ...(cardMode ? { mode: cardMode } : {}), ...(surface === 'notch' ? { surface } : {}) });
      return { decision };
    },
    cancel(id, reason = null) {
      const turn = turns.get(id); if (!turn) throw Object.assign(Error('TURN_NOT_FOUND'), { status: 404 });
      if (turn.status === 'RUNNING' && !turn.finalizing) {
        if (reason === 'CLI_EXITED' || reason === 'CLIENT_DISCONNECTED') turn.interruptReason = reason;
        push(turn, { type: 'cancel_requested' });
        turn.abort.abort(Object.assign(Error(reason || 'TURN_CANCELLED'), { name: 'AbortError', code: 'ABORT_ERR' }));
      }
      return { status: turn.status };
    },
    // Status for reconciliation after a lost stream: the live turn, or (after a Core restart) the durable journal.
    // `final` is present once the turn has ended; a client that missed the stream is given the answer from it.
    status(id) {
      const turn = turns.get(id);
      if (turn) return { turnId: id, status: turn.status, live: true, lastSeq: turn.events.length - 1, final: turn.events.find(e => e.type === 'final') || null };
      const j = journal.get(id); if (!j) throw Object.assign(Error('TURN_NOT_FOUND'), { status: 404 });
      const ended = j.status !== 'RUNNING';
      return { turnId: id, status: j.status, live: false, lastSeq: null, steps: j.steps.slice(-40),
        final: ended ? { type: 'final', status: j.status, text: answers.get(id) ?? null, error: j.error || j.reason || null, recovered: true, metrics: j.metrics || null, artifacts: j.artifacts || null } : null };
    },
    // Server-sent events: replay from `from`, then live until the final event. Headers are flushed at once and a
    // heartbeat comment is written every HEARTBEAT_MS, so a long silent model call never leaves the connection idle
    // (Core's server closes sockets idle for 5 s by design; that limit stays as the slow-client guard).
    stream(id, from, res) {
      const turn = turns.get(id); if (!turn) throw Object.assign(Error('TURN_NOT_FOUND'), { status: 404 });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.flushHeaders?.();
      const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': hb\n\n'); }, HEARTBEAT_MS);
      heartbeat.unref?.();
      res.on('close', () => clearInterval(heartbeat));
      const send = e => { res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`); if (e.type === 'final') { clearInterval(heartbeat); turn.listeners.delete(send); res.end(); } };
      for (const e of turn.events.slice(Math.max(0, from))) { send(e); if (e.type === 'final') return; }
      turn.listeners.add(send);
      // The CLI went away (terminal closed, crash) while a permission card waits: nobody can answer it, so the turn is
      // interrupted after a short grace period (a reconnecting client resumes the stream with ?from=N).
      res.on('close', () => { turn.listeners.delete(send); setTimeout(() => { if (turn.status === 'RUNNING' && !turn.listeners.size && turn.pending.size) api.cancel(id, 'CLIENT_DISCONNECTED'); }, 5000).unref?.(); });
    },
  };
  return api;
}
module.exports = { providerErrorKind, createAgentTurns, installTurnFetch, turnContext, TURN_HEADER, gateMode, gateExplicit, gateExplicitRule };
