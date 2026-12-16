'use strict';
// Presence projection: Core read state -> the four read models the Owner Idle Presence page already consumes
// (/api/ui/presence/state, /approvals, /missions, /notifications), allowlisted and redacted.
// Port of the canonical rules in C/src/presence-ui/projection.js:6-45 (allowlist before DOM, sensitive items redacted
// unless revealed, missing/stale source stays UNKNOWN, voice never implies global health). A projection, never a state
// engine: it holds no authority and nothing in it can approve, cancel or start work.

const PRIVACY = ['redacted', 'counts-only', 'hidden'];
const text = (v, n = 120) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f-\x9f‪-‮⁦-⁩]/g, ' ').slice(0, n) : null);
const RUN_STATE = { ACCEPTED: 'ACTIVE', RUNNING: 'ACTIVE', COMPLETED: 'COMPLETED', FAILED: 'FAILED', CANCELLED: 'CANCELLED', OUTCOME_UNKNOWN: 'UNKNOWN' };

// core: { reachable, lifecycle:{state,outstanding}, sessions:[...], runs:[...], media, asOf } from core-presence.cjs.
// Pandawa task text and output previews are user content: never projected (title = worker name only).
function project(core, { notificationPrivacy = 'redacted' } = {}) {
  const privacy = PRIVACY.includes(notificationPrivacy) ? notificationPrivacy : 'redacted';
  if (!core || core.reachable !== true) {
    // Only a direct refusal (coreState 'offline') may read as not connected.
    // Timeout, empty, or invalid reads are UNKNOWN: data late, never offline.
    const provenOffline = core?.coreState === 'offline';
    return { status: provenOffline ? 'NOT_CONNECTED' : 'UNKNOWN',
      reason: provenOffline ? 'DAMAR Core tidak terjangkau.'
        : 'Status Core belum diketahui, data telat' + (core?.checkedAt ? ' (cek terakhir ' + core.checkedAt + ')' : '') + '.',
      coreState: core?.coreState || 'unknown', checkedAt: core?.checkedAt || null,
      sourceMeta: core?.sourceMeta || null,
      presence: null, approvals: null, missions: null, missionsLive: null, notifications: null };
  }
  const o = core.lifecycle?.outstanding || {};
  const n = k => (Number.isSafeInteger(o[k]) && o[k] >= 0 ? o[k] : 0);
  const pending = Math.max(n('pendingPermissions'), Number.isSafeInteger(core.activityPendingPermissions) ? core.activityPendingPermissions : 0);
  const activeTurns = Math.max(n('activeTurns'), Number.isSafeInteger(core.activityActiveTurns) ? core.activityActiveTurns : 0);
  const activeRuns = n('activePandawaRuns') + n('queuedPandawaRuns');
  const lifecycleState = text(core.lifecycle?.state?.state, 40) || 'UNKNOWN';
  // Only a count is known to Presence; the decision itself happens in CLI/Control with Owner auth.
  const approvals = Array.from({ length: Math.min(pending, 32) }, () => ({ approval_id: null, state: 'PENDING', effect: 'Permission waiting in DAMAR CLI', risk: null, authority_result: 'UNKNOWN', read_only: true }));
  const missions = (Array.isArray(core.runs) ? core.runs : []).slice(-32).map(r => ({
    mission_id: text(r.runId, 40), state: RUN_STATE[r.state] || 'UNKNOWN', label: 'Pandawa ' + (text(r.worker, 20) || 'run'),
  }));
  const raw = [];
  if (pending) raw.push({ kind: 'permission_request', summary: `${pending} permission request${pending === 1 ? '' : 's'} waiting. Answer in DAMAR CLI.`, privacy_sensitivity: 'NORMAL', urgency: 'HIGH' });
  for (const r of (core.runs || []).slice(-8)) if (r.state === 'FAILED' || r.state === 'OUTCOME_UNKNOWN')
    raw.push({ kind: 'pandawa_run', summary: `Pandawa ${text(r.worker, 20)} ${r.state === 'FAILED' ? 'gagal' : 'hasil belum diketahui'}: ${text(r.error || r.reason, 80) || ''}`.trim(), privacy_sensitivity: 'SENSITIVE', urgency: 'NORMAL' });
  // Temuan 8: emit security_incident notifications when Damar Cyber reports active incidents/alerts.
  const openInc = Number(core.cyber?.openIncidents || 0);
  const cyberAlerts = Array.isArray(core.cyber?.alerts) ? core.cyber.alerts : [];
  if (openInc > 0 || cyberAlerts.length > 0) {
    const label = cyberAlerts[0]?.title || cyberAlerts[0]?.summary || `${openInc || cyberAlerts.length} insiden keamanan aktif di Damar Cyber.`;
    raw.push({ kind: 'security_incident', summary: text(label, 120), privacy_sensitivity: 'NORMAL', urgency: 'HIGH' });
  }
  // Council pending proposals (Owner decision 2026-12-04 23:17): surface on the existing /api/ui/notifications
  // feed so Notch notifies the Owner whenever a Damar proposal awaits ACC outside Presence.
  const pendingProposals = Array.isArray(core.councilProposals?.pending) ? core.councilProposals.pending : [];
  for (const p of pendingProposals.slice(0, 4)) {
    if (!p || typeof p !== 'object') continue;
    raw.push({
      kind: 'council_proposal',
      entityId: text(p.proposalId, 60) || 'proposal',
      summary: text(`Pengajuan Damar siap ditinjau: ${p.title || 'Brief Council'}`, 120),
      privacy_sensitivity: 'NORMAL',
      urgency: 'HIGH',
    });
  }
  const notifications = privacy === 'hidden' ? [] : raw.map((x, i) => ({
    notification_id: null, // no Core dismiss route: Presence cannot dismiss
    source_ref: { entity_type: x.kind, entity_id: String(x.entityId || i) },
    target_surfaces: ['idle_presence', 'notch'], urgency: x.urgency, privacy_sensitivity: x.privacy_sensitivity,
    summary: privacy === 'counts-only' ? (x.kind === 'permission_request' ? 'Permission waiting' : (x.kind === 'council_proposal' ? 'Pengajuan Damar menunggu' : 'Notification'))
      : x.privacy_sensitivity !== 'NORMAL' ? 'Sensitive notification' : x.summary,
  }));
  const sessions = Array.isArray(core.sessions) ? core.sessions : [];
  const sessionPills = projectSessionPills(sessions, privacy);
  const media = projectMedia(core.media);
  return {
    status: 'CONNECTED', reason: '', coreState: 'online',
    checkedAt: core.checkedAt || core.asOf || null, sourceMeta: core.sourceMeta || null,
    providers: projectProviders(core.providers),
    matadewa: projectMataDewa(core.mataDewa),
    cyber: projectCyber(core.cyber),
    otomasi: projectOtomasi(core.otomasi),
    missionsLive: projectMissions(core, privacy),
    presence: { simulated: false, source: 'damar-core', lifecycle: lifecycleState, asOf: core.asOf || null,
      activity: { activeTurns, pendingPermissions: pending, activePandawaRuns: activeRuns, sessions: sessions.length },
      sessionPills, media,
      // Voice state is not read from Core here, and is never used to infer health.
      voice: { available: false, state: 'Unknown' } },
    approvals, missions, notifications,
  };
}

