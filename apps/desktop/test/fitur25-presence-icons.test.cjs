'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const htmlPath = path.resolve(__dirname, '../src/presence/renderer/idle_present.html');

test('WS5: all 13 Presence cards have meaningful icons + looping animations without breaking conduits/orb/syntax', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');

  // 1. All 7 Left Column animated classes & CSS keyframes exist
  for (const cls of ['ws-anim-sonar', 'ws-anim-eye-pupil', 'ws-anim-ring-spin', 'ws-anim-shield-scan', 'ws-anim-gear-cw', 'ws-anim-bar-1', 'ws-anim-cursor']) {
    assert.ok(html.includes(cls), 'missing left-column icon animation class: ' + cls);
  }
  assert.ok(html.includes('@keyframes wsSonarPulse'));
  assert.ok(html.includes('@keyframes wsSpinSlow'));

  // 2. All 6 Control Plane cards use volumetric animated SVG icons (owner: SVG bervolume dan bergerak)
  for (const id of ['cpIconAuthority', 'cpIconMemory', 'cpIconModels', 'cpIconCapabilities', 'cpIconDevices', 'cpIconDiagnostics']) {
    assert.ok(html.includes(`id="${id}"`), 'missing Control Plane SVG icon: ' + id);
  }
  // The old flat canvas icons are gone
  for (const id of ['presenceCanvas', 'brainCanvas', 'layersCanvas', 'cubeCanvas', 'devicesCanvas', 'evoCanvas']) {
    assert.ok(!html.includes(`id="${id}"`), 'old canvas icon must be removed: ' + id);
  }
  // Volume: gold gradients present; motion: cp keyframes present
  for (const g of ['id="gAuth"', 'id="gMem"', 'id="gChip"', 'id="gGear"', 'id="gDev"', 'id="gEcg"']) {
    assert.ok(html.includes(g), 'missing gradient: ' + g);
  }
  for (const kf of ['@keyframes cpSpin', '@keyframes cpShine', '@keyframes cpDash', '@keyframes cpPin', '@keyframes cpEcg', '@keyframes cpBreathe']) {
    assert.ok(html.includes(kf), 'missing cp keyframes: ' + kf);
  }
  // Old static house SVG on Devices stays gone
  assert.ok(!html.includes('M8 29L39 7L70 29'), 'old house SVG on Devices card must be removed');

  // 3. Conduits / silkPulses / filamentRowT untouched
  assert.ok(html.includes('filamentRowT'));
  assert.ok(html.includes('PULSE_PER_CARD'));

  // 4. Inline JS syntax is 100% valid
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scriptMatches.length >= 1, 'expected inline script block');
  for (const m of scriptMatches) {
    assert.doesNotThrow(() => new Function(m[1]), 'inline script in idle_present.html must be syntactically valid');
  }
});
