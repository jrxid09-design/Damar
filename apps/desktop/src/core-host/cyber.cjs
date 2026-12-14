'use strict';
// Damar Cyber binding for the desktop Core (F9): the DCD detection engine
// lives exactly once, composed in the canonical daemon (src/cyber via
// riProductionComposition; AUTHORITY_SOURCE_COUNT = 1). The desktop Core
// never composes a second engine; it reads the daemon's posture projection
// over loopback with the install credential, the same pattern the CLI uses
// (src/cli/client.js readTokenFromInstall reads <install>/.env). The token
// is read server-side on every call, used only as a Bearer header to the
// local daemon, and never returned, logged or stored by this module.
// Every failure degrades to an honest unavailable reason; nothing here
// throws into the route layer and nothing is invented when the daemon or
// its projection cannot be reached.
const fs = require('node:fs'), path = require('node:path');

function readEnvValue(installRoot, key) {
  let raw;
  try { raw = fs.readFileSync(path.join(installRoot, '.env'), 'utf8'); } catch { return null; }
  for (const line of String(raw).split(/\r?\n/)) {
    const m = new RegExp('^\\s*' + key + '\\s*=\\s*(.*?)\\s*$').exec(line);
    if (!m) continue;
    let v = m[1];
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    if (v && v.length <= 512 && !/[\s\r\n]/.test(v)) return v;
    return null;
  }
  return null;
}
const readDaemonToken = installRoot => readEnvValue(installRoot, 'DAMAR_TOKEN');

// The daemon's loopback base URL: an explicit (loopback-validated) override, else the PORT the install's .env
// configures for the daemon (src/config/env.js reads the same file), else 3000.
function daemonBase(installRoot, override) {
  if (override) return String(override).replace(/\/+$/, '');
  const port = Number(readEnvValue(installRoot, 'PORT'));
  return 'http://127.0.0.1:' + (Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 3000);
}

// Identity check BEFORE the token is sent: the daemon's public root route (no credential) answers
// { success: true, message: 'Welcome to Damar', data: { status: 'online' } } (src/controllers/systemController.js).
// Any other listener on that port never receives DAMAR_TOKEN. This proves "a Damar daemon answers here", not a
// cryptographic identity; it stops the token going to an unrelated process that took the port.
async function isDamarDaemon(base, transport) {
  try {
    const r = await transport(base + '/', { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(2500), headers: { accept: 'application/json' } });
    if (!r.ok) return false;
    const b = await r.json();
    return !!b && b.success === true && b.message === 'Welcome to Damar' && b.data?.status === 'online';
  } catch { return false; }
}

function coreLocalCyberPosture(installRoot, reason) {
  let saved = null;
  try {
    const f = path.join(installRoot, 'data', 'cyber', 'posture.json');
    if (fs.existsSync(f)) saved = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {}
  return {
    available: true,
    source: 'core-local',
    daemonReachable: false,
    daemonReason: reason,
    posture: saved?.posture || 'NOMINAL',
    status: saved?.status || 'MONITORING',
    openIncidents: Number.isInteger(saved?.openIncidents) ? saved.openIncidents : 0,
    alerts: Array.isArray(saved?.alerts) ? saved.alerts.slice(0, 20) : [],
    lastPatrolAt: saved?.lastPatrolAt || null,
    asOf: new Date().toISOString(),
  };
}

function createCyberBinding({ installRoot, fetchImpl, allowCoreFallback = true } = {}) {
  if (!installRoot || !path.isAbsolute(installRoot)) throw Error('CYBER_INSTALL_ROOT_REQUIRED');
  const transport = typeof fetchImpl === 'function' ? fetchImpl : ((...a) => fetch(...a));
  const fallback = (reason) => allowCoreFallback ? coreLocalCyberPosture(installRoot, reason) : { available: false, reason };
  async function daemonPosture() {
    const token = readDaemonToken(installRoot);
    if (!token) return fallback('KREDENSIAL_TIDAK_TERSEDIA');
    const base = daemonBase(installRoot, process.env.DAMAR_CYBER_DAEMON_URL);
    if (!(await isDamarDaemon(base, transport))) return fallback('PROYEKSI_BELUM_AKTIF');
    let response;
    try {
      response = await transport(base + '/api/ui/cyber/posture', { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(4000),
        headers: { accept: 'application/json', authorization: 'Bearer ' + token } });
    } catch { return fallback('DAEMON_TIDAK_TERJANGKAU'); }
    if (response.status === 404) return fallback('PROYEKSI_BELUM_AKTIF');
    if (!response.ok) return fallback('DAEMON_MENOLAK');
    let body = null;
    try { body = await response.json(); } catch {}
    if (!body || typeof body !== 'object' || !body.data || typeof body.data !== 'object') return fallback('PROYEKSI_TIDAK_VALID');
    return { available: true, source: 'daemon', daemonReachable: true, ...body.data };
  }
  async function setPatrolEnabled(enabled) {
    const token = readDaemonToken(installRoot);
    if (!token) return { ok: false, reason: 'KREDENSIAL_TIDAK_TERSEDIA' };
    const base = daemonBase(installRoot, process.env.DAMAR_CYBER_DAEMON_URL);
    if (!(await isDamarDaemon(base, transport))) return { ok: false, reason: 'DAEMON_TIDAK_TERJANGKAU' };
    try {
      const r = await transport(base + '/api/ui/cyber/patrol', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000), headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ enabled: enabled === true }) });
      const b = await r.json().catch(() => null);
      return r.ok ? { ok: true, patrolLoop: b?.data?.patrolLoop || null } : { ok: false, reason: 'DAEMON_MENOLAK', status: r.status };
    } catch { return { ok: false, reason: 'DAEMON_TIDAK_TERJANGKAU' }; }
  }
  return { daemonPosture, setPatrolEnabled };
}

module.exports = { createCyberBinding, readDaemonToken, daemonBase, isDamarDaemon, coreLocalCyberPosture };