// Provider/model status for the page's Models portal: the registry's own view (GET /api/r9/provider),
// allowlisted to status fields only - no base URLs and no key material ever cross into the surface.
function projectProviders(data) {
  if (!data || typeof data !== 'object') return null;
  const rows = (Array.isArray(data.providers) ? data.providers : []).map(p => {
    const cs = p.catalogSync && typeof p.catalogSync === 'object' ? {
      syncedAt: Number.isFinite(p.catalogSync.syncedAt) ? p.catalogSync.syncedAt : null,
      lastAttemptAt: Number.isFinite(p.catalogSync.lastAttemptAt) ? p.catalogSync.lastAttemptAt : null,
      stale: p.catalogSync.stale === true,
      snapshotAgeMs: Number.isFinite(p.catalogSync.snapshotAgeMs) ? p.catalogSync.snapshotAgeMs : null,
      lastError: text(p.catalogSync.lastError, 120),
      upstreamCount: Number.isSafeInteger(p.catalogSync.upstreamCount) ? p.catalogSync.upstreamCount : 0,
    } : null;
    const keys = Array.isArray(p.keys) ? p.keys : [];
    const healthyKeys = keys.filter(k => k && k.enabled !== false && k.status !== 'cooldown' && k.status !== 'dead').length;
    return {
      id: text(p.id, 40), label: text(p.label, 60), kind: text(p.kind, 20),
      baseUrl: text(p.baseUrl, 120),
      model: text(p.model, 80), executable: p.executable === true,
      grantStatus: text(p.grantStatus, 20), grantModel: text(p.grant?.model, 80),
      authorizedModels: (Array.isArray(p.authorizedModels) ? p.authorizedModels : []).map(m => text(m, 80)).filter(Boolean).slice(0, 16),
      extraModels: (Array.isArray(p.extraModels) ? p.extraModels : []).map(m => text(m, 80)).filter(Boolean).slice(0, 16),
      aliases: p.aliases && typeof p.aliases === 'object' ? Object.keys(p.aliases).map(k => text(k, 60)).filter(Boolean).slice(0, 16) : [],
      keyCount: keys.length,
      healthyKeys,
      catalogSync: cs,
    };
  });
  const activeId = text(data.active, 40);
  const activeRow = rows.find(r => r.id === activeId) || null;
  const combos = (Array.isArray(data.combos) ? data.combos : []).slice(0, 12).map(c => ({
    id: text(c.id, 60),
    targets: (Array.isArray(c.available) ? c.available : []).map(t => text(t, 80)).filter(Boolean).slice(0, 8),
  }));
  return { active: activeId, model: activeRow?.model || '', executable: activeRow?.executable === true,
    liveInference: data.liveInferenceAuthorized === true,
    activeModelMissing: data.activeModelMissing ? { connection: text(data.activeModelMissing.connection, 40), model: text(data.activeModelMissing.model, 80) } : null,
    combos,
    providers: rows };
}

