'use strict';
// OAUTH1CLICK: proves every provider that can legally log in with one click really does start
// with zero stored client credentials, that the produced authorize URL / device code has the
// correct shape, that secret-only providers still refuse cleanly, and that no OAuth client
// secret (or other high-confidence credential) exists in the Core OAuth source.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createOAuthLogin, PROVIDERS } = require('../src/core-host/oauth-login.cjs');

const SRC = path.join(__dirname, '../src/core-host/oauth-login.cjs');

const ONE_CLICK = ['openrouter', 'claude', 'codex', 'github', 'qwen', 'kiro', 'glm'];
const SECRET_REQUIRED = ['gemini-cli', 'antigravity', 'iflow'];

function memoryVault() {
  const map = new Map();
  return {
    has: (id) => map.has(id),
    load: (id) => (map.has(id) ? map.get(id) : null),
    save: (id, value) => map.set(id, String(value)),
    forget: (id) => map.delete(id),
    _map: map,
  };
}

function jsonResponse(body, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

test('status: public-client providers are one-click; secret-only providers are flagged', () => {
  const oauth = createOAuthLogin({ keyStore: memoryVault(), fetch: async () => jsonResponse({}) });
  const byId = Object.fromEntries(oauth.status().connections.map((c) => [c.id, c]));
  for (const id of ONE_CLICK) {
    assert.equal(byId[id].hasClient, true, id + ' must start without stored credentials');
    assert.equal(byId[id].requiresClientSecret, false, id + ' must not ask for a client secret');
  }
  for (const id of SECRET_REQUIRED) {
    assert.equal(byId[id].hasClient, false, id + ' truly needs an owner OAuth app');
    assert.equal(byId[id].requiresClientSecret, true, id + ' must be marked as secret-requiring');
  }
});

test('claude: PKCE authorize URL uses the public CLI client and a managed loopback redirect', async () => {
  const oauth = createOAuthLogin({ keyStore: memoryVault(), fetch: async () => jsonResponse({}) });
  const started = await oauth.start('claude', { loopback: false });
  const u = new URL(started.authorizeUrl);
  assert.equal(u.origin + u.pathname, 'https://claude.ai/oauth/authorize');
  assert.equal(u.searchParams.get('client_id'), '9d1c250a-e61b-44d9-88ed-5944d1962f5e');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(u.searchParams.get('code_challenge').length >= 40);
  assert.match(u.searchParams.get('redirect_uri'), /^http:\/\/localhost:\d+\/callback$/);
  assert.equal(started.autoCallback, true);
  assert.equal(oauth.getClientCredentials('claude'), null, 'nothing was stored in the vault');
});

test('codex: PKCE authorize URL pins the registered loopback port 1455', async () => {
  const oauth = createOAuthLogin({ keyStore: memoryVault(), fetch: async () => jsonResponse({}) });
  const started = await oauth.start('codex', { loopback: false });
  const u = new URL(started.authorizeUrl);
  assert.equal(u.searchParams.get('client_id'), 'app_EMoamEEZ73f0CkXaXp7hrann');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:1455/auth/callback');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('originator'), 'codex_cli_rs');
});

test('claude: loopback listener captures the browser redirect and finishes the exchange', async () => {
  const vault = memoryVault();
  const tokenCalls = [];
  const fakeFetch = async (url, init = {}) => {
    if (String(url) === PROVIDERS.claude.tokenUrl) {
      tokenCalls.push(JSON.parse(String(init.body || '{}')));
      return jsonResponse({ access_token: 'sk-ant-oat01-live', refresh_token: 'rt-1', expires_in: 3600, token_type: 'Bearer' });
    }
    if (String(url) === PROVIDERS.claude.profileUrl) {
      return jsonResponse({ account: { email_address: 'owner@example.com' } });
    }
    return jsonResponse({}, false, 404);
  };
  const oauth = createOAuthLogin({ keyStore: vault, fetch: fakeFetch });
  const started = await oauth.start('claude');
  assert.match(started.callbackUrl, /^http:\/\/localhost:\d+\/callback$/);
  const res = await fetch(started.callbackUrl + '?code=auth-code-1&state=' + encodeURIComponent(started.state));
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /berhasil terhubung/);
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].client_id, '9d1c250a-e61b-44d9-88ed-5944d1962f5e');
  assert.equal(tokenCalls[0].code_verifier.length >= 32, true);
  assert.equal(vault.has('oauth-claude'), true);
  assert.equal(vault.has('oauth-client-claude'), false);
  assert.equal(oauth.status().connections.find((c) => c.id === 'claude').status, 'connected');
});

test('github: device code request carries the public Copilot client ID and no secret', async () => {
  const seen = [];
  const fakeFetch = async (url, init = {}) => {
    seen.push(String(url));
    if (String(url) === PROVIDERS.github.deviceCodeUrl) {
      assert.match(String(init.body), /client_id=Iv1\.b507a08c87ecfe98/);
      return jsonResponse({ device_code: 'dev-1', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 600 });
    }
    return jsonResponse({}, false, 404);
  };
  const vault = memoryVault();
  const oauth = createOAuthLogin({ keyStore: vault, fetch: fakeFetch });
  const started = await oauth.start('github');
  assert.equal(started.flow, 'device-code');
  assert.equal(started.userCode, 'ABCD-1234');
  assert.equal(vault._map.size, 0);
});

