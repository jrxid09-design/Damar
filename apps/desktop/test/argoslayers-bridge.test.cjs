'use strict';
// ARGOSLAYERS: 14 lapisan snapshot statis Mata Dewa + pengayaan fakta kabel laut.
// Verifikasi E2E: berkas data, fungsi jembatan, endpoint proxy instans cadangan,
// dan jalur klik ADDENDUM (pick -> extractDamarId -> resolveEntity -> showCard)
// dengan DOM/Cesium stub yang menjalankan skrip injeksi asli.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const PRESENCE_DIR = path.resolve(__dirname, '../src/presence');
const bridge = require('../src/presence/gods-eye-bridge.cjs');

const LAYER_NAMES = [
  'airports', 'power', 'ports', 'energy', 'resources', 'nuclear', 'darkvessels',
  'sanctions', 'straits', 'navarea', 'conflict', 'markets', 'cyber', 'hazard',
];
const LAYER_COUNTS = {
  airports: 822, power: 259, ports: 19, energy: 842, resources: 213,
  nuclear: 707, darkvessels: 200, sanctions: 101, straits: 105, navarea: 1069,
  conflict: 1812, markets: 5686, cyber: 170, hazard: 338,
};
const LAYER_LABELS = {
  airports: 'Bandara', power: 'Pembangkit Listrik', ports: 'Pelabuhan',
  energy: 'Energi dan Pipa', resources: 'Sumber Daya Strategis', nuclear: 'Nuklir',
  darkvessels: 'Kapal Gelap', sanctions: 'Sanksi', straits: 'Selat Strategis',
  navarea: 'NAVAREA', conflict: 'Konflik dan OSINT', markets: 'Pasar dan VIP',
  cyber: 'Intelijen Siber', hazard: 'Radiasi dan Wabah',
};
const CABLE_FACTS_KEYS = ['len', 'own', 'sup', 'rfs', 'lp'];

function layerFile(name) { return path.join(PRESENCE_DIR, 'gev-' + name + '.geojson'); }
function readLayer(name) { return JSON.parse(fs.readFileSync(layerFile(name), 'utf8')); }
function extractScript(src, id) {
  const re = new RegExp('<script id="' + id + '">([\\s\\S]*?)<\\/script>');
  const m = re.exec(src);
  assert.ok(m, 'script block #' + id + ' found in bridge source');
  return m[1];
}

test('ARGOSLAYERS 1: 14 static layer files exist with exact counts, valid geometry, and zero forbidden attribution', () => {
  for (const name of LAYER_NAMES) {
    const raw = fs.readFileSync(layerFile(name), 'utf8');
    assert.equal(/argos/i.test(raw), false, 'gev-' + name + '.geojson must not mention forbidden source');
    const json = JSON.parse(raw);
    assert.equal(json.type, 'FeatureCollection');
    assert.equal(Array.isArray(json.features), true);
    assert.equal(json.features.length, LAYER_COUNTS[name], 'gev-' + name + '.geojson feature count');
    let idx = 0;
    for (const feat of json.features) {
      assert.equal(feat.type, 'Feature', name + ' feature ' + idx + ' type');
      assert.ok(feat.geometry, name + ' feature ' + idx + ' has geometry (coordinates never fabricated)');
      assert.ok(feat.properties && typeof feat.properties === 'object', name + ' feature ' + idx + ' has properties');
      walkCoords(feat.geometry.coordinates, (lon, lat) => {
        assert.ok(Number.isFinite(lon) && Number.isFinite(lat), name + ' feature ' + idx + ' coordinates finite');
        assert.ok(lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90, name + ' feature ' + idx + ' coordinates in range');
      });
      idx += 1;
    }
  }

  const factsRaw = fs.readFileSync(path.join(PRESENCE_DIR, 'gev-cable-facts.json'), 'utf8');
  assert.equal(/argos/i.test(factsRaw), false, 'gev-cable-facts.json must not mention forbidden source');
  const facts = JSON.parse(factsRaw);
  assert.equal(typeof facts, 'object');
  assert.equal(Object.keys(facts).length, 694);
  for (const [id, rec] of Object.entries(facts)) {
    assert.equal(typeof rec, 'object', 'cable fact ' + id + ' is an object');
    for (const k of CABLE_FACTS_KEYS) assert.ok(k in rec, 'cable fact ' + id + ' has ' + k);
    assert.equal('url' in rec, false, 'cable fact ' + id + ' must not carry url');
  }

  const bridgeSrc = fs.readFileSync(path.join(PRESENCE_DIR, 'gods-eye-bridge.cjs'), 'utf8');
  assert.equal(/argos/i.test(bridgeSrc), false, 'bridge source must not mention forbidden source');
});

