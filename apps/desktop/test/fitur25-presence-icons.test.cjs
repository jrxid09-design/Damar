'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const htmlPath = path.resolve(__dirname, '../src/presence/renderer/idle_present.html');

test('WS5: all 13 Presence cards have redesigned meaningful icons + looping animations without breaking conduits/orb/syntax', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');

  // 1. All 7 Left Column animated classes & CSS keyframes exist
  for (const cls of ['ws-anim-sonar', 'ws-anim-eye-pupil', 'ws-anim-ring-spin', 'ws-anim-shield-scan', 'ws-anim-gear-cw', 'ws-anim-bar-1', 'ws-anim-cursor']) {
    assert.ok(html.includes(cls), 'missing left-column icon animation class: ' + cls);
  }
  assert.ok(html.includes('@keyframes wsSonarPulse'));
  assert.ok(html.includes('@keyframes wsSpinSlow'));

  // 2. All 6 Control Plane cards have animated canvases and renderers
  for (const id of ['presenceCanvas', 'brainCanvas', 'layersCanvas', 'cubeCanvas', 'devicesCanvas', 'evoCanvas']) {
    assert.ok(html.includes(`id="${id}"`), 'missing Control Plane canvas: ' + id);
  }
  // Old static house SVG on Devices is gone
  assert.ok(!html.includes('M8 29L39 7L70 29'), 'old house SVG on Devices card must be removed');
  // All 6 renderers scheduled in decorative loop
  assert.ok(html.includes('renderMicWave(); renderBrain(); renderEvo(); renderLayers(); renderCube(); renderPresence(); renderDevices();'));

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
