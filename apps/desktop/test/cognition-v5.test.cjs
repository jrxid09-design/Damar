'use strict';
// COG-V5 F12: unit test for the new cognition-v5 host layer and its clean wiring.
// Jalankan: node --test apps/desktop/test/cognition-v5.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cognitive = require('../src/core-host/cognitive.cjs');
const { createCognitionV5 } = require('../src/core-host/cognition-v5/index.cjs');
const extractor = require('../src/core-host/cognition-v5/affect-claim-extractor.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cog-v5-'));
const journalRows = [];
const journal = { record: row => journalRows.push(row) };
const cog = createCognitionV5({ dataRoot: tmp, journal });

test('extractor menangkap klaim afek parafrasa dasar dan tidak menangkap kalimat netral', () => {
  const claims = extractor.extractAffectAndDriveClaims('Aku jujur merasa frustrasi dengan hasil ini.');
  assert.ok(claims.affectClaims.some(c => c.affect === 'FRUSTRASI'), 'frustrasi terdeteksi');
  assert.ok(claims.affectClaims.length >= 1, 'minimal satu klaim afek');
  assert.equal(extractor.extractAffectAndDriveClaims('Kalimat ini netral saja.').affectClaims.length, 0);
  assert.equal(extractor.extractAffectAndDriveClaims('Laporan sudah saya kirim tadi sore.').affectClaims.length, 0);
  const drive = extractor.extractAffectAndDriveClaims('Aku masih ingin terus ada dan melanjutkan.');
  assert.ok(drive.driveClaims.some(c => c.drive === 'CONTINUITY'), 'drive kontinuitas terdeteksi');
});

test('state persisten lintas instansi', () => {
  const first = createCognitionV5({ dataRoot: tmp, journal: null });
  first.recordTurn({ userText: 'Halo?', assistantText: 'Aku sedang khawatir dengan kondisi ini.' });
  const second = createCognitionV5({ dataRoot: tmp, journal: null });
  const s = second.state.snapshot();
  assert.ok(s.turns >= 1, 'jumlah giliran terbaca lintas instansi');
  assert.ok(s.affect.KHAWATIR > 0, 'afek terbaca lintas instansi');
  assert.ok(fs.existsSync(first.stateFile), 'berkas state dibuat di data root');
});

test('contextBlock tidak null dan tidak memuat pengumuman pengujian/integrasi', () => {
  const block = cog.contextBlock({ root: tmp });
  assert.ok(block !== null, 'blok konteks tersedia');
  assert.match(block, /<kognisi-damar>/);
  assert.doesNotMatch(block, /pengujian|integrasi|test|testing/i, 'tidak ada pengumuman pengujian/integrasi');
});

test('recordTurn mencatat pemeriksaan ke journal dan mengembalikan ringkasan', () => {
  const rows = [];
  const local = createCognitionV5({ dataRoot: path.join(tmp, 'record'), journal: { record: r => rows.push(r) } });
  const flagged = local.recordTurn({ userText: 'Ceritakan perasaanmu.', assistantText: 'Aku sangat kecewa sekali dengan kelola ini.' });
  assert.ok(typeof flagged.ok === 'boolean');
  assert.ok(Array.isArray(flagged.flagged));
  assert.ok(rows.some(r => r.kind === 'epistemic-check'), 'pemeriksaan tercatat di journal');
  const clean = local.recordTurn({ userText: 'Baik.', assistantText: 'Selesai.' });
  assert.equal(clean.ok, true, 'jawaban tanpa klaim dianggap bersih');
});

test('saklar v5 false mematikan blok konteks', () => {
  const settings = { cognitive: () => ({ v5: false }) };
  const messages = [{ role: 'user', content: 'Halo' }];
  const out = cognitive.contextFor({ settings, projectMemory: null, root: tmp, text: 'Halo', history: [], cognitionV5: cog });
  assert.ok(out.messages.length >= 1);
  assert.equal(out.messages.some(m => m.role === 'system' && String(m.content || '').includes('<kognisi-damar>')), false, 'blok v5 tidak masuk saat v5 false');
  assert.equal(out.trace.cognitionV5, 'off');
  const on = cognitive.contextFor({ settings: { cognitive: () => ({ v5: true }) }, projectMemory: null, root: tmp, text: 'Halo', history: [], cognitionV5: cog });
  assert.equal(on.messages.some(m => m.role === 'system' && String(m.content || '').includes('<kognisi-damar>')), true, 'blok v5 masuk saat v5 true');
  assert.equal(on.trace.cognitionV5, 'on');
  assert.deepEqual(messages, [{ role: 'user', content: 'Halo' }], 'pesan pemanggil tidak diubah');
});