// Mata Dewa for the Presence portal: watch points + general public feeds
// (global feeds when no watch point exists), allowlisted display fields only.
let lastChipKey = null; let lastChipShipAt = 0;
function projectMataDewa(m) {
  if (!m || typeof m !== 'object') { lastChipKey = null; return null; }
  const feedItems = (feed, pick) => {
    const items = feed?.results?.[0]?.items;
    return Array.isArray(items) ? items.slice(0, 4).map(pick).filter(Boolean) : [];
  };
  const feedCount = feed => { const r = feed?.results?.[0]; return typeof r?.count === 'number' ? r.count : (Array.isArray(r?.items) ? r.items.length : 0); };
  // Dated satellite imagery: one latest scene per configured location; the
  // chip pixels ride along only when the scene changes (same discipline as
  // the media artwork), so the poll never re-ships the image.
  const imageryItems = feedItems(m.feeds?.imagery, it => ({ name: text(it.name, 60), profile: text(it.profile, 12), product: text(it.productLabel, 40), day: text(it.day, 10), datetime: text(it.datetime, 30), cloudCoverPct: typeof it.cloudCoverPct === 'number' ? it.cloudCoverPct : null }));
  const chip = m.chip && typeof m.chip.jpeg === 'string' && m.chip.jpeg.length < 600000 ? m.chip : null;
  const chipChanged = !!chip && (chip.sceneKey !== lastChipKey || Date.now() - lastChipShipAt > 60000);
  if (chipChanged) { lastChipKey = chip.sceneKey; lastChipShipAt = Date.now(); }
  if (!chip && !m.feeds?.imagery) lastChipKey = null;
  // Indonesia first (Owner rule 2026-11-28): the Presence quake list is led
  // by BMKG; USGS items duplicating a BMKG report are dropped, the rest
  // backfill behind it. Every row carries its source attribution.
  const rawQuakes = (feed, src) => { const items = feed?.results?.[0]?.items; return Array.isArray(items) ? items.slice(0, 8).map(q => ({ mag: typeof q.magnitude === 'number' ? q.magnitude : null, place: text(q.place, 90), depthKm: typeof q.depthKm === 'number' ? q.depthKm : null, source: src, lat: q.lat, lon: q.lon, time: q.time })) : []; };
  const bq = rawQuakes(m.feeds?.bmkgEarthquakes, 'BMKG'), uq = rawQuakes(m.feeds?.earthquakes, 'USGS');
  const dupQ = (u, b) => { const dt = Math.abs(Date.parse(u.time) - Date.parse(b.time)); if (!Number.isFinite(dt) || dt > 20 * 60e3 || typeof u.lat !== 'number' || typeof b.lat !== 'number') return false; return Math.hypot((u.lat - b.lat) * 111, (u.lon - b.lon) * 111) <= 100 && Math.abs((u.mag ?? 0) - (b.mag ?? 0)) <= 1.2; };
  const quakesMerged = [...bq, ...uq.filter(u => !bq.some(b => dupQ(u, b)))].slice(0, 4).map(({ lat, lon, time, ...q }) => q);
  return {
    consent: m.status?.consent === true,
    areas: (Array.isArray(m.status?.areas) ? m.status.areas : []).map(a => ({ name: text(a.name, 60), seeded: a.id === 'jakarta' })).filter(a => a.name),
    watchPoints: (Array.isArray(m.status?.watchPoints) ? m.status.watchPoints : []).map(w => ({ name: text(w.name, 60), profile: text(w.profile, 12), lat: typeof w.lat === 'number' ? w.lat : null, lon: typeof w.lon === 'number' ? w.lon : null })).filter(w => w.name),
    earthquakes: (m.feeds?.earthquakes || m.feeds?.bmkgEarthquakes) ? { attribution: text(m.feeds?.bmkgEarthquakes?.attribution || m.feeds?.earthquakes?.attribution, 90), items: quakesMerged } : null,
    disasters: m.feeds?.disasters ? { attribution: text(m.feeds.disasters.attribution, 90), items: feedItems(m.feeds.disasters, d => ({ event: text(d.name || d.type, 90), country: text(d.country, 60), severity: text(d.severity, 30) })) } : null,
    weather: m.feeds?.weather ? { attribution: text(m.feeds.weather.attribution, 90), items: feedItems(m.feeds.weather, w => ({ temperatureC: typeof w.temperatureC === 'number' ? w.temperatureC : null, sky: text(w.sky || w.symbol, 40) })) } : null,
    cyclones: m.feeds?.cyclones ? { attribution: text(m.feeds.cyclones.attribution, 90), items: feedItems(m.feeds.cyclones, c => ({ name: text(c.name, 60), classification: text(c.classification, 20), intensityKt: typeof c.intensityKt === 'number' ? c.intensityKt : null })) } : null,
    airQuality: m.feeds?.airQuality ? { attribution: text(m.feeds.airQuality.attribution, 90), items: feedItems(m.feeds.airQuality, a => ({ europeanAqi: typeof a.europeanAqi === 'number' ? a.europeanAqi : null, pm25: typeof a.pm25 === 'number' ? a.pm25 : null })) } : null,
    launches: m.feeds?.launches ? { attribution: text(m.feeds.launches.attribution, 90), items: (Array.isArray(m.feeds.launches.results?.[0]?.items) ? m.feeds.launches.results[0].items : []).slice(0, 3).map(l => ({ name: text(l.name, 80), net: text(l.net, 30), provider: text(l.provider, 40) })) } : null,
    satellites: m.feeds?.satellites ? { count: feedCount(m.feeds.satellites) } : null,
    flights: m.feeds?.flights ? { count: feedCount(m.feeds.flights) } : null,
    imagery: m.feeds?.imagery ? { attribution: text(m.feeds.imagery.attribution, 90), items: imageryItems, ...(chipChanged ? { chip: 'data:image/jpeg;base64,' + chip.jpeg, chipFor: imageryItems[0]?.name || '' } : {}) } : null,
    alerts: m.proactive ? { enabled: m.proactive.status?.enabled === true, items: (Array.isArray(m.proactive.recent) ? m.proactive.recent : []).slice(0, 5).map(x => ({ at: text(x.at, 30), severity: text(x.severity, 12), location: text(x.location, 60), message: text(x.message, 140) })) } : null,
    fetchedAt: Number.isFinite(m.fetchedAt) ? m.fetchedAt : Date.now(),
  };
}

