'use strict';
// No cooldown gate: one model's upstream failure must never park the connection's only key and
// block other models on the same connection (lucif chat ok, then 503, then every turn 503).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createKeyPool } = require('../src/core-host/provider-keys.cjs');
const { createProviderRouter } = require('../src/core-host/provider-router.cjs');

test('503/429/401 are recorded but the key is usable again immediately', () => {
  const pool = createKeyPool();
  pool.set('9router', [{ kid: 'primary', secret: 'sk-test-1234' }]);
  for (const outcome of [503, 503, 429, 401, 'network']) {
    const key = pool.pick('9router');
    assert.ok(key, `key must be pickable before ${outcome}`);
    pool.done('9router', key.kid);
    assert.equal(pool.report('9router', key.kid, outcome), true, 'failover within the request');
    const view = pool.view('9router').keys[0];
    assert.notEqual(view.status, 'cooldown');
    assert.equal(view.health.cooldownUntil, 0);
    assert.ok(pool.pick('9router'), `key must be pickable immediately after ${outcome}`);
    pool.done('9router', 'primary');
  }
  assert.equal(pool.view('9router').keys[0].health.failures, 5);
  assert.equal(pool.healthSnapshot()['9router'].primary.cooldownUntil, 0);
});

test('persisted cooldown from an older build is ignored on restore', () => {
  const pool = createKeyPool({ health: { '9router': { primary: { cooldownUntil: Date.now() + 600000, failures: 3, lastError: '503' } } } });
  pool.set('9router', [{ kid: 'primary', secret: 'sk-test-1234' }]);
  assert.ok(pool.pick('9router'), 'legacy cooldownUntil must not block the key');
  assert.equal(pool.view('9router').keys[0].health.cooldownUntil, 0);
});

test('combo fallback: second model on the same connection runs after first model 503', async () => {
  const pool = createKeyPool();
  pool.set('9router', [{ kid: 'primary', secret: 'sk-test-1234' }]);
  const router = createProviderRouter({ registry: { pool, persistHealth() {} } });
  const seen = [];
  const r = await router.attempt(
    [{ id: '9router', model: 'ag/gemini-4-neon-low' }, { id: '9router', model: 'lucif/lucif-flash' }],
    async t => { seen.push(t.model); return t.model.startsWith('ag/') ? { ok: false, status: 503 } : { ok: true, value: 'ok' }; },
  );
  assert.equal(r.ok, true);
  assert.deepEqual(seen, ['ag/gemini-4-neon-low', 'ag/gemini-4-neon-low', 'lucif/lucif-flash'], 'compressed retry on same model first, then fallback');
  assert.equal(pool.view('9router').keys[0].health.cooldownUntil, 0);
});

test('same model preserved: compressed-window retry before any fallback', async () => {
  const pool = createKeyPool();
  pool.set('9router', [{ kid: 'primary', secret: 'sk-test-1234' }]);
  const router = createProviderRouter({ registry: { pool, persistHealth() {} } });
  const seen = [];
  const r = await router.attempt(
    [{ id: '9router', model: 'lucif/lucif-flash' }, { id: '9router', model: 'cx/gpt-6-luna' }],
    async (t, key, compressed) => { seen.push([t.model, compressed]); return compressed ? { ok: true, value: 'ok' } : { ok: false, status: 503 }; },
  );
  assert.equal(r.ok, true);
  assert.equal(r.target.model, 'lucif/lucif-flash', 'model preserved, no fallback');
  assert.deepEqual(seen, [['lucif/lucif-flash', false], ['lucif/lucif-flash', true]]);
});

test('fallback only when model truly dead: compressed retry also fails', async () => {
  const pool = createKeyPool();
  pool.set('9router', [{ kid: 'primary', secret: 'sk-test-1234' }]);
  const router = createProviderRouter({ registry: { pool, persistHealth() {} } });
  const seen = [];
  const r = await router.attempt(
    [{ id: '9router', model: 'lucif/lucif-flash' }, { id: '9router', model: 'cx/gpt-6-luna' }],
    async (t, key, compressed) => { seen.push([t.model, compressed]); return t.model.startsWith('lucif') ? { ok: false, status: 503 } : { ok: true, value: 'ok' }; },
  );
  assert.equal(r.ok, true);
  assert.deepEqual(seen, [['lucif/lucif-flash', false], ['lucif/lucif-flash', true], ['cx/gpt-6-luna', false]]);
});

test('auth death falls back immediately, compression cannot help', async () => {
  const pool = createKeyPool();
  pool.set('9router', [{ kid: 'primary', secret: 'sk-test-1234' }]);
  const router = createProviderRouter({ registry: { pool, persistHealth() {} } });
  const seen = [];
  const r = await router.attempt(
    [{ id: '9router', model: 'lucif/lucif-flash' }, { id: '9router', model: 'cx/gpt-6-luna' }],
    async (t, key, compressed) => { seen.push([t.model, compressed]); return t.model.startsWith('lucif') ? { ok: false, status: 401 } : { ok: true, value: 'ok' }; },
  );
  assert.equal(r.ok, true);
  assert.deepEqual(seen, [['lucif/lucif-flash', false], ['cx/gpt-6-luna', false]]);
});

test('compressBody keeps system and newest user turn, drops the middle, caps size', () => {
  const { compressBody } = require('../src/core-host/provider-router.cjs');
  const messages = [{ role: 'system', content: 'SYS' }];
  for (let i = 0; i < 30; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: `turn-${i} ` + 'x'.repeat(4000) });
  messages.push({ role: 'user', content: 'PERTANYAAN TERAKHIR' });
  const out = compressBody({ model: 'm', messages });
  assert.equal(out.messages[0].content, 'SYS');
  assert.equal(out.messages.at(-1).content, 'PERTANYAAN TERAKHIR');
  assert.ok(out.messages.length < messages.length);
  const total = out.messages.reduce((n, m) => n + m.content.length, 0);
  assert.ok(total <= 20000, `compressed total ${total}`);
  assert.equal(out.messages[1].role, 'user', 'never starts mid-exchange');
});