function walkCoords(node, fn) {
  if (Array.isArray(node)) {
    if (typeof node[0] === 'number' && typeof node[1] === 'number') { fn(node[0], node[1]); return; }
    for (const child of node) walkCoords(child, fn);
  }
}

test('ARGOSLAYERS 2: bridge exposes 14 layer loaders, static feed entries with honest snapshot labels, and cable facts', () => {
  assert.equal(typeof bridge.loadGevLayer, 'function');
  assert.equal(typeof bridge.loadGevStaticFeeds, 'function');
  assert.equal(typeof bridge.loadCableFacts, 'function');
  assert.equal(typeof bridge.enrichCableGeoJson, 'function');
  assert.deepEqual(Object.keys(bridge.GEV_LAYER_FILES).sort(), [...LAYER_NAMES].sort());

  for (const name of LAYER_NAMES) {
    const buf = bridge.loadGevLayer(name);
    assert.ok(Buffer.isBuffer(buf), 'loadGevLayer(' + name + ') returns buffer');
    const json = JSON.parse(buf.toString('utf8'));
    assert.equal(json.features.length, LAYER_COUNTS[name]);
  }
  assert.equal(bridge.loadGevLayer('does-not-exist'), null);

  const feeds = bridge.loadGevStaticFeeds();
  assert.equal(feeds.length, 14);
  for (const name of LAYER_NAMES) {
    const entry = feeds.find(f => f.id === 'gev-' + name);
    assert.ok(entry, 'static feed entry for gev-' + name);
    assert.equal(entry.label, LAYER_LABELS[name]);
    assert.equal(entry.state, 'static');
    assert.equal(entry.mode, 'static');
    assert.equal(entry.count, LAYER_COUNTS[name]);
    assert.equal(entry.endpointLabel, '/damar-data/layers/' + name + '.geojson');
    assert.equal(entry.cadenceLabel, 'snapshot');
    assert.equal(entry.detail, 'Snapshot statis');
    assert.ok(entry.observedAtMs > 0, 'file mtime observed');
  }

  const facts = bridge.loadCableFacts();
  assert.equal(Object.keys(facts).length, 694);
});

test('ARGOSLAYERS 3: unify and gev client scripts wire 14 layers into layer order, prefixes, and static feed status', () => {
  const src = fs.readFileSync(path.join(PRESENCE_DIR, 'gods-eye-bridge.cjs'), 'utf8');

  const unify = extractScript(src, 'damar-unify');
  const orderM = /var LAYER_ORDER=\[([^\]]+)\];/.exec(unify);
  assert.ok(orderM, 'LAYER_ORDER in unify script');
  const order = orderM[1].split(',').map(s => s.trim().replace(/^'|'$/g, ''));
  assert.deepEqual(order.slice(0, 6), ['damar-feed-status', 'damar-flood', 'damar-rail', 'damar-bus', 'damar-lightning', 'damar-watch']);
  assert.deepEqual(order.slice(6), LAYER_NAMES.map(n => 'gev-' + n), '14 gev layers appended in order');
  const prefixM = /var PREFIXES=\[([^\]]+)\];/.exec(unify);
  assert.ok(prefixM, 'PREFIXES in unify script');
  const prefixes = prefixM[1].split(',').map(s => s.trim().replace(/^'|'$/g, ''));
  assert.deepEqual(prefixes.slice(6), LAYER_NAMES.map(n => 'gev-' + n + '-'));
  assert.equal(/var GLOBAL_START=6;/.test(unify), true);
  assert.equal(unify.includes("'Data Global'"), true, 'second group heading Data Global');

  const gev = extractScript(src, 'damar-gev-layers');
  for (const name of LAYER_NAMES) {
    const cfgRe = new RegExp("\\{id:'gev-" + name + "',label:'" + LAYER_LABELS[name] + "',color:'#[0-9a-f]+',store:'gev-" + name + "',url:'/damar-data/layers/" + name + ".geojson',prefix:'gev-" + name + "-',size:[0-9]+,icon:");
    assert.ok(cfgRe.test(gev), 'gev layer config for ' + name + ' with Indonesian label and endpoint');
  }
  assert.equal(gev.includes('window.__gevLayers={state:state,GEV:GEV,resolveEntity:resolveEntity}'), true, 'testability export');
  assert.equal(gev.includes('getStored(L.store,false)'), true, 'new layers default OFF');
  assert.equal(gev.includes("registerResolver(L.prefix,resolveEntity)"), true, 'resolver registered per layer');
  assert.equal(gev.includes("meta[eid]={props:props"), true, 'entity meta carries full source props for the detail card');

  const feedStatus = extractScript(src, 'damar-feed-status');
  assert.equal(feedStatus.includes('STATIS'), true, 'static tone label');
  assert.equal(feedStatus.includes('#60a5fa'), true, 'static tone color');
  assert.equal(feedStatus.includes('Snapshot statis (bukan live)'), true, 'honest static mode text');
});

