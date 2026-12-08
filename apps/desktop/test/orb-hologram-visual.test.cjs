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

test('ORB Bagian 1: CSS orb utama dan standby mini-orb bebas dari drop-shadow, box-shadow halo, dan blur luar', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, 'expected <style> block in idle_present.html');
  const css = styleMatch[1];

  for (const sel of ['.siri-orb-dock', '.siri-orb-dock:hover', '.siri-orb-dock.live-mic', '.orb-section', '.orb-wrapper', '#siriGlCanvas', '#orbGlCanvas', '#orbParticleCanvas']) {
    const block = extractCssBlock(css, sel);
    assert.ok(!/drop-shadow\s*\(/i.test(block), `${sel} must not use drop-shadow outer glow: ${block}`);
    assert.ok(!/blur\s*\(/i.test(block), `${sel} must not use outer blur filter: ${block}`);
    if (/box-shadow/i.test(block)) {
      assert.match(block, /box-shadow\s*:\s*none/i, `${sel} must not define an outer box-shadow halo`);
    }
  }
  const dockCss = extractCssBlock(css, '.siri-orb-dock');
  assert.match(dockCss, /filter\s*:\s*none/i, '.siri-orb-dock must explicitly enforce filter: none');
});

test('ORB Bagian 2: Standby/Mini-Orb (#siriGlCanvas) tetap bola bulat gold ember dengan pusaran hologram di dalam bola dan nol pendaran luar', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const siriMatch = html.match(/if\s*\(siriGl\)\s*\{[\s\S]*?const\s+fs\s*=\s*`([\s\S]*?)`;/);
  assert.ok(siriMatch, 'expected siriGl fragment shader');
  const siriFs = siriMatch[1];

  assert.ok(!siriFs.includes('outerSpecRing1') && !siriFs.includes('outerSpecRing2'), 'standby orb shader must not draw outer spectrum rings outside the sphere');
  assert.match(siriFs, /if\s*\(\s*d\s*>\s*ORB_R\s*\)\s*\{\s*gl_FragColor\s*=\s*vec4\(0\.0\);\s*return;\s*\}/, 'standby orb shader must hard-cut alpha=0 outside fixed ORB_R');
  assert.ok(siriFs.includes('holoSwirl') && siriFs.includes('emberMotes'), 'standby orb shader must render holographic swirl currents and internal ember motes');
});

