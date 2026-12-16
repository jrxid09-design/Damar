'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const { attachMcp } = require('../../../src/mcp');
const { getDefaultWorkerHub } = require('../../../src/mcp/workerHub');
const uiRouter = require('../../../src/routes/api/ui');
const { createMcpWorkersBinding } = require('../src/core-host/mcp-workers.cjs');
const { projectWorkers, projectWorkerNotifications } = require('../src/presence/projection.cjs');

test('ADDENDUM-14 / OE-22: rantai ujung-ke-ujung MCP client -> Core -> Notch (sesi, notifikasi T5, delegasi, disconnect)', async (t) => {
  const prevToken = process.env.DAMAR_TOKEN;
  const prevDaemonUrl = process.env.DAMAR_MCP_DAEMON_URL;
  const testToken = 'damar-window-c-test-token-9f8e7d6c5b4a';
  process.env.DAMAR_TOKEN = testToken;

  const tmpInstall = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-mcp-e2e-'));
  fs.writeFileSync(path.join(tmpInstall, '.env'), `DAMAR_TOKEN=${testToken}\n`, 'utf8');

  const app = express();
  app.use(express.json());
  app.get('/', (_req, res) => res.json({ success: true, message: 'Welcome to Damar', data: { status: 'online' } }));
  attachMcp(app, { workerHub: getDefaultWorkerHub() });
  app.use('/api/ui', uiRouter);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  process.env.DAMAR_MCP_DAEMON_URL = baseUrl;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpInstall, { recursive: true, force: true });
    if (prevToken === undefined) delete process.env.DAMAR_TOKEN; else process.env.DAMAR_TOKEN = prevToken;
    if (prevDaemonUrl === undefined) delete process.env.DAMAR_MCP_DAEMON_URL; else process.env.DAMAR_MCP_DAEMON_URL = prevDaemonUrl;
  });

  const binding = createMcpWorkersBinding({ installRoot: tmpInstall });
  const mcpHeaders = {
    authorization: 'Bearer ' + testToken,
    'content-type': 'application/json',
    accept: 'application/json',
  };

  // Langkah 1: Client MCP uji nyata connect via JSON-RPC 2.0 initialize
  const initRes = await fetch(baseUrl + '/mcp', {
    method: 'POST',
    headers: mcpHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'claude-code', version: '1.0.24' },
      },
    }),
  });
  assert.equal(initRes.status, 200);
  const sessionId = initRes.headers.get('mcp-session-id');
  assert.ok(sessionId && sessionId.startsWith('mcp-'), 'Server harus mengembalikan header Mcp-Session-Id');
  const initJson = await initRes.json();
  assert.equal(initJson.result.serverInfo.name, 'damar');

  const sessionHeaders = { ...mcpHeaders, 'mcp-session-id': sessionId };

  // Verifikasi tools/list mengekspos 3 tool kanal worker
  const listRes = await fetch(baseUrl + '/mcp', {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  const listJson = await listRes.json();
  const toolNames = listJson.result.tools.map((x) => x.name);
  assert.ok(toolNames.includes('damar.worker_notify'));
  assert.ok(toolNames.includes('damar.worker_poll_delegations'));
  assert.ok(toolNames.includes('damar.worker_report_delegation'));

  // Langkah 2: Sesi muncul di daftar worker Core & terbaca untuk Notch
  const coreWorkers1 = await binding.daemonWorkers();
  assert.equal(coreWorkers1.available, true);
  assert.equal(coreWorkers1.endpoint, baseUrl + '/mcp');
  const liveSession = coreWorkers1.sessions.find((s) => s.sessionId === sessionId);
  assert.ok(liveSession, 'Sesi MCP harus muncul di daftar worker Core');
  assert.equal(liveSession.harness, 'claude-code');
  assert.equal(liveSession.state, 'connected');

  const notchRows1 = projectWorkers([], null, 'redacted', Date.now(), coreWorkers1);
  const notchWorker1 = notchRows1.find((w) => w.kind === 'mcp' && w.sessionId === sessionId);
  assert.ok(notchWorker1, 'Sesi MCP harus terproyeksi ke data workers Notch');
  assert.equal(notchWorker1.harness, 'claude-code');
  assert.equal(notchWorker1.state, 'connected');

  // Langkah 3: Client MCP mengirim satu notifikasi uji -> masuk ke Core & data Notch (T5)
  const notifyRes = await fetch(baseUrl + '/mcp', {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'damar.worker_notify',
        arguments: {
          kind: 'progress',
          title: 'Audit rantai MCP',
          message: 'Menjalankan verifikasi koneksi worker uji.',
        },
      },
    }),
  });
  const notifyJson = await notifyRes.json();
  assert.ok(!notifyJson.result.isError, 'damar.worker_notify harus berhasil');
  const notifRecord = JSON.parse(notifyJson.result.content[0].text);
  assert.equal(notifRecord.tier, 'T5');
  assert.equal(notifRecord.corroborated, false);

  const coreWorkers2 = await binding.daemonWorkers();
  const notchRows2 = projectWorkers([], null, 'redacted', Date.now(), coreWorkers2);
  const notchWorker2 = notchRows2.find((w) => w.sessionId === sessionId);
  assert.equal(notchWorker2.state, 'running');
  assert.equal(notchWorker2.unreadNotifications, 1);

  const notchNotifs = projectWorkerNotifications(coreWorkers2, 'redacted');
  assert.ok(notchNotifs.some((n) => n.id === notifRecord.id && n.title === 'Audit rantai MCP' && n.tier === 'T5'));

  // Langkah 4: Satu delegasi uji dari Damar -> client MCP -> diterima & dilaporkan balik
  const delegateOut = await binding.daemonDelegate({
    sessionId,
    task: 'Verifikasi status repo worktree Window C',
    context: { repo: 'Damar', secret: 'RAHASIA-HARUS-TEREDAKSI' },
    priority: 'high',
  });
  assert.equal(delegateOut.available, true);
  assert.ok(delegateOut.delegation && delegateOut.delegation.id.startsWith('wdel-'));
  assert.equal(delegateOut.delegation.state, 'queued');
  assert.equal(delegateOut.delegation.context.secret, '[REDACTED]');

  const pollRes = await fetch(baseUrl + '/mcp', {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'damar.worker_poll_delegations',
        arguments: { limit: 5 },
      },
    }),
  });
  const pollJson = await pollRes.json();
  assert.ok(!pollJson.result.isError);
  const polled = JSON.parse(pollJson.result.content[0].text);
  assert.equal(polled.delegations.length, 1);
  assert.equal(polled.delegations[0].id, delegateOut.delegation.id);
  assert.equal(polled.delegations[0].task, 'Verifikasi status repo worktree Window C');

  const reportRes = await fetch(baseUrl + '/mcp', {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'damar.worker_report_delegation',
        arguments: {
          delegationId: delegateOut.delegation.id,
          status: 'completed',
          summary: 'Worktree Window C bersih dan terverifikasi.',
        },
      },
    }),
  });
  const reportJson = await reportRes.json();
  assert.ok(!reportJson.result.isError);

  const coreWorkers3 = await binding.daemonWorkers();
  const doneDel = coreWorkers3.delegations.find((d) => d.id === delegateOut.delegation.id);
  assert.equal(doneDel.state, 'completed');
  const notchRows3 = projectWorkers([], null, 'redacted', Date.now(), coreWorkers3);
  assert.equal(notchRows3.find((w) => w.sessionId === sessionId).state, 'done');

  // Langkah 5: Putus koneksi jujur via DELETE /mcp
  const discRes = await fetch(baseUrl + '/mcp', { method: 'DELETE', headers: sessionHeaders });
  assert.equal(discRes.status, 200);
  const coreWorkers4 = await binding.daemonWorkers();
  assert.equal(coreWorkers4.sessions.find((s) => s.sessionId === sessionId).state, 'disconnected');
});
