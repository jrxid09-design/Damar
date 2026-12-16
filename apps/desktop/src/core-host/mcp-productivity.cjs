'use strict';
// Core-owned MCP Productivity binding (Workstream 2 + Temuan 1):
// Composes src/mcp/productivity inside Core so all read & write routes live under
// Owner-authenticated /api/r9/mcp/productivity/* (plus GET /api/v1/console/mcp/productivity/health -> 200),
// freeing Control from the retired daemon's 503 LEGACY_ACTION_ROUTE_DISABLED boundary.
// Supports local servers (filesystem grants, blender bridge, web) end-to-end with real MCP tool calls,
// and full OAuth2 client credential vault storage + connect/callback/disconnect for productivity services.

const path = require('node:path');
const fs = require('node:fs');

function createMcpProductivityBinding({ copyRoot, installRoot, dataDir, stateFile, fetch: fetchImpl } = {}) {
  const srcRoot = copyRoot ? path.join(copyRoot, 'src') : path.join(installRoot || process.cwd(), 'src');
  const prodMod = require(path.join(srcRoot, 'mcp', 'productivity', 'index.js'));

  const resolvedDataDir = dataDir || path.join(installRoot || process.cwd(), 'data', 'mcp-productivity');
  const resolvedStateFile = stateFile || path.join(resolvedDataDir, 'state.json');
  fs.mkdirSync(resolvedDataDir, { recursive: true });

  const suite = prodMod.createProductivitySuite({
    dataDir: resolvedDataDir,
    stateFile: resolvedStateFile,
    fetch: fetchImpl,
  });

  // Normalize server status shape so Control views/mcp-productivity.js gets flat fields
  // (connected, clientConfigured, account, grants, target, services) consistently.
  function formatStatus() {
    const raw = suite.connect.status();
    const servers = (raw.servers || []).map((s) => {
      const conn = s.connection || {};
      const services = Array.isArray(s.services)
        ? s.services.map((sv) => {
            const sid = typeof sv === 'string' ? sv : String(sv?.id || '');
            const dname = typeof sv === 'string'
              ? (sid.charAt(0).toUpperCase() + sid.slice(1))
              : (sv?.displayName || sv?.label || sid);
            return {
              id: sid,
              displayName: dname,
              enabled: s.servicesState ? s.servicesState[sid] !== false : (sv?.enabled !== false),
            };
          })
        : null;
      return {
        id: s.id,
        displayName: s.displayName,
        authType: s.authType,
        provider: s.provider || null,
        tools: s.tools || [],
        connected: conn.state === 'connected',
        clientConfigured: !!conn.clientConfigured,
        state: conn.state || 'ready',
        account: conn.account || null,
        scopes: conn.scopes || [],
        expiresAt: conn.expiresAt || null,
        grants: Array.isArray(conn.grants) ? conn.grants : undefined,
        target: conn.target || undefined,
        services,
      };
    });
    return {
      ok: true,
      vault: raw.vault,
      vaultNote: suite.vaultNote,
      servers,
    };
  }

  function healthSummary() {
    const st = formatStatus();
    const oauthServers = st.servers.filter((s) => s.authType === 'oauth2');
    const localServers = st.servers.filter((s) => s.authType !== 'oauth2');
    return {
      ok: true,
      status: 'READY',
      vault: st.vault,
      vaultNote: st.vaultNote,
      serversCount: st.servers.length,
      localReady: localServers.length,
      oauthTotal: oauthServers.length,
      oauthConfigured: oauthServers.filter((s) => s.clientConfigured).length,
      oauthConnected: oauthServers.filter((s) => s.connected).length,
    };
  }

  async function callServerTool(serverId, toolName, args = {}) {
    if (typeof toolName !== 'string' || !toolName.trim()) {
      const e = new Error('Nama tool wajib diisi.');
      e.code = 'TOOL_NAME_REQUIRED';
      e.status = 400;
      throw e;
    }
    const server = suite.createServer(serverId);
    const result = await server.callTool(toolName.trim(), args && typeof args === 'object' ? args : {});
    return { ok: true, serverId, tool: toolName.trim(), result };
  }

  async function handleR9(req, res, url, { who, json, body }) {
    if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
    const p = url.pathname;
    const readJson = async () => {
      if (typeof body === 'function') return await body(req);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      if (!chunks.length) return {};
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
    };

    try {
      // GET /api/r9/mcp/productivity
      if (req.method === 'GET' && p === '/api/r9/mcp/productivity') {
        return json(200, { success: true, data: formatStatus() });
      }
      // GET /api/r9/mcp/productivity/health
      if (req.method === 'GET' && p === '/api/r9/mcp/productivity/health') {
        return json(200, { success: true, data: healthSummary() });
      }
      // GET /api/r9/mcp/productivity/health/:id
      const mHealth = p.match(/^\/api\/r9\/mcp\/productivity\/health\/([a-z0-9-]+)$/);
      if (req.method === 'GET' && mHealth) {
        const sid = mHealth[1];
        if (sid === 'blender') {
          const data = await suite.connect.checkBlenderHealth();
          return json(200, { success: true, data });
        }
        const srv = formatStatus().servers.find((x) => x.id === sid);
        if (!srv) return json(404, { success: false, error: 'SERVER_UNKNOWN' });
        return json(200, {
          success: true,
          data: {
            ok: srv.authType !== 'oauth2' || srv.connected,
            id: srv.id,
            state: srv.state,
            grantsCount: Array.isArray(srv.grants) ? srv.grants.length : undefined,
          },
        });
      }
      // POST or DELETE /api/r9/mcp/productivity/client/:id
      const mClient = p.match(/^\/api\/r9\/mcp\/productivity\/client\/([a-z0-9-]+)$/);
      if (mClient && (req.method === 'POST' || req.method === 'DELETE')) {
        const sid = mClient[1];
        if (req.method === 'DELETE') {
          const data = suite.connect.forgetClientCredentials(sid);
          return json(200, { success: true, data });
        }
        const input = await readJson();
        if (input && input.forget === true) {
          const data = suite.connect.forgetClientCredentials(sid);
          return json(200, { success: true, data });
        }
        const data = suite.connect.saveClientCredentials(sid, {
          clientId: String(input?.clientId || '').trim(),
          clientSecret: String(input?.clientSecret || '').trim(),
          ...(input?.tenantId ? { tenantId: String(input.tenantId).trim() } : {}),
        });
        return json(200, { success: true, data });
      }
      // POST /api/r9/mcp/productivity/connect/:id
      const mConnect = p.match(/^\/api\/r9\/mcp\/productivity\/connect\/([a-z0-9-]+)$/);
      if (req.method === 'POST' && mConnect) {
        const sid = mConnect[1];
        const host = req.headers.host || '127.0.0.1';
        const redirectUri = 'http://' + host + '/oauth/mcp-productivity/' + sid + '/callback';
        const data = suite.connect.startConnect(sid, { redirectUri });
        return json(200, { success: true, data });
      }
      // POST /api/r9/mcp/productivity/disconnect/:id
      const mDisconnect = p.match(/^\/api\/r9\/mcp\/productivity\/disconnect\/([a-z0-9-]+)$/);
      if (req.method === 'POST' && mDisconnect) {
        const data = await suite.connect.disconnect(mDisconnect[1]);
        return json(200, { success: true, data });
      }
      // POST /api/r9/mcp/productivity/services/:id
      const mServices = p.match(/^\/api\/r9\/mcp\/productivity\/services\/([a-z0-9-]+)$/);
      if (req.method === 'POST' && mServices) {
        const input = await readJson();
        const sid = mServices[1];
        const server = suite.registry.SERVER_BY_ID.get(sid);
        if (!server) return json(404, { success: false, error: 'SERVER_UNKNOWN' });
        const current = suite.state.enabledServices(sid, server.services) || [];
        const nextSet = new Set(current);
        for (const [k, v] of Object.entries(input || {})) {
          if (v) nextSet.add(k);
          else nextSet.delete(k);
        }
        const data = suite.connect.setServices(sid, [...nextSet]);
        return json(200, { success: true, data });
      }
      // POST /api/r9/mcp/productivity/filesystem/grants
      if (req.method === 'POST' && p === '/api/r9/mcp/productivity/filesystem/grants') {
        const input = await readJson();
        const grants = Array.isArray(input?.grants) ? input.grants : [];
        const data = suite.connect.setFilesystemGrants(grants);
        return json(200, { success: true, data });
      }
      // POST /api/r9/mcp/productivity/blender/target
      if (req.method === 'POST' && p === '/api/r9/mcp/productivity/blender/target') {
        const input = await readJson();
        const data = suite.connect.setBlenderTarget({
          host: input?.host,
          port: input?.port,
        });
        return json(200, { success: true, data });
      }
      // POST /api/r9/mcp/productivity/seed
      if (req.method === 'POST' && p === '/api/r9/mcp/productivity/seed') {
        const seeded = prodMod.seedMcpConfig({ repoRoot: installRoot || process.cwd() });
        return json(200, { success: true, data: { seeded } });
      }
      // POST /api/r9/mcp/productivity/call/:id — execute a real MCP productivity tool
      const mCall = p.match(/^\/api\/r9\/mcp\/productivity\/call\/([a-z0-9-]+)$/);
      if (req.method === 'POST' && mCall) {
        const input = await readJson();
        const data = await callServerTool(mCall[1], input?.tool || input?.name, input?.arguments || input?.args || {});
        return json(200, { success: true, data });
      }
      return json(404, { success: false, error: 'NOT_FOUND' });
    } catch (e) {
      const status = e.status || (e.code === 'SERVER_UNKNOWN' ? 404 : e.code === 'CLIENT_NOT_CONFIGURED' || e.code === 'PATH_NOT_GRANTED' ? 400 : 400);
      return json(status, { success: false, error: e.code || e.message || 'MCP_PRODUCTIVITY_ERROR', message: e.message });
    }
  }

  async function handleCallbackHttp(req, res, url, serverId) {
    const q = url.searchParams;
    let ok = false;
    let msg = '';
    try {
      await suite.connect.handleCallback({
        code: q.get('code') || undefined,
        state: q.get('state') || undefined,
        error: q.get('error') || undefined,
      });
      ok = true;
      msg = 'Terhubung. Layanan produktivitas ' + serverId + ' sekarang aktif di DAMAR. Kembali ke Control Dashboard.';
    } catch (e) {
      msg = 'Otorisasi ' + serverId + ' tidak selesai (' + (e.code || e.message || 'FAILED') + '). Kembali ke Control Dashboard.';
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset="utf-8"><title>DAMAR MCP OAuth</title><body style="font-family:system-ui;background:#0b0b0d;color:#e8e3d8;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center;max-width:420px;padding:20px"><h2>DAMAR</h2><p>' + msg + '</p></div>');
    return { ok };
  }

  return {
    suite,
    formatStatus,
    healthSummary,
    callServerTool,
    handleR9,
    handleCallbackHttp,
  };
}

module.exports = { createMcpProductivityBinding };
