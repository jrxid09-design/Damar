'use strict';
// Provider router: per-request key rotation, cooldown/failover, combo fallback and concurrency for every live dispatch.
//  - Canonical path (CLI turns, Pandawa): installCanonical() wraps HttpClient.post/stream INSIDE the usage meter, so the
//    meter reserves/settles once per logical request against the Owner's selection, and this layer picks the key (and,
//    for a combo, the target) per attempt.
//  - Gateway / tests: dispatch() meters every upstream attempt separately through budget.run() (same ledger and caps)
//    and talks to the upstream with node:http/https (separate header and inactivity timeouts, like provider-deadlines).
// Failover only on retryable outcomes (401/403/408/429/5xx/network), bounded by MAX_ATTEMPTS; never an infinite retry.
// Concurrency: at most `maxConcurrency` in-flight requests per connection (queued, not refused; held until a stream ends).
const http = require('node:http'), https = require('node:https'), { Readable } = require('node:stream');
const { fetchModels } = require('./provider-registry.cjs');
const { retryable } = require('./provider-keys.cjs');
const { byteInputBound } = require('./provider-budget.cjs');
const MAX_ATTEMPTS = 6;
const statusOf = error => { const m = /^(\d{3})\b/.exec(String(error?.message || '')); return m ? Number(m[1]) : null; };
const metaStatus = code => code === 'PROVIDER_AUTH_REQUIRED' ? 401 : /^PROVIDER_METADATA_HTTP_(\d{3})$/.test(code) ? Number(code.slice(-3)) : 'network';
const isCompletionUrl = u => /\/(?:chat\/)?completions(?:\?|$)/.test(String(u || ''));
const isTimeoutError = (error, signal = null) => {
  const check = e => Boolean(
    e && (
      e.name === 'TimeoutError' ||
      e.code === 'PROVIDER_REQUEST_TIMEOUT' ||
      e.code === 'PROVIDER_INACTIVITY_TIMEOUT' ||
      /\bPROVIDER_(?:REQUEST|INACTIVITY)_TIMEOUT\b/i.test(String(e.message || e))
    )
  );
  return check(error) || check(error?.cause) || Boolean(signal?.aborted && check(signal.reason));
};
const isCancelledError = (error, signal = null) => {
  if (isTimeoutError(error, signal)) return false;
  if (signal?.aborted) return true;
  const check = e => Boolean(
    e && (
      e.name === 'AbortError' ||
      e.code === 'ABORT_ERR' ||
      e.code === 'LEASE_LOST' ||
      e.code === 'TURN_CANCELLED' ||
      e.code === 'CLIENT_ABORTED' ||
      /\b(?:ABORT_ERR|operation was aborted|request aborted|user aborted|LEASE_LOST|TURN_CANCELLED|CLIENT_ABORTED|CORE_STOPPED|CLI_EXITED|CLIENT_DISCONNECTED)\b/i.test(String(e.message || e))
    )
  );
  return check(error) || check(error?.cause);
};

