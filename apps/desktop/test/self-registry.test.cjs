'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const registry = require('../src/core-host/self-registry.cjs');
const selfModel = require('../src/core-host/self-model.cjs');
const mataQuery = require('../src/mata-dewa/query.cjs');

test('registry is built from real code: organs, Mata Dewa kinds/layers, tools', () => {
  const reg = registry.defaultRegistry();
  assert.ok(reg.entries.filter(e => e.kind === 'organ').length >= 10);
  for (const kind of ['cuaca', 'petir', 'gempa', 'cctv', 'satelit', 'penerbangan', 'kapal', 'kebakaran'])
    assert.ok(reg.byId.has('mata-dewa:' + kind), 'missing kind ' + kind);
  for (const layer of mataQuery.LAYERS)
    assert.ok(reg.byId.has('mata-dewa-layer:' + layer.id), 'missing layer ' + layer.id);
  assert.ok(reg.byId.has('tool:mata_dewa_query'));
  assert.ok(reg.byId.has('tool:organ_open'));
  const cuaca = reg.byId.get('mata-dewa:cuaca');
  assert.match(cuaca.invoke, /mata_dewa_query/);
  assert.match(cuaca.coverage, /MET Norway|Open-Meteo/);
  assert.deepEqual(cuaca.examples, ['cuaca Semarang']);
});

test('a new feature without registration fails the gate', () => {
  const reg = registry.defaultRegistry();
  assert.equal(registry.assertRegistered(reg, ['mata-dewa:cuaca', 'mata-dewa:petir']), true);
  assert.throws(() => registry.assertRegistered(reg, ['fitur-baru-tanpa-registrasi']),
    /SELF_REGISTRY_MISSING:fitur-baru-tanpa-registrasi/);
});

test('natural commands match Mata Dewa coverage, not the web', () => {
  const reg = registry.defaultRegistry();
  assert.ok(registry.matchCoverage(reg, 'cuaca Semarang').some(e => e.id === 'mata-dewa:cuaca'));
  assert.ok(registry.matchCoverage(reg, 'kapan terakhir kali ada sambaran petir di bogor')
    .some(e => e.id === 'mata-dewa:petir'));
  const ctx = selfModel.composeContext('cuaca Semarang');
  assert.match(ctx.text, /mata_dewa_query/);
  assert.match(ctx.text, /Kartu mata-dewa:cuaca/);
  assert.match(ctx.text, /sebelum mencari website luar/);
  assert.match(ctx.text, /Energi dan Pipa/);
  assert.match(ctx.text, /Sumber Daya Strategis/);
});

test('experience is recorded after use, fail-open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-self-'));
  const file = path.join(dir, 'self-experience.jsonl');
  assert.equal(registry.recordUse({ organ: 'mata-dewa', tugas: 'cuaca Semarang', hasil: 'segar', pelajaran: 'pakai organ sendiri' }, file), true);
  const row = JSON.parse(fs.readFileSync(file, 'utf8').trim());
  assert.equal(row.organ, 'mata-dewa');
  assert.equal(row.tugas, 'cuaca Semarang');
});

test('discovery gate: every layer/tool/skill in real code is registered', () => {
  const reg = registry.defaultRegistry();
  assert.equal(registry.assertRegistered(reg, registry.discoverIds()), true);
});

test('bridge live feeds and Indonesia shortcuts are honest', () => {
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'src', 'presence', 'gods-eye-bridge.cjs'), 'utf8');
  assert.match(bridge, /opendata\.adsb\.fi/);
  assert.match(bridge, /ais\.openwaters\.io\/v1\/vessels/);
  assert.doesNotMatch(bridge, /Math\.min\(30 \* 60000, Math\.max\(30000, Number\.isFinite\(retrySec\)/);
  for (const s of ['Cuaca Semarang', 'sambaran petir di Bogor', 'Gempa Indonesia', 'CCTV Jakarta',
    'Penerbangan Indonesia', 'Kapal Indonesia', 'Kebakaran Indonesia'])
    assert.ok(bridge.includes(s), 'missing shortcut ' + s);
});

test('feed getStatus never throws (owner crash isFresh 2026-12-15)', () => {
  const bridge = require('../src/presence/gods-eye-bridge.cjs');
  for (const make of [bridge.createFlightsFeedPoller, bridge.createVesselsFeedPoller,
    bridge.createFirmsFeedPoller, bridge.createQuakesFeedPoller]) {
    const feed = make({ seedFile: '/nonexistent-seed.json', fetchImpl: async () => { throw Error('offline'); } });
    const st = feed.getStatus();
    assert.ok(st && st.id && st.state, 'status shape');
  }
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'presence', 'gods-eye-bridge.cjs'), 'utf8');
  assert.match(src, /safeStatus\('local-firms'/);
});
