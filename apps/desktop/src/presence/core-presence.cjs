'use strict';
// presence channel tag: c48f335052cd4abe
// Core binding for DAMAR Presence. Same credential source as the CLI (src/cli/service.cjs: the private Core session
// directory's credentials.json, validated session.json address). Reads use only the least-privileged `requester`
// token and GET routes from a fixed allowlist. Mutations use the `owner` token in the main process only: an Owner
// decision on a pending permission from the notch (decide()), media control (mediaControl()), and the first-run
// onboarding writes (saveOnboarding(), connectProvider(), onboardingChat() - see presence-onboarding.js).
const fs = require('node:fs'), path = require('node:path');
const { execFile } = require('node:child_process');
const { coreEndpoint } = require('../cli/core-endpoint.cjs');
const { boundedResponse } = require('../cli/service.cjs');
const { resolvePersistentMemoryDb } = require('../core-host/memory-consolidator.cjs');
const { readMemoryDbSnapshot } = require('./memory-db-reader.cjs');

const READS = Object.freeze(['/api/r9/lifecycle', '/api/r9/sessions', '/api/r9/pandawa/runs', '/api/r9/presence/settings', '/api/r9/cli/settings', '/api/r9/activity', '/api/r9/media', '/api/r9/provider', '/api/r9/mata-dewa/status']);
const readAllowed = route => READS.includes(route) || /^\/api\/r9\/activity\?from=\d{1,9}$/.test(route) || /^\/api\/r9\/mata-dewa\/feeds\/[a-zA-Z]{1,32}$/.test(route) || /^\/api\/r9\/mata-dewa\/imagery\/chip\?point=[a-z0-9-]{1,24}&day=\d{4}-\d{2}-\d{2}&product=(?:S30|L30)$/.test(route);
// Contract agreed with Control (presence.* namespace). Defaults equal core-settings.cjs PRESENCE_DEFAULTS (displayName '' = no name until onboarding sets one).
const DEFAULTS = Object.freeze({ idleToOrbSec: 120, orbToNotchSec: 120, notchHideSec: 1800, morphMs: 620, reducedMotion: 'system', notchEnabled: true, notificationPrivacy: 'redacted', display: 'primary', position: 'top-center', voiceEnabled: false, characterSoundEnabled: true, characterSoundVolume: 30, displayName: '', salutation: '', onboardingCompleted: false });
const KEYS = Object.freeze(Object.keys(DEFAULTS).map(k => 'presence.' + k));