// Parse a non-stream chat/completions body. Some routers append an SSE terminator ("{...}data: [DONE]"),
// and some routers/models answer with full SSE frames ("data: {...}\n\n...data: [DONE]") even for non-stream
// POSTs. Reassemble SSE delta frames (content, reasoning, tool_calls, usage) into a standard JSON completion
// object so non-stream callers (Pandawa sub-agents, testModel, Council) never receive a raw string as `data`.
function parseJsonOrSse(text, contentType = '') {
  if (typeof text !== 'string') return text;
  const trimmed = text.replace(/\s*data:\s*\[DONE\]\s*$/, '').trim();
  try { return JSON.parse(trimmed); } catch {}
  if (!/text\/event-stream/i.test(String(contentType || '')) && !/^\s*data:\s*\{/m.test(text)) return text;
  let id = null, model = null, created = null, usage = null, parsedChunks = 0;
  const choiceMap = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    let chunk;
    try { chunk = JSON.parse(raw); } catch { continue; }
    if (!chunk || typeof chunk !== 'object') continue;
    parsedChunks++;
    if (chunk.id) id = chunk.id;
    if (chunk.model) model = chunk.model;
    if (chunk.created !== undefined) created = chunk.created;
    if (chunk.usage && typeof chunk.usage === 'object') usage = chunk.usage;
    if (Array.isArray(chunk.choices)) {
      for (let ci = 0; ci < chunk.choices.length; ci++) {
        const c = chunk.choices[ci];
        const idx = Number.isInteger(c?.index) ? c.index : ci;
        let acc = choiceMap.get(idx);
        if (!acc) {
          acc = { index: idx, role: null, content: '', reasoning: '', toolCalls: new Map(), finish_reason: null };
          choiceMap.set(idx, acc);
        }
        const delta = c?.delta || c?.message || {};
        if (delta.role && !acc.role) acc.role = delta.role;
        if (typeof delta.content === 'string') acc.content += delta.content;
        const rText = typeof delta.reasoning === 'string' ? delta.reasoning : (typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '');
        if (rText) acc.reasoning += rText;
        if (Array.isArray(delta.tool_calls)) {
          for (let ti = 0; ti < delta.tool_calls.length; ti++) {
            const tc = delta.tool_calls[ti];
            let tidx;
            if (Number.isInteger(tc?.index)) {
              tidx = tc.index;
            } else if (tc?.id) {
              const found = [...acc.toolCalls.entries()].find(([, v]) => v.id === tc.id);
              tidx = found ? found[0] : acc.toolCalls.size;
            } else {
              tidx = ti;
            }
            let tAcc = acc.toolCalls.get(tidx);
            if (!tAcc) {
              tAcc = { id: tc?.id || `call_${tidx}`, type: tc?.type || 'function', function: { name: '', arguments: '' } };
              acc.toolCalls.set(tidx, tAcc);
            }
            if (tc?.id) tAcc.id = tc.id;
            if (tc?.type) tAcc.type = tc.type;
            if (typeof tc?.function?.name === 'string') tAcc.function.name += tc.function.name;
            if (typeof tc?.function?.arguments === 'string') tAcc.function.arguments += tc.function.arguments;
            else if (tc?.function?.arguments && typeof tc.function.arguments === 'object') tAcc.function.arguments += JSON.stringify(tc.function.arguments);
          }
        }
        if (c?.finish_reason != null) acc.finish_reason = c.finish_reason;
      }
    }
  }
  if (!parsedChunks) return text;
  const choices = [...choiceMap.values()].sort((a, b) => a.index - b.index).map(acc => {
    const tool_calls = [...acc.toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    const message = {
      role: acc.role || 'assistant',
      content: acc.content,
      ...(acc.reasoning ? { reasoning: acc.reasoning } : {}),
      ...(tool_calls.length ? { tool_calls } : {}),
    };
    return { index: acc.index, message, finish_reason: acc.finish_reason };
  });
  return {
    id,
    object: 'chat.completion',
    ...(created !== null ? { created } : {}),
    model,
    choices,
    ...(usage ? { usage } : {}),
  };
}


// Session-window compression: before any fallback to another model, the SAME model is retried once with a
// compressed window (system blocks kept, newest turns kept, long contents head+tail truncated, middle dropped).
// Fallback to another target happens only after that compressed retry also fails (model truly dead for this
// request), or immediately on auth death (401/403), where compression cannot help.
const COMPRESSED_CHARS = 16000;
const truncContent = (content, cap) => {
  if (typeof content !== 'string' || content.length <= cap) return content;
  const head = Math.floor(cap * 0.6), tail = cap - head;
  return content.slice(0, head) + '\n[…kompresi session window…]\n' + content.slice(-tail);
};
function compressMessages(messages, budget = COMPRESSED_CHARS) {
  if (!Array.isArray(messages)) return messages;
  const system = messages.filter(m => m && m.role === 'system')
    .map(m => ({ ...m, content: truncContent(m.content, 4000) }));
  const rest = messages.filter(m => m && m.role !== 'system')
    .map(m => (typeof m.content === 'string' ? { ...m, content: truncContent(m.content, 6000) } : m));
  let total = system.reduce((n, m) => n + String(m.content || '').length, 0);
  const kept = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const len = String(rest[i].content || '').length;
    if (kept.length && total + len > budget) break;
    kept.unshift(rest[i]); total += len;
  }
  // Never start mid-exchange: drop leading assistant/tool rows orphaned by the cut.
  while (kept.length > 1 && kept[0].role !== 'user') kept.shift();
  return [...system, ...kept];
}
function compressBody(body, budget = COMPRESSED_CHARS) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) return body;
  return { ...body, messages: compressMessages(body.messages, budget) };
}
// Proactive window bound: a long tool loop re-sends the whole history plus
// every tool schema on each model call, so one demo turn burned 615k input
// tokens over 19 calls. When the serialized body grows past the bound, the
// SAME model keeps working with a compressed window (system + newest turns,
// tool descriptions slimmed) instead of waiting for an upstream 503.
const PROACTIVE_BODY_CHARS = 30000, PROACTIVE_BUDGET_CHARS = 18000;
function slimBodyTools(tools) {
  if (!Array.isArray(tools)) return tools;
  const cap = (v, n) => (typeof v === 'string' && v.length > n ? v.slice(0, n) + '…' : v);
  const walk = (v, d = 0) => {
    if (!v || typeof v !== 'object' || d > 6) return v;
    if (Array.isArray(v)) return v.map(x => walk(x, d + 1));
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === 'examples' || k === 'example') continue;
      out[k] = k === 'description' ? cap(val, 80) : walk(val, d + 1);
    }
    return out;
  };
  return tools.slice(0, 16).map(t => walk(t));
}
// Composition profile of one model-call body (sizes only, never content):
// system vs conversation vs tool schemas, so token burn is measurable per call.
function bodyProfile(body) {
  if (!body || typeof body !== 'object') return null;
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  const chars = v => { try { return JSON.stringify(v)?.length || 0; } catch { return 0; } };
  const system = msgs.filter(m => m?.role === 'system');
  const rest = msgs.filter(m => m?.role !== 'system');
  return { totalChars: chars(body), systemChars: system.reduce((n, m) => n + String(m.content || '').length, 0),
    systemBlocks: system.length, messageChars: rest.reduce((n, m) => n + String(m.content || '').length, 0),
    messages: rest.length, toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
    toolChars: Array.isArray(body.tools) ? chars(body.tools) : 0 };
}
function maybeCompressBody(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) return body;
  let chars = 0;
  try { chars = JSON.stringify(body).length; } catch { return body; }
  if (chars <= PROACTIVE_BODY_CHARS) return body;
  const out = compressBody(body, PROACTIVE_BUDGET_CHARS);
  if (Array.isArray(out.tools)) out.tools = slimBodyTools(out.tools);
  return out;
}
const errorDetail = r => String(r?.value?.data?.error?.message || r?.error?.detail || r?.error?.message || r?.value?.error || '');
const compressWorthy = r => {
  const status = r?.status;
  if (status === 401 || status === 403) return false;            // auth death: truly dead, fallback now
  if (status === 413 || status === 429 || status === 'network') return true;
  if (Number.isInteger(status) && status >= 500) return true;
  if (status === 400 && /context|too (?:large|long|many)|max.*token|payload/i.test(errorDetail(r))) return true;
  return false;
};