// Per-session pills for the notch (Fase 3b): one pill per Core session, projected from the
// Core session registry (cli-sessions summaries via core-presence) - NEVER from surface-local
// state, so work arriving from the CLI or a headless mission shows up here exactly like work
// started from Presence itself. Allowlist is strict: the session id is a capability key and
// the cwd is user content, so neither is copied; the label is the session title (or a neutral
// placeholder), stripped entirely under counts-only/hidden privacy.
function projectSessionPills(sessions = [], privacy = 'redacted') {
  const rows = (Array.isArray(sessions) ? sessions : []).map(s => {
    if (!s || typeof s !== 'object') return null;
    const openOps = Array.isArray(s.openOperations) ? s.openOperations.length : 0;
    const activeSubs = Number.isSafeInteger(s.activeSubagentRuns) ? s.activeSubagentRuns : 0;
    const state = s.closed ? 'CLOSED' : (openOps > 0 || activeSubs > 0 ? 'WORKING' : (s.attached ? 'ATTACHED' : 'IDLE'));
    return {
      label: privacy === 'redacted' ? (text(s.title, 40) || 'CLI session') : 'CLI session',
      state,
      model: text(s.model, 60),
      openOperations: openOps,
      activeSubagentRuns: activeSubs,
      updatedAt: Number.isSafeInteger(s.updatedAt) ? s.updatedAt : null,
      closed: s.closed === true,
    };
  }).filter(Boolean);
  rows.sort((a, b) => (a.closed - b.closed) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
  // Identical pills carry no information (several Core sessions share the
  // title 'Damar Presence' after relaunches): collapse repeats by label,
  // keeping the most alive state (WORKING > ATTACHED > IDLE > CLOSED).
  const rank = { WORKING: 3, ATTACHED: 2, IDLE: 1, CLOSED: 0 };
  const byLabel = new Map();
  for (const row of rows) {
    const prev = byLabel.get(row.label);
    if (!prev || (rank[row.state] || 0) > (rank[prev.state] || 0)) byLabel.set(row.label, row);
  }
  return [...byLabel.values()].slice(0, 8).map(({ closed, ...pill }) => pill);
}

// Worker rows for the notch (Coucou agent-parity pass + ADDENDUM-14 / OE-22):
// the agents Damar is connected to, projected from Core's own registries -
// NEVER from surface-local state. Three real sources:
// (1) Pandawa runs (Core's worker registry);
// (2) DAMAR gateway keys (external agents connected to OpenAI-compatible gateway);
// (3) Live MCP worker sessions bridged from the canonical daemon (/api/r9/mcp/workers).
// Disconnected MCP sessions stay visible briefly as 'disconnected' or drop out
// once aged out by the hub; no row is ever invented.
const WORKER_STATE = { ACCEPTED: 'waiting', RUNNING: 'running', COMPLETED: 'done', FAILED: 'failed', CANCELLED: 'done', OUTCOME_UNKNOWN: 'failed' };
const MCP_WORKER_STATE = { running: 'running', waiting: 'waiting', failed: 'failed', done: 'done', connected: 'connected', disconnected: 'disconnected' };
const WORKER_RANK = { running: 0, waiting: 1, failed: 2, done: 3, connected: 4, disconnected: 5 };
function projectWorkers(runs = [], gateway = null, privacy = 'redacted', now = Date.now(), mcpWorkers = null) {
  const rows = [];
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || typeof r !== 'object') continue;
    const state = WORKER_STATE[r.state];
    if (!state) continue;
    const updatedAt = Number.isSafeInteger(r.updatedAt) ? r.updatedAt : null;
    if ((state === 'done' || state === 'failed') && (updatedAt === null || now - updatedAt > 900000)) continue;
    const w = text(r.worker, 20);
    rows.push({ kind: 'pandawa', name: privacy === 'redacted' ? (w ? 'Pandawa ' + w.charAt(0).toUpperCase() + w.slice(1) : 'Pandawa') : 'Pekerja Damar',
      state, detail: privacy === 'redacted' ? text(r.model, 60) : null, at: updatedAt });
  }
  if (mcpWorkers && mcpWorkers.available === true && Array.isArray(mcpWorkers.sessions)) {
    for (const s of mcpWorkers.sessions) {
      if (!s || typeof s !== 'object') continue;
      const state = MCP_WORKER_STATE[s.state];
      if (!state) continue;
      const lastSeenAt = Number.isSafeInteger(s.lastSeenAt) ? s.lastSeenAt : null;
      if (state === 'disconnected' && (lastSeenAt === null || now - lastSeenAt > 300000)) continue;
      rows.push({
        kind: 'mcp',
        sessionId: text(s.sessionId, 80),
        harness: text(s.harness, 32) || 'generic',
        name: privacy === 'redacted' ? (text(s.clientName, 60) || 'Worker MCP') : 'Worker MCP',
        state,
        detail: privacy === 'redacted' ? text(s.detail, 80) : null,
        unreadNotifications: Number.isSafeInteger(s.unreadNotifications) ? s.unreadNotifications : 0,
        pendingDelegations: Number.isSafeInteger(s.pendingDelegations) ? s.pendingDelegations : 0,
        at: lastSeenAt,
      });
    }
  }
  if (gateway && gateway.settings?.enabled === true && Array.isArray(gateway.keys)) {
    for (const k of gateway.keys) {
      if (!k || k.revokedAt) continue;
      const requests = Number.isSafeInteger(k.usage?.requests) ? k.usage.requests : 0;
      rows.push({ kind: 'gateway', name: privacy === 'redacted' ? (text(k.label, 40) || 'Agen gateway') : 'Agen terhubung',
        state: 'connected', detail: requests > 0 ? requests + ' permintaan' : null,
        at: typeof k.usage?.lastUsed === 'string' ? Date.parse(k.usage.lastUsed) || null : null });
    }
  }
  rows.sort((a, b) => (WORKER_RANK[a.state] - WORKER_RANK[b.state]) || ((b.at || 0) - (a.at || 0)));
  return rows.slice(0, 8);
}

