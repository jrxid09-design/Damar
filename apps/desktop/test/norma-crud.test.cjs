'use strict';
// Norma Control CRUD: persisted profile store seeded from the ratified
// constitution, full create/edit/toggle/delete/reset, and the cognition
// context reflecting edits on the next turn without a restart.
// Jalankan: node --test apps/desktop/test/norma-crud.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNormaStore } = require('../src/core-host/cognition-v5/norma-store.cjs');
const { createCognitionV5 } = require('../src/core-host/cognition-v5/index.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-norma-'));
const file = path.join(tmp, 'profile', 'cognition-v5', 'norma.json');

test('seed: clone starts with ratified N-01..N-14, not customized', () => {
  const store = createNormaStore({ file });
  const s = store.status();
  assert.equal(s.count, 14);
  assert.equal(s.enabledCount, 14);
  assert.equal(s.customized, false);
  assert.equal(s.norms[0].id, 'N-01');
  assert.ok(s.norms.every(n => n.textFirstPerson.length > 20));
});

test('CRUD penuh persisten: create, update, toggle, delete survive reload', () => {
  const store = createNormaStore({ file });
  const created = store.create({ title: 'Norma uji', textFirstPerson: 'Aku menguji norma baru ini.' });
  assert.equal(created.id, 'N-15');
  const edited = store.update('N-01', { title: 'Kejujuran uji', textFirstPerson: 'Aku jujur versi uji.' });
  assert.equal(edited.title, 'Kejujuran uji');
  store.update('N-02', { enabled: false });
  store.remove('N-15');
  const reloaded = createNormaStore({ file }).status();
  assert.equal(reloaded.customized, true);
  assert.equal(reloaded.count, 14);
  assert.equal(reloaded.enabledCount, 13);
  assert.equal(reloaded.norms.find(n => n.id === 'N-01').textFirstPerson, 'Aku jujur versi uji.');
  assert.equal(reloaded.norms.find(n => n.id === 'N-02').enabled, false);
  assert.ok(fs.existsSync(file));
});

test('validasi: judul dan isi wajib, id ganda ditolak, tidak ditemukan 404', () => {
  const store = createNormaStore({ file });
  assert.throws(() => store.create({ title: '', textFirstPerson: 'x' }), /NORMA_TITLE_REQUIRED/);
  assert.throws(() => store.create({ title: 'x', textFirstPerson: '' }), /NORMA_TEXT_REQUIRED/);
  assert.throws(() => store.create({ id: 'N-01', title: 'x', textFirstPerson: 'y' }), /NORMA_ID_EXISTS/);
  assert.throws(() => store.update('N-99', { title: 'x' }), /NORMA_NOT_FOUND/);
  assert.throws(() => store.remove('N-99'), /NORMA_NOT_FOUND/);
});

test('konteks turn mencerminkan edit dan nonaktif tanpa restart', () => {
  const dataRoot = path.join(tmp, 'ctx-profile');
  const cog = createCognitionV5({ dataRoot });
  const before = cog.contextBlock({ enabled: true });
  assert.ok(before.includes('<norma-damar>'));
  assert.ok(before.includes('N-01 Kejujuran sebagai watak'));
  cog.normaStore.update('N-01', { title: 'Judul hasil edit', textFirstPerson: 'Isi hasil edit owner.' });
  cog.normaStore.update('N-03', { enabled: false });
  const after = cog.contextBlock({ enabled: true });
  assert.ok(after.includes('N-01 Judul hasil edit: Isi hasil edit owner.'));
  assert.ok(!after.includes('N-03 '));
});

test('reset mengembalikan konstitusi ratifikasi', () => {
  const store = createNormaStore({ file });
  store.reset();
  const s = createNormaStore({ file }).status();
  assert.equal(s.count, 14);
  assert.equal(s.enabledCount, 14);
  assert.equal(s.norms.find(n => n.id === 'N-01').title, 'Kejujuran sebagai watak');
});

test('view Control terdaftar sebagai segmen Norma', () => {
  const view = require('../src/control/views/norma.js');
  assert.equal(view.def.label, 'Norma');
  assert.equal(typeof view.def.render, 'function');
});
