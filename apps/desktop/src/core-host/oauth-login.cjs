'use strict';
// OAuth account & subscription login for providers (Control Dashboard "Login / Hubungkan Akun").
// Parity with 9router-pro OAUTH_PROVIDERS (claude, codex, gemini-cli, github, antigravity,
// iflow, qwen, kiro, glm) plus OpenRouter PKCE OAuth.
//
// All access tokens, refresh tokens, and exchanged keys are SECRETS: stored exclusively in
// the Core DPAPI key vault (key-store.cjs), never in plaintext files, never in logs, and
// never returned in any API response. Authorization codes and PKCE verifiers are single-use.
//
// CLIENT SECRETS are NEVER stored in this repository: GitHub push protection rejects them and
// no user may ship someone else's secret. Only PUBLIC OAuth client IDs of official open-source
// CLIs are listed below (public identifiers, not credentials: Claude Code, Codex CLI, GitHub
// Copilot extension, Qwen Code).
//
// Providers that cannot finish a one-click login without a client secret keep empty defaults
// (gemini-cli, antigravity, iflow). Their Control card shows only a Login button: pressing it
// returns one honest line (OAUTH_ONE_CLICK_UNAVAILABLE) instead of a form. The DPAPI vault
// route `oauth-client-<id>` stays supported for owners who already stored credentials, and
// getProvider() merges those values over the defaults for backward compatibility.
//
// Flows that need no form and no owner credential: openrouter (PKCE), kiro (dynamic client
// registration), glm (CLI-init device flow), github/qwen (device code with the public client
// ID), claude/codex (PKCE with the public client ID plus a managed loopback callback listener
// so the browser redirect completes the login without any pasted URL).

const crypto = require('node:crypto');
const http = require('node:http');

const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest();
const fail = (msg, status, data) => Object.assign(Error(msg), { status, ...(data ? { data } : {}) });

const PROVIDERS = Object.freeze({
  openrouter: {
    id: 'openrouter',
    alias: 'or',
    label: 'OpenRouter',
    flow: 'openrouter-pkce',
    authUrl: 'https://openrouter.ai/auth',
    keysUrl: 'https://openrouter.ai/api/v1/auth/keys',
    keyInfoUrl: 'https://openrouter.ai/api/v1/key',
    baseUrl: 'https://openrouter.ai/api/v1',
    vaultId: 'oauth-openrouter',
    keyLabel: 'DAMAR (OAuth login)',
    models: ['auto'],
  },
  claude: {
    id: 'claude',
    alias: 'cc',
    label: 'Claude Code',
    flow: 'auth-code',
    pkce: true,
    // Public client ID shipped by the official Claude Code CLI (not a secret).
    clientId: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
    authUrl: 'https://claude.ai/oauth/authorize',
    tokenUrl: 'https://api.anthropic.com/v1/oauth/token',
    profileUrl: 'https://api.anthropic.com/api/oauth/profile',
    baseUrl: 'https://api.anthropic.com/v1',
    scopes: ['org:create_api_key', 'user:profile', 'user:inference'],
    tokenEncoding: 'json',
    refreshLeadMs: 4 * 60 * 60 * 1000,
    vaultId: 'oauth-claude',
    models: [
      'claude-opus-4-5-20251101',
      'claude-sonnet-4-5-20250929',
      'claude-haiku-4-5-20251001',
    ],
  },
  codex: {
    id: 'codex',
    alias: 'cx',
    label: 'OpenAI Codex',
    flow: 'auth-code',
    pkce: true,
    // Public client ID shipped by the official Codex CLI (not a secret).
    clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
    authUrl: 'https://auth.openai.com/oauth/authorize',
    tokenUrl: 'https://auth.openai.com/oauth/token',
    baseUrl: 'https://chatgpt.com/backend-api/codex',
    scopes: ['openid', 'profile', 'email', 'offline_access'],
    extraParams: {
      id_token_add_organizations: 'true',
      codex_cli_simplified_flow: 'true',
      originator: 'codex_cli_rs',
    },
    tokenEncoding: 'form',
    refreshLeadMs: 10 * 60 * 1000,
    vaultId: 'oauth-codex',
    models: [
      'gpt-5.2-codex',
      'gpt-5.2',
      'gpt-5.1-codex-max',
      'gpt-5.1-codex',
      'gpt-5.1-codex-mini',
      'gpt-5.1',
      'gpt-5-codex',
      'gpt-5-codex-mini',
    ],
  },
  'gemini-cli': {
    id: 'gemini-cli',
    alias: 'gc',
    label: 'Gemini CLI',
    flow: 'auth-code',
    pkce: true,
    clientId: '',
    clientSecret: '',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userInfoUrl: 'https://www.googleapis.com/oauth2/v1/userinfo',
    baseUrl: 'https://cloudcode-pa.googleapis.com/v1internal',
    scopes: [
      'https://www.googleapis.com/auth/cloud-platform',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/userinfo.profile',
    ],
    extraParams: { access_type: 'offline', prompt: 'consent' },
    tokenEncoding: 'form',
    refreshLeadMs: 10 * 60 * 1000,
    vaultId: 'oauth-gemini-cli',
    models: [
      'gemini-3-flash-preview',
      'gemini-3-pro-preview',
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
    ],
  },
  github: {
    id: 'github',
    alias: 'gh',
    label: 'GitHub Copilot',
    flow: 'device-code',
    // Public client ID of the official GitHub Copilot editor extension (not a secret).
    clientId: 'Iv1.b507a08c87ecfe98',
    deviceCodeUrl: 'https://github.com/login/device/code',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    copilotTokenUrl: 'https://api.github.com/copilot_internal/v2/token',
    userInfoUrl: 'https://api.github.com/user',
    baseUrl: 'https://api.githubcopilot.com',
    scopes: ['read:user'],
    refreshLeadMs: 5 * 60 * 1000,
    vaultId: 'oauth-github',
    models: [
      'gpt-5',
      'gpt-5-mini',
      'gpt-5.1-codex',
      'gpt-5.1-codex-max',
      'gpt-4.1',
      'claude-4.5-sonnet',
      'claude-4.5-opus',
      'claude-4.5-haiku',
      'gemini-3-pro',
      'gemini-3-flash',
      'gemini-2.5-pro',
      'grok-code-fast-1',
    ],
  },
  antigravity: {
    id: 'antigravity',
    alias: 'ag',
    label: 'Antigravity',
    flow: 'auth-code',
    pkce: true,
    clientId: '',
    clientSecret: '',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userInfoUrl: 'https://www.googleapis.com/oauth2/v1/userinfo',
    baseUrl: 'https://daily-cloudcode-pa.googleapis.com/v1internal',
    scopes: [
      'https://www.googleapis.com/auth/cloud-platform',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/cclog',
      'https://www.googleapis.com/auth/experimentsandconfigs',
    ],
    extraParams: { access_type: 'offline', prompt: 'consent' },
    tokenEncoding: 'form',
    refreshLeadMs: 10 * 60 * 1000,
    vaultId: 'oauth-antigravity',
    models: [
      'gemini-3.8-flash-high',
      'gemini-3.8-flash-medium',
      'gemini-3.8-flash-low',
      'gemini-3-flash-agent',
      'gemini-pro-agent',
      'claude-sonnet-4-6',
      'claude-opus-4-6-thinking',
      'gpt-oss-120b-medium',
      'gemini-3-flash',
    ],
  },
  iflow: {
    id: 'iflow',
    alias: 'if',
    label: 'iFlow AI',
    flow: 'auth-code',
    pkce: false,
    clientId: '',
    clientSecret: '',
    authUrl: 'https://iflow.cn/oauth',
    tokenUrl: 'https://iflow.cn/oauth/token',
    userInfoUrl: 'https://iflow.cn/api/oauth/getUserInfo',
    baseUrl: 'https://apis.iflow.cn/v1',
    extraParams: { loginMethod: 'phone', type: 'phone' },
    tokenEncoding: 'form',
    refreshLeadMs: 24 * 60 * 60 * 1000,
    vaultId: 'oauth-iflow',
    models: [
      'qwen3-coder-plus',
      'kimi-k2',
      'kimi-k2-thinking',
      'deepseek-r1',
      'deepseek-v3.2-chat',
      'deepseek-v3.2-reasoner',
      'minimax-m2',
      'glm-4.7',
    ],
  },
  qwen: {
    id: 'qwen',
    alias: 'qw',
    label: 'Qwen Code',
    flow: 'device-code',
    pkce: true,
    // Public client ID shipped by the official Qwen Code CLI (not a secret).
    clientId: 'f0304373b74a44d2b584a3fb70ca9e56',
    deviceCodeUrl: 'https://chat.qwen.ai/api/v1/oauth2/device/code',
    tokenUrl: 'https://chat.qwen.ai/api/v1/oauth2/token',
    baseUrl: 'https://portal.qwen.ai/v1',
    scopes: ['openid', 'profile', 'email', 'model.completion'],
    refreshLeadMs: 10 * 60 * 1000,
    vaultId: 'oauth-qwen',
    models: [
      'qwen3-coder-plus',
      'qwen3-coder-flash',
      'vision-model',
    ],
  },
  kiro: {
    id: 'kiro',
    alias: 'kr',
    label: 'Kiro AI',
    flow: 'device-code',
    oidcRegisterUrl: 'https://oidc.us-east-1.amazonaws.com/client/register',
    deviceCodeUrl: 'https://oidc.us-east-1.amazonaws.com/device_authorization',
    tokenUrl: 'https://oidc.us-east-1.amazonaws.com/token',
    startUrl: 'https://view.awsapps.com/start',
    clientName: 'kiro-oauth-client',
    scopes: ['codewhisperer:completions', 'codewhisperer:analysis', 'codewhisperer:conversations'],
    baseUrl: 'https://runtime.us-east-1.kiro.dev',
    refreshLeadMs: 10 * 60 * 1000,
    vaultId: 'oauth-kiro',
    models: [
      'claude-sonnet-5',
      'claude-sonnet-4.5',
      'claude-haiku-4.5',
    ],
  },
  glm: {
    id: 'glm',
    alias: 'glm',
    label: 'Zai GLM Coding',
    flow: 'device-code',
    cliInitUrl: 'https://zcode.z.ai/api/v1/oauth/cli/init',
    cliPollUrl: 'https://zcode.z.ai/api/v1/oauth/cli/poll',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
    refreshLeadMs: 60 * 60 * 1000,
    vaultId: 'oauth-glm',
    models: [
      'glm-4.7',
      'glm-4.6v',
    ],
  },
});