function projectWorkerNotifications(mcpWorkers = null, privacy = 'redacted') {
  if (!mcpWorkers || mcpWorkers.available !== true || !Array.isArray(mcpWorkers.notifications)) return [];
  return mcpWorkers.notifications.slice(0, 12).map(n => ({
    id: text(n.id, 64),
    sessionId: text(n.sessionId, 80),
    harness: text(n.harness, 32) || 'generic',
    clientName: privacy === 'redacted' ? (text(n.clientName, 60) || 'Worker MCP') : 'Worker MCP',
    kind: text(n.kind, 24) || 'info',
    title: privacy === 'redacted' ? text(n.title, 100) : 'Notifikasi worker',
    message: privacy === 'redacted' ? text(n.message, 200) : null,
    tier: 'T5',
    at: Number.isSafeInteger(n.at) ? n.at : null,
    read: n.read === true,
  }));
}

// Damar Cyber for the Presence portal (F9): Werkudara's patrol record from
// Core's durable Pandawa registry plus the DCD posture the Core read from
// the canonical daemon. Allowlisted display fields only; a category with no
// real records stays an empty list here and an honest empty state on the
// surface. The DCD block carries the daemon's own availability verdict, so
// an unreachable projection is shown as such, never as "no incidents".
function projectCyber(c) {
  if (!c || typeof c !== 'object') return null;
  const runRow = r => ({ state: text(r.state, 20), task: text(r.task, 300), outputPreview: text(r.outputPreview, 240),
    error: text(r.error, 120), provider: text(r.provider, 40), model: text(r.model, 60),
    engine: text(r.engine, 16) || null, modelSource: text(r.modelSource, 16) || null, llmError: text(r.llmError, 80) || null,
    source: text(r.source, 24) || null,
    createdAt: Number.isSafeInteger(r.createdAt) ? r.createdAt : null, updatedAt: Number.isSafeInteger(r.updatedAt) ? r.updatedAt : null });
  const wk = c.werkudara && typeof c.werkudara === 'object' ? c.werkudara : {};
  const d = c.dcd && typeof c.dcd === 'object' ? c.dcd : { available: false, reason: 'BINDING_TIDAK_TERSEDIA' };
  const dcd = d.available === true
    ? { available: true, engine: text(d.engine, 20) || 'dcd',
        counts: { total: Number.isSafeInteger(d.counts?.total) ? d.counts.total : 0, active: Number.isSafeInteger(d.counts?.active) ? d.counts.active : 0 },
        incidents: (Array.isArray(d.incidents) ? d.incidents : []).slice(0, 8).map(i => ({ state: text(i.state, 40), riskLevel: text(i.riskLevel, 20),
          sourceKind: text(i.sourceKind, 40), summary: text(i.summary, 300), createdAt: Number.isSafeInteger(i.createdAt) ? i.createdAt : null })),
        notifications: (Array.isArray(d.notifications) ? d.notifications : []).slice(0, 8).map(n => ({ state: text(n.state, 40), severity: text(n.severity, 20),
          summary: text(n.summary, 300), occurredAt: Number.isSafeInteger(n.occurredAt) ? n.occurredAt : null })),
        generatedAt: Number.isSafeInteger(d.generatedAt) ? d.generatedAt : null }
    : { available: false, reason: text(d.reason, 40) || 'DAEMON_TIDAK_TERJANGKAU' };
  const latestRow = r => (r && typeof r === 'object' ? runRow(r) : null);
  return {
    werkudara: { totalRuns: Number.isSafeInteger(wk.totalRuns) ? wk.totalRuns : 0,
      completed: Number.isSafeInteger(wk.completed) ? wk.completed : 0,
      failed: Number.isSafeInteger(wk.failed) ? wk.failed : 0,
      lastRunAt: Number.isSafeInteger(wk.lastRunAt) ? wk.lastRunAt : null,
      runs: (Array.isArray(wk.runs) ? wk.runs : []).slice(0, 8).map(runRow) },
    patroli: (Array.isArray(c.patroli) ? c.patroli : []).slice(0, 6).map(r => ({ ...runRow(r), kind: text(r.kind, 12) })),
    patroliTerbaru: { sistem: latestRow(c.patroliTerbaru?.sistem), jaringan: latestRow(c.patroliTerbaru?.jaringan), umum: latestRow(c.patroliTerbaru?.umum) },
    modePatroli: text(c.modePatroli, 24) || 'atas-permintaan',
    jadwalPatroli: c.jadwalPatroli && typeof c.jadwalPatroli === 'object' ? {
      sistemMenit: Number.isSafeInteger(c.jadwalPatroli.sistemMenit) ? c.jadwalPatroli.sistemMenit : null,
      jaringanMenit: Number.isSafeInteger(c.jadwalPatroli.jaringanMenit) ? c.jadwalPatroli.jaringanMenit : null } : null,
    dcd,
    generatedAt: Number.isSafeInteger(c.generatedAt) ? c.generatedAt : null,
  };
}