test('ARGOSLAYERS 4: enrichCableGeoJson injects len/own/sup/rfs/lp by cable id, dedups, and is idempotent', () => {
  const facts = bridge.loadCableFacts();
  const knownId = Object.keys(facts)[0];
  const known = facts[knownId];
  const existingFacts = { len: 'KEEP', own: 'KEEP', sup: 'KEEP', rfs: 'KEEP', lp: 'KEEP' };
  const pack = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: { id: knownId, name: 'Kabel A' } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: { id: knownId, name: 'Kabel A duplikat', facts: existingFacts } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: { id: 'kabel-tak-dikenal', name: 'Kabel B' } },
    ],
  };
  const out = JSON.parse(bridge.enrichCableGeoJson(JSON.stringify(pack)));
  assert.deepEqual(out.features[0].properties.facts, { len: known.len, own: known.own, sup: known.sup, rfs: known.rfs, lp: known.lp });
  assert.equal(out.features[0].properties.facts.url, undefined, 'url never injected');
  assert.deepEqual(out.features[1].properties.facts, existingFacts, 'existing facts never overwritten');
  assert.equal('facts' in out.features[2].properties, false, 'unknown cable left untouched');

  const twice = bridge.enrichCableGeoJson(bridge.enrichCableGeoJson(JSON.stringify(pack)));
  const once = bridge.enrichCableGeoJson(JSON.stringify(pack));
  assert.equal(twice, once, 'second pass is a no-op (strict dedup)');

  assert.equal(bridge.enrichCableGeoJson('bukan json'), 'bukan json', 'non-JSON passthrough');
  const arrayForm = [{ properties: { id: knownId } }];
  const outArr = JSON.parse(bridge.enrichCableGeoJson(JSON.stringify(arrayForm)));
  assert.equal(outArr[0].properties.facts.len, known.len, 'array upstream form also enriched');
});