test('ORB Bagian 3: Orb Utama Presence (#orbGlCanvas) adalah formasi pusaran hologram berlapis tanpa siluet bola kelereng mulus dan tanpa halo luar', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const mainMatch = html.match(/if\s*\(gl\)\s*\{[\s\S]*?const\s+fsSource\s*=\s*`([\s\S]*?)`;/);
  assert.ok(mainMatch, 'expected main orb fragment shader');
  const mainFs = mainMatch[1];

  // Forbidden legacy outer halo/bloom/wing elements
  for (const forbiddenHalo of ['wingCurve', 'wingMask', 'wingRibs', 'apexGlow']) {
    assert.ok(!mainFs.includes(forbiddenHalo), `main orb shader must not draw external ${forbiddenHalo}`);
  }
  assert.ok(!/float\s+ambient\s*=\s*exp\s*\(\s*-length/.test(mainFs), 'main orb shader must not add diffuse radial ambient haze');

  // Forbidden smooth marble ball / spherical glass shell constructs rejected by owner 12:38 WIB
  for (const forbiddenMarble of ['innerRimLine', 'sleekFresnel', 'specTop', 'zSurf']) {
    assert.ok(!mainFs.includes(forbiddenMarble), `main orb shader must NOT render a smooth glass marble sphere (${forbiddenMarble})`);
  }
  assert.ok(!/if\s*\(\s*d\s*>\s*orbR\s*\)/.test(mainFs), 'main orb shader must not cut to a plain circular disc d > orbR');

  // Required multi-layered holographic swirl formation constructs
  for (const required of ['vortexEnvelope', 'holoVortex', 'holoFiligree', 'holoGlint', 'emberMotes']) {
    assert.ok(mainFs.includes(required), `main orb shader must include holographic vortex formation component ${required}`);
  }
  // Alpha must be driven by swirl formation density (transparent outside ribbons, hard-zero outside vortexEnvelope)
  assert.match(mainFs, /if\s*\(\s*envMask\s*<=\s*0\.0\s*\)\s*\{\s*gl_FragColor\s*=\s*vec4\(0\.0\);\s*return;\s*\}/, 'main orb shader must hard-cut alpha=0 outside organic vortex formation envelope');

  // Preserve all canonical uniforms driven by state machine, onboarding, mouse parallax, and voice reactivity
  for (const u of ['u_time', 'u_res', 'u_mouse', 'u_energy', 'u_mode', 'u_pulse', 'u_orbScale', 'u_voiceAmp', 'u_palDeep', 'u_palMid', 'u_palHigh']) {
    assert.ok(mainFs.includes(u), `main orb shader must keep uniform ${u}`);
  }
});

test('ORB Bagian 4: Fallback 2D drawOrbStandby60fps tetap bola bulat ter-clip tanpa shadowBlur, dan #orbParticleCanvas mengikuti formasi pusaran tanpa halo', () => {
  const argonSrc = fs.readFileSync(argonPath, 'utf8');
  const ctxOps = [];
  let clipActive = false;
  let saveDepth = 0;
  let clipDepth = -1;
  let maxShadowBlur = 0;
  let lastPathArcRadius = null;
  const drawnArcsOutsideClip = [];

  const mockGradient = { addColorStop() {} };
  const make2dCtx = () => ({
    _shadowBlur: 0,
    set shadowBlur(v) { this._shadowBlur = v; if (v > maxShadowBlur) maxShadowBlur = v; },
    get shadowBlur() { return this._shadowBlur; },
    shadowColor: 'transparent',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save() { saveDepth++; ctxOps.push('save'); },
    restore() {
      if (clipActive && saveDepth === clipDepth) { clipActive = false; clipDepth = -1; }
      saveDepth = Math.max(0, saveDepth - 1);
      ctxOps.push('restore');
    },
    clearRect() { ctxOps.push('clearRect'); },
    translate() { ctxOps.push('translate'); },
    rotate() { ctxOps.push('rotate'); },
    scale() { ctxOps.push('scale'); },
    beginPath() { lastPathArcRadius = null; ctxOps.push('beginPath'); },
    closePath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    roundRect() {},
    arc(x, y, r) {
      lastPathArcRadius = { x, y, r };
      ctxOps.push({ op: 'arc', x, y, r, clipActive });
      if (!clipActive && Math.hypot(x, y) + r > 74.5) {
        drawnArcsOutsideClip.push({ x, y, r });
      }
    },
    ellipse(x, y, rx, ry) {
      lastPathArcRadius = { x, y, r: Math.max(rx, ry) };
      ctxOps.push({ op: 'ellipse', x, y, rx, ry, clipActive });
    },
    clip() {
      clipActive = true;
      clipDepth = saveDepth;
      ctxOps.push({ op: 'clip', target: lastPathArcRadius });
    },
    fill() { ctxOps.push({ op: 'fill', style: String(this.fillStyle), clipActive }); },
    stroke() { ctxOps.push({ op: 'stroke', style: String(this.strokeStyle), clipActive }); },
    createRadialGradient() { return mockGradient; },
    createLinearGradient() { return mockGradient; },
  });

  const sandbox = { Math, Number, String, Array, Object, console, Image: class { set src(_) {} }, window: {} };
  vm.createContext(sandbox);
  vm.runInContext(argonSrc, sandbox);
  assert.equal(typeof sandbox.drawOrbStandby60fps, 'function', 'drawOrbStandby60fps must remain exported');

  const ctx2d = make2dCtx();
  sandbox.drawOrbStandby60fps(ctx2d, 1.5);

  assert.equal(maxShadowBlur, 0, 'drawOrbStandby60fps must not apply outer shadowBlur glow');
  assert.ok(ctxOps.some(o => typeof o === 'object' && o.op === 'clip'), 'drawOrbStandby60fps must clip all internal swirls/embers to the sphere boundary');
  assert.equal(drawnArcsOutsideClip.length, 0, 'drawOrbStandby60fps must not draw anything outside the sphere radius');
  assert.ok(!argonSrc.slice(argonSrc.indexOf('function drawOrbStandby60fps'), argonSrc.indexOf('function drawDamarNotchOutfit3D')).includes('#33497A'), 'drawOrbStandby60fps must use gold-amber-ember palette instead of legacy blue');

  const html = fs.readFileSync(htmlPath, 'utf8');
  const animStart = html.indexOf('function animateOrb()');
  const animEnd = html.indexOf('function showOrbVoiceToast', animStart);
  assert.ok(animStart > 0 && animEnd > animStart, 'expected animateOrb function in idle_present.html');
  const animBody = html.slice(animStart, animEnd);

  assert.ok(animBody.includes('pCtx.clip()'), 'animateOrb particle layer must clip strictly to the vortex formation envelope');
  assert.ok(!/pCtx\.ellipse\s*\(/.test(animBody), 'animateOrb particle clip must follow multi-lobed vortex contour rather than a plain ellipse/circle');
  assert.ok(!/pCtx\.shadowBlur\s*=\s*[1-9]/.test(animBody), 'animateOrb particle layer must not set non-zero shadowBlur');
});

test('ORB Bagian 5: Kinerja 60fps terjaga serta eksekusi animateOrb membuktikan kontur pusaran non-bulat dan partikel bara terkandung 100% di dalam formasi', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const islandSrc = fs.readFileSync(islandPath, 'utf8');

  assert.ok(/siri\s*:\s*1000\s*\/\s*60/.test(html), 'standby orb frameBudget.siri must target 60fps');
  assert.ok(/orb\s*:\s*1000\s*\/\s*60/.test(html), 'main orb frameBudget.orb must target 60fps');
  assert.ok(html.includes('orbNativeRaf'), 'visualAnimations must use native unparked RAF for orb/standby 60fps smoothness');
  assert.ok(/const\s+octx\s*=\s*orbCanvas\.getContext\(['"]2d['"]\);\s*if\s*\(\s*!octx\s*\)/.test(islandSrc), 'damar-island.js must guard null 2D context when WebGL owns #siriGlCanvas');

  for (const fnName of [
    'function updateStandbyOrbSize(',
    'function updateCuOrbSize(',
    'function positionSiriOrbForStandby(',
    'function positionSiriOrbOnTargetWindow(',
    'function enterStandbyMiniOrb(',
    'function wakeFromMiniOrb(',
    'async function playOrbIgnitionIntro(',
    'function playOrbCollapseOutro(',
    'function setDamarState(',
    'function speakWithOrbReactivity(',
  ]) {
    assert.ok(html.includes(fnName), `behavioral function must remain intact: ${fnName}`);
  }

  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scriptMatches.length >= 1);
  for (const m of scriptMatches) {
    assert.doesNotThrow(() => new Function(m[1]), 'inline script in idle_present.html must be syntactically valid');
  }

  const sparksStart = html.indexOf('const goldSparks =');
  const animEnd = html.indexOf('let voiceHudTick =', sparksStart);
  assert.ok(sparksStart > 0 && animEnd > sparksStart, 'expected goldSparks + animateOrb slice');
  const snippet = html.slice(sparksStart, animEnd);

  let activeClipPoly = null;
  let pendingPoly = [];
  let maxBlur = 0;
  const drawnParticles = [];
  const clipPolygons = [];

  const pCtx = {
    _blur: 0,
    set shadowBlur(v) { this._blur = v; if (v > maxBlur) maxBlur = v; },
    get shadowBlur() { return this._blur; },
    fillStyle: '',
    clearRect() {},
    save() { this._savedClip = activeClipPoly; },
    restore() { activeClipPoly = this._savedClip || null; },
    beginPath() { pendingPoly = []; this._pendingArc = null; },
    moveTo(x, y) { pendingPoly.push({ x, y }); },
    lineTo(x, y) { pendingPoly.push({ x, y }); },
    closePath() {},
    clip() {
      activeClipPoly = pendingPoly.slice();
      clipPolygons.push(activeClipPoly);
    },
    arc(x, y, r) { this._pendingArc = { x, y, r }; },
    fill() {
      if (this._pendingArc) {
        drawnParticles.push({ ...this._pendingArc, style: this.fillStyle, clip: activeClipPoly });
      }
    },
  };

  const sandbox = {
    Math, Number, Array, Object,
    performance: { now: () => 1000 },
    pCanvas: { width: 600, height: 310 },
    glCanvas: { width: 600, height: 310 },
    pCtx,
    gl: null,
    glProg: null,
    document: { getElementById: id => (id === 'orbWrapper' ? { clientWidth: 540, clientHeight: 275 } : null) },
    liveMicActive: false,
    micAnalyser: null,
    micDataArray: null,
    damarIsSpeaking: true,
    damarState: 'EXECUTING',
    uiSurfaceMode: 'DASHBOARD',
    orbScale: 1.0,
    targetOrbScale: 1.0,
    introSettled: null,
    voiceAmp: 0.8,
    targetVoiceAmp: 0.8,
    curPalDeep: [0.45, 0.28, 0.05],
    targetPalDeep: [0.45, 0.28, 0.05],
    curPalMid: [0.86, 0.68, 0.22],
    targetPalMid: [0.86, 0.68, 0.22],
    curPalHigh: [1.0, 0.95, 0.78],
    targetPalHigh: [1.0, 0.95, 0.78],
    orbEnergy: 1.4,
    targetEnergy: 1.4,
    orbMode: 0,
    targetMode: 0,
    mouseX: 0.35,
    mouseY: -0.25,
    targetMouseX: 0.35,
    targetMouseY: -0.25,
    pulseWave: 0.9,
  };
  vm.createContext(sandbox);
  vm.runInContext(snippet, sandbox);

  for (const scale of [0.18, 1.0, 1.24]) {
    sandbox.orbScale = scale;
    sandbox.targetOrbScale = scale;
    for (let f = 0; f < 5; f++) sandbox.animateOrb();
  }

  assert.ok(drawnParticles.length >= 76 * 15, 'expected ember particles drawn across frames');
  assert.equal(maxBlur, 0, 'particle layer must never set non-zero shadowBlur');
  assert.ok(clipPolygons.length >= 15 && clipPolygons[0].length >= 32, 'expected organic multi-lobed vortex polygon clip path');

  // Prove the vortex contour is genuinely non-circular (multi-lobed swirl silhouette, not an isotropic circle/ellipse)
  const poly = clipPolygons[clipPolygons.length - 1];
  const cx = 300, cy = 155;
  // Normalize by canvas aspect to test true radial modulation
  const normRadii = poly.map(pt => Math.hypot((pt.x - cx) / (275 / 540 * 300), (pt.y - cy) / 155));
  const minR = Math.min(...normRadii);
  const maxR = Math.max(...normRadii);
  assert.ok(maxR / Math.max(0.001, minR) > 1.14, `vortex formation envelope must have organic multi-lobed modulation (not a smooth circle), got maxR/minR=${(maxR / minR).toFixed(3)}`);

  // Point-in-polygon check proving every ember particle center stays inside its active vortex formation envelope
  function pointInPolygon(px, py, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      const intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }
  for (const pt of drawnParticles) {
    assert.ok(pt.clip && pt.clip.length >= 32, 'every ember particle must be drawn inside active vortex clip');
    assert.ok(pointInPolygon(pt.x, pt.y, pt.clip), `ember particle (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) must reside inside vortex formation`);
  }

  assert.ok(drawnParticles.some(p => p.style.startsWith('rgba(255, 132, 34,')), 'expected fiery orange-gold ember particles');
  assert.ok(drawnParticles.some(p => p.style.startsWith('rgba(244, 182, 52,')), 'expected amber-gold particles');
  assert.ok(drawnParticles.some(p => p.style.startsWith('rgba(255, 238, 184,')), 'expected champagne-gold highlight sparks');
});
