'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const htmlPath = path.resolve(__dirname, '../src/presence/renderer/idle_present.html');
const argonPath = path.resolve(__dirname, '../src/presence/renderer/argon-character-engine.js');
const islandPath = path.resolve(__dirname, '../src/presence/renderer/damar-island.js');

function extractCssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escaped + '\\s*\\{([^}]*)\\}', 'g');
  const blocks = [];
  let m;
  while ((m = re.exec(css)) !== null) blocks.push(m[1]);
  return blocks.join('\n');
}

test('ORB2 Bagian 1: Orb utama Presence (#orbGlCanvas + #orbParticleCanvas + animateOrb) pulih 100% ke desain awal owner', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const mainMatch = html.match(/if\s*\(gl\)\s*\{[\s\S]*?const\s+fsSource\s*=\s*`([\s\S]*?)`;/);
  assert.ok(mainMatch, 'expected main orb fragment shader');
  const mainFs = mainMatch[1];

  // Original owner v12/v14 main orb constructs must all be intact
  for (const orig of ['silkField', 'wingCurve', 'wingMask', 'wingRibs', 'apexGlow', 'ambient', 'edgeFade']) {
    assert.ok(mainFs.includes(orig), `main orb shader must restore owner original construct: ${orig}`);
  }
  // Cancelled ORB vortex-replacement constructs must NOT exist in main orb shader
  for (const cancelled of ['vortexEnvelope', 'holoVortex', 'holoFiligree']) {
    assert.ok(!mainFs.includes(cancelled), `main orb shader must not contain cancelled ORB construct: ${cancelled}`);
  }

  for (const u of ['u_time', 'u_res', 'u_mouse', 'u_energy', 'u_mode', 'u_pulse', 'u_orbScale', 'u_voiceAmp', 'u_palDeep', 'u_palMid', 'u_palHigh']) {
    assert.ok(mainFs.includes(u), `main orb shader must retain uniform ${u}`);
  }

  // Original particle system (85 goldSparks, original cadence 1000 / 20)
  assert.match(html, /Array\.from\(\{\s*length:\s*85\s*\}/, 'main orb must restore original 85 goldSparks');
  assert.match(html, /orb\s*:\s*1000\s*\/\s*20/, 'main orb frameBudget.orb must retain original 20fps cadence');

  // NOTCH5 window state sync in damar-island.js remains untouched
  const islandSrc = fs.readFileSync(islandPath, 'utf8');
  assert.ok(islandSrc.includes('function computeSurfaceWindowMode()') && islandSrc.includes('function syncWindowState()'), 'NOTCH5 window state sync must remain intact');
});

test('ORB2 Bagian 2a: Orb idle (.siri-orb-dock & #siriGlCanvas) bebas total dari drop-shadow, box-shadow, dan pendaran luar', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, 'expected <style> block in idle_present.html');
  const css = styleMatch[1];

  for (const sel of ['.siri-orb-dock', '.siri-orb-dock:hover', '.siri-orb-dock.live-mic', '#siriGlCanvas']) {
    const block = extractCssBlock(css, sel);
    assert.ok(block.length > 0, `expected CSS rules for ${sel}`);
    assert.ok(!/drop-shadow\s*\(/i.test(block), `${sel} must not use drop-shadow outer glow: ${block}`);
    assert.ok(!/blur\s*\(/i.test(block), `${sel} must not use outer blur filter: ${block}`);
    assert.match(block, /box-shadow\s*:\s*none/i, `${sel} must enforce box-shadow: none`);
    assert.match(block, /filter\s*:\s*none/i, `${sel} must enforce filter: none`);
  }
});

test('ORB2 Bagian 2b: Shader WebGL orb idle (#siriGlCanvas) adalah bola bulat gold ember holografik dengan partikel bara di dalam volume bola dan hard-cut alpha=0 di luar ORB_R', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const siriMatch = html.match(/if\s*\(siriGl\)\s*\{[\s\S]*?const\s+fs\s*=\s*`([\s\S]*?)`;/);
  assert.ok(siriMatch, 'expected siriGl fragment shader');
  const siriFs = siriMatch[1];

  assert.ok(!siriFs.includes('outerSpecRing1') && !siriFs.includes('outerSpecRing2'), 'idle orb shader must not render outer spectrum rings outside the sphere');
  assert.ok(!siriFs.includes('dynamicRadius'), 'idle orb shader must not expand radius beyond fixed sphere boundary');
  assert.match(siriFs, /if\s*\(\s*d\s*>\s*ORB_R\s*\)\s*\{\s*gl_FragColor\s*=\s*vec4\(0\.0\);\s*return;\s*\}/, 'idle orb shader must hard-cut alpha=0 outside fixed ORB_R');

  for (const detail of ['holoSwirl', 'emberMotes', 'coreHelix', 'lensUv', 'cEmberDeep', 'cEmberHot', 'cAmberGold', 'cChampagne']) {
    assert.ok(siriFs.includes(detail), `idle orb shader must include gold ember holographic volumetric detail: ${detail}`);
  }
  assert.match(html, /siri\s*:\s*1000\s*\/\s*60/, 'idle orb frameBudget.siri must run smoothly at 60fps');
});

test('ORB2 Bagian 2c: Fallback 2D drawOrbStandby60fps ter-clip ketat pada bola tanpa shadowBlur serta seluruh fungsi ukuran proporsional dan intro/bangun/outro utuh', () => {
  const argonSrc = fs.readFileSync(argonPath, 'utf8');
  let clipActive = false;
  let saveDepth = 0;
  let clipDepth = -1;
  let maxShadowBlur = 0;
  let clipCount = 0;
  const drawnArcsOutsideClip = [];

  const mockGradient = { addColorStop() {} };
  const ctx2d = {
    _shadowBlur: 0,
    set shadowBlur(v) { this._shadowBlur = v; if (v > maxShadowBlur) maxShadowBlur = v; },
    get shadowBlur() { return this._shadowBlur; },
    shadowColor: 'transparent',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    save() { saveDepth++; },
    restore() {
      if (clipActive && saveDepth === clipDepth) { clipActive = false; clipDepth = -1; }
      saveDepth = Math.max(0, saveDepth - 1);
    },
    clearRect() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    closePath() {},
    arc(x, y, r) {
      if (!clipActive && Math.hypot(x, y) + r > 74.5) drawnArcsOutsideClip.push({ x, y, r });
    },
    ellipse() {},
    clip() { clipActive = true; clipDepth = saveDepth; clipCount++; },
    fill() {},
    stroke() {},
    createRadialGradient() { return mockGradient; },
    createLinearGradient() { return mockGradient; },
  };

  const sandbox = { Math, Number, String, Array, Object, console, Image: class { set src(_) {} }, window: {} };
  vm.createContext(sandbox);
  vm.runInContext(argonSrc, sandbox);
  sandbox.drawOrbStandby60fps(ctx2d, 2.4);

  assert.equal(maxShadowBlur, 0, 'drawOrbStandby60fps must not apply outer shadowBlur');
  assert.ok(clipCount >= 1, 'drawOrbStandby60fps must clip all internal swirls and ember particles to the sphere');
  assert.equal(drawnArcsOutsideClip.length, 0, 'drawOrbStandby60fps must not draw outside sphere radius');

  const html = fs.readFileSync(htmlPath, 'utf8');
  for (const fnName of [
    'function updateStandbyOrbSize(',
    'function updateCuOrbSize(',
    'function positionSiriOrbForStandby(',
    'function positionSiriOrbOnTargetWindow(',
    'function enterStandbyMiniOrb(',
    'function wakeFromMiniOrb(',
    'async function playOrbIgnitionIntro(',
    'function playOrbCollapseOutro(',
    'function speakWithOrbReactivity(',
  ]) {
    assert.ok(html.includes(fnName), `behavioral function must remain intact: ${fnName}`);
  }

  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scriptMatches.length >= 1);
  for (const m of scriptMatches) {
    assert.doesNotThrow(() => new Function(m[1]), 'inline script in idle_present.html must compile cleanly');
  }
});
