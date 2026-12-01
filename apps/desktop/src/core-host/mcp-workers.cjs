'use strict';
// MCP Workers binding for the desktop Core (ADDENDUM-14 / OE-22):
// The canonical MCP server (/mcp) and workerHub live once in the Damar daemon
// (AUTHORITY_SOURCE_COUNT = 1). The desktop Core reads the daemon's live MCP
// worker sessions, T5 notifications, and delegation queue over loopback using
// the install token, and forwards Owner-initiated delegations to the daemon's
// token-guarded seam (/api/ui/mcp/workers*). The token never leaves this process.
const path = require('node:path');
const { readDaemonToken, daemonBase, isDamarDaemon } = require('./cyber.cjs');

function createMcpWorkersBinding({ installRoot, fetchImpl } = {}) {
  if (!installRoot || !path.isAbsolute(installRoot)) throw Error('MCP_WORKERS_INSTALL_ROOT_REQUIRED');
  const transport = typeof fetchImpl === 'function' ? fetchImpl : ((...a) => fetch(...a));

  function resolveEndpoint() {
    const base = daemonBase(installRoot, process.env.DAMAR_MCP_DAEMON_URL);
    return { base, endpoint: base + '/mcp', healthEndpoint: base + '/mcp/health' };
  }

  async function daemonWorkers() {
    const { base, endpoint, healthEndpoint } = resolveEndpoint();
    const token = readDaemonToken(installRoot);
    if (!token) return { available: false, endpoint, healthEndpoint, reason: 'KREDENSIAL_TIDAK_TERSEDIA', sessions: [], notifications: [], delegations: [], agentBindings: [] };
    if (!(await isDamarDaemon(base, transport))) {
      return { available: false, endpoint, healthEndpoint, reason: 'DAEMON_TIDAK_TERJANGKAU', sessions: [], notifications: [], delegations: [], agentBindings: [] };
    }
    let response;
    try {
      response = await transport(base + '/api/ui/mcp/workers', {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
        headers: { accept: 'application/json', authorization: 'Bearer ' + token },
      });
    } catch {
      return { available: false, endpoint, healthEndpoint, reason: 'DAEMON_TIDAK_TERJANGKAU', sessions: [], notifications: [], delegations: [], agentBindings: [] };
    }
    if (response.status === 404) {
      return { available: false, endpoint, healthEndpoint, reason: 'PROYEKSI_BELUM_AKTIF', sessions: [], notifications: [], delegations: [], agentBindings: [] };
    }
    if (!response.ok) {
      return { available: false, endpoint, healthEndpoint, reason: 'DAEMON_MENOLAK', sessions: [], notifications: [], delegations: [], agentBindings: [] };
    }
    let body = null;
    try { body = await response.json(); } catch {}
    if (!body || typeof body !== 'object' || !body.data || typeof body.data !== 'object') {
      return { available: false, endpoint, healthEndpoint, reason: 'PROYEKSI_TIDAK_VALID', sessions: [], notifications: [], delegations: [], agentBindings: [] };
    }
    return { available: true, endpoint, healthEndpoint, ...body.data };
  }

  async function daemonPost(pathname, payload, timeoutMs = 6000) {
    const { base, endpoint, healthEndpoint } = resolveEndpoint();
    const token = readDaemonToken(installRoot);
    if (!token) return { available: false, endpoint, healthEndpoint, reason: 'KREDENSIAL_TIDAK_TERSEDIA' };
    if (!(await isDamarDaemon(base, transport))) return { available: false, endpoint, healthEndpoint, reason: 'DAEMON_TIDAK_TERJANGKAU' };
    let response;
    try {
      response = await transport(base + pathname, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(payload || {}),
      });
    } catch {
      return { available: false, endpoint, healthEndpoint, reason: 'DAEMON_TIDAK_TERJANGKAU' };
    }
    if (response.status === 404) return { available: false, endpoint, healthEndpoint, reason: 'PROYEKSI_BELUM_AKTIF' };
    if (response.status === 400) {
      let detail = null;
      let code = 'VALIDASI_DITOLAK';
      try {
        const b = await response.json();
        if (b && typeof b.message === 'string') detail = b.message;
        if (b && typeof b.code === 'string') code = b.code;
      } catch {}
      return { available: false, endpoint, healthEndpoint, reason: code, detail };
    }
    if (!response.ok) return { available: false, endpoint, healthEndpoint, reason: 'DAEMON_MENOLAK' };
    let body = null;
    try { body = await response.json(); } catch {}
    if (!body || typeof body !== 'object' || !body.data || typeof body.data !== 'object') {
      return { available: false, endpoint, healthEndpoint, reason: 'PROYEKSI_TIDAK_VALID' };
    }
    return { available: true, endpoint, healthEndpoint, ...body.data };
  }

  async function daemonDelegate(input) {
    const payload = {
      sessionId: typeof input?.sessionId === 'string' ? input.sessionId : '',
      task: typeof input?.task === 'string' ? input.task : '',
      context: input?.context ?? null,
      priority: typeof input?.priority === 'string' ? input.priority : 'normal',
      requestedBy: 'owner',
    };
    return daemonPost('/api/ui/mcp/workers/delegate', payload, 6000);
  }

  async function daemonAckNotifications(input) {
    const payload = {
      ids: Array.isArray(input?.ids) ? input.ids : null,
      sessionId: typeof input?.sessionId === 'string' ? input.sessionId : null,
    };
    return daemonPost('/api/ui/mcp/workers/notifications/ack', payload, 4000);
  }

  function loadCatalogModule() {
    const candidates = [
      path.resolve(__dirname, '../../../../src/mcp/harnessCatalog.js'),
      path.join(installRoot, 'src', 'mcp', 'harnessCatalog.js'),
    ];
    for (const p of candidates) {
      try { return require(p); } catch {}
    }
    throw Error('HARNESS_CATALOG_MODULE_NOT_FOUND');
  }

  async function harnessCatalog() {
    const workers = await daemonWorkers();
    const { resolveHarnessCatalog } = loadCatalogModule();
    const catalog = resolveHarnessCatalog({
      endpoint: workers.endpoint,
      sessions: workers.available === true && Array.isArray(workers.sessions) ? workers.sessions : [],
    });
    return {
      daemonAvailable: workers.available === true,
      daemonReason: workers.available === true ? null : (workers.reason || 'DAEMON_TIDAK_TERJANGKAU'),
      endpoint: catalog.endpoint,
      healthEndpoint: workers.healthEndpoint || null,
      schemaVersion: catalog.schemaVersion,
      totalEntries: catalog.totalEntries,
      entries: catalog.entries,
      sessions: Array.isArray(workers.sessions) ? workers.sessions : [],
      notifications: Array.isArray(workers.notifications) ? workers.notifications : [],
      delegations: Array.isArray(workers.delegations) ? workers.delegations : [],
    };
  }

  return { daemonWorkers, daemonDelegate, daemonAckNotifications, harnessCatalog, resolveEndpoint };
}

module.exports = { createMcpWorkersBinding };
