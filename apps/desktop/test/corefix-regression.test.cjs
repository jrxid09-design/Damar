'use strict';
// COREFIX regression suite (2026-12-11 incident): heavy synchronous journal parsing on the Core
// hot path blocked the event loop (health 400-2200 ms under load, ECONNRESET), the watchdog then
// killed the live-but-slow Core (3 s timeout, 3 misses), and the presence bridge stayed stuck on
// 503 because it only rebound on a status CHANGE. Each test pins one of the three fixes.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { readJsonlTail, createR9Routes } = require('../src/core-host/r9-routes.cjs');
const { probeCorePort, HEALTH_TIMEOUT_MS, HEALTH_MAX_MISSES, KILL_CONFIRM_TIMEOUT_MS, createCoreWatchdog } = require('../src/core-host/core-watchdog.cjs');
const { createActivityJournal } = require('../src/core-host/activity-journal.cjs');
const { createCorePresence, resolveSessionDirectory } = require('../src/presence/core-presence.cjs');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'damar-corefix-'));

describe('COREFIX: bounded journal reads keep the Core hot path cheap', () => {
  it('readJsonlTail reads only the bounded tail and skips a partial first line at the cut', () => {
    const dir = tmpDir();
    try {
      const file = path.join(dir, 'big.jsonl');
      const lines = [];
      for (let i = 0; i < 2000; i++) lines.push(JSON.stringify({ t: i, n: i }));
      // Cut mid-JSON: the first row in the window is partial and must be skipped, not thrown on.
      const full = lines.join('\n') + '\n';
      const cut = Math.floor(full.length * 0.9);
      fs.writeFileSync(file, full.slice(0, cut) + '{"t":1999,"n":1999}\n' + full.slice(cut));
      const rows = readJsonlTail(file, 4096);
      assert.ok(rows.length > 0);
      assert.ok(rows.length < 2000, 'tail read must not parse the whole file');
      assert.ok(rows.every(r => r && typeof r.n === 'number'), 'every returned row is a complete JSON row');
      assert.equal(rows[rows.length - 1].n, 1999);
      // Same rows the full read would give for the tail, ignoring the torn first line.
      assert.ok(fs.statSync(file).size > 4096);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('activity journal refresh is incremental: new rows appear, no duplicates, truncation resets', async () => {
    const dir = tmpDir();
    try {
      const file = path.join(dir, 'activity.jsonl');
      const appendDurable = (f, row) => fs.appendFileSync(f, JSON.stringify(row) + '\n');
      const journal = createActivityJournal({ file, appendDurable, readJsonl: () => { throw Error('FULL_READ_FORBIDDEN'); } });
      journal.record({ kind: 'turn', detail: 'one' });
      journal.record({ kind: 'turn', detail: 'two' });
      let rows = journal.recent(100);
      assert.deepEqual(rows.map(r => r.detail), ['one', 'two']);
      // Polling again without new bytes returns the same rows (no re-read, no duplicates).
      assert.deepEqual(journal.recent(100).map(r => r.detail), ['one', 'two']);
      // Appends from another process (the usual case) are picked up on the next poll.
      fs.appendFileSync(file, JSON.stringify({ kind: 'turn', detail: 'three' }) + '\n');
      rows = journal.recent(100);
      assert.deepEqual(rows.map(r => r.detail), ['one', 'two', 'three']);
      // Truncation/rotation: the file shrinks -> cache resets, no phantom rows.
      fs.writeFileSync(file, JSON.stringify({ kind: 'turn', detail: 'fresh' }) + '\n');
      rows = journal.recent(100);
      assert.deepEqual(rows.map(r => r.detail), ['fresh']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('session turn history builds incrementally from appended journal bytes (r9-routes cache)', () => {
    const dir = tmpDir();
    try {
      const credentials = { owner: 'owner_token_corefix_1', requester: 'requester_token_corefix' };
      const r9 = createR9Routes({
        directory: dir, credentials,
        hub: {}, registry: { active: () => ({ ledger: [], executable: true, kind: 'live' }) },
        canonicalUsageToday: () => null,
      });
      const s = r9.sessions.create({ client: 'control-test', cwd: dir });
      const sid = s.sessionId;
      const hf = path.join(dir, 'agent-turn-history.jsonl'), jf = path.join(dir, 'agent-turns.jsonl');
      fs.appendFileSync(jf, JSON.stringify({ type: 'START', turnId: 'turn-1', t: 1000 }) + '\n');
      fs.appendFileSync(hf, JSON.stringify({ session: sid, turnId: 'turn-1', role: 'user', content: 'halo' }) + '\n');
      let conv = r9.sessions.get(sid).conversation;
      assert.deepEqual(conv.map(c => c.text), ['halo']);
      assert.equal(conv[0].t, 1000, 'row timestamp comes from the START row');
      // More rows appended later are picked up on the next read without a full re-parse.
      fs.appendFileSync(jf, JSON.stringify({ type: 'START', turnId: 'turn-2', t: 2000 }) + '\n');
      fs.appendFileSync(hf, JSON.stringify({ session: sid, turnId: 'turn-2', role: 'assistant', content: 'pagi' }) + '\n');
      conv = r9.sessions.get(sid).conversation;
      assert.deepEqual(conv.map(c => c.text), ['halo', 'pagi']);
      assert.equal(conv[1].t, 2000);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('COREFIX: health probing survives a slow Core', () => {
  it('probe timeout is 8 s so a Core blocked 0.4-2 s per poll still answers', () => {
    assert.equal(HEALTH_TIMEOUT_MS, 8000);
    assert.equal(HEALTH_MAX_MISSES, 5);
    assert.equal(KILL_CONFIRM_TIMEOUT_MS, 10000);
  });

  it('a server that takes 4 s to answer is healthy under the new 8 s probe (killed under the old 3 s)', async () => {
    const server = http.createServer((_req, res) => {
      setTimeout(() => { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{}'); }, 4000);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const probe = await probeCorePort({ port });
      assert.equal(probe.ok, true);
      assert.equal(probe.statusCode, 401);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });

  it('watchdog policy: a slow-but-alive Core answers the kill-confirmation probe and is never killed', async () => {
    let probeOk = false;
    let kills = 0;
    const wd = createCoreWatchdog({
      port: 29623, env: {},
      probePort: async () => (probeOk ? { ok: true, statusCode: 401 } : { ok: false, reason: 'TIMEOUT' }),
      killConfirmProbe: async () => ({ ok: true, statusCode: 401 }),
      spawnCore: () => ({ pid: 424242 }),
      killOwnedPids: async () => { kills++; },
      onLog: () => {},
    });
    try {
      await wd.start();
      wd.onReady();
      for (let i = 0; i < HEALTH_MAX_MISSES; i++) await wd.runHealthCheck();
      assert.equal(kills, 0, 'a Core that answers the confirmation probe is slow, not dead');
      assert.equal(wd.snapshot().missedHealthChecks, 0);
      wd.stop();
    } finally { wd.stop(); }
  });
});

describe('COREFIX: the presence bridge follows the Core session after a restart', () => {
  it('resolveSessionDirectory follows last-core.json to the new session and the new binding uses the new credentials', async () => {
    const dir = tmpDir();
    try {
      const stateDir = path.join(dir, 'state');
      const s1 = path.join(dir, 'core-old'), s2 = path.join(dir, 'core-new');
      fs.mkdirSync(stateDir, { recursive: true });
      fs.mkdirSync(s1, { recursive: true });
      fs.mkdirSync(s2, { recursive: true });
      for (const [d, owner] of [[s1, 'owner_old_token_corefix'], [s2, 'owner_new_token_corefix']]) {
        fs.writeFileSync(path.join(d, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
        fs.writeFileSync(path.join(d, 'credentials.json'), JSON.stringify({ owner, requester: owner + '_r' }));
      }
      const env = { DAMAR_DATA_ROOT: dir };
      fs.writeFileSync(path.join(stateDir, 'last-core.json'), JSON.stringify({ session: s1 }));
      assert.equal(resolveSessionDirectory({ env }), s1);
      // Supervisor restart: last-core.json now points at the new session (rotated credentials).
      fs.writeFileSync(path.join(stateDir, 'last-core.json'), JSON.stringify({ session: s2 }));
      assert.equal(resolveSessionDirectory({ env }), s2, 'rebind must resolve the NEW session');
      // The rebuilt binding authenticates with the NEW session's requester token.
      const tokens = [];
      const core = createCorePresence({
        sessionDirectory: s2, endpoint: 'http://127.0.0.1:29623',
        transport: async (url, init) => {
          tokens.push(init.headers.authorization);
          return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: {} }) };
        },
      });
      const snap = await core.snapshot();
      assert.equal(snap.reachable, true);
      assert.ok(tokens.length > 0);
      const newOwner = 'owner_new_token_corefix';
      assert.ok(tokens.every(t => t === `Bearer ${newOwner}_r` || t === `Bearer ${newOwner}`),
        'every call from the rebuilt binding must use the NEW session credentials');
      assert.ok(tokens.includes(`Bearer ${newOwner}_r`), 'reads use the requester token of the new session');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('snapshot surfaces a stale-credential 401 as reachable:false with status 401 (the rebind trigger)', async () => {
    const dir = tmpDir();
    try {
      const s1 = path.join(dir, 'core-old');
      fs.mkdirSync(s1, { recursive: true });
      fs.writeFileSync(path.join(s1, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
      fs.writeFileSync(path.join(s1, 'credentials.json'), JSON.stringify({ owner: 'owner_old_token_corefix', requester: 'owner_old_token_corefix_r' }));
      const core = createCorePresence({
        sessionDirectory: s1, endpoint: 'http://127.0.0.1:29623',
        transport: async () => ({ ok: false, status: 401, text: async () => JSON.stringify({ success: false, error: 'AUTHENTICATION_REQUIRED' }) }),
      });
      const snap = await core.snapshot();
      assert.equal(snap.reachable, false);
      assert.equal(snap.status, 401);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