// Otomasi for the Presence portal (F10): the daemon brief service's real
// state (config enabled/time, scheduler running, last processed day) plus
// its recent brief outcomes from the daemon's telemetry buffer, read
// through the Core's Otomasi binding. Allowlisted display fields only;
// recipient identities never entered the projection (counts only). The
// block carries the daemon's own availability verdict, so an unreachable
// projection is shown as such, never as "no automation".
function projectOtomasi(o) {
  if (!o || typeof o !== 'object') return null;
  if (o.available !== true) return { available: false, reason: text(o.reason, 40) || 'DAEMON_TIDAK_TERJANGKAU' };
  const st = o.status && typeof o.status === 'object' ? o.status : {};
  return {
    available: true,
    status: { enabled: st.enabled === true, time: text(st.time, 5), lastSent: text(st.lastSent, 10), running: st.running === true },
    briefs: (Array.isArray(o.briefs) ? o.briefs : []).slice(0, 6).map(b => ({ at: Number.isSafeInteger(b.at) ? b.at : null,
      outcome: text(b.outcome, 40) || 'UNKNOWN', recipients: Number.isSafeInteger(b.recipients) ? b.recipients : 0,
      chars: Number.isSafeInteger(b.chars) ? b.chars : null })),
    generatedAt: Number.isSafeInteger(o.generatedAt) ? o.generatedAt : null,
  };
}

