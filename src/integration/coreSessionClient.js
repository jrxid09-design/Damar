'use strict';
/**
 * Core Session Client untuk daemon Damar (src/server.js) dan klien lokal:
 * membaca <dataRoot>/state/last-core.json, memuat kredensial sesi Core berjalan,
 * dan saat Core menjawab 401 (sesi Core berganti), otomatis me-resolve ulang
 * state/last-core.json dan mengulang panggilan sekali tanpa restart manual.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOKEN_RE = /^[A-Za-z0-9._~+\/=-]{16,4096}$/;

function resolveDataRoot(env = process.env) {
  if (env.DAMAR_DATA_ROOT && path.isAbsolute(env.DAMAR_DATA_ROOT)) {
    return path.resolve(env.DAMAR_DATA_ROOT);
  }
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'DAMAR');
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function resolveLastCoreSession({ dataRoot = null, env = process.env } = {}) {
  const root = dataRoot && path.isAbsolute(dataRoot) ? path.resolve(dataRoot) : resolveDataRoot(env);
  const lastCoreFile = path.join(root, 'state', 'last-core.json');
  const last = readJsonFile(lastCoreFile);
  const sessionDir = typeof last?.session === 'string' && path.isAbsolute(last.session) ? path.resolve(last.session) : null;
  if (!sessionDir) return null;

  const hostInfo = readJsonFile(path.join(sessionDir, 'core-host.json')) || readJsonFile(path.join(sessionDir, 'session.json'));
  const rawAddress = hostInfo?.address;
  if (typeof rawAddress !== 'string') return null;

  let parsedUrl;
  try { parsedUrl = new URL(rawAddress); } catch { return null; }
  if (parsedUrl.protocol !== 'http:' || parsedUrl.hostname !== '127.0.0.1' || !parsedUrl.port) {
    return null;
  }

  const creds = readJsonFile(path.join(sessionDir, 'credentials.json')) || {};
  const consoleCreds = readJsonFile(path.join(sessionDir, 'console-credentials.json')) || {};
  const owner = typeof creds.owner === 'string' && TOKEN_RE.test(creds.owner) ? creds.owner : null;
  const requester = typeof creds.requester === 'string' && TOKEN_RE.test(creds.requester) ? creds.requester : null;
  const consoleToken = typeof consoleCreds.console === 'string' && TOKEN_RE.test(consoleCreds.console) ? consoleCreds.console : null;
  if (!owner && !requester && !consoleToken) return null;

  return {
    sessionDir,
    address: `http://127.0.0.1:${parsedUrl.port}`,
    owner,
    requester,
    console: consoleToken,
  };
}

function createCoreSessionClient({ dataRoot = null, env = process.env, fetchImpl = null } = {}) {
  const transport = typeof fetchImpl === 'function' ? fetchImpl : ((...a) => fetch(...a));
  let cached = null;

  function resolve(forceRefresh = false) {
    if (!forceRefresh && cached) return cached;
    cached = resolveLastCoreSession({ dataRoot, env });
    return cached;
  }

  function invalidate() {
    cached = null;
  }

  async function doCall(session, route, { method, role, body, headers, timeoutMs }) {
    const token = role === 'console' ? session.console : role === 'requester' ? (session.requester || session.owner) : session.owner;
    if (!token) {
      return { ok: false, status: 401, error: 'CORE_CREDENTIAL_MISSING', data: null, sessionDir: session.sessionDir };
    }
    const reqHeaders = {
      accept: 'application/json',
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(headers || {}),
    };
    const response = await transport(session.address + route, {
      method,
      headers: reqHeaders,
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text().catch(() => '');
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    if (response.ok && parsed && parsed.success !== false) {
      return { ok: true, status: response.status, data: parsed.data ?? parsed, error: null, sessionDir: session.sessionDir };
    }
    return {
      ok: false,
      status: response.status,
      data: parsed?.data ?? null,
      error: parsed?.error || `HTTP_${response.status}`,
      sessionDir: session.sessionDir,
    };
  }

  async function request(route, { method = 'GET', role = 'owner', body = undefined, headers = null, timeoutMs = 8000 } = {}) {
    let session = resolve(false);
    if (!session) {
      return { ok: false, status: 503, error: 'CORE_SESSION_UNAVAILABLE', data: null, retried: false, sessionDir: null };
    }

    let first;
    try {
      first = await doCall(session, route, { method, role, body, headers, timeoutMs });
    } catch (err) {
      first = { ok: false, status: 0, error: err?.code || err?.message || 'CORE_UNREACHABLE', data: null, sessionDir: session.sessionDir };
    }

    if (first.status !== 401) {
      return { ...first, retried: false };
    }

    // 401 from Core: re-resolve state/last-core.json and retry once with the running session's credentials.
    invalidate();
    const fresh = resolve(true);
    if (!fresh) {
      return { ...first, retried: true };
    }
    try {
      const second = await doCall(fresh, route, { method, role, body, headers, timeoutMs });
      return { ...second, retried: true };
    } catch (err) {
      return { ok: false, status: 0, error: err?.code || err?.message || 'CORE_UNREACHABLE', data: null, retried: true, sessionDir: fresh.sessionDir };
    }
  }

  return { resolve, invalidate, request };
}

module.exports = {
  resolveDataRoot,
  resolveLastCoreSession,
  createCoreSessionClient,
};
