'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const cognitive = require('../src/core-host/cognitive.cjs');
const pandawaIdentity = require('../../../src/services/pandawaIdentity.js');

test('Fondasi24 WS4: konteks setiap agen Pandawa (Yudhistira, Bima, Arjuna, Nakula, Sadewa) & Damar memuat blok identitas tetap dan larangan mengaku sebagai model', async () => {
  const aiRuntime = {
    async assemble({ messages }) {
      return { messages: [{ role: 'system', content: 'Base system prompt' }, ...messages] };
    },
  };
  assert.equal(cognitive.installAssemble({ aiRuntime, settings: null }), true);

  const cases = [
    { worker: 'puntadewa', expectedName: 'Puntadewa (Yudhistira)', expectedRole: 'strategi' },
    { worker: 'yudhistira', expectedName: 'Puntadewa (Yudhistira)', expectedRole: 'strategi' },
    { worker: 'werkudara', expectedName: 'Werkudara (Bima)', expectedRole: 'keamanan' },
    { worker: 'bima', expectedName: 'Werkudara (Bima)', expectedRole: 'keamanan' },
    { worker: 'janaka', expectedName: 'Janaka (Arjuna)', expectedRole: 'rekayasa' },
    { worker: 'arjuna', expectedName: 'Janaka (Arjuna)', expectedRole: 'rekayasa' },
    { worker: 'nakula', expectedName: 'Nakula', expectedRole: 'data' },
    { worker: 'sadewa', expectedName: 'Sadewa', expectedRole: 'riset' },
  ];

  for (const c of cases) {
    const assembled = await cognitive.runScope.run(
      { worker: c.worker, agent: c.worker, lang: 'Indonesian' },
      () => aiRuntime.assemble({ messages: [{ role: 'user', content: 'siapa kamu?' }] })
    );
    const sys = assembled.messages.find((m) => m.role === 'system');
    const usr = assembled.messages.find((m) => m.role === 'user');
    assert.ok(sys, `System message harus ada untuk ${c.worker}`);
    assert.ok(sys.content.includes(c.expectedName), `System prompt ${c.worker} harus memuat nama ${c.expectedName}`);
    assert.ok(sys.content.toLowerCase().includes(c.expectedRole), `System prompt ${c.worker} harus memuat peran ${c.expectedRole}`);
    assert.ok(sys.content.includes('lucif') && sys.content.includes('BUKAN namamu'), `System prompt ${c.worker} harus melarang mengaku sebagai model/provider`);
    assert.ok(usr.content.includes('<damar_identity_authority>') && usr.content.includes(c.expectedName), `Pertanyaan "siapa kamu" harus membawa pengingat identitas akhir untuk ${c.worker}`);
  }

  // Damar utama tetap punya blok identitas Damar + larangan model
  const damarAssembled = await aiRuntime.assemble({ messages: [{ role: 'user', content: 'siapa kamu?' }] });
  const damarSys = damarAssembled.messages.find((m) => m.role === 'system');
  assert.ok(damarSys.content.includes('ATURAN IDENTITAS MUTLAK DAMAR'));
  assert.ok(damarSys.content.includes('lucif'));

  // Alias yudhistira (dengan h) kini teresolusi di pandawaIdentity.js
  assert.equal(pandawaIdentity.resolve('yudhistira')?.id, 'pandawa:puntadewa');
});