// Missions for the Presence portal (Owner 2026-11-28, bind-or-dark): the
// desktop Core has no separate mission registry - a mission on this surface
// IS a Pandawa run in Core's durable run registry, the same registry the
// notch worker rows and the Cyber patrol view read (Werkudara patrol runs
// are runs in it too). This projection shapes that registry for the
// Missions surface: runs still in flight, runs that recently landed, the
// approvals waiting at the Gate, Pandawa discussions still open (newest
// activity event per discussion), and Mata Dewa alert deliveries (the same
// records the Mata Dewa projection serves). Nothing is synthesized: a
// category with no real records stays empty and the surface rests calm.
// Pandawa task text and output previews are user content and never cross
// into this projection - worker, state, model and times only.
const TERMINAL_RUN_STATES = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN']);
const MISSION_RECENT_MS = 30 * 60 * 1000;
function projectMissions(core, privacy = 'redacted', now = Date.now()) {
  if (!core || core.reachable !== true) return null;
  const runs = Array.isArray(core.runs) ? core.runs : [];
  const intOrNull = v => (Number.isSafeInteger(v) ? v : null);
  const nameOf = r => { const w = text(r.worker, 20); return privacy === 'redacted' ? (w ? 'Pandawa ' + w.charAt(0).toUpperCase() + w.slice(1) : 'Pandawa') : 'Pekerja Damar'; };
  const baseRow = r => ({ id: text(r.runId, 40), worker: text(r.worker, 20), name: nameOf(r),
    model: privacy === 'redacted' ? text(r.model, 60) : null,
    createdAt: intOrNull(r.createdAt), updatedAt: intOrNull(r.updatedAt) });
  const active = runs.filter(r => r && typeof r === 'object' && !TERMINAL_RUN_STATES.has(r.state))
    .map(r => ({ ...baseRow(r), phase: r.state === 'RUNNING' ? 'RUNNING' : 'ACCEPTED' }));
  const recent = runs.filter(r => r && typeof r === 'object' && TERMINAL_RUN_STATES.has(r.state) && intOrNull(r.updatedAt) !== null && now - r.updatedAt <= MISSION_RECENT_MS)
    .map(r => ({ ...baseRow(r), state: r.state, error: privacy === 'redacted' ? text(r.error, 120) : null }))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 6);
  const o = core.lifecycle?.outstanding || {};
  const n = k => (Number.isSafeInteger(o[k]) && o[k] >= 0 ? o[k] : 0);
  const byDiscussion = new Map();
  for (const a of Array.isArray(core.activity) ? core.activity : []) {
    if (!a || a.kind !== 'discussion' || typeof a.discussionId !== 'string') continue;
    const prev = byDiscussion.get(a.discussionId);
    if (!prev || (a.seq || 0) >= (prev.seq || 0)) byDiscussion.set(a.discussionId, a);
  }
  const discussionsFromActivity = [...byDiscussion.values()]
    .filter(a => !TERMINAL_RUN_STATES.has(a.state))
    .map(a => ({ id: text(a.discussionId, 60), round: intOrNull(a.round), of: intOrNull(a.of), state: text(a.state, 20) }))
    .slice(-3).reverse();
  const detailedDiscs = Array.isArray(core.councilDiscussions) ? core.councilDiscussions : [];
  const discussions = detailedDiscs.length ? detailedDiscs.map(d => {
    const evs = Array.isArray(d.events) ? d.events : [];
    const messages = privacy === 'redacted' ? evs.filter(e => ['message', 'interjection', 'chair_challenge', 'chair_return', 'tool_step', 'owner', 'synthesis'].includes(e.type)).slice(-50).map(e => {
      const speaker = e.type === 'owner'
        ? 'user'
        : ((e.type === 'synthesis' || e.type === 'chair_challenge' || e.type === 'chair_return') ? 'damar' : (text(e.member, 24) || 'damar'));
      const tag = e.type === 'interjection'
        ? `SELAAN OTONOM · ${(text(e.memberRole, 34) || 'PANDAWA').toUpperCase()}`
        : (e.type === 'chair_challenge'
          ? 'TANTANGAN KETUA DAMAR'
          : (e.type === 'chair_return'
            ? 'DIKEMBALIKAN KETUA · WAJIB BUKTI'
            : (e.type === 'tool_step'
              ? `RISET TOOL · ${text(e.tool, 40) || 'TOOL'}`
              : (e.type === 'synthesis'
                ? 'KEPUTUSAN DAMAR'
                : (e.type === 'owner'
                  ? 'INTERVENSI OWNER'
                  : (e.turnKind === 'rebuttal'
                    ? `SANGGAHAN · MENANGGAPI ${(text(e.targetMember, 24) || 'LAWAN').toUpperCase()}`
                    : (e.turnKind === 'opening' ? 'POSISI PEMBUKA' : 'DISKUSI PANDAWA')))))));
      const bodyText = e.type === 'chair_return'
        ? (text(e.text, 600) || `Ketua Damar mengembalikan giliran ${text(e.targetMember || e.member, 24) || 'anggota'} untuk dilengkapi bukti/argumen baru (${text(e.reason, 40) || 'SUBSTANCE_REQUIRED'}).`)
        : (text(e.summary || e.text || '', 600) || '');
      return {
        speaker,
        speakerName: text(e.memberName, 40) || null,
        speakerRole: text(e.memberRole, 80) || null,
        turnKind: text(e.turnKind || e.type, 24) || 'message',
        interruptedBy: e.type === 'interjection' ? (text(e.targetMember, 24) || 'damar') : null,
        targetMember: text(e.targetMember, 24) || null,
        tag,
        text: bodyText,
        evidence: e.type === 'tool_step'
          ? `Tool: ${text(e.tool, 40) || '-'} (${e.ok ? 'OK' : 'GAGAL'})`
          : (e.memberRole ? text(`Peran: ${e.memberRole}`, 140) : (d.topic ? text('Topik: ' + d.topic, 140) : null)),
        round: intOrNull(e.round) || intOrNull(d.round) || 1,
        at: intOrNull(e.t) || intOrNull(d.updatedAt),
      };
    }) : [];
    return {
      id: text(d.discussionId, 60),
      topic: privacy === 'redacted' ? text(d.topic, 200) : null,
      round: intOrNull(d.round),
      of: intOrNull(d.maxRounds),
      state: text(d.state, 20),
      autonomous: d.autonomous === true,
      caseId: text(d.caseId, 60),
      updatedAt: intOrNull(d.updatedAt),
      messages,
    };
  }) : discussionsFromActivity;
  const cases = Array.isArray(core.councilCases?.cases) ? core.councilCases.cases.slice(0, 24).map(c => ({
    id: text(c.id, 60),
    source: text(c.source, 40),
    domain: text(c.domain, 60),
    severity: text(c.severity, 20),
    title: text(c.title, 140),
    trigger: privacy === 'redacted' ? text(c.trigger, 300) : null,
    actor: text(c.actor, 30),
    at: intOrNull(c.at),
    discussed: c.discussed === true,
  })) : [];
  const pendingProps = Array.isArray(core.councilProposals?.pending) ? core.councilProposals.pending : [];
  const firstPending = pendingProps[0] || null;
  const projectProposal = firstPending ? {
    id: text(firstPending.proposalId, 60),
    discussionId: text(firstPending.discussionId, 60),
    title: text(firstPending.title, 160),
    domain: text(firstPending.domain, 60),
    trigger: text(firstPending.trigger, 360),
    mission: text(firstPending.mission, 800),
    basis: text(firstPending.basis, 600),
    dissent: text(firstPending.dissent, 400),
    suggestedRoot: text(firstPending.suggestedRoot, 320),
    literature: Array.isArray(firstPending.literature) ? firstPending.literature.slice(0, 12).map(x => text(x, 220)).filter(Boolean) : [],
    hypotheses: Array.isArray(firstPending.hypotheses) ? firstPending.hypotheses.slice(0, 8).map(x => text(x, 260)).filter(Boolean) : [],
    packages: Array.isArray(firstPending.packages) ? firstPending.packages.slice(0, 5).map(p => ({
      agent: text(p.agent, 24),
      label: text(p.label, 80),
      detail: text(p.detail, 320),
    })) : [],
    dataRequirements: Array.isArray(firstPending.dataRequirements) ? firstPending.dataRequirements.slice(0, 8).map(x => text(x, 260)).filter(Boolean) : [],
    qualityGate: firstPending.qualityGate && typeof firstPending.qualityGate === 'object' ? {
      passed: firstPending.qualityGate.passed === true,
      consultedSourcesCount: intOrNull(firstPending.qualityGate.consultedSourcesCount) ?? 0,
      scientificHypothesesCount: intOrNull(firstPending.qualityGate.scientificHypothesesCount) ?? 0,
      deficiencies: Array.isArray(firstPending.qualityGate.deficiencies) ? firstPending.qualityGate.deficiencies.slice(0, 6).map(x => text(x, 260)).filter(Boolean) : [],
    } : null,
    status: text(firstPending.status, 30),
    at: intOrNull(firstPending.createdAt),
  } : null;
  const approvedProjects = Array.isArray(core.councilProjects?.projects) ? core.councilProjects.projects.slice(0, 32).map(p => ({
    projectId: text(p.projectId, 60),
    title: text(p.title, 160),
    domain: text(p.domain, 60),
    projectKind: text(p.projectKind, 20),
    targetDir: text(p.targetDir, 320),
    mission: text(p.mission, 600),
    status: text(p.status, 24),
    approvedAt: intOrNull(p.approvedAt),
  })) : [];
  const alerts = privacy === 'hidden' ? [] : (Array.isArray(core.mataDewa?.proactive?.recent) ? core.mataDewa.proactive.recent : []).slice(0, 4)
    .map(x => privacy === 'counts-only'
      ? { at: text(x.at, 30), severity: text(x.severity, 12), location: null, message: null }
      : { at: text(x.at, 30), severity: text(x.severity, 12), location: text(x.location, 60), message: text(x.message, 140) });
  return {
    active, recent, discussions, cases, alerts,
    projectProposal,
    approvedProjects,
    counts: { running: active.filter(r => r.phase === 'RUNNING').length, queued: active.filter(r => r.phase === 'ACCEPTED').length,
      activeTurns: n('activeTurns'), activeDiscussions: n('activeDiscussions'), pendingProposals: pendingProps.length },
    pendingApprovals: n('pendingPermissions'),
    asOf: core.asOf || null,
  };
}

