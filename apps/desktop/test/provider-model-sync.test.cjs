'use strict';
// Unit tests for provider catalog sync: boot/periodic sync, persistent snapshots,
// automatic diff, stale fallback, owner upstreamMissing markers, and activeModelMissing guard.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { test } = require('node:test');
const { createProviderRegistry, CATALOG_SYNC_INTERVAL_MS } = require('../src/core-host/provider-registry.cjs');
const { createProviderAdminRoutes } = require('../src/core-host/provider-admin-routes.cjs');

function memoryKeys(initial = {}) {
  const saved = { ...initial };
  return { saved, load: id => saved[id] ?? null, has: id => Object.hasOwn(saved, id), save(id, k) { saved[id] = k; }, forget(id) { delete saved[id]; } };
}
function memoryGrants(now = () => 1000) {
  let revision = 0; const grants = {};
  return { grants,
    grant(g) { revision++; grants[g.provider] = { ...g, revision }; },
    revoke(approval, provider) { revision++; delete grants[provider]; },
    view: () => ({ revision, grants: Object.values(grants).map(g => ({ ...g, effective: now() < g.expiresAt })) }),
    authorization(provider, baseUrl, model) { const g = grants[provider]; return g && now() < g.expiresAt && g.baseUrl === baseUrl && (g.model === '*' || g.model === model) ? { revision: g.revision, limits: {} } : null; } };
}
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-model-sync-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('catalog sync: adds new upstream models, drops removed ones, and persists snapshot across reload', async t => {
  const original = global.fetch; t.after(() => { global.fetch = original; });
  let clock = 10000;
  let upstream = ['kohak/deepseek-v2', 'kohak/gpt-4o'];
  global.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: upstream.map(id => ({ id })) }) });
  const dir = tmp(t), routeFile = path.join(dir, 'provider-connections.json');
  const registry = createProviderRegistry({ keyStore: memoryKeys(), routeFile, now: () => clock });
  await registry.connect('router', { baseUrl: 'http://127.0.0.1:20127/v1' });
  assert.deepEqual([...await registry.models('router')], ['kohak/deepseek-v2', 'kohak/gpt-4o']);
  assert.equal(registry.catalogStatus('router').syncedAt, 10000);
  assert.equal(registry.catalogStatus('router').stale, false);

  const snapshotFile = path.join(dir, 'provider-catalog-snapshots.json');
  assert.equal(fs.existsSync(snapshotFile), true, 'companion snapshot file is written');

  clock = 25000;
  upstream = ['kohak/deepseek-pro', 'kohak/gpt-4o'];
  const synced = await registry.syncAll();
  assert.equal(synced.length, 1);
  assert.equal(synced[0].ok, true);
  assert.equal(synced[0].syncedAt, 25000);
  assert.deepEqual([...await registry.models('router')], ['kohak/deepseek-pro', 'kohak/gpt-4o']);

  const reloaded = createProviderRegistry({ keyStore: memoryKeys(), routeFile, now: () => 26000 });
  assert.deepEqual(reloaded.catalogEntries('router').map(e => e.id), ['kohak/deepseek-pro', 'kohak/gpt-4o']);
  assert.equal(reloaded.catalogStatus('router').syncedAt, 25000);
  assert.equal(reloaded.catalogStatus('router').snapshotAgeMs, 1000);
  assert.equal(reloaded.catalogStatus('router').stale, false);
});

test('catalog sync: failed fetch keeps last snapshot intact and marks catalog stale with age', async t => {
  const original = global.fetch; t.after(() => { global.fetch = original; });
  let clock = 10000;
  let failFetch = false;
  global.fetch = async () => {
    if (failFetch) throw Error('network down');
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'm-1' }, { id: 'm-2' }] }) };
  };
  const dir = tmp(t), routeFile = path.join(dir, 'provider-connections.json');
  const registry = createProviderRegistry({ keyStore: memoryKeys(), routeFile, now: () => clock });
  await registry.connect('router', { baseUrl: 'http://127.0.0.1:20127/v1' });

  clock = 15000;
  failFetch = true;
  const [res] = await registry.syncAll();
  assert.equal(res.ok, false);
  assert.equal(res.stale, true);
  assert.equal(res.syncedAt, 10000);
  assert.equal(res.snapshotAgeMs, 5000);
  assert.equal(res.lastError, 'PROVIDER_UNREACHABLE');

  const models = await registry.models('router');
  assert.deepEqual([...models], ['m-1', 'm-2'], 'cached snapshot remains selectable when upstream is down');
  const savedSnap = JSON.parse(fs.readFileSync(path.join(dir, 'provider-catalog-snapshots.json'), 'utf8'));
  assert.deepEqual(savedSnap.snapshots.router.upstream, ['m-1', 'm-2']);
  assert.equal(savedSnap.snapshots.router.syncedAt, 10000);
});