test('ARGOSLAYERS 5: scratch bridge instance serves all 14 layer endpoints, 18-entry feed status, and enriched cable pack', async () => {
  const facts = bridge.loadCableFacts();
  const knownId = Object.keys(facts)[0];
  const mockUpstream = http.createServer((req, res) => {
    if (req.url === '/assets/cable-geo-TESTLAYER.json') {
      const pack = [
        { properties: { id: knownId, name: 'Kabel Uji' } },
        { properties: { id: 'kabel-lain', name: 'Kabel Lain' } },
      ];
      const body = JSON.stringify(pack);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    const html = '<html><body><title>God\'s Eye View</title></body></html>';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html) });
    res.end(html);
  });
  await new Promise(r => mockUpstream.listen(0, '127.0.0.1', r));
  const upstreamPort = mockUpstream.address().port;

  const probeSrv = http.createServer();
  await new Promise(r => probeSrv.listen(0, '127.0.0.1', r));
  const testProxyPort = probeSrv.address().port;
  await new Promise(r => probeSrv.close(r));

  const prevProxyPort = process.env.DAMAR_GODS_EYE_PROXY_PORT;
  const prevUrl = process.env.DAMAR_GODS_EYE_URL;
  process.env.DAMAR_GODS_EYE_PROXY_PORT = String(testProxyPort);
  process.env.DAMAR_GODS_EYE_URL = `http://127.0.0.1:${upstreamPort}`;
  const modPath = require.resolve('../src/presence/gods-eye-bridge.cjs');
  delete require.cache[modPath];
  const freshBridgeMod = require('../src/presence/gods-eye-bridge.cjs');
  const inst = freshBridgeMod.createGodsEyeBridge({ autoListen: false });

  try {
    const st = await inst.status();
    assert.equal(st.running, true);

    for (const name of LAYER_NAMES) {
      const res = await fetch(`http://127.0.0.1:${testProxyPort}/damar-data/layers/${name}.geojson`);
      assert.equal(res.status, 200, 'layer endpoint ' + name);
      assert.equal(res.headers.get('x-damar-layer'), 'snapshot-static');
      assert.equal((res.headers.get('content-type') || '').includes('application/geo+json'), true);
      const raw = await res.text();
      assert.equal(/argos/i.test(raw), false, 'served body of ' + name + ' has no forbidden attribution');
      const json = JSON.parse(raw);
      assert.equal(json.features.length, LAYER_COUNTS[name], 'served count of ' + name);
    }

    // Nama lapisan tak dikenal TIDAK ditolak 404: desain bridge meneruskan path
    // tak dikenal ke proxy upstream (di sini mock menjawab 200). Cabang 404
    // hanya berlaku untuk berkas milik lapisan yang dikenal tapi hilang; itu
    // dibuktikan terpisah lewat salinan goresan bridge di bawah.
    const nf = await fetch(`http://127.0.0.1:${testProxyPort}/damar-data/layers/tidak-ada.geojson`);
    assert.equal(nf.status, 200, 'unknown layer name falls through to upstream proxy by design');
    const nfBody = await nf.text();
    assert.equal(nfBody.includes('<title>Mata Dewa View</title>'), true, 'proxied body came from upstream through the bridge pipeline');

    const statusRes = await fetch(`http://127.0.0.1:${testProxyPort}/damar-data/feed-status.json`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.feeds.length, 18, '4 polling + 14 static feeds');
    for (const name of LAYER_NAMES) {
      const entry = statusJson.feeds.find(f => f.id === 'gev-' + name);
      assert.ok(entry, 'feed-status entry gev-' + name);
      assert.equal(entry.state, 'static');
      assert.equal(entry.mode, 'static');
      assert.equal(entry.count, LAYER_COUNTS[name]);
      assert.equal(entry.label, LAYER_LABELS[name]);
    }

    const cableRes = await fetch(`http://127.0.0.1:${testProxyPort}/assets/cable-geo-TESTLAYER.json`);
    assert.equal(cableRes.status, 200);
    assert.equal(cableRes.headers.get('x-damar-cable-facts'), 'enriched');
    const cablePack = await cableRes.json();
    assert.deepEqual(cablePack[0].properties.facts, { len: facts[knownId].len, own: facts[knownId].own, sup: facts[knownId].sup, rfs: facts[knownId].rfs, lp: facts[knownId].lp });
    assert.equal('facts' in cablePack[1].properties, false);

    const htmlRes = await fetch(`http://127.0.0.1:${testProxyPort}/`);
    const htmlText = await htmlRes.text();
    assert.equal(htmlText.includes('id="damar-gev-layers"'), true, 'gev layers script injected into shell');
    assert.equal(htmlText.includes('Data Global'), true, 'global group heading present');
    assert.equal(htmlText.includes('id="damar-feed-status"'), true);
    assert.equal(/argos/i.test(htmlText), false);

    // Bukti cabang 404: lapisan dikenal yang berkasnya hilang -> 404 LAYER_NOT_FOUND.
    // Dibuktikan lewat salinan goresan bridge (direktori sementara) tanpa berkas
    // lapisan; berkas asli tidak pernah disentuh.
    const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-scratch-'));
    fs.copyFileSync(path.join(PRESENCE_DIR, 'gods-eye-bridge.cjs'), path.join(scratchDir, 'gods-eye-bridge.cjs'));
    const probe2 = http.createServer();
    await new Promise(r => probe2.listen(0, '127.0.0.1', r));
    const port404 = probe2.address().port;
    await new Promise(r => probe2.close(r));
    const prevProxyPort2 = process.env.DAMAR_GODS_EYE_PROXY_PORT;
    process.env.DAMAR_GODS_EYE_PROXY_PORT = String(port404);
    let copyInst = null;
    try {
      const copyMod = require(path.join(scratchDir, 'gods-eye-bridge.cjs'));
      copyInst = copyMod.createGodsEyeBridge({ autoListen: false });
      const st404 = await copyInst.status();
      assert.equal(st404.running, true, 'scratch copy bridge running against mock upstream');
      const res404 = await fetch(`http://127.0.0.1:${port404}/damar-data/layers/hazard.geojson`);
      assert.equal(res404.status, 404, 'known layer with missing file rejected with 404');
      const j404 = await res404.json();
      assert.equal(j404.error, 'LAYER_NOT_FOUND');
    } finally {
      if (copyInst) copyInst.stop();
      if (prevProxyPort2 === undefined) delete process.env.DAMAR_GODS_EYE_PROXY_PORT;
      else process.env.DAMAR_GODS_EYE_PROXY_PORT = prevProxyPort2;
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  } finally {
    inst.stop();
    mockUpstream.close();
    if (prevProxyPort === undefined) delete process.env.DAMAR_GODS_EYE_PROXY_PORT;
    else process.env.DAMAR_GODS_EYE_PROXY_PORT = prevProxyPort;
    if (prevUrl === undefined) delete process.env.DAMAR_GODS_EYE_URL;
    else process.env.DAMAR_GODS_EYE_URL = prevUrl;
  }
});