function withTarget(options, target, key) {
  const headers = Object.fromEntries(Object.entries(options.headers || {}).filter(([k]) => k.toLowerCase() !== 'authorization'));
  if (key) headers.authorization = 'Bearer ' + key.secret;
  let body = options.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch {} }
  if (body && typeof body === 'object') body = { ...body, model: target.model };
  return { ...options, headers, body };
}
// One upstream POST over node:http/https. Resolves with the IncomingMessage once headers arrive; the header clock and
// the per-chunk inactivity clock are separate, so a long but live stream is never cut. No redirects are followed.
function upstreamRequest(rawUrl, { headers = {}, body, signal, stream = false }, { headerMs, idleMs }) {
  const url = new URL(rawUrl);
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const payload = JSON.stringify(body ?? {});
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...(stream ? { accept: 'text/event-stream' } : {}), ...headers } }, res => {
      clearTimeout(timer); res.setTimeout(idleMs, () => res.destroy(Error('PROVIDER_INACTIVITY_TIMEOUT'))); resolve(res);
    });
    const timer = setTimeout(() => req.destroy(Error('PROVIDER_REQUEST_TIMEOUT')), headerMs);
    req.on('error', error => { clearTimeout(timer); reject(error); });
    req.end(payload);
  });
}
const readAll = async (res, max = 32 << 20) => { const chunks = []; let n = 0; for await (const c of res) { n += c.length; if (n > max) { res.destroy(); throw Error('PROVIDER_RESPONSE_TOO_LARGE'); } chunks.push(c); } return Buffer.concat(chunks).toString('utf8'); };
// Pass a web stream through and call `done` exactly once when it ends, errors or is cancelled.
function holdUntilDone(stream, done) {
  const reader = stream.getReader(); let released = false; const release = () => { if (!released) { released = true; done(); } };
  return new ReadableStream({
    async pull(c) { try { const p = await reader.read(); if (p.done) { release(); c.close(); } else c.enqueue(p.value); } catch (e) { release(); c.error(e); } },
    async cancel(r) { try { await reader.cancel(r); } finally { release(); } },
  });
}