test('catalog sync: owner extraModels and aliases missing from upstream stay selectable and are marked upstreamMissing', async t => {
  const original = global.fetch; t.after(() => { global.fetch = original; });
  global.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'm-live' }] }) });
  const grants = memoryGrants(), dir = tmp(t), routeFile = path.join(dir, 'provider-connections.json');
  const registry = createProviderRegistry({ keyStore: memoryKeys(), routeFile, modelGrants: grants, now: () => 5000 });
  await registry.connect('router', { baseUrl: 'http://127.0.0.1:20127/v1' });
  grants.grant({ provider: 'router', baseUrl: 'http://127.0.0.1:20127/v1', model: '*', expiresAt: 99999 });
  registry.editCatalog('router', { addModel: 'owner-dead-model' });
  registry.editCatalog('router', { alias: { name: 'dead-alias', model: 'm-removed' } });
  registry.editCatalog('router', { alias: { name: 'live-alias', model: 'm-live' } });

  const models = await registry.models('router');
  assert.deepEqual([...models], ['m-live', 'owner-dead-model', 'dead-alias', 'live-alias']);

  const entries = registry.catalogEntries('router');
  assert.deepEqual(entries, [
    { id: 'm-live', source: 'upstream', upstreamMissing: false },
    { id: 'owner-dead-model', source: 'extra', upstreamMissing: true },
    { id: 'dead-alias', source: 'alias', target: 'm-removed', upstreamMissing: true },
    { id: 'live-alias', source: 'alias', target: 'm-live', upstreamMissing: false },
  ]);

  const gwCatalog = registry.catalog();
  assert.equal(gwCatalog.find(x => x.model === 'owner-dead-model').upstreamMissing, true);
  assert.equal(gwCatalog.find(x => x.model === 'dead-alias').upstreamMissing, true);
  assert.equal(gwCatalog.find(x => x.model === 'live-alias').upstreamMissing, false);
});

test('activeModelMissing guard: surfaces warning and suggestions via provider admin route without switching or blocking', async t => {
  const original = global.fetch; t.after(() => { global.fetch = original; });
  let clock = 1000;
  let upstream = ['kohak/deepseek-v2', 'openai/gpt-4o'];
  global.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: upstream.map(id => ({ id })) }) });
  const grants = memoryGrants(() => clock), dir = tmp(t), routeFile = path.join(dir, 'provider-connections.json');
  const registry = createProviderRegistry({ keyStore: memoryKeys(), routeFile, modelGrants: grants, applyLive: async () => {}, now: () => clock });
  await registry.connect('router', { baseUrl: 'http://127.0.0.1:20127/v1' });
  grants.grant({ provider: 'router', baseUrl: 'http://127.0.0.1:20127/v1', model: '*', expiresAt: 999999 });
  await registry.select('router', 'kohak/deepseek-v2');
  assert.equal(registry.list().activeModelMissing, null);

  clock = 5000;
  upstream = ['kohak/deepseek-pro', 'kohak/deepseek-chat', 'openai/gpt-4o'];
  await registry.syncAll();

  assert.equal(registry.active().model, 'kohak/deepseek-v2', 'active model is never silently changed');
  assert.equal(registry.active().executable, true, 'chat execution is never blocked');

  const warn = registry.list().activeModelMissing;
  assert.ok(warn, 'activeModelMissing warning is surfaced');
  assert.equal(warn.connection, 'router');
  assert.equal(warn.model, 'kohak/deepseek-v2');
  assert.equal(warn.syncedAt, 5000);
  assert.ok(warn.suggestions.length >= 1);
  assert.ok(warn.suggestions[0].startsWith('kohak/deepseek-'), 'closest name match is suggested first');

  const admin = createProviderAdminRoutes({ registry, router: { concurrency: () => ({}) }, gateway: null });
  let statusCode = 0, payload = null;
  await admin.handle(
    { method: 'GET' },
    {},
    new URL('http://127.0.0.1:29623/api/r9/provider-admin/state'),
    { who: 'owner', json: (s, v) => { statusCode = s; payload = v; return true; }, body: async () => ({}), enqueue: fn => fn() },
  );
  assert.equal(statusCode, 200);
  assert.deepEqual(payload.data.activeModelMissing, warn);
  assert.equal(payload.data.connections[0].catalogSync.syncedAt, 5000);

  // If the owner explicitly adds the missing model to extraModels, the warning clears.
  registry.editCatalog('router', { addModel: 'kohak/deepseek-v2' });
  assert.equal(registry.list().activeModelMissing, null);
});

test('catalog sync scheduler: default interval is 15 minutes; startCatalogSync runs boot + periodic sync and stops cleanly', async t => {
  assert.equal(CATALOG_SYNC_INTERVAL_MS, 15 * 60 * 1000);
  const original = global.fetch; t.after(() => { global.fetch = original; });
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'm-' + calls }] }) }; };
  const dir = tmp(t), routeFile = path.join(dir, 'provider-connections.json');
  const registry = createProviderRegistry({ keyStore: memoryKeys(), routeFile });
  t.after(() => registry.stopCatalogSync());
  await registry.connect('router', { baseUrl: 'http://127.0.0.1:20127/v1' });
  assert.equal(calls, 1);

  registry.startCatalogSync({ intervalMs: 30, initialDelayMs: 0 });
  await new Promise(r => setTimeout(r, 95));
  registry.stopCatalogSync();
  const afterStop = calls;
  assert.ok(afterStop >= 3, 'boot sync plus at least one periodic tick ran');
  await new Promise(r => setTimeout(r, 60));
  assert.equal(calls, afterStop, 'stopCatalogSync halts further periodic fetches');
});
