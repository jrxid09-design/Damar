'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOAuthLogin, PROVIDERS, SUBSCRIPTION_PROVIDER_IDS } = require('../src/core-host/oauth-login.cjs');
const { createKeyStore } = require('../src/core-host/key-store.cjs');
const { createProviderRegistry } = require('../src/core-host/provider-registry.cjs');
const { selectRestoreFallbackCandidate, FALLBACK_TRIGGER_ERRORS } = require('../src/core-host/core-host.cjs');

function findPython() {
  for (const cand of ['python', 'python3', 'py']) {
    const r = require('node:child_process').spawnSync(cand, ['--version'], { windowsHide: true });
    if (r.status === 0) return cand;
  }
  return null;
}

function makeMemoryKeyStore() {
  const map = new Map();
  return {
    has: (id) => map.has(id),
    load: (id) => map.get(id) ?? null,
    save: (id, val) => map.set(id, String(val)),
    forget: (id) => map.delete(id),
    _map: map,
  };
}

test('WS1: all 9 9router subscription providers + openrouter are registered', () => {
  const ks = makeMemoryKeyStore();
  const oauth = createOAuthLogin({ keyStore: ks });
  const ids = oauth.status().connections.map(c => c.id);
  assert.ok(ids.includes('openrouter'));
  for (const id of SUBSCRIPTION_PROVIDER_IDS) {
    assert.ok(ids.includes(id), `missing subscription provider ${id}`);
    assert.ok(Array.isArray(PROVIDERS[id].models) && PROVIDERS[id].models.length > 0, `missing models for ${id}`);
  }
});