// routeOverride(): { connection, model } of a Pandawa member's assigned model for the current request (pandawa-team routeFor
// via cognitive.runScope), or null; the targets then come from that connection + model, still grant-checked.
function createProviderRouter({ registry, budget = null, timeouts = () => ({ providerRequestMs: 600000, inactivityMs: 600000 }), now = Date.now, routeOverride = () => null, signalOf = () => null }) {
  const pool = registry.pool;
  // Per-connection concurrency: a FIFO of waiters; no request is refused for being concurrent.
  const slots = new Map();
  const limitOf = id => registry.limitsOf?.(id)?.maxConcurrency || pool.routing?.()?.maxConcurrency || 8;
  function acquire(id) {
    const s = slots.get(id) || { active: 0, queue: [] }; slots.set(id, s);
    const release = () => { s.active--; const next = s.queue.shift(); if (next) { s.active++; next(); } };
    if (s.active < limitOf(id)) { s.active++; return Promise.resolve(release); }
    return new Promise(ok => s.queue.push(() => ok(release)));
  }
  const concurrency = () => Object.fromEntries([...slots].map(([id, s]) => [id, { active: s.active, queued: s.queue.length, max: limitOf(id) }]));
  // perform(target, key) -> { ok, status?, value?, error? }. Tries targets in order, keys per target per strategy.
  async function attempt(targets, perform) {
    let last = null, n = 0;
    for (const t of targets) {
      const tried = new Set();
      let compressed = false;
      while (n < MAX_ATTEMPTS) {
        const pooled = pool.size(t.id) > 0, key = pooled ? pool.pick(t.id, tried) : null;
        if (pooled && !key) break;                       // every key of this target is disabled or already tried
        n++;
        const release = await acquire(t.id);
        const done = () => { release(); if (key) pool.done?.(t.id, key.kid); };
        let r;
        try { r = await perform(t, key, compressed); } catch (error) { done(); throw error; }
        // A stream holds its connection slot (and key) until it ends.
        if (r.ok && r.value instanceof ReadableStream) r.value = holdUntilDone(r.value, done); else done();
        // Turn cancellation / lease loss is a client abort, never a provider failure: do not fail over.
        if (r.cancelled) return { ...r, target: t, kid: key?.kid || null, attempts: n };
        const outcome = r.ok ? 'ok' : r.status ?? 'network';
        const failover = key ? pool.report(t.id, key.kid, outcome) : !r.ok && retryable(outcome);
        if (!r.ok) registry.persistHealth?.();
        if (r.ok) return { ...r, target: t, kid: key?.kid || null, attempts: n, compressed };
        last = { ...r, target: t, kid: key?.kid || null, attempts: n, compressed };
        // Preserve this model first: one compressed-window retry on the SAME target before any fallback.
        // Fallback (next key, then next target) only when the compressed retry also fails, or on auth death.
        if (!compressed && compressWorthy(r) && n < MAX_ATTEMPTS) { compressed = true; tried.clear(); continue; }
        if (!failover) return last;
        if (!key) break;
        tried.add(key.kid);
      }
    }
    return last || { ok: false, status: 503, error: Object.assign(Error('NO_UPSTREAM_AVAILABLE'), { status: 503 }), attempts: n };
  }

  // transport: true (Core) sends non-stream provider calls with this module's node:http transport (header/inactivity clocks,
  // tolerant JSON for routers that append an SSE terminator to JSON bodies) instead of the canonical fetch client.
  function installCanonical(HttpClient, { transport = false } = {}) {
    for (const kind of ['post', 'stream']) {
      const original = HttpClient[kind];
      if (original.__damarRouter) continue;
      const wrapped = async function (url, options = {}) {
        const a = registry.active(), base = String(a.baseUrl || '').replace(/\/$/, '');
        if (a.kind !== 'live' || !base || !String(url).startsWith(base + '/')) return original.call(this, url, options);
        const o = routeOverride(), suffix = String(url).slice(base.length), targets = o ? registry.targets(o.connection, o.model) : registry.targets(a.id, a.model);
        if (!targets.length) throw Object.assign(Error('LIVE_INFERENCE_NOT_AUTHORIZED'), { code: 'LIVE_INFERENCE_NOT_AUTHORIZED' });
        const effSignal = options.signal || signalOf() || null;
        if (effSignal?.aborted && !isTimeoutError(effSignal.reason, effSignal)) {
          const abortErr = effSignal.reason instanceof Error ? effSignal.reason : Object.assign(Error(String(effSignal.reason || 'TURN_CANCELLED')), { name: 'AbortError', code: 'ABORT_ERR' });
          if (kind === 'stream') throw abortErr;
          return { success: false, cancelled: true, error: abortErr.message };
        }
        const r = await attempt(targets, async (t, key, compressed) => {
          const u = t.baseUrl.replace(/\/$/, '') + suffix, opt = withTarget(options, t, key);
          opt.body = compressed ? compressBody(opt.body) : maybeCompressBody(opt.body);
          if (kind === 'post') {
            try {
              const res = transport ? { statusText: '', headers: {}, ...await sendJson(effSignal)(u, opt) } : await original.call(this, u, opt);
              const cancelled = !!res?.cancelled || (!res?.success && isCancelledError(res?.error, effSignal));
              return { ok: !!res?.success, cancelled, status: res?.status ?? 'network', value: res };
            } catch (error) {
              if (isCancelledError(error, effSignal)) return { ok: false, cancelled: true, error };
              return { ok: false, status: statusOf(error) ?? 'network', error };
            }
          }
          try { return { ok: true, value: await original.call(this, u, opt) }; }
          catch (error) {
            if (isCancelledError(error, effSignal)) return { ok: false, cancelled: true, error };
            return { ok: false, status: statusOf(error) ?? 'network', error };
          }
        });
        if (kind === 'stream' && !r.ok) throw r.error || Error(`${r.status} UPSTREAM_UNAVAILABLE`);
        return r.value ?? { success: false, status: r.status === 'network' ? 502 : r.status, error: r.error?.message || 'NO_UPSTREAM_AVAILABLE' };
      };
      wrapped.__damarRouter = true; HttpClient[kind] = wrapped;
    }
  }

  const clocks = () => { const t = timeouts(); return { headerMs: t.providerRequestMs, idleMs: t.inactivityMs }; };
  const sendJson = signal => async (url, options) => {
    let res, text;
    const reqBody = options.body && typeof options.body === 'object' && options.body.stream === undefined && isCompletionUrl(url)
      ? { ...options.body, stream: false }
      : options.body;
    try {
      res = await upstreamRequest(url, { headers: options.headers, body: reqBody, signal }, clocks());
      text = await readAll(res);
    }
    catch (error) { return { success: false, ...(isCancelledError(error, signal) ? { cancelled: true } : {}), error: error.message }; }
    const data = parseJsonOrSse(text, res.headers['content-type']);
    return { success: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data, contentType: res.headers['content-type'] };
  };
  const sendStream = signal => async (url, options) => {
    const res = await upstreamRequest(url, { headers: options.headers, body: options.body, signal, stream: true }, clocks());
    if (res.statusCode < 200 || res.statusCode >= 300) { const detail = (await readAll(res, 1 << 20).catch(() => '')).slice(0, 4000); throw Object.assign(Error(`${res.statusCode} ${res.statusMessage}`), { detail }); }
    return Readable.toWeb(res);
  };
  const controlErrors = /BUDGET|METER|NOT_AUTHORIZED|BOUND_REQUIRED|ROUTE_MISMATCH|REQUEST_INVALID|STORE_UNAVAILABLE/;
  // Gateway / test dispatch: each attempt metered through budget.run with an explicit target.
  async function dispatch({ targets, path = '/chat/completions', body, stream = false, extra = {}, signal, fixedKey = null }) {
    if (!budget) throw Object.assign(Error('PROVIDER_USAGE_METER_UNAVAILABLE'), { status: 503 });
    if (!targets.length) throw Object.assign(Error('LIVE_MODEL_NOT_AUTHORIZED'), { status: 403 });
    if (signal?.aborted && !isTimeoutError(signal.reason, signal)) {
      const abortErr = signal.reason instanceof Error ? signal.reason : Object.assign(Error(String(signal.reason || 'TURN_CANCELLED')), { name: 'AbortError', code: 'ABORT_ERR' });
      return { ok: false, cancelled: true, error: abortErr, attempts: 0 };
    }
    const perform = async (t, key, compressed = false) => {
      const k = fixedKey || key;
      const p = { id: t.id, baseUrl: t.baseUrl, model: t.model, executable: true, limits: t.auth?.limits, injectedTokens: t.injectedTokens };
      const streamField = stream ? { stream: true } : (body?.stream === undefined && isCompletionUrl(path) ? { stream: false } : {});
      const options = { body: compressed ? compressBody({ ...body, model: t.model, ...streamField }) : maybeCompressBody({ ...body, model: t.model, ...streamField }), headers: k ? { authorization: 'Bearer ' + k.secret } : {} };
      const url = t.baseUrl.replace(/\/$/, '') + path;
      try {
        if (stream) return { ok: true, value: await budget.run({ p, url, options, stream: true, send: sendStream(signal), extra }) };
        const r = await budget.run({ p, url, options, send: sendJson(signal), extra });
        return { ok: !!r.success, cancelled: !!r.cancelled, status: r.status ?? 'network', value: r };
      } catch (error) {
        if (controlErrors.test(error.message)) throw error;
        if (isCancelledError(error, signal)) return { ok: false, cancelled: true, error };
        return { ok: false, status: statusOf(error) ?? 'network', error };
      }
    };
    if (fixedKey) {
      const t = targets[0], release = await acquire(t.id);
      try { const r = await perform(t, null); if (!r.cancelled) { pool.report(t.id, fixedKey.kid, r.ok ? 'ok' : r.status ?? 'network'); registry.persistHealth?.(); } return { ...r, target: t, kid: fixedKey.kid, attempts: 1 }; }
      finally { release(); }
    }
    return attempt(targets, perform);
  }

  // ---- Owner test buttons. Key tests read /models (no tokens); completion tests spend tokens and are metered. ----
  async function testKey(id, kid, { model } = {}) {
    const secret = registry.keySecret(id, kid); if (!secret) throw Object.assign(Error('KEY_NOT_FOUND'), { status: 404 });
    const base = registry.list().providers.find(p => p.id === id).baseUrl, t0 = now();
    let result;
    try { const ids = await fetchModels(base, secret); pool.report(id, kid, 'ok'); result = { kid, ok: true, latencyMs: now() - t0, models: ids.length }; }
    catch (error) { pool.report(id, kid, metaStatus(error.message)); result = { kid, ok: false, latencyMs: now() - t0, error: error.message }; }
    if (result.ok && model) result.completion = await testModel(id, model, { fixedKey: { kid, secret } });
    registry.persistHealth?.();
    return result;
  }
  async function testKeys(id) { return Promise.all(pool.view(id).keys.map(k => testKey(id, k.kid))); }
  // Tiny completion. If the provider reports more prompt tokens than Core's bound (hidden prompt text injected by a
  // router/gateway), it suggests a per-connection allowance; the Owner applies it (Control asks for confirmation).
  async function testModel(id, model, { fixedKey = null } = {}) {
    const t0 = now(), body = { messages: [{ role: 'user', content: 'Reply with the single word: ok' }], max_tokens: 8 };
    try {
      const targets = registry.targets(id, model);
      const r = await dispatch({ targets, body, extra: { source: 'provider-test' }, fixedKey });
      const usage = r.value?.data?.usage, t = targets[0];
      const tokens = usage ? { input: usage.prompt_tokens ?? null, output: usage.completion_tokens ?? null } : null;
      const bound = t ? byteInputBound({ ...body, model: t.model }, t) : null;
      const calibration = tokens?.input != null && bound != null && tokens.input > bound
        ? { promptTokens: tokens.input, bound, currentInjectedTokens: t.injectedTokens, suggestedInjectedTokens: Math.min(65536, Math.ceil((tokens.input - (bound - t.injectedTokens)) * 1.25 / 256) * 256) } : null;
      return { model, ok: r.ok, status: r.value?.status ?? r.status, latencyMs: now() - t0, spendsTokens: true, tokens, calibration,
        error: r.ok ? null : (r.error?.message || (typeof r.value?.data === 'object' ? r.value.data?.error?.message : null) || 'HTTP_' + r.status) };
    } catch (error) { return { model, ok: false, latencyMs: now() - t0, spendsTokens: true, tokens: null, calibration: null, error: error.message }; }
  }
  // The usage meter is created after installCanonical() (so it wraps this layer); it is attached here.
  const useBudget = b => { budget = b; };
  return { attempt, installCanonical, dispatch, testKey, testKeys, testModel, useBudget, concurrency, MAX_ATTEMPTS };
}
module.exports = { createProviderRouter, withTarget, upstreamRequest, parseJsonOrSse, isCancelledError, isTimeoutError, compressBody, compressMessages, compressWorthy, maybeCompressBody, slimBodyTools, bodyProfile, MAX_ATTEMPTS };
