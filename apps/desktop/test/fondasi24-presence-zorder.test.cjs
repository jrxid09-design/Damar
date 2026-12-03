'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { windowOptions, alwaysOnTopForStandby } = require('../src/presence/host-policy.cjs');

test('Fondasi24 WS6: jendela penuh Presence TIDAK always-on-top; always-on-top hanya aktif untuk Orb/Notch (standby) & dropWin', () => {
  const opts = windowOptions({ bounds: { x: 0, y: 0, width: 1280, height: 800 }, show: true });
  assert.equal(opts.alwaysOnTop, false, 'Jendela penuh Presence harus dimulai dengan alwaysOnTop: false');
  assert.equal(alwaysOnTopForStandby(false), false, 'Mode penuh/expanded/home -> alwaysOnTop false');
  assert.equal(alwaysOnTopForStandby(true), true, 'Mode standby Orb/Notch -> alwaysOnTop true');

  const mainSrc = fs.readFileSync(path.join(__dirname, '../src/presence/main.cjs'), 'utf8');
  assert.ok(mainSrc.includes('applyWindowZOrder(false)'), 'createWindow harus menyetel applyWindowZOrder(false)');
  assert.ok(mainSrc.includes('applyWindowZOrder(standby)'), 'set-standby-mode harus menyinkronkan alwaysOnTop lewat applyWindowZOrder(standby)');
  assert.ok(!mainSrc.includes("win.moveTop(); win.setAlwaysOnTop(true, 'screen-saver')"), 'bringWindowToFront tidak boleh memaksa alwaysOnTop pada jendela penuh');
  assert.ok(mainSrc.includes("dropWin.setAlwaysOnTop(true, 'screen-saver')"), 'dropWin tetap mempertahankan alwaysOnTop');
});