test('qwen: device code request uses the public Qwen CLI client plus PKCE', async () => {
  const fakeFetch = async (url, init = {}) => {
    if (String(url) === PROVIDERS.qwen.deviceCodeUrl) {
      const body = new URLSearchParams(String(init.body));
      assert.equal(body.get('client_id'), 'f0304373b74a44d2b584a3fb70ca9e56');
      assert.equal(body.get('code_challenge_method'), 'S256');
      assert.ok(body.get('code_challenge'));
      return jsonResponse({ device_code: 'qdev', user_code: 'QWEN-1', verification_uri: 'https://chat.qwen.ai/device', interval: 5, expires_in: 600 });
    }
    return jsonResponse({}, false, 404);
  };
  const oauth = createOAuthLogin({ keyStore: memoryVault(), fetch: fakeFetch });
  const started = await oauth.start('qwen');
  assert.equal(started.flow, 'device-code');
  assert.equal(started.deviceCode, 'qdev');
});

test('kiro: dynamic client registration needs no stored credentials', async () => {
  const fakeFetch = async (url) => {
    if (String(url) === PROVIDERS.kiro.oidcRegisterUrl) {
      return jsonResponse({ clientId: 'dyn-client', clientSecret: 'dyn-secret', clientSecretExpiresAt: 9999999999 });
    }
    if (String(url) === PROVIDERS.kiro.deviceCodeUrl) {
      return jsonResponse({ deviceCode: 'kdev', userCode: 'KIRO-1', verificationUri: 'https://view.awsapps.com/start', interval: 5, expiresIn: 600 });
    }
    return jsonResponse({}, false, 404);
  };
  const vault = memoryVault();
  const oauth = createOAuthLogin({ keyStore: vault, fetch: fakeFetch });
  const started = await oauth.start('kiro');
  assert.equal(started.flow, 'device-code');
  assert.equal(started.userCode, 'KIRO-1');
  assert.equal(vault._map.size, 0);
});

test('glm: CLI-init device flow needs no stored credentials', async () => {
  const fakeFetch = async (url) => {
    if (String(url) === PROVIDERS.glm.cliInitUrl) {
      return jsonResponse({ data: { device_code: 'gdev', user_code: 'GLM-1', verification_uri: 'https://z.ai', interval: 5, expires_in: 600 } });
    }
    return jsonResponse({}, false, 404);
  };
  const oauth = createOAuthLogin({ keyStore: memoryVault(), fetch: fakeFetch });
  const started = await oauth.start('glm');
  assert.equal(started.flow, 'device-code');
  assert.equal(started.deviceCode, 'gdev');
});

test('secret-only providers refuse cleanly until the owner saves their OAuth app credentials', async () => {
  for (const id of SECRET_REQUIRED) {
    const oauth = createOAuthLogin({ keyStore: memoryVault(), fetch: async () => jsonResponse({}) });
    await assert.rejects(
      () => oauth.start(id, { callbackUrl: 'http://127.0.0.1:29623/oauth/' + id + '/callback' }),
      (e) => e.message === 'OAUTH_CLIENT_NOT_CONFIGURED',
      id + ' must refuse without credentials',
    );
    oauth.setClientCredentials(id, { clientId: 'owner-' + id, clientSecret: 'owner-secret' });
    assert.equal(oauth.status().connections.find((c) => c.id === id).hasClient, true, id + ' becomes usable after setup');
    const started = await oauth.start(id, { callbackUrl: 'http://127.0.0.1:29623/oauth/' + id + '/callback' });
    assert.equal(new URL(started.authorizeUrl).searchParams.get('client_id'), 'owner-' + id);
  }
});

test('no OAuth client secret or high-confidence credential pattern exists in the Core OAuth source', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const forbidden = [
    ['Google OAuth client secret', /GOCSPX-[A-Za-z0-9_-]{20,}/],
    ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
    ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
    ['OpenAI key', /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
    ['GitHub token', /gh[pousr]_[A-Za-z0-9]{36,}/],
    ['GitHub fine-grained token', /github_pat_[A-Za-z0-9_]{30,}/],
    ['Slack token', /xox[baprs]-[A-Za-z0-9-]{10,}/],
    ['AWS access key', /AKIA[0-9A-Z]{16}/],
  ];
  for (const [label, re] of forbidden) {
    assert.equal(re.test(src), false, label + ' must not appear in the repo source');
  }
  // The only literal client IDs are public formats shipped by official CLIs.
  const ids = [
    PROVIDERS.claude.clientId,
    PROVIDERS.codex.clientId,
    PROVIDERS.github.clientId,
    PROVIDERS.qwen.clientId,
  ];
  assert.match(ids[0], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.match(ids[1], /^app_[A-Za-z0-9]{20,}$/);
  assert.match(ids[2], /^Iv1\.[0-9a-f]{16}$/);
  assert.match(ids[3], /^[0-9a-f]{32}$/);
  // Secret-only providers keep empty code defaults.
  for (const id of SECRET_REQUIRED) {
    assert.equal(PROVIDERS[id].clientId, '', id + ' must not embed a client ID with a secret');
    assert.equal(PROVIDERS[id].clientSecret, '', id + ' must not embed a client secret');
  }
});