// Snippet vocabulary (Owner 2026-11-28): friendly Indonesian labels for the
// turn's real tool events, and plain-language provider failure kinds for the
// failure record. Lines are built only from Core turn events; nothing here
// invents activity.
const TOOL_LABELS = Object.freeze({ workspace_shell: 'Shell', workspace_run: 'Perintah', workspace_write: 'Tulis berkas', workspace_edit: 'Ubah berkas', workspace_read: 'Baca berkas', workspace_list: 'Lihat isi folder', workspace_grep: 'Cari teks', plan_update: 'Rencana', project_memory_add: 'Simpan catatan', trusted_plugin_execute: 'Plugin', session_token_usage: 'Cek receipt token', pandawa_delegate: 'Delegasi Pandawa' });
const BADGE_LABELS = Object.freeze({ READ: 'Baca', GLOB: 'Lihat', GREP: 'Cari', RUN: 'Jalankan', VERIFY: 'Periksa', SHELL: 'Shell', PLUGIN: 'Plugin', USAGE: 'Pemakaian' });
const SNIPPET_ERROR_ID = Object.freeze({ QUOTA: 'kuota provider habis', AUTH: 'kunci provider ditolak', RATE_LIMIT: 'provider membatasi laju', TIMEOUT: 'provider tidak menjawab tepat waktu', UNAVAILABLE: 'provider tidak terjangkau' });
function clipLine(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// Accepts {presence:{idleToNotchMs,...}} or flat {'presence.idleToNotchMs':...}; invalid values fall back per key.
function settingsFrom(data) {
  const src = data?.presence && typeof data.presence === 'object' ? data.presence : {};
  const get = k => (src[k] !== undefined ? src[k] : data?.['presence.' + k]);
  const int = (v, lo, hi, d) => (Number.isSafeInteger(v) && v >= lo && v <= hi ? v : d);
  const one = (v, list, d) => (list.includes(v) ? v : d);
  const display = get('display');
  return {
    idleToOrbSec: int(get('idleToOrbSec'), 5, 3600, DEFAULTS.idleToOrbSec),
    orbToNotchSec: int(get('orbToNotchSec'), 5, 3600, DEFAULTS.orbToNotchSec),
    notchHideSec: int(get('notchHideSec'), 10, 86400, DEFAULTS.notchHideSec),
    characterSoundEnabled: typeof get('characterSoundEnabled') === 'boolean' ? get('characterSoundEnabled') : DEFAULTS.characterSoundEnabled,
    characterSoundVolume: int(get('characterSoundVolume'), 0, 100, DEFAULTS.characterSoundVolume),
    morphMs: int(get('morphMs'), 0, 5000, DEFAULTS.morphMs),
    reducedMotion: one(get('reducedMotion'), ['system', 'on', 'off'], DEFAULTS.reducedMotion),
    notchEnabled: typeof get('notchEnabled') === 'boolean' ? get('notchEnabled') : DEFAULTS.notchEnabled,
    notificationPrivacy: one(get('notificationPrivacy'), ['redacted', 'counts-only', 'hidden'], DEFAULTS.notificationPrivacy),
    // Same rule as core-settings.cjs PRESENCE_RULES.display; an id that matches no connected display -> primary (main.cjs).
    display: typeof display === 'string' && /^[A-Za-z0-9._:\\-]{1,64}$/.test(display) ? display : DEFAULTS.display,
    position: one(get('position'), ['top-center'], DEFAULTS.position),
    voiceEnabled: get('voiceEnabled') === true, // opt-in only: anything but literal true keeps the microphone off
    displayName: typeof get('displayName') === 'string' && get('displayName').length <= 40 && !/[\x00-\x1f\x7f]/.test(get('displayName')) ? get('displayName').trim() : DEFAULTS.displayName,
    salutation: typeof get('salutation') === 'string' && get('salutation').length <= 40 && !/[\x00-\x1f\x7f]/.test(get('salutation')) ? get('salutation').trim() : '',
    onboardingCompleted: get('onboardingCompleted') === true, // strict: anything but literal true keeps the first-run gate open
  };
}

// Installed data root, same rule as release/damar.cjs: DAMAR_DATA_ROOT (absolute) else %LOCALAPPDATA%\DAMAR.
function dataRoot(env = process.env) {
  if (env.DAMAR_DATA_ROOT && path.isAbsolute(env.DAMAR_DATA_ROOT)) return path.resolve(env.DAMAR_DATA_ROOT);
  return path.join(env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'), 'DAMAR');
}

const EXEC_MODES = new Set(['build', 'rnd', 'maint']);
function projectsUiStateFile(env = process.env) {
  return path.join(dataRoot(env), 'profile', 'projects-ui-state.json');
}
function readProjectsUiState(env = process.env) {
  try {
    const raw = JSON.parse(fs.readFileSync(projectsUiStateFile(env), 'utf8'));
    const mode = typeof raw?.execMode === 'string' ? raw.execMode.toLowerCase() : 'build';
    return { execMode: EXEC_MODES.has(mode) ? mode : 'build', updatedAt: raw?.updatedAt || null };
  } catch {
    return { execMode: 'build', updatedAt: null };
  }
}
function writeProjectsUiState(patch = {}, env = process.env) {
  const prev = readProjectsUiState(env);
  const mode = typeof patch?.execMode === 'string' ? patch.execMode.toLowerCase() : prev.execMode;
  if (!EXEC_MODES.has(mode)) throw Error('EXEC_MODE_INVALID');
  const next = { execMode: mode, updatedAt: new Date().toISOString() };
  const file = projectsUiStateFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  try { fs.renameSync(tmp, file); } catch { try { fs.copyFileSync(tmp, file); } finally { try { fs.unlinkSync(tmp); } catch {} } }
  return next;
}
// Lookup order: explicit --session; the launcher's <data root>\state\last-core.json (the most recent Core the
// launcher started); the CLI profile's remembered core_session (src/cli/main.cjs:78-80; profile default
// <data root>\profile). Candidates are VALIDATED: the remembered profile session can be days stale - its
// directory deleted or its Core long gone - and binding to it silently left Presence "not connected" forever
// while the real Core was healthy (Owner report 2026-11-27). A candidate wins only if its session.json exists
// and names this endpoint; if none matches the endpoint, the first candidate that exists at all is used.
function resolveSessionDirectory({ session, profile, env = process.env } = {}) {
  const root = dataRoot(env);
  const candidates = [];
  try { const s = JSON.parse(fs.readFileSync(path.join(root, 'state', 'last-core.json'), 'utf8')).session; if (typeof s === 'string' && path.isAbsolute(s)) candidates.push(s); } catch {}
  // Werkudara UI recovery (Owner 2026-12-13): an explicit --session must never pin Presence to a dead
  // Core generation. When last-core.json names a different validated session in the same sessions root,
  // that newer Core wins; the explicit session stays a fallback for isolated fixtures elsewhere.
  if (session) {
    const newer = candidates[0];
    const read0 = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8')); } catch { return null; } };
    let ep = null; try { ep = coreEndpoint(env); } catch {}
    if (newer && newer !== session && path.dirname(newer) === path.dirname(session) && read0(newer) && (!ep || read0(newer).address === ep)) return newer;
    if (read0(session)) return session;
    if (!newer) return session;
  }
  try { const { UISettings } = require('../cli/ui-settings.cjs'); const s = new UISettings(profile || path.join(root, 'profile')).load().core_session; if (s) candidates.push(s); } catch {}
  const read = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8')); } catch { return null; } };
  let endpoint = null; try { endpoint = coreEndpoint(env); } catch {}
  for (const dir of candidates) { const d = read(dir); if (d && endpoint && d.address === endpoint) return dir; }
  for (const dir of candidates) { if (read(dir)) return dir; }
  return null;
}

function createCorePresence({ sessionDirectory, transport = fetch, endpoint = coreEndpoint() } = {}) {
  if (!sessionDirectory || !path.isAbsolute(sessionDirectory)) throw Error('EXPLICIT_PRIVATE_SESSION_REQUIRED');
  const token = (role = 'requester') => {
    const d = JSON.parse(fs.readFileSync(path.join(sessionDirectory, 'session.json'), 'utf8'));
    if (d.address !== endpoint) throw Error('SESSION_ENDPOINT_MISMATCH');
    const t = JSON.parse(fs.readFileSync(path.join(sessionDirectory, 'credentials.json'), 'utf8'))[role];
    if (typeof t !== 'string' || !t || t.length > 4096 || /[\r\n]/.test(t)) throw Error('INVALID_PRIVATE_CREDENTIAL');
    return t;
  };
  const activityLog = new Map(); let activityFrom = 0;
  // Presence conversation state: its own attached CLI session (client 'damar-presence') + the turns brokered
  // through it. Core owns the turns; this cache only lets the page re-read what it already sent and received.
  const CHAT_CLIENT = 'damar-presence';
  const chatState = { sessionId: null, attachedAt: 0, activeTurnId: null, lastTurnId: null, history: [] };
  async function get(route, credential = token(), timeout = 4000) {
    if (!readAllowed(route)) throw Error('PRESENCE_ROUTE_DENIED');
    const response = await transport(endpoint + route, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { accept: 'application/json', authorization: 'Bearer ' + credential } });
    return { ok: response.ok, status: response.status, body: await boundedResponse(response).catch(() => null) };
  }
  // Binary read for the dated satellite chip (JPEG); same allowlist + requester token.
  async function getBinary(route) {
    if (!readAllowed(route)) throw Error('PRESENCE_ROUTE_DENIED');
    const response = await transport(endpoint + route, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { accept: 'image/jpeg', authorization: 'Bearer ' + token() } });
    if (!response.ok) return null;
    const buf = Buffer.from(await response.arrayBuffer());
    return buf.length >= 1024 && buf.length <= 2 * 1024 * 1024 ? buf : null;
  }
  // Owner-token calls for the first-run onboarding writes (main process only; the key, when one is in flight,
  // travels in the connect body only and is never returned, logged or stored here - Core's DPAPI store keeps it).
  async function ownerPost(route, payload, ms = 15000) {
    const response = await transport(endpoint + route, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(ms),
      headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token('owner') },
      body: JSON.stringify(payload) });
    return { ok: response.ok, status: response.status, body: await boundedResponse(response).catch(e => ({ success: false, error: 'RESPONSE_READ_FAILED', detail: String(e?.message || e).slice(0, 240) })) };
  }
  async function ownerGet(route, timeout = 8000) {
    const response = await transport(endpoint + route, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { accept: 'application/json', authorization: 'Bearer ' + token('owner') } });
    return { ok: response.ok, status: response.status, body: await boundedResponse(response).catch(() => null) };
  }
  // The v1 console API on the same Core authenticates with the console
  // credential (console-credentials.json); used server-side only.
  const consoleToken = () => {
    const t = JSON.parse(fs.readFileSync(path.join(sessionDirectory, 'console-credentials.json'), 'utf8'))['console'];
    if (typeof t !== 'string' || !t || t.length > 4096 || /[\r\n]/.test(t)) throw Error('INVALID_PRIVATE_CREDENTIAL');
    return t;
  };
  async function consoleGet(route) {
    const response = await transport(endpoint + route, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(6000),
      headers: { accept: 'application/json', authorization: 'Bearer ' + consoleToken() } });
    return { ok: response.ok, status: response.status, body: await boundedResponse(response).catch(() => null) };
  }
  let lastCoreSettings = null;
  // Optional surfaces have independent clocks. Never gate connectivity on Windows media.
  const mediaCache = { at: 0, pending: false, data: null, error: null };
  const reason = e => {
    const code = e?.cause?.code || e?.code || e?.message;
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'TIMEOUT';
    if (e instanceof SyntaxError || code === 'ENOENT') return 'SESSION_READ_FAILED';
    return ['ECONNRESET','ECONNREFUSED','ETIMEDOUT','SESSION_ENDPOINT_MISMATCH','INVALID_PRIVATE_CREDENTIAL'].includes(code) ? code : 'TRANSPORT_ERROR';
  };
  function pollMedia(credential) {
    if (mediaCache.pending || Date.now() - mediaCache.at < 3500) return;
    mediaCache.pending = true;
    get('/api/r9/media', credential, 10000).then(r => {
      mediaCache.error = r.ok && r.body?.success ? null : 'HTTP_' + r.status;
      if (!mediaCache.error) mediaCache.data = r.body.data;
    }).catch(e => { mediaCache.error = reason(e); })
      .finally(() => { mediaCache.pending = false; mediaCache.at = Date.now(); });
  }
  let extrasCache = { at: 0, value: null };
  let projectsLiveCache = { at: 0, value: null };
  let slowPollCache = { at: 0, mataDewa: null, cyber: null, otomasi: null,
    meta: { mataDewa: { state: 'unknown', checkedAt: null, lastOkAt: null, error: null },
            cyber: { state: 'unknown', checkedAt: null, lastOkAt: null, error: null },
            otomasi: { state: 'unknown', checkedAt: null, lastOkAt: null, error: null } } };
  // Status truth (Owner 2026-12-14): a late, empty, or timed-out source read is
  // UNKNOWN/STALE with its check time, never Offline. Only a direct refusal
  // from the source itself may read as offline. Last valid data is retained.
  const sourceMeta = (prev, ok, error) => { const now = new Date().toISOString();
    return ok ? { state: 'ok', checkedAt: now, lastOkAt: now, error: null }
      : { state: prev?.lastOkAt ? 'stale' : 'unknown', checkedAt: now, lastOkAt: prev?.lastOkAt || null, error: error || 'DATA_TELAT' }; };
  let slowPollInFlight = false;
  let councilCache = { at: 0, cases: null, proposals: null, projects: null, discussions: null };
  let councilPollInFlight = false;
  function triggerCouncilPoll(force = false) {
    if (councilPollInFlight && !force) return;
    councilPollInFlight = true;
    (async () => {
      const [csR, prR, pjR, dsR] = await Promise.all([
        ownerGet('/api/r9/pandawa/cases').catch(() => null),
        ownerGet('/api/r9/pandawa/proposals').catch(() => null),
        ownerGet('/api/r9/pandawa/projects').catch(() => null),
        ownerGet('/api/r9/pandawa/discussions').catch(() => null),
      ]);
      const dOf = r => (r && r.ok && r.body?.success === true ? r.body.data : null);
      const cases = dOf(csR);
      const proposals = dOf(prR);
      const projects = dOf(pjR);
      const discList = dOf(dsR)?.discussions || [];
      const detailed = [];
      const latest = discList.slice(-2).reverse();
      for (const item of latest) {
        if (!item?.discussionId) continue;
        try {
          const g = await ownerGet('/api/r9/pandawa/discussions/' + item.discussionId);
          if (g.ok && g.body?.success === true && g.body.data) detailed.push(g.body.data);
          else detailed.push(item);
        } catch { detailed.push(item); }
      }
      councilCache = { at: Date.now(), cases, proposals, projects, discussions: detailed };
    })().catch(() => {}).finally(() => { councilPollInFlight = false; });
  }
  // Temuan 8: decouple heavy Mata Dewa / Cyber / Otomasi polling from the 1s snapshot() loop.
  function triggerSlowPoll() {
    if (slowPollInFlight) return;
    slowPollInFlight = true;
    (async () => {
      let mataDewa = slowPollCache.mataDewa;
      try {
        const st = await get('/api/r9/mata-dewa/status');
        if (st.ok && st.body?.success === true) {
          mataDewa = { status: st.body.data, feeds: {} };
          const enabledFeeds = new Set((mataDewa.status.feeds || []).filter(f => f.enabled).map(f => f.id));
          const want = mataDewa.status.consent ? ['weather', 'bmkgEarthquakes', 'earthquakes', 'disasters', 'cyclones', 'airQuality', 'launches', 'satellites', 'flights', 'imagery'].filter(id => enabledFeeds.has(id)) : [];
          await Promise.all(want.map(async fid => {
            try { const fr = await get('/api/r9/mata-dewa/feeds/' + fid); if (fr.ok && fr.body?.success === true) mataDewa.feeds[fid] = fr.body.data; } catch {}
          }));
          try { const pv = await ownerGet('/api/r9/mata-dewa/proactive'); if (pv.ok && pv.body?.success === true) mataDewa.proactive = { status: pv.body.data.status, recent: pv.body.data.deliveries || [] }; } catch {}
          const img0 = mataDewa.feeds.imagery?.results?.[0]?.items?.[0];
          if (img0) {
            const point = String(img0.locationId || '').replace(/^(area|wp):/, '');
            try { const chip = await getBinary('/api/r9/mata-dewa/imagery/chip?point=' + point + '&day=' + img0.day + '&product=' + img0.product);
              if (chip) mataDewa.chip = { sceneKey: point + '|' + img0.day + '|' + img0.product, jpeg: chip.toString('base64') }; } catch {}
          }
        }
      } catch {}
      let cyber = null, cyberErr = null;
      try { const cy = await ownerGet('/api/r9/cyber', 25000);
        if (cy.ok && cy.body?.success === true && cy.body.data) cyber = cy.body.data;
        else cyberErr = cy.ok ? 'DATA_KOSONG' : 'HTTP_' + cy.status;
      } catch (e) { cyberErr = reason(e); }
      if (!cyber && slowPollCache.cyber) cyber = slowPollCache.cyber;
      let otomasi = null, otomasiErr = null;
      try { const ot = await ownerGet('/api/r9/otomasi');
        if (ot.ok && ot.body?.success === true && ot.body.data) otomasi = ot.body.data;
        else otomasiErr = ot.ok ? 'DATA_KOSONG' : 'HTTP_' + ot.status;
      } catch (e) { otomasiErr = reason(e); }
      if (!otomasi && slowPollCache.otomasi) otomasi = slowPollCache.otomasi;
      const prevMeta = slowPollCache.meta || {};
      slowPollCache = { at: Date.now(), mataDewa, cyber, otomasi, meta: {
        mataDewa: sourceMeta(prevMeta.mataDewa, Boolean(mataDewa) && mataDewa !== prevMeta._mataDewaRef, mataDewa ? null : 'DATA_TELAT'),
        cyber: sourceMeta(prevMeta.cyber, !cyberErr, cyberErr),
        otomasi: sourceMeta(prevMeta.otomasi, !otomasiErr, otomasiErr) } };
    })().catch(() => {}).finally(() => { slowPollInFlight = false; });
  }
  return {
    endpoint,
    async snapshot() {
      try {
        const credential = token();
        const life = await get('/api/r9/lifecycle', credential);
        if (!life.ok || life.body?.success !== true || !life.body.data) {
          // Core answered HTTP but unusable, or refused the read: that is not
          // proof Core is dead. Unknown until a direct refusal proves offline.
          return { reachable: false, coreState: 'unknown', checkedAt: new Date().toISOString(),
            status: life.status, reason: life.ok ? 'INVALID_RESPONSE' : 'HTTP_' + life.status,
            sourceMeta: slowPollCache.meta };
        }
        pollMedia(credential);
        const issues = {};
        async function optional(key, route) {
          try {
            const r = await get(route, credential);
            if (r.ok && r.body?.success) return r;
            issues[key] = r.ok ? 'INVALID_RESPONSE' : 'HTTP_' + r.status;
          } catch (e) { issues[key] = reason(e); }
          return { ok: false };
        }
        const [sessions, runs, activity, provider] = await Promise.all([
          optional('sessions', '/api/r9/sessions'), optional('runs', '/api/r9/pandawa/runs'),
          optional('activity', '/api/r9/activity?from=' + activityFrom), optional('provider', '/api/r9/provider')
        ]);
        if (mediaCache.error) issues.media = mediaCache.error;
        const fresh = activity.ok && activity.body?.success === true ? activity.body.data : null;
        if (fresh) {
          if (fresh.gap || fresh.next < activityFrom) activityLog.clear();
          if (fresh.hasMore) issues.activity = 'CATCHING_UP';
          for (const e of fresh.events || []) activityLog.set(e.seq, e);
          for (const k of [...activityLog.keys()].sort((a, b) => a - b).slice(0, Math.max(0, activityLog.size - 200))) activityLog.delete(k);
          activityFrom = Number.isSafeInteger(fresh.next) ? fresh.next : activityFrom;
        }
        const nowMs = Date.now();
        if (slowPollCache.at === 0 || nowMs - slowPollCache.at >= 15000) triggerSlowPoll();
        if (councilCache.at === 0 || nowMs - councilCache.at >= 4000) triggerCouncilPoll();
        const { mataDewa, cyber, otomasi } = slowPollCache;
        return { reachable: true, coreState: 'online', checkedAt: new Date().toISOString(), sourceMeta: slowPollCache.meta,
          asOf: new Date().toISOString(), lifecycle: life.body.data, mataDewa, cyber, otomasi,
          councilCases: councilCache.cases, councilProposals: councilCache.proposals, councilProjects: councilCache.projects, councilDiscussions: councilCache.discussions,
          sessions: sessions.ok ? sessions.body?.data?.sessions || [] : null, runs: runs.ok ? runs.body?.data?.runs || [] : null,
          media: mediaCache.data, issues,
          providers: provider.ok && provider.body?.success === true ? provider.body.data : null,
          activity: [...activityLog.values()], activityAvailable: !!fresh,
          activityActiveTurns: Number.isSafeInteger(fresh?.activeTurns) ? fresh.activeTurns : 0,
          activityPendingPermissions: Number.isSafeInteger(fresh?.pendingPermissions) ? fresh.pendingPermissions : 0 };
      } catch (e) { const r = reason(e);
        return { reachable: false, coreState: r === 'ECONNREFUSED' ? 'offline' : 'unknown',
          checkedAt: new Date().toISOString(), status: 0, reason: r, sourceMeta: slowPollCache.meta }; }
    },
    // UI language: Core's shared CLI appearance key cli.language ('en'|'id'); unset -> Core's CLI default; unavailable -> Indonesian (product default).
    async language() {
      try { const r = await get('/api/r9/cli/settings'); const d = r.ok ? r.body?.data : null; return (d?.cli || d?.defaults)?.language === 'en' ? 'en' : 'id'; } catch { return 'id'; }
    },
    // The pending permission's command detail, read with the OWNER credential:
    // the presence-role activity feed redacts `detail`, but the owner deciding
    // in his own surface must see WHAT he is deciding (Owner 2026-11-28).
    // Returns a short plain string or null.
    // Approval history (Owner 2026-11-28): the Authority surface shows the
    // RECORD, not only what is pending. Pairs this Core session's permission
    // requests with their answers from the owner activity feed: what was
    // asked, which turn raised it, the decision, and when.
    async approvalHistory() {
      const r = await ownerGet('/api/r9/activity?approvals=1');
      const events = r.body?.data?.events || [];
      const answers = new Map();
      for (const e of events) if (e.kind === 'permission_answer') answers.set(e.permissionId, e);
      const rows = [];
      for (const e of events) {
        if (e.kind !== 'permission') continue;
        const a = answers.get(e.permissionId);
        rows.push({ permissionId: e.permissionId, turnId: e.turnId || null,
          mode: a && typeof a.mode === 'string' ? a.mode : (typeof e.mode === 'string' ? e.mode : null),
          tool: typeof e.tool === 'string' ? e.tool.slice(0, 40) : null,
          detail: typeof e.detail === 'string' ? e.detail.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 1200) : null,
          file: typeof e.file === 'string' ? e.file.slice(0, 120) : null,
          decision: a ? a.decision : null, at: e.at ?? null, answeredAt: a ? (a.at ?? null) : null });
      }
      return rows.slice(-12).reverse();
    },
    async permissionDetail(permissionId) {
      let from = 0, ev;
      for (let page = 0; page < 5 && !ev; page++) {
        const r = await ownerGet('/api/r9/activity?from=' + from);
        const data = r.body?.data;
        ev = data?.events?.find(e => e.kind === 'permission' && e.permissionId === permissionId);
        if (!data?.hasMore || !(data.next > from)) break;
        from = data.next;
      }
      return ev && typeof ev.detail === 'string' ? ev.detail.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 1200) : null;
    },
    // DAMAR gateway admin view (owner read): settings + key metadata and
    // usage. The notch's worker rows project from this (agents connected
    // to Damar's gateway); the view never carries a key, by Core's design.
    async gatewayView() {
      const r = await ownerGet('/api/r9/gateway');
      return r.ok && r.body?.success === true ? r.body.data : null;
    },
    // MCP worker sessions, T5 notifications, and delegations (ADDENDUM-14 / OE-22).
    async mcpWorkersView() {
      const r = await ownerGet('/api/r9/mcp/workers');
      return r.ok && r.body?.success === true ? r.body.data : null;
    },
    // Live data bundle for the Owner's Projects Dashboard & 3D Foundry module pages:
    // council-projects, council-proposals, active/recent Council discussions, Werkudara unified activity journal,
    // MCP worker sessions & delegations (never tokens), and persisted execution mode preference.
    async projectsLive() {
      if (projectsLiveCache.value && Date.now() - projectsLiveCache.at < 2500) {
        return { ...projectsLiveCache.value, execMode: readProjectsUiState().execMode };
      }
      const [pjR, prR, dsR, wkR, mwR, mhR] = await Promise.all([
        ownerGet('/api/r9/pandawa/projects').catch(() => null),
        ownerGet('/api/r9/pandawa/proposals').catch(() => null),
        ownerGet('/api/r9/pandawa/discussions').catch(() => null),
        ownerGet('/api/r9/werkudara/activity?limit=80').catch(() => null),
        ownerGet('/api/r9/mcp/workers').catch(() => null),
        ownerGet('/api/r9/mcp/harnesses').catch(() => null),
      ]);
      const dOf = r => (r && r.ok && r.body?.success === true ? r.body.data : null);
      const pjData = dOf(pjR);
      const prData = dOf(prR);
      const dsData = dOf(dsR);
      const wkData = dOf(wkR);
      const mwData = dOf(mwR);
      const mhData = dOf(mhR);

      const discList = Array.isArray(dsData?.discussions) ? dsData.discussions : [];
      const detailedDiscussions = [];
      const pickDiscs = discList.slice(-3).reverse();
      for (const item of pickDiscs) {
        if (!item?.discussionId) continue;
        try {
          const g = await ownerGet('/api/r9/pandawa/discussions/' + encodeURIComponent(item.discussionId));
          if (g.ok && g.body?.success === true && g.body.data) detailedDiscussions.push(g.body.data);
          else detailedDiscussions.push(item);
        } catch {
          detailedDiscussions.push(item);
        }
      }

      const mcpWorkers = mwData && typeof mwData === 'object' ? {
        available: mwData.available === true,
        source: typeof mwData.source === 'string' ? mwData.source : null,
        endpoint: typeof mwData.endpoint === 'string' ? mwData.endpoint : null,
        reason: typeof mwData.reason === 'string' ? mwData.reason : null,
        counts: mwData.counts && typeof mwData.counts === 'object' ? mwData.counts : null,
        sessions: (Array.isArray(mwData.sessions) ? mwData.sessions : []).slice(0, 24).map(s => ({
          sessionId: String(s.sessionId || '').slice(0, 80),
          harness: String(s.harness || 'generic').slice(0, 40),
          clientName: String(s.clientName || 'Worker MCP').slice(0, 80),
          state: String(s.state || 'connected').slice(0, 24),
          detail: typeof s.detail === 'string' ? s.detail.slice(0, 240) : null,
          pendingDelegations: Number.isSafeInteger(s.pendingDelegations) ? s.pendingDelegations : 0,
          unreadNotifications: Number.isSafeInteger(s.unreadNotifications) ? s.unreadNotifications : 0,
          connectedAt: Number.isSafeInteger(s.connectedAt) ? s.connectedAt : null,
          lastSeenAt: Number.isSafeInteger(s.lastSeenAt) ? s.lastSeenAt : null,
        })),
        delegations: (Array.isArray(mwData.delegations) ? mwData.delegations : []).slice(-32).map(d => ({
          id: String(d.id || '').slice(0, 80),
          sessionId: typeof d.sessionId === 'string' ? d.sessionId.slice(0, 80) : null,
          workerId: typeof d.workerId === 'string' ? d.workerId.slice(0, 80) : null,
          clientName: typeof d.clientName === 'string' ? d.clientName.slice(0, 80) : null,
          harness: typeof d.harness === 'string' ? d.harness.slice(0, 40) : null,
          task: typeof d.task === 'string' ? d.task.slice(0, 600) : '',
          priority: typeof d.priority === 'string' ? d.priority.slice(0, 20) : 'normal',
          requestedBy: typeof d.requestedBy === 'string' ? d.requestedBy.slice(0, 32) : null,
          state: typeof d.state === 'string' ? d.state.slice(0, 24) : 'queued',
          createdAt: Number.isSafeInteger(d.createdAt) ? d.createdAt : null,
          updatedAt: Number.isSafeInteger(d.updatedAt) ? d.updatedAt : null,
          deliveredAt: Number.isSafeInteger(d.deliveredAt) ? d.deliveredAt : null,
          result: d.result != null ? String(typeof d.result === 'string' ? d.result : JSON.stringify(d.result)).slice(0, 600) : null,
          error: typeof d.error === 'string' ? d.error.slice(0, 240) : null,
        })),
        notifications: (Array.isArray(mwData.notifications) ? mwData.notifications : []).slice(-24).map(n => ({
          id: String(n.id || '').slice(0, 80),
          sessionId: typeof n.sessionId === 'string' ? n.sessionId.slice(0, 80) : null,
          harness: typeof n.harness === 'string' ? n.harness.slice(0, 40) : null,
          clientName: typeof n.clientName === 'string' ? n.clientName.slice(0, 80) : null,
          kind: typeof n.kind === 'string' ? n.kind.slice(0, 24) : 'info',
          title: typeof n.title === 'string' ? n.title.slice(0, 120) : null,
          message: typeof n.message === 'string' ? n.message.slice(0, 400) : null,
          at: Number.isSafeInteger(n.at) ? n.at : null,
        })),
      } : null;

      const harnesses = (Array.isArray(mhData?.entries) ? mhData.entries : []).slice(0, 16).map(h => ({
        id: String(h.id || '').slice(0, 40),
        name: String(h.name || h.id || '').slice(0, 60),
        vendor: typeof h.vendor === 'string' ? h.vendor.slice(0, 60) : null,
      }));

      const werkudaraActivity = (Array.isArray(wkData) ? wkData : []).slice(-80).map(r => ({
        t: Number.isFinite(r?.t) ? r.t : null,
        source: typeof r?.source === 'string' ? r.source.slice(0, 32) : 'core',
        actor: typeof r?.actor === 'string' ? r.actor.slice(0, 64) : null,
        kind: typeof r?.kind === 'string' ? r.kind.slice(0, 40) : 'event',
        turnId: typeof r?.turnId === 'string' ? r.turnId.slice(0, 64) : null,
        discussionId: typeof r?.discussionId === 'string' ? r.discussionId.slice(0, 64) : null,
        sessionId: typeof r?.sessionId === 'string' ? r.sessionId.slice(0, 80) : null,
        tool: typeof r?.tool === 'string' ? r.tool.slice(0, 64) : null,
        status: typeof r?.status === 'string' ? r.status.slice(0, 32) : null,
        verdict: typeof r?.verdict === 'string' ? r.verdict.slice(0, 64) : null,
        member: typeof r?.member === 'string' ? r.member.slice(0, 32) : null,
        round: Number.isSafeInteger(r?.round) ? r.round : null,
        detail: typeof r?.detail === 'string' ? r.detail.slice(0, 500) : null,
        summary: typeof r?.summary === 'string' ? r.summary.slice(0, 300) : null,
        error: typeof r?.error === 'string' ? r.error.slice(0, 240) : null,
      }));

      const uiState = readProjectsUiState();
      const value = {
        fetchedAt: Date.now(),
        execMode: uiState.execMode,
        execModeUpdatedAt: uiState.updatedAt,
        projects: Array.isArray(pjData?.projects) ? pjData.projects : [],
        proposals: Array.isArray(prData?.proposals) ? prData.proposals : [],
        pendingProposals: Array.isArray(prData?.pending) ? prData.pending : [],
        discussions: detailedDiscussions,
        werkudaraActivity,
        mcpWorkers,
        harnesses,
      };
      projectsLiveCache = { at: Date.now(), value };
      return value;
    },
    setProjectsExecMode(mode) {
      const saved = writeProjectsUiState({ execMode: mode });
      if (projectsLiveCache.value) {
        projectsLiveCache.value = { ...projectsLiveCache.value, execMode: saved.execMode, execModeUpdatedAt: saved.updatedAt };
      }
      return { ok: true, execMode: saved.execMode, updatedAt: saved.updatedAt };
    },
    async terminalTail() {
      const r = await ownerGet('/api/r9/terminal-tail');
      if (!r.ok || !Array.isArray(r.body?.data)) throw Error('TERMINAL_UNAVAILABLE');
      return r.body.data;
    },
    // Notch file drop intake (Owner 2026-11-28, Coucou drop parity): the
    // main process reads the dropped files over its fixed IPC (validated,
    // size-capped) and hands them here. They are stored under the Owner's
    // home - the Presence chat session's workspace root - in 'Damar
    // Drop', recorded in a manifest in this Core session directory, and
    // the next chat turn carries them as context (see chat()).
    dropFiles(entries) {
      const dir = path.join(require('node:os').homedir(), 'Damar Drop');
      fs.mkdirSync(dir, { recursive: true });
      const manifest = path.join(sessionDirectory, 'dropped-files.jsonl');
      const saved = [];
      for (const e of Array.isArray(entries) ? entries.slice(0, 5) : []) {
        const base = path.basename(String(e?.name || 'berkas')).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 120) || 'berkas';
        const data = Buffer.from(String(e?.dataBase64 || ''), 'base64');
        if (!data.length || data.length > 25 * 1024 * 1024) continue;
        let target = path.join(dir, base);
        if (fs.existsSync(target)) { const ext = path.extname(base), stem = base.slice(0, base.length - ext.length); target = path.join(dir, stem + ' ' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + ext); }
        fs.writeFileSync(target, data, { flag: 'wx' });
        fs.appendFileSync(manifest, JSON.stringify({ name: base, stored: target, size: data.length, at: new Date().toISOString(), consumed: false }) + '\n');
        saved.push({ name: base, stored: target, size: data.length });
      }
      return { ok: saved.length > 0, saved };
    },
    // The attachment note for the next chat turn, built from unconsumed
    // drops; consuming marks the manifest rows so a file is announced
    // exactly once. Returns '' when nothing is pending.
    _consumeDropNote() {
      const manifest = path.join(sessionDirectory, 'dropped-files.jsonl');
      let rows = [];
      try { rows = fs.readFileSync(manifest, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return ''; }
      const pending = rows.filter(r => r && r.consumed !== true && typeof r.stored === 'string');
      if (!pending.length) return '';
      for (const r of pending) r.consumed = true;
      try { fs.writeFileSync(manifest, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); } catch {}
      return '[Lampiran dari Notch: ' + pending.map(r => 'berkas "' + r.name + '" tersimpan di ' + r.stored).join('; ') + '. Berkas ini diberikan pemilik lewat Notch untuk tugas ini.]';
    },
    // Key-point extras for the Presence portals (Owner 2026-11-28): Devices,
    // Capabilities, Memory, Projects and Finance render REAL Core data, never
    // a bounce placeholder. Same stores Control reads. Cached 20 s.
    async extras() {
      if (extrasCache.value && Date.now() - extrasCache.at < 20000) return extrasCache.value;
      const memDbPath = resolvePersistentMemoryDb({
        dataRoot: dataRoot(),
        settingsFile: path.join(dataRoot(), 'profile', 'core-settings.json'),
      });
      const [budget, gateway, sessionsR, mem, mcp, plugins, productivity, memGraph, settingsR, kapR, councilProjR, financeR] = await Promise.all([
        ownerGet('/api/r9/provider/budget').catch(() => null),
        ownerGet('/api/r9/gateway').catch(() => null),
        ownerGet('/api/r9/sessions').catch(() => null),
        consoleGet('/api/v1/console/memory/stats').catch(() => null),
        consoleGet('/api/v1/console/mcp/servers').catch(() => null),
        consoleGet('/api/v1/console/plugins').catch(() => null),
        consoleGet('/api/v1/console/mcp/productivity').catch(() => null),
        readMemoryDbSnapshot(memDbPath).catch(() => ({ available: false, reason: 'READ_ERROR', fetchedAt: Date.now() })),
        ownerGet('/api/r9/settings').catch(() => null),
        ownerGet('/api/r9/kapabilitas').catch(() => null),
        ownerGet('/api/r9/pandawa/projects').catch(() => null),
        ownerGet('/api/r9/finance').catch(() => null),
      ]);
      const d = r => (r && r.ok && r.body?.success === true ? r.body.data : null);
      const b = d(budget), g = d(gateway), memd = d(mem), mcpd = d(mcp), plugd = d(plugins), prod = d(productivity), setd = d(settingsR), kapd = d(kapR), councilProjd = d(councilProjR), find = d(financeR);
      const sessions = d(sessionsR)?.sessions || [];
      const cwds = new Map();
      for (const s2 of sessions) {
        const c = typeof s2.cwd === 'string' ? s2.cwd : '';
        if (!c) continue;
        const e = cwds.get(c) || { cwd: c, sessions: 0, open: 0 };
        e.sessions++; if (!s2.closed) e.open++;
        cwds.set(c, e);
      }
      const projectsList = [...cwds.values()].slice(0, 6);
      const runGit = (cwd, args) => new Promise(resolve => {
        try {
          if (!cwd || !fs.existsSync(cwd)) { resolve(null); return; }
          execFile('git', args, { cwd, windowsHide: true, timeout: 2000, maxBuffer: 512 * 1024 }, (err, stdout) => {
            resolve(err ? null : String(stdout || ''));
          });
        } catch { resolve(null); }
      });
      const codeWorkspaces = await Promise.all(projectsList.slice(0, 4).map(async p => {
        const statusOut = await runGit(p.cwd, ['status', '--porcelain=v1', '-b']);
        if (statusOut == null) return { ...p, isRepo: false, branch: null, changedFiles: [], commits: [], sampledAt: Date.now() };
        const lines = statusOut.split(/\r?\n/).filter(Boolean);
        let branch = null;
        const changedFiles = [];
        for (const ln of lines) {
          if (ln.startsWith('## ')) { branch = ln.slice(3).split('...')[0].trim().slice(0, 60); continue; }
          const code = ln.slice(0, 2).trim() || 'M';
          const file = ln.slice(3).trim().slice(0, 140);
          if (file) changedFiles.push({ code, file });
        }
        const logOut = await runGit(p.cwd, ['log', '-n', '5', '--format=%h\x1f%ct\x1f%an\x1f%s']);
        const commits = (logOut || '').split(/\r?\n/).filter(Boolean).map(row => {
          const [hash, tsSec, author, subject] = row.split('\x1f');
          return { hash: (hash || '').slice(0, 12), at: Number(tsSec) ? Number(tsSec) * 1000 : null, author: (author || '').slice(0, 40), subject: (subject || '').slice(0, 120) };
        });
        return { ...p, isRepo: true, branch, changedFiles: changedFiles.slice(0, 30), changedCount: changedFiles.length, commits, sampledAt: Date.now() };
      }));
      const prodServers = Array.isArray(prod?.servers) ? prod.servers : [];
      const connected = prodServers.filter(x => x.connected === true || x.status === 'connected' || x.state === 'connected').length;
      const value = {
        usage: b ? { attempts: b.attempts ?? null, totalTokens: b.totalTokens ?? null, limitTokens: b.limits?.totalTokens ?? null, blocked: !!b.blocked } : null,
        devices: {
          gateway: g ? {
            enabled: !!g.settings?.enabled,
            port: g.settings?.port ?? null,
            keys: Array.isArray(g.keys) ? g.keys.length : 0,
            clients: (Array.isArray(g.keys) ? g.keys : []).filter(k => k && !k.revokedAt).slice(0, 12).map(k => ({
              label: typeof k.label === 'string' ? k.label.slice(0, 40) : 'Klien Gateway',
              requests: Number.isSafeInteger(k.usage?.requests) ? k.usage.requests : 0,
              lastUsed: typeof k.usage?.lastUsed === 'string' ? k.usage.lastUsed : null,
            })),
          } : null,
        },
        projects: projectsList,
        councilProjects: Array.isArray(councilProjd?.projects) ? councilProjd.projects : [],
        finance: find ? {
          available: true,
          connected: find.connected === true || find.terhubung === true,
          source: typeof find.source === 'string' ? find.source : null,
          entryCount: Number.isSafeInteger(find.entryCount) ? find.entryCount : (Array.isArray(find.entries) ? find.entries.length : 0),
          totals: find.totals && typeof find.totals === 'object' ? find.totals : {},
          entries: Array.isArray(find.entries) ? find.entries.slice(0, 20) : [],
          note: typeof find.note === 'string' ? find.note.slice(0, 300) : null,
          generatedAt: find.generatedAt ?? null,
        } : null,
        codeWorkspaces,
        memory: memd ? { memories: memd.memories?.total ?? null, entities: memd.entities?.total ?? null, documents: memd.documents?.total ?? null, embeddings: !!memd.embeddings?.available } : null,
        memoryGraph: memGraph || null,
        capabilities: (mcpd || plugd || prod) ? { toolsExposed: mcpd?.server?.exposed ?? null, toolsTotal: mcpd?.server?.total ?? null, clientsRunning: mcpd?.clients?.running ?? null, plugins: plugd?.total ?? null, mcpServers: prodServers.length || null, mcpConnected: connected } : null,
        kapabilitas: kapd ? {
          mcpServers: (Array.isArray(kapd.mcp?.servers) ? kapd.mcp.servers : []).slice(0, 24).map(s => ({
            id: String(s.id || ''), running: s.running === true, transport: 'stdio',
            tools: Array.isArray(s.tools) ? s.tools.slice(0, 24).map(String) : [],
            lastError: s.lastError ? String(s.lastError).slice(0, 120) : null,
          })),
          plugins: (Array.isArray(kapd.plugins?.items) ? kapd.plugins.items : []).slice(0, 24).map(p => ({
            id: String(p.id || p.name || ''), name: String(p.name || p.id || ''),
            category: String(p.category || 'general'), toolCount: Number(p.toolCount || 0),
            loaded: p.loaded === true, source: String(p.source || 'builtin'),
          })),
          skills: (Array.isArray(kapd.skills?.items) ? kapd.skills.items : []).slice(0, 32).map(sk => ({
            name: String(sk.name || ''), enabled: sk.enabled !== false, valid: sk.valid !== false,
          })),
          productivity: prodServers.slice(0, 16).map(ps => ({
            id: String(ps.id || ps.name || ''), name: String(ps.name || ps.id || ''),
            connected: ps.connected === true || ps.status === 'connected' || ps.state === 'connected',
            transport: String(ps.transport || 'http'),
          })),
        } : null,
        settings: setd ? {
          autonomy: typeof setd.autonomy === 'string' ? setd.autonomy : null,
          voice: setd.voice && typeof setd.voice === 'object' ? {
            mode: setd.voice.mode || 'local',
            providerId: setd.voice.providerId || '',
            providerTtsModel: setd.voice.providerTtsModel || '',
            providerTtsVoice: setd.voice.providerTtsVoice || '',
            providerSttModel: setd.voice.providerSttModel || '',
            preset: setd.voice.preset || 'supertonic-M2',
            pitchSemitones: typeof setd.voice.pitchSemitones === 'number' ? setd.voice.pitchSemitones : 0,
            style: setd.voice.style || 'normal',
          } : null,
          pandawa: setd.pandawa && typeof setd.pandawa === 'object' ? setd.pandawa : null,
          tokenBudget: setd.tokenBudget || null,
          updatedAt: setd.updatedAt || null,
        } : null,
      };
      extrasCache = { at: Date.now(), value };
      return value;
    },
    // Owner decision on a pending permission (main process only). permissionId/turnId come from Core's own activity
    // feed, never from the renderer; decision is one of once|session|deny.
    async decide({ turnId, permissionId, decision }) {
      if (!/^turn-[a-f0-9-]{36}$/.test(turnId || '') || !/^perm-[a-f0-9-]{36}$/.test(permissionId || '') || !['once', 'session', 'deny'].includes(decision)) throw Error('DECISION_INVALID');
      const response = await transport(`${endpoint}/api/r9/turns/${turnId}/permission`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token('owner') },
        body: JSON.stringify({ permissionId, decision, surface: 'notch' }) });
      return { ok: response.ok, status: response.status, body: await boundedResponse(response).catch(() => null) };
    },
    // Owner media control from the notch (play/pause/next/previous). Main process only, owner
    // token - the same trust posture as decide(). Action allowlist enforced again in core-host.
    async mediaControl(action) {
      if (!['play', 'pause', 'next', 'previous'].includes(action)) throw Error('MEDIA_ACTION_INVALID');
      const response = await transport(endpoint + '/api/r9/media', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token('owner') },
        body: JSON.stringify({ action }) });
      return { ok: response.ok, status: response.status, body: await boundedResponse(response).catch(() => null) };
    },
    // Local Supertonic TTS synthesis via Core (Owner credential, main process only).
    // Uses a 16 MiB response cap (44.1 kHz PCM16 WAV base64 is ~118 KB/s, exceeding boundedResponse's 1 MiB JSON cap on >8.5 s clips).
    async synthesizeVoice(payload = {}) {
      const text = typeof payload?.text === 'string' ? payload.text.trim().slice(0, 2000) : '';
      if (!text) return { ok: false, status: 400, error: 'VOICE_TEXT_INVALID' };
      const body = { text };
      if (typeof payload.voice === 'string') body.voice = payload.voice;
      if (typeof payload.pitchSemitones === 'number' && Number.isFinite(payload.pitchSemitones)) body.pitchSemitones = payload.pitchSemitones;
      if (payload.style === 'jarvis' || payload.style === 'normal') body.style = payload.style;
      if (Number.isInteger(payload.steps) && payload.steps >= 3 && payload.steps <= 8) body.steps = payload.steps;
      if (typeof payload.turnId === 'string' && payload.turnId.trim()) body.turnId = payload.turnId.trim().slice(0, 80);
      if (Number.isInteger(payload.chunkIndex) && payload.chunkIndex >= 0) body.chunkIndex = payload.chunkIndex;
      if (payload.recover === true) body.recover = true;
      if (typeof payload.surface === 'string' && payload.surface.trim()) body.surface = payload.surface.trim().slice(0, 32);
      let response;
      try {
        response = await transport(endpoint + '/api/r9/voice/synthesize', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
          headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token('owner') },
          body: JSON.stringify(body),
        });
      } catch (err) {
        return { ok: false, status: 503, error: err?.code || err?.message || 'CORE_TTS_UNREACHABLE', rebindNeeded: true };
      }
      if (response.status === 401 || response.status === 403) {
        return { ok: false, status: response.status, error: 'CORE_AUTH_STALE', rebindNeeded: true };
      }
      const raw = await response.text();
      if (Buffer.byteLength(raw) > 16 * 1024 * 1024) return { ok: false, status: 502, error: 'VOICE_RESPONSE_TOO_LARGE' };
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch {}
      if (!response.ok || parsed?.success !== true) return { ok: false, status: response.status, error: parsed?.error || 'VOICE_SYNTHESIS_FAILED' };
      return { ok: true, status: 200, data: parsed.data };
    },
    // Local whisper.cpp STT via Core (OE-19 & BRIEF-VOICE): the renderer's 16 kHz PCM16 WAV goes to
    // POST /api/r9/voice/transcribe with the Owner credential (main process only), or { probe: true }
    // queries GET /api/r9/voice/status so Presence can surface honest wake-word readiness.
    async transcribeVoice(payload = {}) {
      if (payload?.probe === true) {
        let response;
        try {
          response = await transport(endpoint + '/api/r9/voice/status', {
            method: 'GET', redirect: 'error', signal: AbortSignal.timeout(6000),
            headers: { accept: 'application/json', authorization: 'Bearer ' + token('owner') },
          });
        } catch (err) {
          return { ok: false, status: 503, error: err?.code || err?.message || 'CORE_STT_UNREACHABLE', rebindNeeded: true };
        }
        if (response.status === 401 || response.status === 403) {
          return { ok: false, status: response.status, error: 'CORE_AUTH_STALE', rebindNeeded: true };
        }
        if (response.status === 404) {
          // Backward compatibility when bound to a Core session started before /api/r9/voice/status was mounted:
          // probing POST /api/r9/voice/transcribe with empty body hits the !voiceStt (503) check before wavBase64 (400).
          let legacy;
          try {
            legacy = await transport(endpoint + '/api/r9/voice/transcribe', {
              method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
              headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token('owner') },
              body: '{}',
            });
          } catch (err) {
            return { ok: false, status: 503, error: err?.code || err?.message || 'CORE_STT_UNREACHABLE', rebindNeeded: true };
          }
          if (legacy.status === 400) return { ok: true, status: 200, data: { stt: { engine: 'whisper.cpp', ready: true, legacyCore: true } } };
          const lParsed = await boundedResponse(legacy).catch(() => null);
          return { ok: false, status: legacy.status, error: lParsed?.error || 'VOICE_STT_UNAVAILABLE', ...(legacy.status === 401 || legacy.status === 403 ? { rebindNeeded: true } : {}) };
        }
        const parsed = await boundedResponse(response).catch(() => null);
        if (!response.ok || parsed?.success !== true) return { ok: false, status: response.status, error: parsed?.error || 'VOICE_STT_UNAVAILABLE' };
        return { ok: true, status: 200, data: parsed.data || {} };
      }
      const wavBase64 = typeof payload?.wavBase64 === 'string' ? payload.wavBase64 : '';
      if (!wavBase64 || wavBase64.length > 8 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(wavBase64)) return { ok: false, status: 400, error: 'VOICE_AUDIO_INVALID' };
      const body = { wavBase64 };
      if (['id', 'en', 'auto'].includes(payload.language)) body.language = payload.language;
      if (typeof payload.prompt === 'string' && payload.prompt.trim()) body.prompt = payload.prompt.trim().slice(0, 240);
      let response;
      try {
        response = await transport(endpoint + '/api/r9/voice/transcribe', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
          headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token('owner') },
          body: JSON.stringify(body),
        });
      } catch (err) {
        return { ok: false, status: 503, error: err?.code || err?.message || 'CORE_STT_UNREACHABLE', rebindNeeded: true };
      }
      if (response.status === 401 || response.status === 403) {
        return { ok: false, status: response.status, error: 'CORE_AUTH_STALE', rebindNeeded: true };
      }
      const parsed = await boundedResponse(response).catch(() => null);
      if (!response.ok || parsed?.success !== true) return { ok: false, status: response.status, error: parsed?.error || 'VOICE_TRANSCRIBE_FAILED' };
      const d = parsed.data || {};
      const avgLogprob = typeof d.avgLogprob === 'number' && Number.isFinite(d.avgLogprob) ? d.avgLogprob : null;
      const noSpeechProb = typeof d.noSpeechProb === 'number' && Number.isFinite(d.noSpeechProb) ? d.noSpeechProb : null;
      return { ok: true, status: 200, data: { text: String(d.text || '').slice(0, 4000), engine: d.engine, model: d.model, language: d.language, audioMs: d.audioMs, sttMs: d.sttMs, totalMs: d.totalMs, avgLogprob, noSpeechProb } };
    },
    // First-run onboarding: save the confirmed answers. The client shapes the body to the route's allowlist;
    // Core composes the settings update and sets presence.onboardingCompleted itself (the flag is never sent).
    async saveOnboarding(values = {}) {
      const payload = {};
      if (typeof values.displayName === 'string') payload.displayName = values.displayName;
      if (typeof values.salutation === 'string') payload.salutation = values.salutation;
      if (typeof values.voiceEnabled === 'boolean') payload.voiceEnabled = values.voiceEnabled;
      if (['id', 'en'].includes(values.language)) payload.language = values.language;
      return ownerPost('/api/r9/presence/onboarding', payload);
    },
    // First-run onboarding, step 0 (provider picker): connect the Owner's chosen provider through the
    // existing registry routes. 'custom' is the manual endpoint+key route; any other id is one of Core's
    // own presets (endpoint and key requirement resolved from the registry's preset list, never invented
    // here). The key is remembered in Core's DPAPI store via the existing connect route, proven with the
    // router's key test (reads /models, spends no tokens), then the Owner's model grant is recorded - the
    // same journaled grant Control's quick action writes (approval reference 'first-run-onboarding', all
    // models, 30 days). V2: before selecting, Core probes the catalog (capability-first policy in
    // onboarding-chat.cjs: responds / tool-calling / streaming / latency; brain = most capable at
    // acceptable latency, token-heavy Astra class never a silent default) and the probed brain is selected
    // explicitly (Core requires an explicit, grant-covered model for a live selection; the Owner can
    // change it any time in Control). If the probe route is unavailable or no model answers, selection
    // falls back to the first catalog model (v1 behavior, flagged in the result). Any stage failing
    // leaves the flow free to fall back to the template.
    async connectProvider({ provider = 'custom', baseUrl, apiKey } = {}) {
      if (typeof provider !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(provider) || provider.includes('--')) throw Error('CONNECT_PROVIDER_INVALID');
      let preset = null;
      if (provider !== 'custom' || typeof baseUrl !== 'string' || !baseUrl) {
        const st = await ownerGet('/api/r9/provider');
        const presets = Array.isArray(st.body?.data?.presets) ? st.body.data.presets : [];
        preset = presets.find(x => x && x.id === provider) || null;
        if ((typeof baseUrl !== 'string' || !baseUrl) && preset && typeof preset.baseUrl === 'string' && preset.baseUrl) baseUrl = preset.baseUrl;
      }
      const keyRequired = provider === 'custom' ? true : (preset ? preset.keyRequired !== false : true);
      if (typeof baseUrl !== 'string' || !/^https?:\/\/\S{1,300}$/.test(baseUrl)) throw Error('CONNECT_INPUT_INVALID');
      if (keyRequired && (typeof apiKey !== 'string' || !apiKey || apiKey.length > 512)) throw Error('CONNECT_INPUT_INVALID');
      if (!keyRequired && typeof apiKey !== 'string') apiKey = '';
      if (apiKey && apiKey.length > 512) throw Error('CONNECT_INPUT_INVALID');
      const body = { provider, baseUrl, remember: true };
      if (apiKey) body.apiKey = apiKey;
      const r = await ownerPost('/api/r9/connect', body, 20000);
      if (!r.ok || r.body?.success !== true) return { ok: false, stage: 'connect', status: r.status, error: r.body?.error || 'CONNECT_FAILED' };
      return this.finishOnboardingConnect(provider);
    },
    // The shared tail of every onboarding connect path (API key, local, OAuth): prove the stored key,
    // read the discovered catalog, grant, probe, and select the probed brain on this connection.
    async finishOnboardingConnect(provider) {
      let r = await ownerPost('/api/r9/provider-admin/test', { provider, kind: 'keys' });
      const results = Array.isArray(r.body?.data) ? r.body.data : [];
      if (!r.ok || !results.some(k => k && k.ok)) return { ok: false, stage: 'test', status: r.status, error: results.find(k => k && !k.ok)?.error || r.body?.error || 'PROVIDER_TEST_FAILED' };
      const list = await ownerGet('/api/r9/provider');
      const prov = list.body?.data?.providers?.find(p => p.id === provider && p.kind === 'live');
      if (!prov?.baseUrl || !prov.configurationVersion) return { ok: false, stage: 'state', status: list.status, error: 'PROVIDER_STATE_UNAVAILABLE' };
      const catalog = await ownerGet('/api/r9/models?provider=' + encodeURIComponent(provider));
      const models = Array.isArray(catalog.body?.data?.models) ? catalog.body.data.models.filter(m => typeof m === 'string' && m) : [];
      if (!models.length) return { ok: false, stage: 'models', status: catalog.status, error: 'NO_MODELS_OFFERED' };
      r = await ownerPost('/api/r9/provider/model-grant', { expectedVersion: prov.configurationVersion, approval: 'first-run-onboarding', provider, baseUrl: prov.baseUrl, model: '*', expiresAt: Date.now() + 30 * 86400000 });
      if (!r.ok || r.body?.success !== true) return { ok: false, stage: 'grant', status: r.status, error: r.body?.error || 'MODEL_GRANT_FAILED' };
      // V2 probing (bounded server-side; generous client timeout for a full catalog sweep).
      let brain = models[0], reflex = models[0], probes = null, brainTokenHeavy = false, probeUnavailable = false;
      const probe = await ownerPost('/api/r9/presence/onboarding/probe', {}, 180000);
      if (probe.ok && probe.body?.success === true && typeof probe.body.data?.brain === 'string' && models.includes(probe.body.data.brain)) {
        brain = probe.body.data.brain;
        reflex = typeof probe.body.data.reflex === 'string' ? probe.body.data.reflex : brain;
        probes = Array.isArray(probe.body.data.results) ? probe.body.data.results : null;
        brainTokenHeavy = probe.body.data.brainTokenHeavy === true;
      } else probeUnavailable = true;
      r = await ownerPost('/api/r9/provider', { provider, model: brain });
      if (!r.ok || r.body?.success !== true) return { ok: false, stage: 'select', status: r.status, error: r.body?.error || 'PROVIDER_SELECT_FAILED' };
      return { ok: true, provider, baseUrl: prov.baseUrl, model: brain, reflex, models: models.length, probes, brainTokenHeavy, ...(probeUnavailable ? { probeUnavailable: true } : {}) };
    },
    // Step 0 picker state: Core's own preset list + live connections + the hosted-router OAuth status,
    // trimmed to what the picker renders (no keys, no secrets - the routes never return any).
    async providerPickerState() {
      const st = await ownerGet('/api/r9/provider');
      if (!st.ok) return { ok: false, status: st.status, error: st.body?.error || 'PROVIDER_STATE_UNAVAILABLE' };
      const d = st.body?.data || {};
      let oauth = null;
      const oa = await ownerGet('/api/r9/oauth');
      if (oa.ok) { const c = Array.isArray(oa.body?.data?.connections) ? oa.body.data.connections.find(x => x && x.id === 'openrouter') : null; if (c) oauth = { status: c.status, label: c.identity?.label || null }; }
      return { ok: true, active: d.active || null, model: d.model || null,
        presets: (Array.isArray(d.presets) ? d.presets : []).map(x => ({ id: x.id, label: x.label, baseUrl: x.baseUrl, keyRequired: x.keyRequired !== false })),
        providers: (Array.isArray(d.providers) ? d.providers : []).filter(p => p && p.kind === 'live' && !p.virtual).map(p => ({ id: p.id, label: p.label, baseUrl: p.baseUrl, configured: !!p.configured })),
        oauth };
    },
    // Step 0 OAuth: start the one officially offered third-party login (hosted-router PKCE). Main opens the
    // authorize URL in the Owner's browser; the callback lands on Core itself (state is the CSRF proof).
    async oauthStart() {
      const r = await ownerPost('/api/r9/oauth/openrouter/start', {});
      if (!r.ok || typeof r.body?.data?.authorizeUrl !== 'string') return { ok: false, status: r.status, error: r.body?.error || 'OAUTH_START_FAILED' };
      return { ok: true, authorizeUrl: r.body.data.authorizeUrl };
    },
    // Poll the OAuth status until the browser login lands (bounded), then run the same connect tail as
    // the key path on the synced hosted-router connection.
    async oauthWaitAndFinish() {
      const deadline = Date.now() + 150000;
      for (;;) {
        const r = await ownerGet('/api/r9/oauth');
        const c = r.ok && Array.isArray(r.body?.data?.connections) ? r.body.data.connections.find(x => x && x.id === 'openrouter') : null;
        if (c && c.status === 'connected') return this.finishOnboardingConnect('openrouter');
        if (c && c.status === 'invalid') return { ok: false, stage: 'oauth', status: r.status, error: 'OAUTH_KEY_INVALID' };
        if (Date.now() > deadline) return { ok: false, stage: 'oauth', error: 'OAUTH_TIMEOUT' };
        await new Promise(res => setTimeout(res, 2500));
      }
    },
    // First-run onboarding, branch A: one interview turn. Core holds the fixed system prompt and the model
    // choice; the renderer sends only user/assistant turns (validated again in Core).
    async onboardingChat(messages) {
      if (!Array.isArray(messages)) throw Error('ONBOARDING_MESSAGES_INVALID');
      const clean = messages.slice(-16).map(m => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', content: String(m?.content ?? '') }));
      return ownerPost('/api/r9/presence/onboarding/chat', { messages: clean }, 90000);
    },
    // Presence conversation: a real Core agent turn (turns.start) on Presence's own attached session - the same
    // machinery the CLI uses, with the Owner-configured provider. The session lease is refreshed while a turn
    // runs (Core stops work whose lease lapses). Permission pauses surface in the notch/CLI as usual; this call
    // simply waits for the final event, bounded to 4 minutes.
    async ensureChatSession() {
      const cwd = require('node:os').homedir();
      if (chatState.sessionId) {
        if (Date.now() - (chatState.attachedAt || 0) < 8000) return chatState.sessionId;
        const attached = await ownerPost('/api/r9/sessions/' + chatState.sessionId + '/attach', { client: CHAT_CLIENT });
        if (attached.ok) { chatState.attachedAt = Date.now(); return chatState.sessionId; }
        if (attached.status !== 404 && attached.body?.error !== 'SESSION_CLOSED') throw Error('PRESENCE_SESSION_ATTACH_FAILED');
        chatState.sessionId = null; chatState.attachedAt = 0;
      }
      // Reuse an existing session for this client when Core still knows one
      // (e.g. after a Presence relaunch): creating a fresh session on every
      // launch piled up identical 'Damar Presence' sessions in the registry.
      try {
        const list = await ownerGet('/api/r9/sessions');
        if (!list.ok || !Array.isArray(list.body?.data?.sessions)) throw Error('PRESENCE_SESSION_LIST_FAILED');
        const rows = Array.isArray(list.body?.data?.sessions) ? list.body.data.sessions : [];
        const prior = rows.find(s => s && (s.surface === 'presence' || s.client === CHAT_CLIENT) && !s.closed && typeof (s.sessionId || s.id) === 'string');
        const priorId = prior && (prior.sessionId || prior.id);
        if (priorId) {
          const re = await ownerPost('/api/r9/sessions/' + priorId + '/attach', { client: CHAT_CLIENT });
          if (re.ok) { chatState.sessionId = priorId; chatState.attachedAt = Date.now(); return priorId; }
          if (re.status !== 404 && re.body?.error !== 'SESSION_CLOSED') throw Error('PRESENCE_SESSION_ATTACH_FAILED');
        }
      } catch { throw Error('PRESENCE_SESSION_UNAVAILABLE'); }
      const created = await ownerPost('/api/r9/sessions', { client: CHAT_CLIENT, cwd, title: 'Damar Presence' });
      const id = created.body?.data?.sessionId;
      if (!created.ok || typeof id !== 'string') throw Error('PRESENCE_SESSION_CREATE_FAILED');
      chatState.sessionId = id; chatState.attachedAt = Date.now();
      return id;
    },
    async cancelActiveTurn() {
      let tid = chatState.activeTurnId;
      if (!tid && activityLog.size) {
        const done = new Set();
        const rows = [...activityLog.values()].sort((a, b) => (a.seq || 0) - (b.seq || 0));
        for (const e of rows) {
          if (e?.turnId && (e.type === 'final' || e.type === 'turn_end')) done.add(e.turnId);
        }
        for (let i = rows.length - 1; i >= 0; i--) {
          const e = rows[i];
          if (e?.turnId && !done.has(e.turnId)) { tid = e.turnId; break; }
        }
      }
      if (!tid) return false;
      chatState.activeTurnId = null;
      try {
        const r = await ownerPost('/api/r9/turns/' + tid + '/cancel', {});
        return Boolean(r.ok);
      } catch { return false; }
    },
    async chat(text, onDelta, onPhase, onStep, onUiAction) {
      if (typeof text !== 'string' || !text.trim() || text.length > 8000) return { ok: false, status: 400, error: 'TEXT_REQUIRED' };
      const cwd = require('node:os').homedir();
      // Files dropped on the Notch since the last turn ride along as
      // context: the note names them and where they were stored. The
      // surface's own history keeps the Owner's raw text (below).
      let turnText = text;
      try { const note = this._consumeDropNote(); if (note) turnText = note + '\n\n' + text; } catch {}
      let cliSession;
      try { cliSession = await this.ensureChatSession(); }
      catch (err) { return { ok: false, status: 503, error: err?.message || 'CORE_CONNECTING', rebindNeeded: true }; }
      let started;
      try { started = await ownerPost('/api/r9/turns', { cliSession, client: CHAT_CLIENT, text: turnText, cwd }, 30000); }
      // A missing response does not prove that Core rejected the POST. Never replay it.
      catch {
        return { ok:false, status:503, error:'TURN_OUTCOME_UNKNOWN',
          notice:'Konfirmasi dari Core terputus. Periksa aktivitas sebelum mengirim ulang pesan.' };
      }
      if (started.status === 401 || started.status === 403) return { ok: false, status: started.status, error: 'CORE_AUTH_STALE', rebindNeeded: true };
      if (!started.ok && ['SESSION_NOT_ATTACHED', 'SESSION_NOT_FOUND', 'SESSION_CLOSED'].includes(started.body?.error)) {
        chatState.sessionId = null; chatState.attachedAt = 0;
        cliSession = await this.ensureChatSession();
        started = await ownerPost('/api/r9/turns', { cliSession, client: CHAT_CLIENT, text: turnText, cwd }, 30000);
      }
      if (!started.ok && started.status === 409 && started.body?.error === 'TURN_ALREADY_RUNNING') {
        const cancelled = await this.cancelActiveTurn();
        if (cancelled) {
          await new Promise(r => setTimeout(r, 250));
          started = await ownerPost('/api/r9/turns', { cliSession, client: CHAT_CLIENT, text: turnText, cwd }, 30000);
        }
      }
      if (started.ok) chatState.attachedAt = Date.now();
      if (!started.ok || typeof started.body?.data?.turnId !== 'string') return { ok: false, status: started.status, error: started.body?.error || 'TURN_START_FAILED' };
      const turnId = started.body.data.turnId;
      chatState.activeTurnId = turnId;
      chatState.lastTurnId = turnId;
      // Snippet tracker (Owner 2026-11-28): compact lines built ONLY from the
      // turn's real Core events, forwarded live via onStep so the response box
      // shows what Damar is doing; on failure the last step feeds the failure
      // record (essential lines, ellipsis-cut, full log in Control Diagnostik).
      const tracker = { last: '' };
      const emitStep = (line, key) => { if (typeof line === 'string' && line) { tracker.last = line; if (onStep) { try { onStep(line, key || null); } catch {} } } };
      const failWith = (error, status, kind) => {
        const code = typeof error === 'string' && error ? error : 'TURN_FAILED';
        const lines = [];
        if (code === 'TURN_TIMEOUT') lines.push('Sebab: melewati batas waktu pengerjaan.');
        else {
          if (tracker.last) lines.push('Gagal pada langkah: ' + tracker.last);
          lines.push('Sebab: ' + (kind && SNIPPET_ERROR_ID[kind] ? SNIPPET_ERROR_ID[kind] + ' (' + code + ')' : clipLine(code, 110)));
        }
        lines.push('Rincian lengkap ada di Control, menu Diagnostik.');
        return this._failTurn(text, code, status, lines);
      };
      // Turn accepted by Core: the surface's single status statement moves
      // from Mengirim to Berpikir here (the first delta moves it to Menjawab).
      if (onPhase) { try { onPhase('berpikir'); } catch {} }
      // Action/tool turns legitimately run for minutes (shell steps, media
      // actions). The deadline must outlast them: expiring it cancels the
      // SSE stream, which Core reads as CLIENT_DISCONNECTED and kills the
      // turn - a Presence-side timeout must never poison a working turn.
      const deadline = Date.now() + 900000;
      let renewing = false;
      const renew = setInterval(async () => {
        if (renewing || Date.now() - chatState.attachedAt < 4500) return;
        renewing = true;
        try {
          const r = await ownerPost('/api/r9/sessions/' + cliSession + '/events', { client: CHAT_CLIENT, events: [] }, 4000);
          if (r.ok) chatState.attachedAt = Date.now();
        } catch {} finally { renewing = false; }
      }, 2500);
      const cursor = { next: 0, text: '' };
      // Progressive path first: consume the turn's SSE event stream so the
      // surface renders the reply as it is produced (delta events), not only
      // when it completes. Any stream failure falls back to the status poll.
      try {
        for (let attempt = 0; attempt < 2 && Date.now() < deadline; attempt++) {
          try {
            const streamed = await this._streamTurn(turnId, text, deadline, onDelta, cliSession, onPhase, emitStep, cursor, onUiAction);
            if (streamed) return streamed.ok ? streamed : failWith(streamed.error, streamed.status, streamed.errorKind);
          } catch {}
        }
        const pollDeadline = Date.now() + 300000;
        while (Date.now() < pollDeadline) {
          await new Promise(r => setTimeout(r, 800));
          const st = await ownerGet('/api/r9/turns/' + turnId);
          const fin = st.body?.data?.final;
          if (fin) {
            if ((fin.status === 'COMPLETED' || fin.status === 'COMPLETED_NO_ARTIFACT') && typeof fin.text === 'string') {
              chatState.history.push({ role: 'user', content: text }, { role: 'assistant', content: fin.text });
              if (chatState.history.length > 40) chatState.history.splice(0, chatState.history.length - 40);
              return { ok: true, answer: fin.text, turnId, turnStatus: fin.status, artifacts: fin.artifacts || null };
            }
            return failWith(fin.error || ('TURN_' + (fin.status || 'FAILED')), 502, fin.errorKind);
          }
        }
        return failWith('TURN_TIMEOUT', 504);
      } finally {
        clearInterval(renew);
        if (chatState.activeTurnId === turnId) chatState.activeTurnId = null;
      }
    },
    // Error containment (Owner 2026-11-28): a failed turn is answered INSIDE
    // the conversation with an honest Indonesian notice and recorded in the
    // history, so the surface never flips to UNAVAILABLE over one bad turn
    // and the next message continues on the same live session.
    _failTurn(text, error, status, failLines) {
      const code = typeof error === 'string' && error ? error : 'TURN_FAILED';
      const notice = code === 'TURN_TIMEOUT'
        ? 'Permintaan itu kuhentikan karena melewati batas waktu pengerjaan. Percakapan tetap tersambung, silakan lanjut.'
        : 'Maaf, permintaan itu gagal dijalankan (' + code + '). Percakapan tetap tersambung, silakan lanjut.';
      chatState.history.push({ role: 'user', content: text }, { role: 'assistant', content: notice });
      if (chatState.history.length > 40) chatState.history.splice(0, chatState.history.length - 40);
      return { ok: false, status: status || 502, error: code, notice, turnId: chatState.activeTurnId || chatState.lastTurnId || null, failLines: Array.isArray(failLines) ? failLines : [] };
    },
    lastTurnId() {
      return chatState.activeTurnId || chatState.lastTurnId || null;
    },
    async _streamTurn(turnId, text, deadline, onDelta, cliSession, onPhase, emitStep, cursor = { next: 0, text: '' }, onUiAction) {
      let uiAction = null;
      const response = await transport(endpoint + '/api/r9/turns/' + turnId + '/events?from=' + cursor.next, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
        headers: { accept: 'text/event-stream', authorization: 'Bearer ' + token('owner') } });
      if (!response.ok || !response.body?.getReader) return null;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buf = '', acc = cursor.text, reasonBuf = '';
      while (Date.now() < deadline) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const rawEv = buf.slice(0, idx); buf = buf.slice(idx + 2);
          const line = rawEv.split('\n').find(l => l.startsWith('data:'));
          if (!line) continue;
          let ev; try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (Number.isSafeInteger(ev.seq)) cursor.next = ev.seq + 1;
          if (ev.type === 'delta' && typeof ev.text === 'string') { acc += ev.text; cursor.text = acc; if (onDelta) { try { onDelta(acc); } catch {} } }
          // Progress phases for the surface's single status statement and its
          // silence watchdog: tool steps mean the turn is acting, reasoning
          // means it is still thinking. Neither carries answer text.
          if (ev.type === 'ui_action' && ev.action) { uiAction = { type: 'open_organ', organ: ev.organ, label: ev.label, action: ev.action, workspace: ev.workspace || null, id: ev.id || null }; if (onUiAction) { try { onUiAction(uiAction); } catch {} } }
          if ((ev.type === 'tool_call' || ev.type === 'tool') && onPhase) { try { onPhase('bertindak'); } catch {} }
          if (ev.type === 'reasoning' && onPhase) { try { onPhase('berpikir'); } catch {} }
          // Snippet lines from the same real events (never decorative filler).
          if (emitStep) {
            if (ev.type === 'reasoning' && typeof ev.text === 'string') { reasonBuf = (reasonBuf + ' ' + ev.text).slice(-600); emitStep(clipLine(reasonBuf, 130), 'reason'); }
            else if (ev.type === 'tool_call') emitStep(TOOL_LABELS[ev.name] || String(ev.name || 'Alat'));
            else if (ev.type === 'tool') emitStep((BADGE_LABELS[ev.badge] || ev.badge || 'Alat') + ': ' + clipLine(ev.target, 105));
            else if (ev.type === 'run') emitStep(ev.exitCode === 0 ? 'Selesai: ' + clipLine(ev.target, 100) : 'Gagal (kode ' + ev.exitCode + '): ' + clipLine(ev.target, 85));
            else if (ev.type === 'diff') emitStep('Ubah ' + clipLine(ev.path, 85) + ' (+' + (ev.diff?.added || 0) + '/-' + (ev.diff?.removed || 0) + ')');
            else if (ev.type === 'plan' && Array.isArray(ev.steps)) { const doneN = ev.steps.filter(s => s.state === 'done').length; const actS = ev.steps.find(s => s.state === 'active'); emitStep('Rencana ' + doneN + '/' + ev.steps.length + (actS ? ': ' + clipLine(actS.label, 75) : ''), 'plan'); }
            else if (ev.type === 'permission') emitStep('Menunggu persetujuan: ' + clipLine(ev.card?.tool || 'tindakan', 35) + (ev.card?.run ? ' (' + clipLine(ev.card.run, 1200) + ')' : ''));
            else if (ev.type === 'permission_answer') emitStep(ev.decision === 'deny' ? 'Ditolak oleh pemilik' : ev.decision === 'session' ? 'Disetujui untuk sesi ini' : 'Disetujui sekali');
          }
          if (ev.type === 'final') {
            try { reader.cancel(); } catch {}
            if ((ev.status === 'COMPLETED' || ev.status === 'COMPLETED_NO_ARTIFACT') && typeof ev.text === 'string') {
              chatState.history.push({ role: 'user', content: text }, { role: 'assistant', content: ev.text });
              if (chatState.history.length > 40) chatState.history.splice(0, chatState.history.length - 40);
              return { ok: true, answer: ev.text, turnId, turnStatus: ev.status, artifacts: ev.artifacts || null, uiAction };
            }
            return { ok: false, status: 502, error: ev.error || ('TURN_' + (ev.status || 'FAILED')), errorKind: ev.errorKind || null };
          }
        }
      }
      try { reader.cancel(); } catch {}
      return null;
    },
    conversationHistory() { return chatState.history.slice(); },
    // Pandawa Council actions (Owner-authenticated in main process, same /api/r9/pandawa/* path as Control).
    async startCouncilDiscussion({ topic, mode = 'debate', caseId = null } = {}) {
      const cleanTopic = typeof topic === 'string' ? topic.trim().slice(0, 4000) : '';
      if (!cleanTopic) return { ok: false, status: 400, error: 'TOPIC_REQUIRED', message: 'Topik diskusi tidak boleh kosong.' };
      let cliSession;
      try { cliSession = await this.ensureChatSession(); }
      catch (err) { return { ok: false, status: 503, error: 'CORE_UNREACHABLE', message: 'DAMAR Core belum terhubung.' }; }
      const payload = { cliSession, client: CHAT_CLIENT, mode: mode === 'delegate' ? 'delegate' : 'debate', topic: cleanTopic, ...(caseId ? { caseId } : {}) };
      let r;
      try { r = await ownerPost('/api/r9/pandawa/discussions', payload, 20000); }
      catch { return { ok: false, status: 503, error: 'CORE_UNREACHABLE', message: 'DAMAR Core tidak terjangkau.' }; }
      if (!r.ok && ['SESSION_NOT_ATTACHED', 'SESSION_NOT_FOUND', 'SESSION_CLOSED'].includes(r.body?.error)) {
        chatState.sessionId = null; chatState.attachedAt = 0;
        try { cliSession = await this.ensureChatSession(); r = await ownerPost('/api/r9/pandawa/discussions', { ...payload, cliSession }, 20000); }
        catch { return { ok: false, status: 503, error: 'CORE_UNREACHABLE', message: 'Gagal menyambungkan sesi ke DAMAR Core.' }; }
      }
      if (!r.ok || r.body?.success !== true) {
        const code = r.body?.error || 'DISCUSSION_START_FAILED';
        const map = {
          DISCUSSION_ALREADY_RUNNING: 'Diskusi lain sedang berjalan pada sesi ini.',
          QUEUE_FULL: 'Batas maksimal 2 diskusi berjalan sudah penuh.',
          LIVE_INFERENCE_NOT_AUTHORIZED: 'Provider model aktif belum diotorisasi untuk inferensi.',
          TOPIC_REQUIRED: 'Topik diskusi tidak boleh kosong.',
        };
        return { ok: false, status: r.status || 500, error: code, message: map[code] || `Gagal memulai diskusi (${code}).` };
      }
      projectsLiveCache.at = 0;
      councilCache.at = 0;
      triggerCouncilPoll(true);
      return { ok: true, status: 202, discussion: r.body.data, message: 'Diskusi Pandawa Council dimulai di Core.' };
    },
    async startCaseDiscussion(caseId) {
      if (typeof caseId !== 'string' || !/^case_[a-z0-9_]{6,48}$/.test(caseId)) {
        return { ok: false, status: 400, error: 'CASE_INVALID', message: 'ID case tidak valid.' };
      }
      let cliSession = null;
      try { cliSession = await this.ensureChatSession(); } catch {}
      let r;
      try { r = await ownerPost('/api/r9/pandawa/cases/' + encodeURIComponent(caseId) + '/discuss', cliSession ? { cliSession, client: CHAT_CLIENT } : {}, 20000); }
      catch { return { ok: false, status: 503, error: 'CORE_UNREACHABLE', message: 'DAMAR Core tidak terjangkau.' }; }
      if (!r.ok || r.body?.success !== true) {
        const code = r.body?.error || 'CASE_DISCUSS_FAILED';
        const map = {
          DISCUSSION_ALREADY_RUNNING: 'Diskusi lain sedang berjalan pada sesi ini.',
          QUEUE_FULL: 'Batas maksimal 2 diskusi berjalan sudah penuh.',
          CASE_NOT_FOUND: 'Case tidak lagi ditemukan di Radar Core.',
          LIVE_INFERENCE_NOT_AUTHORIZED: 'Provider model aktif belum diotorisasi.',
        };
        return { ok: false, status: r.status || 500, error: code, message: map[code] || `Gagal membuka diskusi case (${code}).` };
      }
      projectsLiveCache.at = 0;
      councilCache.at = 0;
      triggerCouncilPoll(true);
      return { ok: true, status: 202, data: r.body.data, message: 'Diskusi case dimulai di Pandawa Council.' };
    },
    async decideCouncilProposal({ proposalId, decision, note = '', projectKind = 'new', targetDir = null, existingProjectId = null } = {}) {
      if (typeof proposalId !== 'string' || !/^prop_[a-f0-9]{8,40}$/.test(proposalId)) {
        return { ok: false, status: 400, error: 'PROPOSAL_INVALID', message: 'ID pengajuan tidak valid.' };
      }
      let r;
      try {
        r = await ownerPost('/api/r9/pandawa/proposals/' + encodeURIComponent(proposalId) + '/decide', {
          decision, note, projectKind, targetDir, existingProjectId,
        }, 20000);
      } catch {
        return { ok: false, status: 503, error: 'CORE_UNREACHABLE', message: 'DAMAR Core tidak terjangkau.' };
      }
      if (!r.ok || r.body?.success !== true) {
        const code = r.body?.error || 'DECIDE_FAILED';
        const map = {
          TARGET_FOLDER_REQUIRED: 'Pilih lokasi folder project terlebih dahulu lewat pemilih folder.',
          TARGET_FOLDER_NOT_FOUND: 'Folder tujuan tidak ditemukan.',
          TARGET_FOLDER_NOT_DIRECTORY: 'Lokasi yang dipilih bukan folder.',
          TARGET_FOLDER_PROTECTED: 'Folder yang dipilih adalah lokasi sistem terlindungi.',
          EXISTING_PROJECT_NOT_FOUND: 'Project asal tidak ditemukan.',
          PROPOSAL_NOT_FOUND: 'Pengajuan tidak ditemukan di Core.',
        };
        return { ok: false, status: r.status || 500, error: code, message: map[code] || `Gagal memproses keputusan (${code}).` };
      }
      extrasCache.at = 0;
      projectsLiveCache.at = 0;
      councilCache.at = 0;
      triggerCouncilPoll(true);
      const label = decision === 'approve' ? 'Pengajuan disetujui dan masuk ke daftar Project.' : (decision === 'revise' ? 'Pengajuan dikembalikan untuk kajian ulang.' : 'Pengajuan ditolak.');
      return { ok: true, status: 200, data: r.body.data, message: label };
    },
    async cyberActionState() {
      const r = await ownerGet('/api/r9/cyber/actions/state', 30000).catch(() => null);
      if (!r?.ok || r.body?.success !== true) return { ok: false, error: r?.body?.error || 'CYBER_ACTION_STATE_FAILED', detail: r?.body?.detail || null };
      return { ok: true, data: r.body.data };
    },
    async cyberAction(payload) {
      const r = await ownerPost('/api/r9/cyber/actions', payload || {}, 180000).catch(e => ({ ok: false, status: 502, body: { error: 'CYBER_ACTION_TRANSPORT_FAILED', detail: String(e?.cause?.code || e?.code || e?.message || e).slice(0, 240) } }));
      if (!r?.ok || r.body?.success !== true) return { ok: false, status: r?.status || 502, error: r?.body?.error || 'CYBER_ACTION_FAILED', detail: r?.body?.detail || null, data: r?.body?.data || null };
      return { ok: true, data: r.body.data };
    },
    async automationSettings(values = null) {
      let cliSession;
      try { cliSession = await this.ensureChatSession(); } catch { return { ok: false, error: 'CORE_UNREACHABLE' }; }
      const r = await ownerPost('/api/r9/settings', { action: values ? 'update' : 'read', cliSession, client: CHAT_CLIENT, ...(values ? { values: { automation: values } } : {}) }, 20000).catch(() => null);
      if (!r?.ok || r.body?.success !== true) return { ok: false, error: r?.body?.error || 'AUTOMATION_SETTINGS_FAILED' };
      return { ok: true, automation: r.body.data.automation, patrolSync: r.body.data.patrolSync || null };
    },
    // 404 (route not mounted yet) -> prototype defaults; transient timeout/5xx after a valid Core read retains last valid Core settings so orbMorph/wake-word never flap.
    async settings() {
      try {
        const r = await get('/api/r9/presence/settings');
        if (r.ok && r.body?.success === true) {
          const resolved = { source: 'core', ...settingsFrom(r.body.data) };
          lastCoreSettings = resolved;
          return resolved;
        }
        if (r.status === 404) return { source: 'defaults-route-absent', ...DEFAULTS };
        if (lastCoreSettings) return { ...lastCoreSettings };
        return { source: 'defaults-unavailable', ...DEFAULTS };
      } catch {
        if (lastCoreSettings) return { ...lastCoreSettings };
        return { source: 'defaults-unavailable', ...DEFAULTS };
      }
    },
  };
}