// ---- DOM/Cesium stub minimal untuk jalur klik ADDENDUM (jsdom tidak tersedia) ----

function makeElement(tag, doc) {
  const el = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    children: [],
    parentNode: null,
    attrs: {},
    classes: new Set(),
    listeners: {},
    innerHtml: '',
  };
  Object.defineProperty(el, 'className', {
    get: () => Array.from(el.classes).join(' '),
    set: (v) => { el.classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
  });
  el.classList = {
    add: (...cs) => cs.forEach(c => el.classes.add(c)),
    remove: (...cs) => cs.forEach(c => el.classes.delete(c)),
    contains: (c) => el.classes.has(c),
  };
  Object.defineProperty(el, 'id', {
    get: () => el.attrs.id || '',
    set: (v) => { el.setAttribute('id', v); },
  });
  Object.defineProperty(el, 'innerHTML', {
    get: () => el.innerHtml,
    set: (v) => { el.innerHtml = String(v); el.children = []; parseHtml(el, String(v)); },
  });
  Object.defineProperty(el, 'textContent', {
    get: () => {
      let out = '';
      walkDesc(el, (n) => { if (n.nodeType === 3) out += n.text; });
      return out;
    },
    set: (v) => { el.children = [{ nodeType: 3, text: String(v), parentNode: el }]; },
  });
  Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
  el.setAttribute = (k, v) => {
    el.attrs[k] = String(v);
    if (k === 'id' && doc) doc.byId.set(String(v), el);
    if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach(c => el.classes.add(c));
  };
  el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
  el.appendChild = (c) => { detach(c); c.parentNode = el; el.children.push(c); return c; };
  el.insertBefore = (c, ref) => {
    detach(c); c.parentNode = el;
    const i = ref ? el.children.indexOf(ref) : -1;
    if (i < 0) el.children.push(c); else el.children.splice(i, 0, c);
    return c;
  };
  el.addEventListener = (t, fn) => { (el.listeners[t] = el.listeners[t] || []).push(fn); };
  el.dispatch = (t, ev) => {
    ev = ev || {};
    if (!ev.target) ev.target = el;
    (el.listeners[t] || []).slice().forEach(fn => fn(ev));
  };
  el.querySelector = (sel) => el.querySelectorAll(sel)[0] || null;
  el.querySelectorAll = (sel) => {
    const out = [];
    walkDesc(el, (n) => { if (n.nodeType === 1 && n !== el && matchesSelector(n, sel)) out.push(n); });
    return out;
  };
  el.closest = (sel) => {
    let cur = el;
    while (cur) { if (matchesSelector(cur, sel)) return cur; cur = cur.parentNode; }
    return null;
  };
  return el;
}
function detach(c) {
  if (c.parentNode) {
    const i = c.parentNode.children.indexOf(c);
    if (i >= 0) c.parentNode.children.splice(i, 1);
    c.parentNode = null;
  }
}
function walkDesc(node, fn) {
  for (const c of node.children || []) { fn(c); if (c.nodeType === 1) walkDesc(c, fn); }
}
function matchesSelector(el, sel) {
  sel = String(sel).trim();
  if (sel.startsWith('.')) return el.classes.has(sel.slice(1));
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  const attrM = /^\[([^=\]]+)="([^"]*)"\]$/.exec(sel);
  if (attrM) return el.attrs[attrM[1]] === attrM[2];
  return el.tagName === sel.toUpperCase();
}
function parseHtml(parent, html) {
  const stack = [parent];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  let last = 0;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m.index > last) addText(stack[stack.length - 1], html.slice(last, m.index));
    if (m[1] === '/') { if (stack.length > 1) stack.pop(); }
    else {
      const el = makeElement(m[2], null);
      const attrRe = /([a-zA-Z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
      let am;
      while ((am = attrRe.exec(m[3])) !== null) {
        const v = am[2] !== undefined ? am[2] : (am[3] !== undefined ? am[3] : am[4]);
        el.setAttribute(am[1], v);
      }
      stack[stack.length - 1].children.push(el);
      el.parentNode = stack[stack.length - 1];
      if (!m[4] && !m[0].endsWith('/>')) stack.push(el);
    }
    last = tagRe.lastIndex;
  }
  if (last < html.length) addText(stack[stack.length - 1], html.slice(last));
}
function addText(parent, text) {
  if (text && text.trim()) parent.children.push({ nodeType: 3, text, parentNode: parent });
}