test('WS1: PKCE auth-code flow (claude) + DPAPI vault round-trip + ModelSync + auto-refresh', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws1-oauth-'));
  const py = findPython();
  const keyStore = py ? createKeyStore({ dir: path.join(tmpDir, 'vault'), python: py }) : makeMemoryKeyStore();
  const routeFile = path.join(tmpDir, 'connections.json');
  const registry = createProviderRegistry({ routeFile, keyStore });

  let clock = 1_700_000_000_000;
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body });
    if (String(url) === PROVIDERS.claude.tokenUrl) {
      const parsed = JSON.parse(String(init.body || '{}'));
      if (parsed.grant_type === 'authorization_code') {
        assert.ok(parsed.code_verifier && parsed.code_verifier.length >= 32);
        return {
          ok: true, status: 200,
          json: async () => ({ access_token: 'sk-ant-oat01-initial-token', refresh_token: 'rt-claude-1', expires_in: 3600, token_type: 'Bearer' }),
        };
      }
      if (parsed.grant_type === 'refresh_token') {
        assert.equal(parsed.refresh_token, 'rt-claude-1');
        return {
          ok: true, status: 200,
          json: async () => ({ access_token: 'sk-ant-oat01-refreshed-token', refresh_token: 'rt-claude-2', expires_in: 7200, token_type: 'Bearer' }),
        };
      }
    }
    if (String(url) === PROVIDERS.claude.profileUrl) {
      return { ok: true, status: 200, json: async () => ({ account: { email_address: 'owner@example.com' } }) };
    }
    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
  };

  const oauth = createOAuthLogin({
    keyStore,
    fetch: fakeFetch,
    now: () => clock,
    registrySync: {
      connectProvider: async (providerId, bundle, spec) => {
        registry.syncOAuthConnection(providerId, {
          label: spec.label + ' (OAuth)',
          baseUrl: spec.baseUrl,
          accessToken: bundle.accessToken,
          models: spec.models,
        });
        return { synced: true };
      },
      disconnectProvider: async (providerId) => { await registry.revoke(providerId); },
    },
  });

  // 0. Providers that truly need an owner-created OAuth app still refuse cleanly,
  //    while the public-client provider starts one-click with nothing stored.
  await assert.rejects(
    oauth.start('gemini-cli', { callbackUrl: 'http://127.0.0.1:29623/oauth/gemini-cli/callback' }),
    (e) => e.message === 'OAUTH_ONE_CLICK_UNAVAILABLE',
  );
  const gcStatus = oauth.status().connections.find((c) => c.id === 'gemini-cli');
  assert.equal(gcStatus.hasClient, false);
  assert.equal(gcStatus.oneClickBlocked, true);
  assert.equal(oauth.status().connections.find((c) => c.id === 'claude').hasClient, true);
  const oneClick = await oauth.start('claude', { loopback: false });
  assert.equal(new URL(oneClick.authorizeUrl).searchParams.get('client_id'), '9d1c250a-e61b-44d9-88ed-5944d1962f5e');
  assert.equal(oneClick.autoCallback, true);

  // 1. Start PKCE flow (owner-supplied client credentials from the vault)
  const saved = oauth.setClientCredentials('claude', { clientId: 'test-claude-client-id', clientSecret: 'test-claude-secret' });
  assert.equal(saved.ok, true);
  assert.equal(oauth.status().connections.find((c) => c.id === 'claude').hasClient, true);
  const started = await oauth.start('claude', { callbackUrl: 'http://127.0.0.1:29623/oauth/claude/callback' });
  assert.equal(started.flow, 'auth-code');
  assert.equal(started.codeChallengeMethod, 'S256');
  const authU = new URL(started.authorizeUrl);
  assert.equal(authU.origin + authU.pathname, PROVIDERS.claude.authUrl);
  assert.equal(authU.searchParams.get('client_id'), 'test-claude-client-id');
  assert.equal(authU.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authU.searchParams.get('code_challenge'));
  assert.equal(authU.searchParams.get('state'), started.state);

  // 2. Reject state mismatch
  const bad = await oauth.handleCallback('claude', { code: 'abc', state: 'wrong-state' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'OAUTH_STATE_MISMATCH');

  // 3. Complete exchange via pasted callback URL
  const cbUrl = `http://127.0.0.1:29623/oauth/claude/callback?code=auth-code-123&state=${started.state}`;
  const done = await oauth.handleCallback('claude', { callbackUrl: cbUrl });
  assert.equal(done.ok, true);
  assert.equal(done.sync, 'synced');
  assert.equal(done.identity?.label, 'owner@example.com');

  // 4. Verify DPAPI vault round-trip & no plaintext token on disk
  assert.equal(oauth.apiKey('claude'), 'sk-ant-oat01-initial-token');
  if (py) {
    const rawVault = fs.readFileSync(path.join(tmpDir, 'vault', 'oauth-claude.dpapi'), 'utf8');
    assert.ok(!rawVault.includes('sk-ant-oat01-initial-token'), 'vault must not contain plaintext token');
  }

  // 5. Verify ModelSync snapshot populated selectable models in registry
  const models = await registry.models('claude');
  assert.ok(models.includes('claude-sonnet-4-5-20250929'));

  // 6. Verify auto-refresh before expiry updates vault and registry
  clock += 3500 * 1000; // within refreshLeadMs
  const ref = await oauth.refreshIfNeeded('claude');
  assert.equal(ref.refreshed, true);
  assert.equal(oauth.apiKey('claude'), 'sk-ant-oat01-refreshed-token');
  assert.equal(registry.keySecret('claude', 'primary'), 'sk-ant-oat01-refreshed-token');

  // 7. Disconnect cleans vault
  await oauth.disconnect('claude');
  assert.equal(oauth.apiKey('claude'), null);
  assert.equal(keyStore.has('oauth-claude'), false);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('WS1: device-code flow (github) handles pending -> connected -> vault', async () => {
  const ks = makeMemoryKeyStore();
  let pollCount = 0;
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u === PROVIDERS.github.deviceCodeUrl) {
      return { ok: true, status: 200, json: async () => ({ device_code: 'dev-1', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 600 }) };
    }
    if (u === PROVIDERS.github.tokenUrl) {
      pollCount++;
      if (pollCount === 1) return { ok: true, status: 200, json: async () => ({ error: 'authorization_pending' }) };
      return { ok: true, status: 200, json: async () => ({ access_token: 'gho_dummy_token_123', token_type: 'bearer' }) };
    }
    if (u === PROVIDERS.github.copilotTokenUrl) {
      return { ok: true, status: 200, json: async () => ({ token: 'tid=copilot-session-token', expires_at: Math.floor(Date.now() / 1000) + 1800 }) };
    }
    if (u === PROVIDERS.github.userInfoUrl) {
      return { ok: true, status: 200, json: async () => ({ login: 'damar-owner' }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const oauth = createOAuthLogin({ keyStore: ks, fetch: fakeFetch });
  const init = await oauth.start('github');
  assert.equal(init.flow, 'device-code');
  assert.ok(ks._map.size === 0, 'one-click start stores no client credential');
  assert.equal(init.userCode, 'ABCD-1234');

  const p1 = await oauth.pollDeviceCode('github', { deviceCode: init.deviceCode });
  assert.equal(p1.ok, false);
  assert.equal(p1.pending, true);

  const p2 = await oauth.pollDeviceCode('github', { deviceCode: init.deviceCode });
  assert.equal(p2.ok, true);
  assert.equal(oauth.apiKey('github'), 'tid=copilot-session-token');
});

test('WS1 / Temuan 11: selectRestoreFallbackCandidate resolves multi-connection fallback deterministically', () => {
  const candidates = [
    { id: 'alpha', executable: false },
    { id: 'beta', executable: true },
    { id: 'gamma', executable: false },
  ];
  // Missing stored provider -> uses explicit fallbackOrder
  const c1 = selectRestoreFallbackCandidate(candidates, { provider: 'gone', model: 'm1' }, { fallbackOrder: ['gamma', 'beta'] });
  assert.equal(c1.id, 'gamma');

  // Missing stored provider, no fallbackOrder -> uses most recently settled usage row
  const c2 = selectRestoreFallbackCandidate(candidates, { provider: 'gone', model: 'm1' }, {
    usageRows: [{ event: 'SETTLED', provider: 'alpha' }, { event: 'SETTLED', provider: 'beta' }],
  });
  assert.equal(c2.id, 'beta');

  // Auth/unreachable failure on stored provider -> preferOther picks another granted connection
  const c3 = selectRestoreFallbackCandidate(candidates, { provider: 'beta', model: 'm1', preferOther: true }, { fallbackOrder: ['alpha'] });
  assert.equal(c3.id, 'alpha');

  // Expanded trigger errors include auth & unreachable
  assert.ok(FALLBACK_TRIGGER_ERRORS.has('MODEL_NOT_OFFERED_BY_PROVIDER'));
  assert.ok(FALLBACK_TRIGGER_ERRORS.has('PROVIDER_AUTH_REQUIRED'));
  assert.ok(FALLBACK_TRIGGER_ERRORS.has('PROVIDER_UNREACHABLE'));
});