const SUBSCRIPTION_PROVIDER_IDS = Object.freeze([
  'claude', 'codex', 'gemini-cli', 'github', 'antigravity', 'iflow', 'qwen', 'kiro', 'glm',
]);

const PENDING_TTL_MS = 10 * 60 * 1000;
const DEFAULT_REFRESH_LEAD_MS = 5 * 60 * 1000;

// Providers whose official public client accepts a loopback redirect. Core opens a small
// listener on that exact redirect URI, so approving in the browser finishes the login with
// no pasted callback URL. Codex pins port 1455 (the value registered by the Codex CLI);
// Claude accepts any loopback port.
const LOOPBACK_CALLBACKS = Object.freeze({
  claude: { port: 0, path: '/callback' },
  codex: { port: 1455, path: '/auth/callback' },
});

// One-click login is impossible under the no-secret-in-repo rule for these providers.
// Google's token endpoint rejected a secret-less exchange for the public Gemini CLI and
// Antigravity installed-app clients ("client_secret is missing."), and GitHub push
// protection scans Google OAuth client ID+secret pairs. iFlow's token endpoint rejects
// unknown clients with 401 invalid_client unless the embedded client secret is sent.
// The Control card keeps a Login button and shows this one line; no form is rendered.
const ONE_CLICK_BLOCKED = Object.freeze({
  'gemini-cli': 'Login satu klik tidak tersedia: exchange token Google menolak request tanpa client_secret, dan secret installed-app Gemini CLI dilarang disimpan di repo (GitHub Push Protection).',
  antigravity: 'Login satu klik tidak tersedia: exchange token Google menolak request tanpa client_secret, dan secret installed-app Antigravity dilarang disimpan di repo (GitHub Push Protection).',
  iflow: 'Login satu klik tidak tersedia: endpoint token iFlow menolak klien tanpa client_secret, dan iFlow tidak mempublikasikan nilai itu sebagai client publik.',
});

function needsOwnerClient(P) {
  if (!P) return false;
  if (P.flow === 'openrouter-pkce' || P.id === 'kiro' || P.id === 'glm') return false;
  return !P.clientId;
}

function parseVaultBundle(raw) {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj.accessToken === 'string' && obj.accessToken) return obj;
    } catch {}
  }
  // Backward compatibility: OpenRouter previously stored the raw key string directly.
  return { accessToken: raw, refreshToken: null, expiresAt: null, tokenType: 'Bearer', obtainedAt: null };
}

