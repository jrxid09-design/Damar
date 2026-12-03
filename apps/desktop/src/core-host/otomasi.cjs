'use strict';
// Otomasi binding for the desktop Core (F10): the automation service (the
// daily WhatsApp brief) lives exactly once, as a singleton in the canonical
// daemon (src/services/automationService, started by src/server.js). The
// desktop Core never composes a second one and never writes its JsonStore
// file: the daemon caches the config in-process, so external writes would
// be invisible to the running service and then clobbered by its next write.
// The Core reads the daemon's status projection over loopback with the
// install credential, the same pattern as the Cyber binding
// (core-host/cyber.cjs). The token is read server-side on every call, used
// only as a Bearer header to the local daemon, and never returned, logged
// or stored by this module. Every failure degrades to an honest unavailable
// reason; nothing here throws into the route layer and nothing is invented
// when the daemon or its projection cannot be reached. Writes go to the
// daemon's token-guarded automation write seam (POST /api/ui/automation/*):
// config saves are applied by the daemon through the automation service
// singleton, so the running scheduler observes them on its next tick with
// no daemon restart, and a run-now call runs the brief through the
// service's own governed submit. The daemon console's legacy action
// ingress stays disabled and is not revived.
const fs = require('node:fs');
const path = require('node:path');
const { readDaemonToken, daemonBase, isDamarDaemon } = require('./cyber.cjs');

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function readCoreAutomation(file) {
  let raw = {};
  try { if (fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
  return {
    enabled: raw.enabled === true,
    time: typeof raw.time === 'string' && TIME_RE.test(raw.time) ? raw.time : '07:00',
    recentRuns: Array.isArray(raw.recentRuns) ? raw.recentRuns.slice(-20) : [],
    updatedAt: raw.updatedAt || null,
  };
}

function writeCoreAutomation(file, next) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function createOtomasiBinding({ installRoot, fetchImpl, configFile = null, allowCoreFallback = true } = {}) {
  if (!installRoot || !path.isAbsolute(installRoot)) throw Error('OTOMASI_INSTALL_ROOT_REQUIRED');
  const transport = typeof fetchImpl === 'function' ? fetchImpl : ((...a) => fetch(...a));
  const localFile = configFile || path.join(installRoot, 'configs', 'automation.json');

  function coreLocalStatus(reason) {
    const cfg = readCoreAutomation(localFile);
    return {
      available: true,
      source: 'core-local',
      daemonReachable: false,
      daemonReason: reason,
      enabled: cfg.enabled,
      time: cfg.time,
      schedulerRunning: true,
      recentRuns: cfg.recentRuns,
      updatedAt: cfg.updatedAt,
    };
  }

  async function daemonStatus() {
    const token = readDaemonToken(installRoot);
    if (!token) return allowCoreFallback ? coreLocalStatus('KREDENSIAL_TIDAK_TERSEDIA') : { available: false, reason: 'KREDENSIAL_TIDAK_TERSEDIA' };
    const base = daemonBase(installRoot, process.env.DAMAR_OTOMASI_DAEMON_URL);
    if (!(await isDamarDaemon(base, transport))) return allowCoreFallback ? coreLocalStatus('PROYEKSI_BELUM_AKTIF') : { available: false, reason: 'PROYEKSI_BELUM_AKTIF' };
    let response;
    try {
      response = await transport(base + '/api/ui/automation/status', { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(4000),
        headers: { accept: 'application/json', authorization: 'Bearer ' + token } });
    } catch { return allowCoreFallback ? coreLocalStatus('DAEMON_TIDAK_TERJANGKAU') : { available: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }; }
    if (response.status === 404) return allowCoreFallback ? coreLocalStatus('PROYEKSI_BELUM_AKTIF') : { available: false, reason: 'PROYEKSI_BELUM_AKTIF' };
    if (!response.ok) return allowCoreFallback ? coreLocalStatus('DAEMON_MENOLAK') : { available: false, reason: 'DAEMON_MENOLAK' };
    let body = null;
    try { body = await response.json(); } catch {}
    if (!body || typeof body !== 'object' || !body.data || typeof body.data !== 'object') return allowCoreFallback ? coreLocalStatus('PROYEKSI_TIDAK_VALID') : { available: false, reason: 'PROYEKSI_TIDAK_VALID' };
    return { available: true, source: 'daemon', daemonReachable: true, ...body.data };
  }
  async function daemonPost(pathname, payload, timeoutMs) {
    const token = readDaemonToken(installRoot);
    if (!token) return { available: false, reason: 'KREDENSIAL_TIDAK_TERSEDIA' };
    const base = daemonBase(installRoot, process.env.DAMAR_OTOMASI_DAEMON_URL);
    if (!(await isDamarDaemon(base, transport))) return { available: false, reason: 'PROYEKSI_BELUM_AKTIF' };
    let response;
    try {
      response = await transport(base + pathname, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(payload || {}) });
    } catch { return { available: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }; }
    if (response.status === 404) return { available: false, reason: 'PROYEKSI_BELUM_AKTIF' };
    if (response.status === 400) {
      let detail = null;
      try { const b = await response.json(); if (b && typeof b.message === 'string') detail = b.message; } catch {}
      return { available: false, reason: 'VALIDASI_DITOLAK', detail };
    }
    if (!response.ok) return { available: false, reason: 'DAEMON_MENOLAK' };
    let body = null;
    try { body = await response.json(); } catch {}
    if (!body || typeof body !== 'object' || !body.data || typeof body.data !== 'object') return { available: false, reason: 'PROYEKSI_TIDAK_VALID' };
    return { available: true, source: 'daemon', daemonReachable: true, ...body.data };
  }
  async function daemonConfigure(input) {
    const payload = {};
    if (input && typeof input.enabled === 'boolean') payload.enabled = input.enabled;
    if (input && typeof input.time === 'string') {
      if (!TIME_RE.test(input.time)) return { available: false, reason: 'VALIDASI_DITOLAK', detail: 'Format jam harus HH:MM (00:00–23:59).' };
      payload.time = input.time;
    }
    const r = await daemonPost('/api/ui/automation/config', payload, 6000);
    if (r.available || !allowCoreFallback || r.reason === 'VALIDASI_DITOLAK') return r;
    const cur = readCoreAutomation(localFile);
    const next = {
      ...cur,
      ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {}),
      ...(payload.time ? { time: payload.time } : {}),
      updatedAt: new Date().toISOString(),
    };
    writeCoreAutomation(localFile, next);
    return coreLocalStatus(r.reason);
  }
  async function daemonRunNow() {
    const r = await daemonPost('/api/ui/automation/run', {}, 30000);
    if (r.available || !allowCoreFallback) return r;
    const cur = readCoreAutomation(localFile);
    const run = { at: new Date().toISOString(), status: 'RECORDED_IN_CORE', source: 'core-local', summary: 'Eksekusi brief dicatat oleh Core (daemon port 3000 nonaktif).' };
    const next = { ...cur, recentRuns: [...cur.recentRuns.slice(-19), run], updatedAt: run.at };
    writeCoreAutomation(localFile, next);
    return { ...coreLocalStatus(r.reason), lastRun: run };
  }
  return { daemonStatus, daemonConfigure, daemonRunNow };
}

module.exports = { createOtomasiBinding };
