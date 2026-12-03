'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMcpProductivityBinding } = require('../src/core-host/mcp-productivity.cjs');
const { createCyberBinding } = require('../src/core-host/cyber.cjs');
const { createOtomasiBinding } = require('../src/core-host/otomasi.cjs');
const { project } = require('../src/presence/projection.cjs');

function makeReq(method, pathname, bodyObj = null) {
  let sent = null;
  const req = {
    method,
    headers: { host: '127.0.0.1:29623' },
  };
  const res = {};
  const url = new URL('http://127.0.0.1:29623' + pathname);
  const json = (status, value) => { sent = { status, value }; return true; };
  const body = async () => bodyObj || {};
  return { req, res, url, json, body, result: () => sent };
}

test('WS2 / Temuan 1: MCP productivity health 200, filesystem grant + real MCP tool call, blender target, OAuth client vault flow', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws2-mcp-'));
  const grantDir = path.join(tmpDir, 'granted-folder');
  fs.mkdirSync(grantDir, { recursive: true });
  fs.writeFileSync(path.join(grantDir, 'hello.txt'), 'Halo dari MCP Filesystem!', 'utf8');

  const binding = createMcpProductivityBinding({
    installRoot: path.resolve(__dirname, '../../..'),
    dataDir: path.join(tmpDir, 'prod-data'),
    stateFile: path.join(tmpDir, 'prod-state.json'),
  });

  // 1. Health endpoint -> 200
  const rHealth = makeReq('GET', '/api/r9/mcp/productivity/health');
  await binding.handleR9(rHealth.req, rHealth.res, rHealth.url, { who: 'owner', json: rHealth.json, body: rHealth.body });
  assert.equal(rHealth.result().status, 200);
  assert.equal(rHealth.result().value.data.ok, true);
  assert.ok(rHealth.result().value.data.serversCount >= 8);

  // 2. Owner-only guard
  const rUnauth = makeReq('GET', '/api/r9/mcp/productivity');
  await binding.handleR9(rUnauth.req, rUnauth.res, rUnauth.url, { who: 'requester', json: rUnauth.json, body: rUnauth.body });
  assert.equal(rUnauth.result().status, 403);

  // 3. Save filesystem grant & run real MCP tool call (fs_list_dir + fs_read_text)
  const rGrant = makeReq('POST', '/api/r9/mcp/productivity/filesystem/grants', { grants: [grantDir] });
  await binding.handleR9(rGrant.req, rGrant.res, rGrant.url, { who: 'owner', json: rGrant.json, body: rGrant.body });
  assert.equal(rGrant.result().status, 200);

  const rList = makeReq('POST', '/api/r9/mcp/productivity/call/filesystem', { tool: 'fs_list_dir', arguments: { path: grantDir } });
  await binding.handleR9(rList.req, rList.res, rList.url, { who: 'owner', json: rList.json, body: rList.body });
  assert.equal(rList.result().status, 200);
  const entries = rList.result().value.data.result.entries;
  assert.ok(entries.some(e => e.name === 'hello.txt' && e.type === 'file'));

  const rRead = makeReq('POST', '/api/r9/mcp/productivity/call/filesystem', { tool: 'fs_read_text', arguments: { path: path.join(grantDir, 'hello.txt') } });
  await binding.handleR9(rRead.req, rRead.res, rRead.url, { who: 'owner', json: rRead.json, body: rRead.body });
  assert.equal(rRead.result().status, 200);
  assert.equal(rRead.result().value.data.result.content, 'Halo dari MCP Filesystem!');

  // Reject outside grant
  const rDenied = makeReq('POST', '/api/r9/mcp/productivity/call/filesystem', { tool: 'fs_list_dir', arguments: { path: os.tmpdir() } });
  await binding.handleR9(rDenied.req, rDenied.res, rDenied.url, { who: 'owner', json: rDenied.json, body: rDenied.body });
  assert.equal(rDenied.result().status, 400);
  assert.equal(rDenied.result().value.error, 'PATH_NOT_GRANTED');

  // 4. Blender target save
  const rBlender = makeReq('POST', '/api/r9/mcp/productivity/blender/target', { host: '127.0.0.1', port: 9877 });
  await binding.handleR9(rBlender.req, rBlender.res, rBlender.url, { who: 'owner', json: rBlender.json, body: rBlender.body });
  assert.equal(rBlender.result().status, 200);

  // 5. OAuth2 client save -> connect URL -> DELETE forget (honest disconnected state)
  const rSave = makeReq('POST', '/api/r9/mcp/productivity/client/github', { clientId: 'test-gh-cid', clientSecret: 'test-gh-secret' });
  await binding.handleR9(rSave.req, rSave.res, rSave.url, { who: 'owner', json: rSave.json, body: rSave.body });
  assert.equal(rSave.result().status, 200);

  const stAfterSave = binding.formatStatus().servers.find(s => s.id === 'github');
  assert.equal(stAfterSave.clientConfigured, true);
  assert.equal(stAfterSave.connected, false);

  const rConn = makeReq('POST', '/api/r9/mcp/productivity/connect/github', {});
  await binding.handleR9(rConn.req, rConn.res, rConn.url, { who: 'owner', json: rConn.json, body: rConn.body });
  assert.equal(rConn.result().status, 200);
  assert.ok(rConn.result().value.data.authorizeUrl.startsWith('https://github.com/login/oauth/authorize'));

  const rDel = makeReq('DELETE', '/api/r9/mcp/productivity/client/github');
  await binding.handleR9(rDel.req, rDel.res, rDel.url, { who: 'owner', json: rDel.json, body: rDel.body });
  assert.equal(rDel.result().status, 200);
  const stAfterDel = binding.formatStatus().servers.find(s => s.id === 'github');
  assert.equal(stAfterDel.clientConfigured, false);
  assert.equal(stAfterDel.connected, false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('WS2 / Temuan 2: cyber & otomasi work natively in Core when daemon port 3000 is offline', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws2-t2-'));
  const offlineFetch = async () => { throw new Error('ECONNREFUSED'); };

  const cyber = createCyberBinding({ installRoot: tmpDir, fetchImpl: offlineFetch });
  const posture = await cyber.daemonPosture();
  assert.equal(posture.available, true);
  assert.equal(posture.source, 'core-local');
  assert.equal(posture.daemonReachable, false);

  const otomasi = createOtomasiBinding({
    installRoot: tmpDir,
    fetchImpl: offlineFetch,
    configFile: path.join(tmpDir, 'configs', 'automation.json'),
  });
  const st0 = await otomasi.daemonStatus();
  assert.equal(st0.available, true);
  assert.equal(st0.source, 'core-local');
  assert.equal(st0.enabled, false);

  const st1 = await otomasi.daemonConfigure({ enabled: true, time: '08:30' });
  assert.equal(st1.available, true);
  assert.equal(st1.enabled, true);
  assert.equal(st1.time, '08:30');

  const st2 = await otomasi.daemonRunNow();
  assert.equal(st2.available, true);
  assert.ok(st2.recentRuns.length >= 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('WS2 / Temuan 8: projection emits security_incident notification when cyber has open incidents', () => {
  const out = project({
    reachable: true,
    asOf: new Date().toISOString(),
    lifecycle: { state: 'READY', outstanding: { activeTurns: 0, pendingPermissions: 0 } },
    sessions: [],
    runs: [],
    cyber: { available: true, openIncidents: 2, alerts: [{ title: 'Port scan terdeteksi' }] },
  });
  const sec = out.notifications.find(n => n.source_ref?.entity_type === 'security_incident');
  assert.ok(sec, 'expected security_incident notification');
  assert.match(sec.summary, /Port scan terdeteksi/);
});