function escMirror(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function fmtValMirror(v) {
  if (v == null) return '';
  if (typeof v === 'boolean') return v ? 'Ya' : 'Tidak';
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
}
function pickNameMirror(p) {
  if (!p) return null;
  const ks = ['name', 'nombre', 'nama', 'title', 'titulo', 'head_en', 'head_es', 'a', 'n', 'id', 'qid', 'mmsi', 'reg', 'iso2'];
  for (const k of ks) { const v = p[k]; if (v != null && v !== '') return String(v); }
  return null;
}

test('ARGOSLAYERS 6: ADDENDUM click path opens the Damar detail card with every source column for one feature per layer', () => {
  const bridgeSrc = fs.readFileSync(path.join(PRESENCE_DIR, 'gods-eye-bridge.cjs'), 'utf8');
  const unifyBody = extractScript(bridgeSrc, 'damar-unify');
  const gevBody = extractScript(bridgeSrc, 'damar-gev-layers');

  const clickActions = [];
  class ScreenSpaceEventHandlerStub {
    constructor(canvas) { this.canvas = canvas; }
    setInputAction(fn, type) { clickActions.push({ fn, type }); }
  }
  class MutationObserverStub { constructor(cb) { this.cb = cb; } observe() {} }

  const entitiesById = new Map();
  const viewer = {
    scene: { canvas: {}, requestRender() {}, pick: null, drillPick: null },
    camera: { flyTo() {} },
    entities: {
      suspendEvents() {}, resumeEvents() {},
      add(e) { entitiesById.set(e.id, e); return e; },
      removeById(id) { entitiesById.delete(id); },
      get values() { return Array.from(entitiesById.values()); },
    },
  };
  const lsStore = new Map();
  const localStorageStub = {
    getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => { lsStore.set(k, String(v)); },
  };
  const doc = { byId: new Map() };
  const documentStub = {
    readyState: 'complete',
    documentElement: makeElement('html', doc),
    head: makeElement('head', doc),
    body: makeElement('body', doc),
    byId: doc.byId,
    createElement: (tag) => makeElement(tag, doc),
    getElementById: (id) => doc.byId.get(id) || null,
    addEventListener() {},
  };
  const dataToggles = makeElement('div', doc);
  dataToggles.setAttribute('id', 'data-toggles');
  documentStub.body.appendChild(dataToggles);
  doc.byId.set('data-toggles', dataToggles);

  const windowStub = {
    localStorage: localStorageStub,
    __godsEyeView: { viewer, requestRender() {} },
    Cesium: {
      Cartesian3: { fromDegrees: (lng, lat, h) => ({ lng, lat, h }) },
      ScreenSpaceEventHandler: ScreenSpaceEventHandlerStub,
      ScreenSpaceEventType: { LEFT_CLICK: 2 },
    },
  };
  const unexpected = (name) => () => { throw new Error('unexpected ' + name + ' call'); };
  const run = (body) => new Function(
    'window', 'document', 'localStorage', 'MutationObserver', 'setTimeout', 'fetch',
    body,
  )(windowStub, documentStub, localStorageStub, MutationObserverStub, unexpected('setTimeout'), unexpected('fetch'));

  run(unifyBody);
  run(gevBody);

  const unify = windowStub.__damarUnify;
  const gev = windowStub.__gevLayers;
  assert.equal(typeof unify.resolveEntity, 'function', 'unify exports resolveEntity');
  assert.equal(typeof unify.extractDamarId, 'function', 'unify exports extractDamarId');
  assert.ok(gev, 'window.__gevLayers exported');
  assert.equal(gev.GEV.length, 14);
  assert.equal(clickActions.length, 1, 'cesium left-click hooked exactly once');
  assert.equal(clickActions[0].type, 2);

  // Toggle each layer on through its real row trigger: syncLayer runs the real
  // addFeature over the real GeoJSON and fills state.meta + viewer entities.
  for (const name of LAYER_NAMES) {
    const L = gev.GEV.find(x => x.id === 'gev-' + name);
    const data = readLayer(name);
    const st = gev.state[L.id];
    assert.equal(st.on, false, name + ' starts OFF (default false)');
    st.data = data;
    const row = st.rowEl;
    assert.ok(row, name + ' row mounted into #damar-id-layers');
    const trigger = row.querySelectorAll('.damar-row-trigger')[0];
    assert.ok(trigger, name + ' row trigger exists');
    trigger.dispatch('click', {});
    assert.equal(st.on, true, name + ' toggled on');

    // Every feature must be clickable: every feature index owns >= 1 entity id.
    const ids = Array.from(entitiesById.keys()).filter(id => id.indexOf(L.prefix) === 0);
    assert.ok(ids.length >= data.features.length, name + ': ' + ids.length + ' entities for ' + data.features.length + ' features');
    for (let i = 0; i < data.features.length; i++) {
      const owned = ids.some(id => new RegExp('^' + L.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + i + '(-\\d+)?$').test(id));
      assert.ok(owned, name + ' feature index ' + i + ' has a clickable entity id');
    }
  }

  // Simulate the real left-click pick path for one feature per layer.
  const checked = [];
  for (const name of LAYER_NAMES) {
    const L = gev.GEV.find(x => x.id === 'gev-' + name);
    const data = readLayer(name);
    const ids = Array.from(entitiesById.keys()).filter(id => id.indexOf(L.prefix) === 0).sort((a, b) => {
      const ia = parseInt(a.slice(L.prefix.length), 10);
      const ib = parseInt(b.slice(L.prefix.length), 10);
      return ia - ib;
    });
    const entityId = ids[0];
    const featIdx = parseInt(entityId.slice(L.prefix.length), 10);
    const feat = data.features[featIdx];
    const p = feat.properties || {};

    viewer.scene.pick = () => ({ id: entityId });
    clickActions[0].fn({ position: { x: 12, y: 34 } });

    const cardEl = documentStub.getElementById('damar-detail-card');
    assert.ok(cardEl, name + ': detail card exists');
    assert.equal(cardEl.getAttribute('data-visible'), 'true', name + ': card visible after click');
    const html = cardEl.innerHtml;

    const expectedTitle = pickNameMirror(p) || L.label;
    assert.equal(html.includes('<div class="ddc-title">' + escMirror(expectedTitle) + '</div>'), true, name + ': card title ' + JSON.stringify(expectedTitle));
    assert.equal(html.includes('<span class="ddc-badge" style="color:' + escMirror(L.color) + '">' + escMirror(L.label) + '</span>'), true, name + ': card badge ' + L.label);
    if (p.kategori != null && p.kategori !== '') {
      assert.equal(html.includes('<div class="ddc-sub">' + escMirror(String(p.kategori)) + '</div>'), true, name + ': kategori shown as subtitle');
    }

    let expectedRows = 0;
    for (const [k, v] of Object.entries(p)) {
      if (k === 'kategori') continue;
      const fv = fmtValMirror(v);
      if (fv === '') continue;
      const shown = fv.length > 320 ? fv.slice(0, 320) + '\u2026' : fv;
      const sans = shown.length > 34 ? ' ddc-sans' : '';
      assert.equal(html.includes('<div class="ddc-k">' + escMirror(k) + '</div>'), true, name + ': column ' + k + ' present in card');
      assert.equal(html.includes('<div class="ddc-v' + sans + '">' + escMirror(shown) + '</div>'), true, name + ': value of ' + k + ' present in card');
      expectedRows += 1;
    }
    assert.ok(expectedRows > 0, name + ': feature has factual columns');
    assert.equal(cardEl.querySelectorAll('.ddc-k').length, expectedRows, name + ': no fabricated or dropped columns');
    assert.equal(cardEl.querySelectorAll('.ddc-v').length, expectedRows, name + ': one value per column');
    checked.push({ name, entityId, featIdx, rows: expectedRows, title: expectedTitle });
  }
  assert.equal(checked.length, 14, 'one clicked feature per layer');

  // Pick on empty space closes the card and leaves upstream untouched.
  viewer.scene.pick = () => null;
  clickActions[0].fn({ position: { x: 1, y: 2 } });
  const cardEl = documentStub.getElementById('damar-detail-card');
  assert.equal(cardEl.getAttribute('data-visible'), 'false', 'empty-space click hides the card');

  // A second, geometry-diverse feature per geometry kind also opens full details.
  const geomTargets = [
    { name: 'conflict', geom: 'Polygon' },
    { name: 'straits', geom: 'MultiPolygon' },
    { name: 'energy', geom: 'LineString' },
    { name: 'navarea', geom: 'Polygon' },
  ];
  for (const t of geomTargets) {
    const L = gev.GEV.find(x => x.id === 'gev-' + t.name);
    const data = readLayer(t.name);
    const idx = data.features.findIndex(f => f.geometry && f.geometry.type === t.geom);
    if (idx < 0) continue;
    const idsForFeat = Array.from(entitiesById.keys()).filter(id => id.indexOf(L.prefix) === 0 && parseInt(id.slice(L.prefix.length), 10) === idx);
    assert.ok(idsForFeat.length > 0, t.name + ' ' + t.geom + ' entity rendered');
    const entityId = idsForFeat[0];
    viewer.scene.pick = () => ({ id: entityId });
    clickActions[0].fn({ position: { x: 5, y: 6 } });
    assert.equal(cardEl.getAttribute('data-visible'), 'true', t.name + ' ' + t.geom + ': card visible');
    const feat = data.features[idx];
    const p = feat.properties || {};
    const html = cardEl.innerHtml;
    const expectedTitle = pickNameMirror(p) || L.label;
    assert.equal(html.includes('<div class="ddc-title">' + escMirror(expectedTitle) + '</div>'), true, t.name + ' ' + t.geom + ': title');
    for (const [k, v] of Object.entries(p)) {
      if (k === 'kategori') continue;
      const fv = fmtValMirror(v);
      if (fv === '') continue;
      const shown = fv.length > 320 ? fv.slice(0, 320) + '\u2026' : fv;
      const sans = shown.length > 34 ? ' ddc-sans' : '';
      assert.equal(html.includes('<div class="ddc-k">' + escMirror(k) + '</div>'), true, t.name + ' ' + t.geom + ': column ' + k);
      assert.equal(html.includes('<div class="ddc-v' + sans + '">' + escMirror(shown) + '</div>'), true, t.name + ' ' + t.geom + ': value of ' + k);
    }
  }
});
