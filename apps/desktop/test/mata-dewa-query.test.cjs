'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const q = require('../src/mata-dewa/query.cjs');
const { selectTools } = require('../src/core-host/tool-selection.cjs');
const selfModel = require('../src/core-host/self-model.cjs');

test('resolvePlace: kota Indonesia, kalimat, koordinat, tidak dikenal', () => {
  assert.equal(q.resolvePlace({ place: 'Semarang' }).lat, -6.9667);
  assert.equal(q.resolvePlace({ place: 'cuaca di Bogor besok' }).name, 'Bogor');
  assert.deepEqual(q.resolvePlace({ lat: -6.59, lon: 106.8 }).via, 'koordinat');
  assert.equal(q.resolvePlace({ place: 'Kota Fiktif XYZ' }), null);
});
test('normalizeKind dari pertanyaan owner', () => {
  assert.equal(q.normalizeKind('', 'kapan terakhir kali ada sambaran petir di bogor'), 'petir');
  assert.equal(q.normalizeKind('', 'cuaca Semarang'), 'cuaca');
  assert.equal(q.normalizeKind('gempa', ''), 'gempa');
});
test('normalizeStoredKey: JSON bridge dan format Core', () => {
  assert.equal(q.normalizeStoredKey(JSON.stringify({ client_id: 'a', client_secret: 'b' })), 'a\nb');
  assert.equal(q.normalizeStoredKey('a\nb'), 'a\nb');
  assert.equal(q.normalizeStoredKey(null), null);
});
test('tool-selection: mata_dewa_query selalu ikut, topik cuaca menarik mata-dewa', () => {
  const tools = [{ name: 'mata_dewa_query', description: 'cuaca petir' },
    ...Array.from({ length: 30 }, (_, i) => ({ name: 'lain_' + i, description: 'sesuatu' }))];
  const picked = selectTools(tools, 'kapan terakhir sambaran petir di bogor');
  assert.ok(picked.some(t => t.name === 'mata_dewa_query'));
});
test('self-model: cuaca dan sambaran membuka kartu mata-dewa', () => {
  assert.ok(selfModel.retrieve('cuaca Semarang hari ini').includes('mata-dewa'));
  assert.ok(selfModel.retrieve('kapan terakhir sambaran petir di bogor').includes('mata-dewa'));
  const card = selfModel.cardText('mata-dewa');
  assert.match(card, /mata_dewa_query/);
  assert.doesNotMatch(card, /mataDewa_feed/);
});
test('bridge: proyeksi globe, dock, feed status interaktif', () => {
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'src', 'presence', 'gods-eye-bridge.cjs'), 'utf8');
  assert.doesNotMatch(bridge, /disableDepthTestDistance:Number\.POSITIVE_INFINITY/);
  assert.match(bridge, /function densify\(coords\)/);
  assert.match(bridge, /clampToGround:true,arcType:1/);
  assert.match(bridge, /depthTestAgainstTerrain=true/);
  assert.match(bridge, /damar-matadewa-chat/);
  assert.match(bridge, /damar-matadewa-voice/);
  // Koreksi owner: satu box bawaan saja, tidak ada box tambahan menimpa.
  assert.doesNotMatch(bridge, /damar-dock-bar|damar-dock-input|#command-dock,#gev-omnibar\{display:none/);
  assert.match(bridge, /gev-chat-messages/);
  assert.match(bridge, /gev-omnibar-input/);
  assert.match(bridge, /data-dfs-act="toggle"/);
  assert.match(bridge, /dfs-search/);
  assert.match(bridge, /Jenis sumber daya/);
  assert.match(bridge, /Belum diketahui \(snapshot, bukan data live\)/);
});
test('idle_present: input luar sembunyi khusus matadewa, jawaban ke container', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'presence', 'renderer', 'idle_present.html'), 'utf8');
  assert.match(html, /body\.workspace-matadewa \.prompt-area \{ display: none !important; \}/);
  assert.match(html, /damar-matadewa-answer/);
  assert.match(html, /keepWorkspace: true/);
  // Loop restart iframe: payload alert berubah tidak boleh rebuild globe.
  assert.match(html, /geKey\(presenceTruth\.godsEye\) !== geKey\(nextGe\)/);
  assert.doesNotMatch(html, /JSON\.stringify\(presenceTruth\.godsEye\) !== JSON\.stringify\(nextGe\)/);
});