// Polls Core: state every stateMs, settings every settingsMs (live apply, no restart). Calls back only on change.
// COREFIX2: overlap guards prevent slow Core ticks from stacking dozens of concurrent poll waves into Core's TCP backlog.
function watchCore(core, { onState, onSettings, stateMs = 2000, settingsMs = 5000, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let lastState = '', lastSettings = '', stopped = false, stateInFlight = false, settingsInFlight = false;
  const pollState = async () => {
    if (stopped || stateInFlight) return;
    stateInFlight = true;
    try {
      const s = await core.snapshot();
      if (stopped) return;
      const { asOf, ...cmp } = s;
      const k = JSON.stringify(cmp);
      if (k !== lastState) { lastState = k; onState?.(s); }
    } finally { stateInFlight = false; }
  };
  const pollSettings = async () => {
    if (stopped || settingsInFlight) return;
    settingsInFlight = true;
    try {
      const s = await core.settings();
      if (stopped) return;
      const k = JSON.stringify(s);
      if (k !== lastSettings) { lastSettings = k; onSettings?.(s); }
    } finally { settingsInFlight = false; }
  };
  const a = setTimer(pollState, stateMs), b = setTimer(pollSettings, settingsMs);
  const ready = Promise.all([pollState(), pollSettings()]);
  return { ready, pollState, pollSettings, stop() { stopped = true; clearTimer(a); clearTimer(b); } };
}

module.exports = { createCorePresence, watchCore, settingsFrom, resolveSessionDirectory, dataRoot, readProjectsUiState, writeProjectsUiState, DEFAULTS, KEYS, READS };
