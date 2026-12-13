'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const selfModel = require('../src/core-host/self-model.cjs');
const cognitive = require('../src/core-host/cognitive.cjs');

const ORGANS = ['presence', 'orb', 'notch', 'cli', 'control', 'mata-dewa', 'council', 'cybersec', 'otomasi', 'finance', 'projects'];

describe('Model diri berlapis Damar', () => {
  it('lapisan satu ringkas dan mengenal sebelas organ', () => {
    const text = selfModel.layer1Text();
    assert.ok(text.length / 4 < 500, 'lapisan satu di bawah 500 token perkiraan');
    for (const id of ORGANS) assert.ok(text.includes(`${id}:`), `kenal ${id}`);
  });

  it('hanya kartu yang dibutuhkan yang diambil, tugas tak dikenal abstain', () => {
    assert.deepEqual(selfModel.retrieve('tampilkan CCTV mata dewa'), ['mata-dewa']);
    assert.deepEqual(selfModel.retrieve('halo apa kabar'), []);
    const ctx = selfModel.composeContext('tampilkan CCTV mata dewa');
    assert.deepEqual(ctx.cardsTaken, ['mata-dewa']);
    assert.ok(ctx.approxTokens < 1000);
    assert.ok(!ctx.text.includes('Kartu finance'));
  });

  it('tiap organ punya kartu lengkap', () => {
    for (const id of ORGANS) {
      const card = selfModel.MODEL.layer2_cards[id];
      assert.ok(card.cara.length && card.data.length && card.batas && card.gagal, id);
    }
  });

  it('contextFor membawa model diri di tiap turn', () => {
    const { messages, trace } = cognitive.contextFor({ settings: null, projectMemory: null, root: null, text: 'cek CCTV mata dewa', history: [], skills: [] });
    assert.ok(messages[0].content.includes('<damar-self-model>'));
    assert.ok(messages[0].content.includes('presence:'));
    assert.deepEqual(trace.selfModel.cards, ['mata-dewa']);
  });

  it('pengalaman tercatat ringkas dan organ tak dikenal ditolak', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-self-'));
    try {
      const file = path.join(tmp, 'experience.jsonl');
      assert.equal(selfModel.recordExperience(file, { organ: 'mata-dewa', tugas: 'demo', hasil: 'ok', pelajaran: 'label basi' }), true);
      assert.equal(selfModel.recordExperience(file, { organ: 'tidak-ada', tugas: 'x' }), false);
      const rows = fs.readFileSync(file, 'utf8').trim().split('\n');
      assert.equal(rows.length, 1);
      assert.equal(JSON.parse(rows[0]).organ, 'mata-dewa');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