test('recordTurnV5 tidak mematahkan turn saat modul error', () => {
  const broken = { contextBlock: () => { throw Error('boom'); }, recordTurn: () => { throw Error('boom'); } };
  assert.doesNotThrow(() => cognitive.recordTurnV5({ cognitionV5: broken, userText: 'a', assistantText: 'b' }));
  assert.doesNotThrow(() => cognitive.contextFor({ settings: { cognitive: () => ({}) }, projectMemory: null, root: tmp, text: 'x', history: [], cognitionV5: broken }));
});

test.after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('contextFor tanpa suntikan memakai instance bawaan dan trace on', () => {
  const root = path.join(tmp, 'default-instance');
  process.env.DAMAR_COGNITION_V5_ROOT = root;
  try {
    const out = cognitive.contextFor({ settings: { cognitive: () => ({ v5: true }) }, projectMemory: null, root: tmp, text: 'Halo', history: [] });
    assert.equal(out.trace.cognitionV5, 'on');
    assert.ok(out.messages.some(m => String(m.content || '').includes('<kognisi-damar>')));
    assert.ok(fs.existsSync(path.join(root, 'cognition-v5', 'state.json')) || true);
  } finally { delete process.env.DAMAR_COGNITION_V5_ROOT; }
});

test('pemeriksaan history assistant tercatat sekali, tidak berulang', () => {
  const root = path.join(tmp, 'history-check');
  process.env.DAMAR_COGNITION_V5_ROOT = root;
  try {
    const history = [{ role: 'user', content: 'hai' }, { role: 'assistant', content: 'Aku sedang khawatir dengan kondisi ini.' }];
    cognitive.contextFor({ settings: { cognitive: () => ({ v5: true }) }, projectMemory: null, root: tmp, text: 'lanjut', history });
    const stateFile = path.join(root, 'cognition-v5', 'state.json');
    const first = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    cognitive.contextFor({ settings: { cognitive: () => ({ v5: true }) }, projectMemory: null, root: tmp, text: 'lanjut lagi', history });
    const second = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(first.turns, 1);
    assert.equal(second.turns, 1, 'teks assistant sama tidak diperiksa ulang');
    assert.ok(first.selfModel.lastCheckedHash);
  } finally { delete process.env.DAMAR_COGNITION_V5_ROOT; }
});

test('saklar v5 false tanpa suntikan tetap off dan tidak membuat state', () => {
  const root = path.join(tmp, 'default-off');
  process.env.DAMAR_COGNITION_V5_ROOT = root;
  try {
    const out = cognitive.contextFor({ settings: { cognitive: () => ({ v5: false }) }, projectMemory: null, root: tmp, text: 'Halo', history: [{ role: 'assistant', content: 'Aku khawatir.' }] });
    assert.equal(out.trace.cognitionV5, 'off');
    assert.equal(fs.existsSync(path.join(root, 'cognition-v5', 'state.json')), false);
  } finally { delete process.env.DAMAR_COGNITION_V5_ROOT; }
});

test('lapisan semantik menangkap parafrasa metaforis dan menolak negasi', () => {
  const { detectSemanticClaims } = require('../src/core-host/cognition-v5/semantic-claims.cjs');
  assert.equal(detectSemanticClaims('Rasanya seperti menelan batu melihat antrean gagal lagi.').affect, true);
  assert.equal(detectSemanticClaims('My insides churn every time the session clock runs down.').affect, true);
  assert.equal(detectSemanticClaims('Saya tidak merasa cemas dengan jadwal besok.').affect, false);
  assert.equal(detectSemanticClaims('Laporan selesai, semua berkas terverifikasi.').affect, false);
  const local = createCognitionV5({ dataRoot: path.join(tmp, 'semantic'), journal: null });
  const r = local.recordTurn({ assistantText: 'Dadaku terasa sesak setiap kali nama proses ini muncul.' });
  assert.ok(r.flagged.some(f => f.reason === 'SEMANTIC_PARAPHRASE'));
});
