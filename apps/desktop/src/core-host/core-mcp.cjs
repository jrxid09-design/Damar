'use strict';
// Core-owned Streamable HTTP JSON-RPC 2.0 MCP server (port 29623, route /mcp).
// Single source of truth for MCP worker sessions, T5 notifications, delegations,
// and persistent MCP bearer token stored in the main data root (never per-session).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function loadSrcModule(installRoot, relPath) {
  const candidates = [
    path.resolve(__dirname, '../../../../src', relPath),
    installRoot ? path.join(installRoot, 'src', relPath) : null,
  ].filter(Boolean);
  for (const p of candidates) {
    try { return require(p); } catch {}
  }
  throw Error('CORE_MCP_MODULE_NOT_FOUND:' + relPath);
}

function resolveTokenRoot({ dataRoot, scratch } = {}) {
  if (dataRoot && typeof dataRoot === 'string' && path.isAbsolute(dataRoot)) return path.resolve(dataRoot);
  if (scratch && typeof scratch === 'string' && path.isAbsolute(scratch)) return path.resolve(scratch);
  throw Error('CORE_MCP_DATA_ROOT_REQUIRED');
}

function ensurePersistentMcpToken({ dataRoot, scratch } = {}) {
  const root = resolveTokenRoot({ dataRoot, scratch });
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, 'mcp-token.json');
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed.token === 'string' && parsed.token.trim().length >= 32) {
        return { token: parsed.token.trim(), file, created: false };
      }
    }
  } catch {}
  const token = 'damar-mcp-' + crypto.randomBytes(24).toString('hex');
  const payload = JSON.stringify({ schemaVersion: 1, token, createdAt: new Date().toISOString() }, null, 2);
  const tmp = file + '.tmp.' + process.pid + '.' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, payload, { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch {
    try { fs.copyFileSync(tmp, file); } finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  return { token, file, created: true };
}

function sha256Buf(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest();
}

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

function extractBearerToken(req, url) {
  const auth = req.headers && typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  if (/^bearer\s+/i.test(auth)) {
    const val = auth.replace(/^bearer\s+/i, '').trim();
    if (val) return val;
  }
  const q = url && url.searchParams ? url.searchParams.get('token') : null;
  if (typeof q === 'string' && q.trim()) return q.trim();
  return null;
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const e = Error('BODY_TOO_LARGE');
        e.status = 413;
        reject(e);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        const e = Error('INVALID_JSON');
        e.status = 400;
        reject(e);
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function createCoreMcpServer({ dataRoot, scratch, port = 29623, installRoot, copyRoot, workerHub, activityJournal = null, manager = null } = {}) {
  const { token: persistentToken, file: tokenFile } = ensurePersistentMcpToken({ dataRoot, scratch });
  const { createMcpHandler } = loadSrcModule(installRoot, 'mcp/mcpHandler.js');
  const { createWorkerHub, ALLOWED_NOTIFICATION_KINDS, ALLOWED_DELEGATION_STATUSES } = loadSrcModule(installRoot, 'mcp/workerHub.js');

  let ToolRegistry = null;
  try {
    const mod = copyRoot ? require(path.join(copyRoot, 'src', 'core', 'tools')) : loadSrcModule(installRoot, 'core/tools');
    ToolRegistry = mod && mod.ToolRegistry ? mod.ToolRegistry : null;
  } catch { ToolRegistry = null; }

  let riskOf = () => false;
  try {
    const mod = copyRoot ? require(path.join(copyRoot, 'src', 'core', 'safety', 'riskCatalog')) : loadSrcModule(installRoot, 'core/safety/riskCatalog');
    if (mod && typeof mod.riskOf === 'function') riskOf = mod.riskOf;
  } catch {}

  let baseDisclosure = null;
  try {
    const mod = copyRoot ? require(path.join(copyRoot, 'src', 'ai', 'tools', 'Authorization')) : loadSrcModule(installRoot, 'ai/tools/Authorization');
    if (mod && typeof mod.disclosureFilter === 'function') baseDisclosure = mod.disclosureFilter;
  } catch {}

  const hub = workerHub || createWorkerHub();

  const WORKER_TOOL_DESCRIPTORS = Object.freeze([
    {
      id: 'damar.worker_notify',
      description: 'Kirim notifikasi status worker MCP (progress, done, needs_decision, error, info) ke Damar Notch sebagai sinyal T5 advisory.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ALLOWED_NOTIFICATION_KINDS },
          title: { type: 'string' },
          message: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['kind', 'message'],
      },
    },
    {
      id: 'damar.worker_poll_delegations',
      description: 'Ambil antrean tugas delegasi dari Damar yang ditujukan ke sesi worker MCP ini.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 20 },
        },
      },
    },
    {
      id: 'damar.assign_task',
      description: 'Tugaskan pekerjaan nyata ke Damar: tugas berjalan sebagai turn Damar sendiri di Core, mengikuti profil otoritas, gerbang izin, jaminan penyelesaian, dan pengawasan Werkudara. Mengembalikan taskId; ambil hasilnya dengan damar.task_result.',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Isi tugas untuk Damar, lengkap dan jelas.' },
          cwd: { type: 'string', description: 'Folder kerja opsional; bawaan ruang kerja manager.' },
          context: { type: 'string', description: 'Konteks tambahan opsional untuk tugas.' },
          fresh: { type: 'boolean', description: 'true = sesi CLI baru khusus tugas ini (isolasi riwayat); bawaan false.' },
          session: { type: 'string', description: 'Id sesi manager yang sudah ada untuk MELANJUTKAN percakapan yang sama (dari jawaban assign_task sebelumnya).' },
          expectArtifacts: { type: 'array', items: { type: 'string' }, description: 'Daftar berkas artefak yang wajib ada/berubah di workspace sesudah turn selesai (post-condition PRE-02 -> COMPLETED_NO_ARTIFACT bila absen).' },
        },
        required: ['task'],
      },
    },
    {
      id: 'damar.task_result',
      description: 'Ambil status dan hasil tugas dari damar.assign_task: RUNNING selama turn Damar berjalan, lalu status akhir beserta teks jawaban Damar.',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
        },
        required: ['taskId'],
      },
    },
    {
      id: 'damar.worker_report_delegation',
      description: 'Laporkan progres atau hasil delegasi tugas dari Damar (status: running, completed, failed, needs_decision).',
      parameters: {
        type: 'object',
        properties: {
          delegationId: { type: 'string' },
          status: { type: 'string', enum: ALLOWED_DELEGATION_STATUSES },
          summary: { type: 'string' },
          output: { type: 'string' },
          error: { type: 'string' },
        },
        required: ['delegationId', 'status'],
      },
    },
  ]);
  const WORKER_TOOL_IDS = new Set(WORKER_TOOL_DESCRIPTORS.map((t) => t.id));

  function executeWorkerTool(id, args, ctx) {
        if (WORKER_TOOL_IDS.has(id)) {
          const sid = ctx?.exec?.mcpSessionId || ctx?.exec?.sessionId || null;
          if (!sid) {
            const err = new Error('WORKER_SESSION_HEADER_REQUIRED: jalankan initialize dan kirim header Mcp-Session-Id.');
            err.code = 'WORKER_SESSION_HEADER_REQUIRED';
            throw err;
          }
          if (id === 'damar.worker_notify') {
            return hub.recordNotification({
              sessionId: sid,
              kind: args?.kind,
              title: args?.title,
              message: args?.message,
              detail: args?.detail ?? null,
            });
          }
          if (id === 'damar.worker_poll_delegations') {
            return hub.pollDelegations(sid, { limit: args?.limit });
          }
          if (id === 'damar.assign_task') {
            if (!manager) {
              const err = new Error('MANAGER_NOT_AVAILABLE: adapter Manager tidak terpasang di Core ini.');
              err.code = 'MANAGER_NOT_AVAILABLE';
              err.status = 503;
              throw err;
            }
            return manager.assignTask({ task: args?.task, cwd: args?.cwd ?? null, context: args?.context ?? null, requestedBy: sid, fresh: args?.fresh === true, session: typeof args?.session === 'string' ? args.session : null, ...(args?.expectArtifacts !== undefined ? { expectArtifacts: args.expectArtifacts } : {}) });
          }
          if (id === 'damar.task_result') {
            if (!manager) {
              const err = new Error('MANAGER_NOT_AVAILABLE: adapter Manager tidak terpasang di Core ini.');
              err.code = 'MANAGER_NOT_AVAILABLE';
              err.status = 503;
              throw err;
            }
            return manager.taskResult({ taskId: args?.taskId });
          }
          if (id === 'damar.worker_report_delegation') {
            return hub.reportDelegation({
              sessionId: sid,
              delegationId: args?.delegationId,
              status: args?.status,
              summary: args?.summary,
              output: args?.output ?? null,
              error: args?.error ?? null,
            });
          }
        }
        const err = new Error('LEGACY_ACTION_ROUTE_DISABLED: MCP tool execution requires worker channel or Manager adapter.');
        err.code = 'LEGACY_ACTION_ROUTE_DISABLED';
        err.status = 503;
        throw err;
  }

  const handler = createMcpHandler({
    disclosureFilter: (tools, exec) => {
      const keep = new Set();
      if (baseDisclosure) {
        try {
          for (const t of baseDisclosure(tools, exec)) keep.add(t.name);
        } catch {}
      }
      for (const t of tools) {
        const tid = t.name ?? t.id;
        if (WORKER_TOOL_IDS.has(tid)) keep.add(tid);
      }
      return tools.filter((t) => keep.has(t.name ?? t.id));
    },
    registry: {
      describe: () => [...(ToolRegistry ? ToolRegistry.describe() : []), ...WORKER_TOOL_DESCRIPTORS],
      has: (id) => (ToolRegistry ? ToolRegistry.has(id) : false) || WORKER_TOOL_IDS.has(id),
      execute: (id, args, ctx) => {
        const actor = (ctx && ctx.exec && (ctx.exec.mcpSessionId || ctx.exec.sessionId)) || null;
        try { const out = executeWorkerTool(id, args, ctx); try { if (activityJournal) activityJournal.record({ source: 'mcp', actor, kind: 'tool_call', tool: id, status: 'ok' }); } catch {} return out; }
        catch (e) { try { if (activityJournal) activityJournal.record({ source: 'mcp', actor, kind: 'tool_call', tool: id, status: 'error', error: (e && (e.code || e.message)) || String(e) }); } catch {} throw e; }
      },
    },
    isDestructive: (id) => !!riskOf(id),
    allowDestructive: process.env.DAMAR_MCP_ALLOW_DESTRUCTIVE === '1',
    onInitialize: (params, ctx) => {
      const registered = hub.registerSession({
        sessionId: ctx?.exec?.mcpSessionId || null,
        clientInfo: params?.clientInfo || null,
        protocolVersion: params?.protocolVersion || '2024-11-05',
        authRole: ctx?.exec?.role || 'user',
      });
      try { if (activityJournal) activityJournal.record({ source: 'mcp', actor: registered.sessionId || null, kind: 'session_start', sessionId: registered.sessionId || null, detail: (params?.clientInfo && (params.clientInfo.name || params.clientInfo.title)) || null }); } catch {}
      if (ctx?.exec) ctx.exec.mcpSessionId = registered.sessionId;
      return registered;
    },
    onActivity: (_method, ctx) => {
      if (ctx?.exec?.mcpSessionId) hub.touchSession(ctx.exec.mcpSessionId);
    },
  });

  function sendJson(res, status, obj, extraHeaders = {}) {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extraHeaders });
    res.end(JSON.stringify(obj));
  }

  async function handleHttp(req, res, url) {
    const remote = req.socket && req.socket.remoteAddress;
    const isLoopback = !remote || remote === '127.0.0.1' || remote === '::ffff:127.0.0.1' || remote === '::1';
    if (!isLoopback) {
      return sendJson(res, 403, { ok: false, error: 'LOOPBACK_ONLY' });
    }

    const supplied = extractBearerToken(req, url);
    if (!constantTimeEquals(supplied, persistentToken)) {
      const isRpc = url.pathname === '/mcp' && req.method === 'POST';
      return sendJson(
        res,
        401,
        isRpc
          ? { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'UNAUTHORIZED' } }
          : { ok: false, error: 'UNAUTHORIZED' },
        { 'www-authenticate': 'Bearer realm="damar-mcp"' }
      );
    }

    const headerSessionId = req.headers && typeof req.headers['mcp-session-id'] === 'string'
      ? req.headers['mcp-session-id'].trim().slice(0, 80)
      : null;

    const exec = {
      role: 'user',
      principal: 'mcp',
      channel: 'mcp',
      sessionId: headerSessionId || null,
      mcpSessionId: headerSessionId || null,
      source: 'core-mcp-persistent-token',
    };

    if (url.pathname === '/mcp/health') {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
      const snap = hub.snapshot();
      return sendJson(res, 200, {
        ok: true,
        server: 'damar-mcp',
        host: 'core',
        port,
        tools: handler.visibleTools(exec).length,
        destructive: process.env.DAMAR_MCP_ALLOW_DESTRUCTIVE === '1',
        workersConnected: snap.counts.connected,
      });
    }

    if (url.pathname === '/mcp') {
      if (req.method === 'DELETE') {
        if (!exec.mcpSessionId) return sendJson(res, 400, { ok: false, error: 'MCP_SESSION_ID_REQUIRED' });
        const disconnected = hub.disconnectSession(exec.mcpSessionId);
        return sendJson(res, 200, { ok: true, sessionId: exec.mcpSessionId, disconnected });
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
      }
      let payload;
      try {
        payload = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, e.status || 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: e.message || 'Parse error' },
        });
      }
      const out = await handler.handle(payload, { exec });
      const extra = exec.mcpSessionId ? { 'Mcp-Session-Id': exec.mcpSessionId } : {};
      if (out === null) {
        res.writeHead(202, { 'cache-control': 'no-store', ...extra });
        return res.end();
      }
      return sendJson(res, 200, out, extra);
    }

    return sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
  }

  return {
    hub,
    handler,
    handleHttp,
    token: () => persistentToken,
    tokenFile: () => tokenFile,
    endpoint: () => `http://127.0.0.1:${port}/mcp`,
    healthEndpoint: () => `http://127.0.0.1:${port}/mcp/health`,
    port,
  };
}

module.exports = {
  ensurePersistentMcpToken,
  createCoreMcpServer,
};
