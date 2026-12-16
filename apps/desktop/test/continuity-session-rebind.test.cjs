'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createCoreSessionClient } = require('../../../src/integration/coreSessionClient');
const controlMod = require('../src/control/control.js');

describe('Continuity WS3: client auto-rebind on Core 401', () => {
  it('daemon CoreSessionClient re-resolves state/last-core.json on 401 and retries once with new session credentials', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws3-daemon-'));
    try {
      const stateDir = path.join(tmp, 'state');
      const s1 = path.join(tmp, 'core-session-1');
      const s2 = path.join(tmp, 'core-session-2');
      fs.mkdirSync(stateDir, { recursive: true });
      fs.mkdirSync(s1, { recursive: true });
      fs.mkdirSync(s2, { recursive: true });

      const oldOwner = 'owner_session_one_token_1111111111';
      const newOwner = 'owner_session_two_token_2222222222';
      fs.writeFileSync(path.join(s1, 'core-host.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
      fs.writeFileSync(path.join(s1, 'credentials.json'), JSON.stringify({ owner: oldOwner }));
      fs.writeFileSync(path.join(s1, 'console-credentials.json'), JSON.stringify({ console: 'console_one_token_11111111111111' }));

      fs.writeFileSync(path.join(s2, 'core-host.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
      fs.writeFileSync(path.join(s2, 'credentials.json'), JSON.stringify({ owner: newOwner }));
      fs.writeFileSync(path.join(s2, 'console-credentials.json'), JSON.stringify({ console: 'console_two_token_22222222222222' }));

      // Start on session 1
      fs.writeFileSync(path.join(stateDir, 'last-core.json'), JSON.stringify({ session: s1 }));

      let activeOwner = oldOwner;
      const seenAuth = [];
      const mockFetch = async (url, init) => {
        const auth = init.headers.authorization;
        seenAuth.push(auth);
        if (auth === `Bearer ${activeOwner}`) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: { alive: true } }) };
        }
        return { ok: false, status: 401, text: async () => JSON.stringify({ success: false, error: 'UNAUTHORIZED' }) };
      };

      const client = createCoreSessionClient({ dataRoot: tmp, fetchImpl: mockFetch });
      const r1 = await client.request('/api/r9/lifecycle');
      assert.equal(r1.ok, true);
      assert.equal(r1.retried, false);

      // Core rotates to session 2!
      activeOwner = newOwner;
      fs.writeFileSync(path.join(stateDir, 'last-core.json'), JSON.stringify({ session: s2 }));

      // Next call hits 401 with old token, re-resolves last-core.json, retries once, succeeds!
      const r2 = await client.request('/api/r9/lifecycle');
      assert.equal(r2.ok, true);
      assert.equal(r2.status, 200);
      assert.equal(r2.retried, true);
      assert.equal(r2.sessionDir, s2);

      // Subsequent call succeeds immediately with new token (no retry needed)
      const r3 = await client.request('/api/r9/lifecycle');
      assert.equal(r3.ok, true);
      assert.equal(r3.retried, false);
      assert.deepEqual(seenAuth, [
        `Bearer ${oldOwner}`,
        `Bearer ${oldOwner}`,
        `Bearer ${newOwner}`,
        `Bearer ${newOwner}`,
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Control createCore recovers from 401 via same-origin /api/r9/control/session-recover and retries once', async () => {
    const oldOwner = 'control_old_owner_token_1111111111';
    const newOwner = 'control_new_owner_token_2222222222';
    const newConsole = 'control_new_console_token_22222222';
    let recoverCalls = 0;
    const refreshed = [];

    const mockFetch = async (url, init) => {
      if (url === '/api/r9/control/session-recover') {
        assert.equal(init.method, 'POST');
        assert.equal(init.headers['x-damar-control-recover'], '1');
        recoverCalls += 1;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ success: true, data: { owner: newOwner, console: newConsole } }),
        };
      }
      if (init.headers.authorization === `Bearer ${newOwner}`) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ success: true, data: { state: 'READY', leakCheck: newOwner } }),
        };
      }
      return {
        ok: false,
        status: 401,
        text: async () => JSON.stringify({ success: false, error: 'UNAUTHORIZED' }),
      };
    };

    const core = controlMod.createCore({
      owner: oldOwner,
      console: 'control_old_console_token_11111111',
      fetch: mockFetch,
      onCredentialsRefreshed: creds => refreshed.push(creds),
    });

    // Two concurrent calls hit 401 -> coalesced into 1 recovery call -> both succeed
    const [a, b] = await Promise.all([
      core.get('/api/r9/lifecycle'),
      core.get('/api/r9/provider'),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(recoverCalls, 1);
    assert.equal(refreshed.length, 1);
    assert.equal(refreshed[0].owner, newOwner);
    // Fresh token must still be redacted from response payloads
    assert.equal(a.data.leakCheck, '[REDACTED]');
  });
});