// Now-playing for the music pill (Fase 3a): projected from the SMTC sense in core-host
// (core.media). Unavailable stays null - the notch shows no pill rather than a fake track.
// Artwork (the session's real SMTC thumbnail, a data URL from core-host) is only
// re-sent when the track identity changes; on repeats the field is omitted and
// the surface keeps the artwork it already shows (the string is heavy).
let lastArtKey = null;
function projectMedia(media) {
  if (!media || media.available !== true) { lastArtKey = null; return null; }
  const status = text(media.status, 20) || 'Unknown';
  const artKey = [media.title, media.artist, media.sourceApp].join('|');
  const artChanged = artKey !== lastArtKey;
  if (artChanged) lastArtKey = artKey;
  return { title: text(media.title, 120), artist: text(media.artist, 80), sourceApp: text(media.sourceApp, 60),
    status, playing: status === 'Playing',
    positionSec: Number.isFinite(media.positionSec) ? media.positionSec : 0,
    durationSec: Number.isFinite(media.durationSec) ? media.durationSec : 0,
    ...(artChanged ? { artwork: typeof media.artwork === 'string' && media.artwork.length < 600000 ? media.artwork : '' } : {}) };
}

// One status line for the notch (counts only, no user content).
function statusLine(p) {
  if (!p || p.status === 'UNKNOWN') return 'DAMAR Core status belum diketahui, data telat';
  if (p.status !== 'CONNECTED') return 'DAMAR Core not connected';
  const a = p.presence.activity, parts = ['Core ' + p.presence.lifecycle];
  if (a.pendingPermissions) parts.push(`${a.pendingPermissions} permission waiting · answer in CLI`);
  if (a.activeTurns) parts.push(`${a.activeTurns} turn${a.activeTurns === 1 ? '' : 's'} running`);
  if (a.activePandawaRuns) parts.push(`${a.activePandawaRuns} Pandawa run${a.activePandawaRuns === 1 ? '' : 's'}`);
  if (parts.length === 1) parts.push('idle');
  return parts.join(' · ');
}

// The newest still-pending permission from Core's redacted activity feed (no answer and its turn not final).
// `allowable`: since the Owner ruling of 2026-11-28 the full decision set is
// offered wherever the request is presented with its key points; the
// Authority Gate remains the enforcing layer server-side.
function pendingPermission(activity = []) {
  const answered = new Set(), ended = new Set();
  for (const a of activity) { if (a.kind === 'permission_answer') answered.add(a.permissionId); if (a.kind === 'final') ended.add(a.turnId); }
  const open = activity.filter(a => a.kind === 'permission' && !answered.has(a.permissionId) && !ended.has(a.turnId));
  const p = open[open.length - 1];
  if (!p) return null;
  return { turnId: p.turnId, permissionId: p.permissionId, tool: text(p.tool, 40), file: text(p.file, 120),
    detail: text(p.detail, 140),
    added: Number.isSafeInteger(p.added) ? p.added : null, removed: Number.isSafeInteger(p.removed) ? p.removed : null,
    // Owner ruling 2026-11-28: wherever a request is presented WITH its key
    // points (tool, file or command detail), the full decision set is offered
    // (once / session / deny). The Authority Gate still enforces server-side.
    allowable: true };
}
// Renderer copy of activity rows: allowlisted fields only (the feed is already redacted for the requester role).
const int = v => (Number.isSafeInteger(v) ? v : null);
const activityRow = a => ({ seq: a.seq, turnId: text(a.turnId, 60), kind: text(a.kind, 20), file: text(a.file, 120), added: int(a.added),
  removed: int(a.removed), status: text(a.status, 20), at: a.at ?? null,
  // Real Core tool/model/memory-ID metadata for live graph pulse (strictly redacted: no prompts, args, or memory text).
  ...(a.tool ? { tool: text(a.tool, 80) } : {}),
  ...(a.provider ? { provider: text(a.provider, 40) } : {}),
  ...(a.model ? { model: text(a.model, 80) } : {}),
  ...(Array.isArray(a.memoryIds) && a.memoryIds.length ? { memoryIds: a.memoryIds.map(Number).filter(Number.isSafeInteger).slice(0, 24) } : {}),
  // Mata Dewa watchlist alert: source + label ("<camera> · watchlist match"); the plate (detail) is owner-only and never copied.
  ...(a.kind === 'alert' ? { source: text(a.source, 20), label: text(a.label, 80) } : {}),
  // Pandawa discussion progress: ids/round/state only, never text.
  ...(a.kind === 'discussion' ? { discussionId: text(a.discussionId, 60), round: int(a.round), of: int(a.of), state: text(a.state, 20) } : {}) });
// Rows the notch may show under presence.notificationPrivacy: 'hidden' drops alerts, 'counts-only' strips their label.
function activityRows(activity = [], privacy = 'redacted') {
  return activity.map(activityRow).filter(a => !(a.kind === 'alert' && privacy === 'hidden'))
    .map(a => (a.kind === 'alert' && privacy === 'counts-only' ? { ...a, label: null } : a));
}

module.exports = { project, statusLine, pendingPermission, activityRow, activityRows, projectSessionPills, projectMedia, projectWorkers, projectWorkerNotifications, projectCyber, projectOtomasi, projectMissions, PRIVACY };