function serializeVaultBundle(bundle) {
  return JSON.stringify({
    accessToken: bundle.accessToken,
    refreshToken: bundle.refreshToken || null,
    expiresAt: Number.isFinite(bundle.expiresAt) ? bundle.expiresAt : null,
    tokenType: bundle.tokenType || 'Bearer',
    scope: bundle.scope || null,
    identity: bundle.identity || null,
    obtainedAt: bundle.obtainedAt || Date.now(),
    extra: bundle.extra || null,
  });
}

function parseCallbackInput({ code, state, error, callbackUrl } = {}) {
  if (callbackUrl && typeof callbackUrl === 'string') {
    let parsed;
    try { parsed = new URL(callbackUrl.trim()); }
    catch { throw fail('OAUTH_CALLBACK_URL_INVALID', 400); }
    return {
      code: parsed.searchParams.get('code') || code || undefined,
      state: parsed.searchParams.get('state') || state || undefined,
      error: parsed.searchParams.get('error') || error || undefined,
    };
  }
  return { code, state, error };
}

function createOAuthLogin({ keyStore, fetch, now = Date.now, registrySync = null, log = () => {} } = {}) {
  if (!keyStore) throw new Error('keyStore required');
  const doFetch = fetch || globalThis.fetch;

  const states = new Map();
  for (const id of Object.keys(PROVIDERS)) {
    const P = PROVIDERS[id];
    const has = keyStore.has(P.vaultId);
    const bundle = has ? parseVaultBundle(keyStore.load(P.vaultId)) : null;
    states.set(id, {
      pending: null,
      identity: bundle?.identity || null,
      connState: bundle ? (bundle.expiresAt && bundle.expiresAt <= now() ? 'expired' : 'connected') : 'disconnected',
      expiresAt: bundle?.expiresAt || null,
      hasRefreshToken: !!(bundle && bundle.refreshToken),
      lastOutcome: null,
      syncNote: null,
    });
  }

  // Owner-supplied OAuth client credentials, stored in the DPAPI vault (never in code).
  // Vault entry `oauth-client-<id>` holds JSON { clientId, clientSecret }.
  function clientVaultId(providerId) { return 'oauth-client-' + providerId; }
  function getClientCredentials(providerId) {
    try {
      const raw = keyStore.load(clientVaultId(providerId));
      if (!raw) return null;
      const parsed = JSON.parse(String(raw));
      if (!parsed || typeof parsed !== 'object') return null;
      return {
        clientId: typeof parsed.clientId === 'string' ? parsed.clientId : '',
        clientSecret: typeof parsed.clientSecret === 'string' ? parsed.clientSecret : '',
      };
    } catch { return null; }
  }
  function setClientCredentials(providerId, creds) {
    const id = providerId || 'openrouter';
    if (!PROVIDERS[id]) throw fail('OAUTH_PROVIDER_UNKNOWN', 404);
    const clientId = String(creds?.clientId || '').trim();
    const clientSecret = String(creds?.clientSecret || '').trim();
    if (!clientId) throw fail('OAUTH_CLIENT_ID_REQUIRED', 400);
    keyStore.save(clientVaultId(id), JSON.stringify({ clientId, clientSecret }));
    return { ok: true, provider: id, hasClientSecret: clientSecret.length > 0 };
  }
  function forgetClientCredentials(providerId) {
    const id = providerId || 'openrouter';
    if (!PROVIDERS[id]) throw fail('OAUTH_PROVIDER_UNKNOWN', 404);
    keyStore.forget(clientVaultId(id));
    return { ok: true, provider: id };
  }

  function getProvider(providerId) {
    const id = providerId || 'openrouter';
    const base = PROVIDERS[id];
    if (!base) throw fail('OAUTH_PROVIDER_UNKNOWN', 404);
    // Merge owner-supplied client credentials (vault) over the empty code defaults.
    const stored = getClientCredentials(id);
    const P = stored ? { ...base, clientId: stored.clientId || base.clientId || '', clientSecret: stored.clientSecret || base.clientSecret || '' } : base;
    return { P, st: states.get(id) };
  }

  // Managed loopback callback listeners (claude, codex): one per provider, closed on success,
  // denial, expiry, or after the code lifetime. They exist only on 127.0.0.1.
  const loopbackListeners = new Map();

  function callbackResultPage(ok, message) {
    const safe = String(message || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return '<!doctype html><meta charset="utf-8"><title>DAMAR OAuth</title>' +
      '<body style="font-family:system-ui;background:#0b0b0d;color:#e8e3d8;display:grid;place-items:center;height:100vh;margin:0">' +
      '<div style="text-align:center;max-width:440px;padding:20px"><h2 style="margin:0 0 6px">DAMAR</h2>' +
      '<p style="font-size:15px;line-height:1.5">' + safe + '</p>' +
      '<p style="font-size:12px;color:#9a958a">' + (ok ? 'Kembali ke DAMAR Control; jendela ini boleh ditutup.' : 'Kembali ke DAMAR Control dan coba lagi.') + '</p></div></body>';
  }

  function stopLoopback(providerId) {
    const entry = loopbackListeners.get(providerId);
    if (!entry) return;
    loopbackListeners.delete(providerId);
    if (entry.timer) clearTimeout(entry.timer);
    try { entry.server.close(); } catch {}
  }

  function startLoopbackListener(P, requestedPort) {
    const plan = LOOPBACK_CALLBACKS[P.id];
    stopLoopback(P.id);
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        handleLoopbackRequest(P, plan, req, res).catch(() => {
          try { res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }); res.end('DAMAR OAuth callback failed.'); } catch {}
        });
      });
      server.on('error', (e) => {
        const code = e && e.code === 'EADDRINUSE' ? 'OAUTH_CALLBACK_PORT_BUSY' : 'OAUTH_CALLBACK_LISTEN_FAILED';
        reject(fail(code, 502, { port: requestedPort }));
      });
      server.listen(requestedPort || 0, '127.0.0.1', () => {
        const port = server.address().port;
        const url = 'http://localhost:' + port + plan.path;
        const timer = setTimeout(() => stopLoopback(P.id), PENDING_TTL_MS);
        timer.unref?.();
        loopbackListeners.set(P.id, { server, url, timer });
        server.unref?.();
        log('oauth.loopback_ready', { provider: P.id, port });
        resolve({ server, url, port });
      });
    });
  }

  async function handleLoopbackRequest(P, plan, req, res) {
    const u = new URL(req.url || '/', 'http://localhost');
    if (u.pathname !== plan.path) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const error = u.searchParams.get('error') || undefined;
    const code = u.searchParams.get('code') || undefined;
    const state = u.searchParams.get('state') || undefined;
    let result;
    try {
      result = await handleCallback(P.id, { code, state, error });
    } catch (e) {
      result = { ok: false, error: e.message || 'OAUTH_FAILED' };
    }
    const ok = !!(result && result.ok);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(callbackResultPage(ok, ok ? ('Akun ' + P.label + ' berhasil terhubung.') : ('Login ' + P.label + ' tidak selesai (' + ((result && result.error) || 'OAUTH_FAILED') + ').')));
    const terminal = ok || ['OAUTH_DENIED', 'OAUTH_CODE_EXPIRED', 'OAUTH_EXCHANGE_FAILED', 'OAUTH_STATE_MISMATCH'].includes(result && result.error);
    if (terminal) stopLoopback(P.id);
  }

  function loadBundle(providerId) {
    const { P } = getProvider(providerId);
    return parseVaultBundle(keyStore.load(P.vaultId));
  }

  function saveBundle(providerId, bundle) {
    const { P, st } = getProvider(providerId);
    if (P.id === 'openrouter' && !bundle.refreshToken && !bundle.expiresAt) {
      // Preserve OpenRouter vault compatibility while still storing JSON if refresh metadata exists
      keyStore.save(P.vaultId, bundle.accessToken);
    } else {
      keyStore.save(P.vaultId, serializeVaultBundle(bundle));
    }
    st.expiresAt = bundle.expiresAt || null;
    st.hasRefreshToken = !!bundle.refreshToken;
    st.identity = bundle.identity || st.identity;
    st.connState = (bundle.expiresAt && bundle.expiresAt <= now()) ? 'expired' : 'connected';
  }

  async function syncToRegistry(providerId, bundle) {
    const { P, st } = getProvider(providerId);
    if (!registrySync) return;
    try {
      let r;
      if (typeof registrySync.connectProvider === 'function') {
        r = await registrySync.connectProvider(P.id, bundle, P);
      } else if (P.id === 'openrouter' && typeof registrySync.connect === 'function') {
        r = await registrySync.connect(bundle.accessToken);
      }
      st.syncNote = r && r.synced ? 'synced' : (r && r.note) || 'not-synced';
    } catch {
      st.syncNote = 'sync-failed';
    }
  }

  async function fetchProviderIdentity(P, accessToken) {
    try {
      if (P.id === 'openrouter' && P.keyInfoUrl) {
        const res = await doFetch(P.keyInfoUrl, { headers: { authorization: 'Bearer ' + accessToken } });
        if (res.status === 401 || res.status === 403) return { invalid: true };
        if (!res.ok) return null;
        const data = await res.json().catch(() => null);
        const d = (data && data.data) || {};
        return { label: typeof d.label === 'string' ? d.label.slice(0, 80) : null, usage: typeof d.usage === 'number' ? d.usage : null, limit: typeof d.limit === 'number' ? d.limit : null, isFreeTier: !!d.is_free_tier };
      }
      if (P.userInfoUrl) {
        const res = await doFetch(P.userInfoUrl, { headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json', 'user-agent': 'DAMAR/1.0' } });
        if (res.status === 401 || res.status === 403) return { invalid: true };
        if (!res.ok) return null;
        const d = await res.json().catch(() => null);
        if (!d || typeof d !== 'object') return null;
        const label = d.email || d.login || d.name || d.data?.email || d.data?.nickname || null;
        return label ? { label: String(label).slice(0, 80) } : null;
      }
      if (P.profileUrl) {
        const res = await doFetch(P.profileUrl, { headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' } });
        if (res.status === 401 || res.status === 403) return { invalid: true };
        if (!res.ok) return null;
        const d = await res.json().catch(() => null);
        const label = d?.account?.email_address || d?.email || d?.organization?.name || null;
        return label ? { label: String(label).slice(0, 80) } : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  async function start(providerIdOrOpts, maybeOpts) {
    // Support both legacy start({ callbackUrl }) for openrouter and start(providerId, { callbackUrl })
    const providerId = typeof providerIdOrOpts === 'string' ? providerIdOrOpts : 'openrouter';
    const opts = typeof providerIdOrOpts === 'string' ? (maybeOpts || {}) : (providerIdOrOpts || {});
    const { P, st } = getProvider(providerId);

    // Honest refusal for providers that cannot legally complete a one-click login without
    // a secret we are forbidden to ship. Legacy stored credentials still take the normal path.
    if (ONE_CLICK_BLOCKED[P.id] && !P.clientId) {
      throw fail('OAUTH_ONE_CLICK_UNAVAILABLE', 409, { provider: P.id, reason: ONE_CLICK_BLOCKED[P.id] });
    }

    // One-click providers carry a public client ID (or register one dynamically) and start
    // with zero stored credentials. Only providers whose flow truly needs an owner-created
    // OAuth app (client secret) still require vault credentials.
    if (needsOwnerClient(P) && !P.clientId) throw fail('OAUTH_CLIENT_NOT_CONFIGURED', 400);

    if (P.flow === 'openrouter-pkce') {
      const callbackUrl = opts.callbackUrl || '';
      if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/oauth\/openrouter\/callback$/.test(callbackUrl)) throw fail('OAUTH_CALLBACK_INVALID', 400);
      const verifier = b64url(crypto.randomBytes(32));
      const state = b64url(crypto.randomBytes(16));
      st.pending = { verifier, state, callbackUrl, at: now() };
      const u = new URL(P.authUrl);
      u.searchParams.set('callback_url', callbackUrl);
      u.searchParams.set('code_challenge', b64url(sha256(verifier)));
      u.searchParams.set('code_challenge_method', 'S256');
      u.searchParams.set('state', state);
      u.searchParams.set('key_label', P.keyLabel);
      log('oauth.start', { provider: P.id, flow: P.flow });
      return { provider: P.id, flow: 'auth-code', authorizeUrl: u.toString(), state, callbackUrl, expiresInSec: PENDING_TTL_MS / 1000 };
    }

    if (P.flow === 'auth-code') {
      let callbackUrl = opts.callbackUrl || '';
      let autoCallback = false;
      const plan = LOOPBACK_CALLBACKS[P.id];
      if (!callbackUrl && plan) {
        if (opts.loopback === false) {
          // Shape-only mode for tests: compute the redirect URI without binding a socket.
          callbackUrl = 'http://localhost:' + (plan.port || 1455) + plan.path;
          autoCallback = true;
        } else {
          const listener = await startLoopbackListener(P, opts.loopbackPort ?? plan.port);
          callbackUrl = listener.url;
          autoCallback = true;
        }
      } else {
        const validCb = new RegExp('^http://(127\\.0\\.0\\.1|localhost)(:\\d+)?/oauth/' + P.id.replace('-', '\\-') + '/callback$');
        if (!validCb.test(callbackUrl)) throw fail('OAUTH_CALLBACK_INVALID', 400);
      }
      const verifier = P.pkce ? b64url(crypto.randomBytes(32)) : null;
      const state = b64url(crypto.randomBytes(16));
      st.pending = { verifier, state, callbackUrl, at: now() };
      const u = new URL(P.authUrl);
      u.searchParams.set('response_type', 'code');
      if (P.clientId) u.searchParams.set('client_id', P.clientId);
      // iFlow's authorize endpoint expects `redirect`; every other provider uses `redirect_uri`.
      if (P.id === 'iflow') u.searchParams.set('redirect', callbackUrl);
      else u.searchParams.set('redirect_uri', callbackUrl);
      if (Array.isArray(P.scopes) && P.scopes.length) u.searchParams.set('scope', P.scopes.join(' '));
      u.searchParams.set('state', state);
      if (verifier) {
        u.searchParams.set('code_challenge', b64url(sha256(verifier)));
        u.searchParams.set('code_challenge_method', 'S256');
      }
      if (P.extraParams) {
        for (const [k, v] of Object.entries(P.extraParams)) u.searchParams.set(k, String(v));
      }
      log('oauth.start', { provider: P.id, flow: P.flow, autoCallback });
      return {
        provider: P.id,
        flow: 'auth-code',
        authorizeUrl: u.toString(),
        state,
        codeChallengeMethod: verifier ? 'S256' : null,
        callbackUrl,
        autoCallback,
        expiresInSec: PENDING_TTL_MS / 1000,
      };
    }

    if (P.flow === 'device-code') {
      return await startDeviceCode(P, st);
    }

    throw fail('OAUTH_FLOW_UNSUPPORTED', 400);
  }

  async function startDeviceCode(P, st) {
    const verifier = P.pkce ? b64url(crypto.randomBytes(32)) : null;
    const challenge = verifier ? b64url(sha256(verifier)) : null;

    if (P.id === 'kiro') {
      const regRes = await doFetch(P.oidcRegisterUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientName: P.clientName,
          clientType: 'public',
          scopes: P.scopes,
          grantTypes: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'],
        }),
      });
      const reg = await regRes.json().catch(() => null);
      if (!regRes.ok || !reg || !reg.clientId || !reg.clientSecret) {
        throw fail('OAUTH_DEVICE_INIT_FAILED', 502, { providerMessage: String(reg?.error_description || reg?.message || ('HTTP ' + regRes.status)).slice(0, 120) });
      }
      const devRes = await doFetch(P.deviceCodeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: reg.clientId, clientSecret: reg.clientSecret, startUrl: P.startUrl }),
      });
      const dev = await devRes.json().catch(() => null);
      if (!devRes.ok || !dev || !dev.deviceCode) {
        throw fail('OAUTH_DEVICE_INIT_FAILED', 502, { providerMessage: String(dev?.error_description || dev?.message || ('HTTP ' + devRes.status)).slice(0, 120) });
      }
      st.pending = {
        deviceCode: dev.deviceCode,
        clientId: reg.clientId,
        clientSecret: reg.clientSecret,
        at: now(),
        expiresAt: now() + ((Number(dev.expiresIn) || 600) * 1000),
      };
      log('oauth.device_start', { provider: P.id });
      return {
        provider: P.id,
        flow: 'device-code',
        deviceCode: dev.deviceCode,
        userCode: dev.userCode || '',
        verificationUri: dev.verificationUri || P.startUrl,
        verificationUriComplete: dev.verificationUriComplete || dev.verificationUri || P.startUrl,
        intervalSec: Number(dev.interval) || 5,
        expiresInSec: Number(dev.expiresIn) || 600,
      };
    }

    if (P.id === 'glm') {
      const initRes = await doFetch(P.cliInitUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await initRes.json().catch(() => null);
      const d = data?.data || data || {};
      const deviceCode = d.device_code || d.code || d.session_id;
      if (!initRes.ok || !deviceCode) {
        throw fail('OAUTH_DEVICE_INIT_FAILED', 502, { providerMessage: String(data?.message || data?.error || ('HTTP ' + initRes.status)).slice(0, 120) });
      }
      st.pending = { deviceCode, at: now(), expiresAt: now() + ((Number(d.expires_in) || 600) * 1000) };
      log('oauth.device_start', { provider: P.id });
      return {
        provider: P.id,
        flow: 'device-code',
        deviceCode,
        userCode: d.user_code || '',
        verificationUri: d.verification_uri || d.login_url || 'https://z.ai',
        verificationUriComplete: d.verification_uri_complete || d.login_url || d.verification_uri || 'https://z.ai',
        intervalSec: Number(d.interval) || 5,
        expiresInSec: Number(d.expires_in) || 600,
      };
    }

    // Standard RFC 8628 Device Authorization (github, qwen)
    const params = new URLSearchParams();
    params.set('client_id', P.clientId);
    if (Array.isArray(P.scopes) && P.scopes.length) params.set('scope', P.scopes.join(' '));
    if (challenge) {
      params.set('code_challenge', challenge);
      params.set('code_challenge_method', 'S256');
    }
    const res = await doFetch(P.deviceCodeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: params.toString(),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.device_code) {
      throw fail('OAUTH_DEVICE_INIT_FAILED', 502, { providerMessage: String(data?.error_description || data?.error || ('HTTP ' + res.status)).slice(0, 120) });
    }
    st.pending = {
      deviceCode: data.device_code,
      verifier,
      at: now(),
      expiresAt: now() + ((Number(data.expires_in) || 600) * 1000),
    };
    log('oauth.device_start', { provider: P.id });
    return {
      provider: P.id,
      flow: 'device-code',
      deviceCode: data.device_code,
      userCode: data.user_code || '',
      verificationUri: data.verification_uri || '',
      verificationUriComplete: data.verification_uri_complete || data.verification_uri || '',
      intervalSec: Number(data.interval) || 5,
      expiresInSec: Number(data.expires_in) || 600,
    };
  }

  async function exchangeTokenResponse(P, data, extra = null) {
    let accessToken = data.access_token || data.key || data.api_key || null;
    const refreshToken = data.refresh_token || null;
    const expiresIn = Number(data.expires_in);
    let expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? now() + expiresIn * 1000 : null;

    // GitHub Copilot exchanges the GitHub OAuth access token for a short-lived Copilot token when available
    if (P.id === 'github' && accessToken && P.copilotTokenUrl) {
      try {
        const copRes = await doFetch(P.copilotTokenUrl, {
          headers: {
            authorization: 'token ' + accessToken,
            accept: 'application/json',
            'editor-version': 'vscode/1.85.0',
            'editor-plugin-version': 'copilot-chat/0.26.7',
            'user-agent': 'GitHubCopilotChat/0.26.7',
          },
        });
        if (copRes.ok) {
          const cop = await copRes.json().catch(() => null);
          if (cop && typeof cop.token === 'string' && cop.token) {
            extra = { ...(extra || {}), githubOAuthToken: accessToken };
            accessToken = cop.token;
            if (Number.isFinite(Number(cop.expires_at))) expiresAt = Number(cop.expires_at) * 1000;
          }
        }
      } catch {}
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw fail('OAUTH_EXCHANGE_FAILED', 502, { providerMessage: String(data?.error_description || data?.error || 'missing access_token').slice(0, 120) });
    }
    return {
      accessToken,
      refreshToken,
      expiresAt,
      tokenType: data.token_type || 'Bearer',
      scope: data.scope || null,
      obtainedAt: now(),
      extra,
    };
  }

  async function finalizeConnection(P, st, bundle) {
    const idn = await fetchProviderIdentity(P, bundle.accessToken);
    if (idn && idn.invalid) {
      st.connState = 'invalid';
      st.identity = null;
      bundle.identity = null;
    } else if (idn) {
      st.identity = idn;
      bundle.identity = idn;
    }
    saveBundle(P.id, bundle);
    st.lastOutcome = 'connected';
    await syncToRegistry(P.id, bundle);
    log('oauth.connected', { provider: P.id, hasRefreshToken: !!bundle.refreshToken });
    return { ok: true, provider: P.id, expiresAt: bundle.expiresAt, hasRefreshToken: !!bundle.refreshToken, identity: st.identity, sync: st.syncNote };
  }

  async function handleCallback(providerIdOrParams, maybeParams) {
    // Legacy signature: handleCallback({ code, state, error }) -> openrouter
    const providerId = typeof providerIdOrParams === 'string' ? providerIdOrParams : 'openrouter';
    const rawParams = typeof providerIdOrParams === 'string' ? (maybeParams || {}) : (providerIdOrParams || {});
    const { P, st } = getProvider(providerId);
    const { code, state, error } = parseCallbackInput(rawParams);

    if (error) { st.pending = null; st.lastOutcome = 'denied'; log('oauth.denied', { provider: P.id }); return { ok: false, error: 'OAUTH_DENIED' }; }
    if (!st.pending || !state || state !== st.pending.state) { st.lastOutcome = 'state-mismatch'; return { ok: false, error: 'OAUTH_STATE_MISMATCH' }; }
    if (now() - st.pending.at > PENDING_TTL_MS) { st.pending = null; st.lastOutcome = 'expired'; return { ok: false, error: 'OAUTH_CODE_EXPIRED' }; }
    if (typeof code !== 'string' || !code) return { ok: false, error: 'OAUTH_CODE_MISSING' };

    const { verifier, callbackUrl } = st.pending;
    st.pending = null; // single-use

    if (P.flow === 'openrouter-pkce') {
      const res = await doFetch(P.keysUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, code_verifier: verifier }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || typeof data.key !== 'string') {
        st.lastOutcome = 'exchange-failed';
        throw fail('OAUTH_EXCHANGE_FAILED', 502, { providerMessage: String((data && (data.error?.message || data.error)) || ('HTTP ' + res.status)).slice(0, 120) });
      }
      const bundle = { accessToken: data.key, refreshToken: null, expiresAt: null, tokenType: 'Bearer', obtainedAt: now() };
      return await finalizeConnection(P, st, bundle);
    }

    // Standard OAuth 2.0 Authorization Code (+ PKCE) exchange
    let res;
    if (P.tokenEncoding === 'json') {
      const body = {
        grant_type: 'authorization_code',
        code,
        redirect_uri: callbackUrl,
        client_id: P.clientId,
        ...(P.clientSecret ? { client_secret: P.clientSecret } : {}),
        ...(verifier ? { code_verifier: verifier } : {}),
        ...(state ? { state } : {}),
      };
      res = await doFetch(P.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
    } else {
      const form = new URLSearchParams();
      form.set('grant_type', 'authorization_code');
      form.set('code', code);
      form.set('redirect_uri', callbackUrl);
      if (P.clientId) form.set('client_id', P.clientId);
      if (P.clientSecret) form.set('client_secret', P.clientSecret);
      if (verifier) form.set('code_verifier', verifier);
      res = await doFetch(P.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() });
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      st.lastOutcome = 'exchange-failed';
      throw fail('OAUTH_EXCHANGE_FAILED', 502, { providerMessage: String(data?.error_description || data?.error || ('HTTP ' + res.status)).slice(0, 120) });
    }
    const bundle = await exchangeTokenResponse(P, data);
    return await finalizeConnection(P, st, bundle);
  }

  async function pollDeviceCode(providerId, { deviceCode } = {}) {
    const { P, st } = getProvider(providerId);
    if (P.flow !== 'device-code') throw fail('OAUTH_NOT_DEVICE_FLOW', 400);
    const pending = st.pending;
    const code = deviceCode || pending?.deviceCode;
    if (!code) return { ok: false, error: 'OAUTH_DEVICE_NOT_STARTED' };
    if (pending && pending.expiresAt && now() > pending.expiresAt) {
      st.pending = null;
      st.lastOutcome = 'expired';
      return { ok: false, error: 'OAUTH_DEVICE_EXPIRED' };
    }

    let res, data;
    if (P.id === 'kiro') {
      res = await doFetch(P.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          clientId: pending?.clientId,
          clientSecret: pending?.clientSecret,
          deviceCode: code,
          grantType: 'urn:ietf:params:oauth:grant-type:device_code',
        }),
      });
      data = await res.json().catch(() => null);
    } else if (P.id === 'glm') {
      res = await doFetch(P.cliPollUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ device_code: code, code }),
      });
      data = await res.json().catch(() => null);
    } else {
      const form = new URLSearchParams();
      form.set('client_id', P.clientId);
      form.set('device_code', code);
      form.set('grant_type', 'urn:ietf:params:oauth:grant-type:device_code');
      if (pending?.verifier) form.set('code_verifier', pending.verifier);
      res = await doFetch(P.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: form.toString(),
      });
      data = await res.json().catch(() => null);
    }

    const payload = data?.data || data || {};
    const errCode = payload.error || data?.error || (payload.status === 'pending' ? 'authorization_pending' : null);
    if (errCode === 'authorization_pending' || errCode === 'slow_down') {
      return { ok: false, pending: true, error: errCode };
    }
    if (!res.ok || errCode) {
      st.pending = null;
      st.lastOutcome = 'exchange-failed';
      return { ok: false, pending: false, error: String(errCode || ('HTTP_' + res.status)) };
    }

    const extra = P.id === 'kiro' && pending ? { clientId: pending.clientId, clientSecret: pending.clientSecret } : null;
    st.pending = null;
    const bundle = await exchangeTokenResponse(P, payload, extra);
    return await finalizeConnection(P, st, bundle);
  }

  async function refreshToken(providerId) {
    const { P, st } = getProvider(providerId);
    const current = loadBundle(P.id);
    if (!current) throw fail('OAUTH_NOT_CONNECTED', 409);

    // GitHub Copilot refreshes via stored GitHub OAuth token
    if (P.id === 'github' && current.extra?.githubOAuthToken && P.copilotTokenUrl) {
      const bundle = await exchangeTokenResponse(P, { access_token: current.extra.githubOAuthToken }, current.extra);
      bundle.identity = current.identity;
      saveBundle(P.id, bundle);
      await syncToRegistry(P.id, bundle);
      log('oauth.refreshed', { provider: P.id });
      return { ok: true, provider: P.id, expiresAt: bundle.expiresAt };
    }

    if (!current.refreshToken || !P.tokenUrl) {
      throw fail('OAUTH_REFRESH_UNSUPPORTED', 409);
    }

    let res;
    if (P.id === 'kiro') {
      res = await doFetch(P.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          clientId: current.extra?.clientId,
          clientSecret: current.extra?.clientSecret,
          refreshToken: current.refreshToken,
          grantType: 'refresh_token',
        }),
      });
    } else if (P.tokenEncoding === 'json') {
      res = await doFetch(P.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token',
          refresh_token: current.refreshToken,
          client_id: P.clientId,
          ...(P.clientSecret ? { client_secret: P.clientSecret } : {}),
        }),
      });
    } else {
      const form = new URLSearchParams();
      form.set('grant_type', 'refresh_token');
      form.set('refresh_token', current.refreshToken);
      if (P.clientId) form.set('client_id', P.clientId);
      if (P.clientSecret) form.set('client_secret', P.clientSecret);
      if (Array.isArray(P.scopes) && P.scopes.length && P.id === 'codex') form.set('scope', P.scopes.join(' '));
      res = await doFetch(P.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: form.toString(),
      });
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.access_token) {
      st.connState = 'invalid';
      st.lastOutcome = 'refresh-failed';
      throw fail('OAUTH_REFRESH_FAILED', 502, { providerMessage: String(data?.error_description || data?.error || ('HTTP ' + res.status)).slice(0, 120) });
    }
    const bundle = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || current.refreshToken,
      expiresAt: Number.isFinite(Number(data.expires_in)) && Number(data.expires_in) > 0 ? now() + Number(data.expires_in) * 1000 : current.expiresAt,
      tokenType: data.token_type || current.tokenType || 'Bearer',
      scope: data.scope || current.scope || null,
      identity: current.identity || null,
      obtainedAt: now(),
      extra: current.extra || null,
    };
    saveBundle(P.id, bundle);
    st.lastOutcome = 'refreshed';
    await syncToRegistry(P.id, bundle);
    log('oauth.refreshed', { provider: P.id });
    return { ok: true, provider: P.id, expiresAt: bundle.expiresAt };
  }

  async function refreshIfNeeded(providerId) {
    const { P } = getProvider(providerId);
    const bundle = loadBundle(P.id);
    if (!bundle) return { refreshed: false, reason: 'not-connected' };
    const lead = P.refreshLeadMs || DEFAULT_REFRESH_LEAD_MS;
    if (!bundle.expiresAt || bundle.expiresAt - lead > now()) {
      return { refreshed: false, reason: 'fresh', expiresAt: bundle.expiresAt };
    }
    if (!bundle.refreshToken && !(P.id === 'github' && bundle.extra?.githubOAuthToken)) {
      return { refreshed: false, reason: 'no-refresh-token', expiresAt: bundle.expiresAt };
    }
    const r = await refreshToken(P.id);
    return { refreshed: true, ...r };
  }

  async function refreshDueAll() {
    const results = [];
    for (const id of Object.keys(PROVIDERS)) {
      try {
        const r = await refreshIfNeeded(id);
        if (r.refreshed) results.push({ id, ok: true, expiresAt: r.expiresAt });
      } catch (e) {
        results.push({ id, ok: false, error: e.message });
      }
    }
    return results;
  }

  let refreshTimer = null;
  function startAutoRefresh(intervalMs = 60 * 1000) {
    stopAutoRefresh();
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    refreshTimer = setInterval(() => { refreshDueAll().catch(() => {}); }, intervalMs);
    refreshTimer.unref?.();
  }
  function stopAutoRefresh() {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  }

  async function checkIdentity(providerId = 'openrouter') {
    const { P, st } = getProvider(providerId);
    const bundle = loadBundle(P.id);
    if (!bundle) { st.connState = 'disconnected'; st.identity = null; return status(); }
    try { await refreshIfNeeded(P.id); } catch {}
    const latest = loadBundle(P.id) || bundle;
    const idn = await fetchProviderIdentity(P, latest.accessToken);
    if (idn && idn.invalid) { st.connState = 'invalid'; st.identity = null; }
    else if (idn) { st.identity = idn; st.connState = 'connected'; }
    else if (latest.expiresAt && latest.expiresAt <= now()) { st.connState = 'expired'; }
    else { st.connState = 'connected'; }
    return status();
  }

  function status() {
    return {
      connections: Object.values(PROVIDERS).map((P) => {
        const st = states.get(P.id);
        const storedClient = getClientCredentials(P.id);
        const effective = storedClient ? { ...P, clientId: storedClient.clientId || P.clientId, clientSecret: storedClient.clientSecret || P.clientSecret || '' } : P;
        const present = keyStore.has(P.vaultId);
        let connState = present ? st.connState : 'disconnected';
        if (present && connState === 'connected' && st.expiresAt && st.expiresAt <= now()) connState = 'expired';
        return {
          id: P.id,
          alias: P.alias,
          label: P.label,
          flow: P.flow === 'device-code' ? 'device-code' : 'auth-code',
          pkce: !!P.pkce || P.flow === 'openrouter-pkce',
          status: connState,
          expiresAt: st.expiresAt,
          hasRefreshToken: st.hasRefreshToken,
          hasClient: !needsOwnerClient(effective),
          requiresClientSecret: needsOwnerClient(effective),
          oneClickBlocked: !!(ONE_CLICK_BLOCKED[P.id] && !effective.clientId),
          oneClickBlockedReason: ONE_CLICK_BLOCKED[P.id] && !effective.clientId ? ONE_CLICK_BLOCKED[P.id] : null,
          autoCallback: !!LOOPBACK_CALLBACKS[P.id],
          identity: st.identity,
          sync: st.syncNote,
          lastOutcome: st.lastOutcome,
          models: P.models || [],
        };
      }),
    };
  }

  async function disconnect(providerId = 'openrouter') {
    const { P, st } = getProvider(providerId);
    stopLoopback(P.id);
    keyStore.forget(P.vaultId);
    if (registrySync) {
      try {
        if (typeof registrySync.disconnectProvider === 'function') await registrySync.disconnectProvider(P.id);
        else if (P.id === 'openrouter' && typeof registrySync.disconnect === 'function') await registrySync.disconnect();
      } catch {}
    }
    st.identity = null; st.pending = null; st.connState = 'disconnected'; st.expiresAt = null; st.hasRefreshToken = false; st.lastOutcome = 'disconnected'; st.syncNote = null;
    log('oauth.disconnected', { provider: P.id });
    return { ok: true, provider: P.id };
  }

  async function handleR9(req, res, url, { who, json, body, readBody }) {
    if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
    const p = url.pathname;
    const bodyOf = async () => {
      if (typeof body === 'function') return await body(req);
      if (typeof readBody === 'function') return await readBody();
      const chunks = [];
      for await (const c of req) chunks.push(c);
      if (!chunks.length) return {};
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
    };
    try {
      if (req.method === 'GET' && p === '/api/r9/oauth') return json(200, { success: true, data: status() });
      const mc = p.match(/^\/api\/r9\/oauth\/([a-z0-9-]+)\/client$/);
      if (mc && req.method === 'POST') {
        const [, providerId] = mc;
        if (!PROVIDERS[providerId]) return json(404, { success: false, error: 'OAUTH_PROVIDER_UNKNOWN' });
        const b = await bodyOf();
        const data = setClientCredentials(providerId, b || {});
        return json(200, { success: true, data });
      }
      if (mc && req.method === 'DELETE') {
        const [, providerId] = mc;
        if (!PROVIDERS[providerId]) return json(404, { success: false, error: 'OAUTH_PROVIDER_UNKNOWN' });
        const data = forgetClientCredentials(providerId);
        return json(200, { success: true, data });
      }
      const m = p.match(/^\/api\/r9\/oauth\/([a-z0-9-]+)\/(start|exchange|poll|check|refresh|disconnect)$/);
      if (m && req.method === 'POST') {
        const [, providerId, action] = m;
        if (!PROVIDERS[providerId]) return json(404, { success: false, error: 'OAUTH_PROVIDER_UNKNOWN' });
        if (action === 'start') {
          const host = req.headers.host || '127.0.0.1';
          // Managed loopback providers open their own listener; the rest use Core's callback route.
          const opts = LOOPBACK_CALLBACKS[providerId] ? {} : { callbackUrl: 'http://' + host + '/oauth/' + providerId + '/callback' };
          const data = await start(providerId, opts);
          return json(200, { success: true, data });
        }
        if (action === 'exchange') {
          const body = await bodyOf();
          const data = await handleCallback(providerId, body || {});
          if (!data.ok) return json(400, { success: false, error: data.error });
          return json(200, { success: true, data });
        }
        if (action === 'poll') {
          const body = await bodyOf();
          const data = await pollDeviceCode(providerId, body || {});
          return json(200, { success: true, data });
        }
        if (action === 'check') return json(200, { success: true, data: await checkIdentity(providerId) });
        if (action === 'refresh') return json(200, { success: true, data: await refreshToken(providerId) });
        if (action === 'disconnect') return json(200, { success: true, data: await disconnect(providerId) });
      }
    } catch (e) {
      if (e.status) return json(e.status, { success: false, error: e.message, ...(e.data ? { data: e.data } : {}) });
      throw e;
    }
    return json(404, { success: false, error: 'NOT_FOUND' });
  }

  async function handleCallbackHttp(req, res, url, providerId = 'openrouter') {
    const q = url.searchParams;
    const label = PROVIDERS[providerId]?.label || providerId;
    let result;
    try {
      result = await handleCallback(providerId, {
        code: q.get('code') || undefined,
        state: q.get('state') || undefined,
        error: q.get('error') || undefined,
      });
    } catch (e) {
      result = { ok: false, error: e.message || 'OAUTH_FAILED' };
    }
    const msg = result.ok
      ? 'Terhubung. Akun ' + label + ' sekarang terhubung ke DAMAR. Kembali ke Control Dashboard.'
      : 'Login ' + label + ' tidak selesai (' + result.error + '). Kembali ke Control Dashboard dan coba lagi.';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset="utf-8"><title>DAMAR OAuth</title><body style="font-family:system-ui;background:#0b0b0d;color:#e8e3d8;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center;max-width:420px;padding:20px"><h2>DAMAR</h2><p>' + msg + '</p></div>');
    return result;
  }

  return {
    start,
    handleCallback,
    handleCallbackHttp,
    pollDeviceCode,
    refreshToken,
    refreshIfNeeded,
    refreshDueAll,
    startAutoRefresh,
    stopAutoRefresh,
    handleR9,
    status,
    disconnect,
    checkIdentity,
    loadBundle,
    setClientCredentials,
    getClientCredentials,
    forgetClientCredentials,
    apiKey: (providerId = 'openrouter') => loadBundle(providerId)?.accessToken || null,
    _pendingState: (providerId = 'openrouter') => (states.get(providerId)?.pending?.state || null),
  };
}

module.exports = { createOAuthLogin, PROVIDERS, SUBSCRIPTION_PROVIDER_IDS };
