'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const PRESENCE_DIR = path.resolve(__dirname, '../src/presence');
const bridge = require('../src/presence/gods-eye-bridge.cjs');

test('ARGOSWIRE 1: clean static packs match LAPORAN-PREP exact counts without forbidden attribution', () => {
  const camPath = path.join(PRESENCE_DIR, 'gev-id-cameras.json');
  const damsPath = path.join(PRESENCE_DIR, 'gev-dams-idn.geojsonl');
  const dcPath = path.join(PRESENCE_DIR, 'gev-datacenters-idn.geojsonl');

  const camsRaw = fs.readFileSync(camPath, 'utf8');
  const damsRaw = fs.readFileSync(damsPath, 'utf8');
  const dcRaw = fs.readFileSync(dcPath, 'utf8');

  assert.equal(/argos/i.test(camsRaw), false, 'gev-id-cameras.json must not mention forbidden source');
  assert.equal(/argos/i.test(damsRaw), false, 'gev-dams-idn.geojsonl must not mention forbidden source');
  assert.equal(/argos/i.test(dcRaw), false, 'gev-datacenters-idn.geojsonl must not mention forbidden source');

  const cams = JSON.parse(camsRaw);
  assert.equal(Array.isArray(cams), true);
  // 1,162 existing + 1,360 clean additions = 2,522 unique cameras
  assert.equal(cams.length, 2522);
  const camIds = new Set(cams.map(c => c.id));
  assert.equal(camIds.size, 2522);
  assert.equal(cams.filter(c => c.id.startsWith('id-cam-')).length, 1360);

  const damLines = damsRaw.trim().split(/\r?\n/).filter(Boolean);
  // 858 existing + 22 clean regional additions = 880 dam features
  assert.equal(damLines.length, 880);
  const damOsmIds = new Set(damLines.map(line => JSON.parse(line).properties.osm_id));
  assert.equal(damOsmIds.size, 880);

  const dcLines = dcRaw.trim().split(/\r?\n/).filter(Boolean);
  // 24 clean datacenter additions
  assert.equal(dcLines.length, 24);
  const dcOsmIds = new Set(dcLines.map(line => JSON.parse(line).properties.osm_id));
  assert.equal(dcOsmIds.size, 24);

  assert.equal(typeof bridge.loadDamsIdn, 'function');
  assert.equal(typeof bridge.loadDatacentersIdn, 'function');
  assert.ok(Buffer.isBuffer(bridge.loadDamsIdn()));
  assert.ok(Buffer.isBuffer(bridge.loadDatacentersIdn()));
});

test('ARGOSWIRE 2: createBandungPackRefresher preserves id-cam-* clean additions alongside id-tol-* and id-sta-*', async () => {
  const os = require('node:os');
  const tmpFile = path.join(os.tmpdir(), `argoswire-cam-test-${Date.now()}.json`);
  const samplePack = [
    { id: 'id-bdg-1', name: 'BDG 1', city: 'Bandung', cityId: 'bandung', provider: 'Pelindung', lat: -6.91, lon: 107.61, feedType: 'hls', url: 'https://x/1.m3u8', sourceUrl: '', sourceKind: 'configured', credit: '' },
    { id: 'id-tol-0001', name: 'TOL 1', city: 'Jakarta', cityId: 'jakarta', provider: 'BPJT', lat: -6.2, lon: 106.8, feedType: 'hls', url: 'https://x/2.m3u8', sourceUrl: '', sourceKind: 'configured', credit: '' },
    { id: 'id-cam-0001', name: 'CAM 1', city: 'Depok', cityId: 'depok', provider: 'Direktori Kamera Publik', lat: -6.38, lon: 106.89, feedType: 'image', url: '', sourceUrl: '', sourceKind: 'public', credit: 'Direktori Kamera Lalu Lintas & Publik Terbuka' },
  ];
  fs.writeFileSync(tmpFile, JSON.stringify(samplePack, null, 1));
  try {
    const fakeRows = Array.from({ length: 105 }, (_, idx) => ({
      id: `uuid-${idx + 1}`,
      cctv_name: `CCTV BDG ${idx + 1}`,
      lat: '-6.9100',
      lng: '107.6100',
      stream_cctv: `https://pelindung.bandung.go.id:3443/video/cam${idx + 1}.m3u8`,
    }));
    const refresher = bridge.createBandungPackRefresher({
      packFile: tmpFile,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => fakeRows }),
    });
    const res = await refresher.refreshNow();
    assert.equal(res.changed, true);
    const updated = JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
    assert.equal(updated.length, 107);
    assert.equal(updated.some(c => c.id === 'id-tol-0001'), true);
    assert.equal(updated.some(c => c.id === 'id-cam-0001'), true);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
});

test('ARGOSWIRE 3: flights polling feed serves live OpenSky BBox with adaptive TTL and falls back honestly to stale seed', async () => {
  assert.equal(typeof bridge.createFlightsFeedPoller, 'function');
  const seedPath = path.join(PRESENCE_DIR, 'gev-flights-idn-seed.json');
  assert.equal(fs.existsSync(seedPath), true);
  const seedRaw = fs.readFileSync(seedPath, 'utf8');
  assert.equal(/argos/i.test(seedRaw), false);

  let nowMs = 1800000000000;
  let mode = 'offline';
  const poller = bridge.createFlightsFeedPoller({
    seedFile: seedPath,
    adsbfiPoints: [[-6.2, 106.8]],
    now: () => nowMs,
    fetchImpl: async (url) => {
      if (mode === 'offline') throw new Error('NETWORK_DOWN');
      if (String(url).includes('opensky-network.org')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'x-rate-limit-remaining': '900' }),
          text: async () => JSON.stringify({
            time: Math.floor(nowMs / 1000) - 5,
            states: [['8a01cd', 'LNI383  ', 'Indonesia', Math.floor(nowMs / 1000) - 5, Math.floor(nowMs / 1000) - 5, 106.6791, -6.1284, 68.58, false, 75.19, 247.47, -3.25, null, 76.2, '4761', false, 0, 0]],
          }),
        };
      }
      if (String(url).includes('opendata.adsb.fi')) {
        return { ok: true, status: 200, headers: new Headers(),
          text: async () => JSON.stringify({ ac: [] }) };
      }
      if (String(url).includes('api.adsb.lol/v2/mil')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({
            now: Math.floor(nowMs / 1000),
            ac: [{ hex: '8a0abf', flight: 'FLCN03', lat: -6.2, lon: 106.8, alt_baro: 25000, gs: 410, track: 180, t: 'FA8X', r: 'A-0803' }],
          }),
        };
      }
      throw new Error('UNEXPECTED_URL_' + url);
    },
  });

  // Cold start offline: serves seed with original observation epoch + honest STALE headers
  const cold = await poller.getFlights();
  assert.equal(cold.status, 200);
  assert.equal(cold.headers['x-opensky-stale'], '1');
  assert.equal(cold.headers['x-feed-cache'], 'STALE');
  const coldJson = JSON.parse(cold.body.toString('utf8'));
  assert.equal(coldJson.states.length, 361);
  assert.equal(coldJson.time, 1796652367);
  assert.equal(poller.getStatus().state, 'stale');

  const coldMil = await poller.getMilitary();
  assert.equal(coldMil.status, 200);
  assert.equal(coldMil.headers['x-feed-cache'], 'STALE');
  const coldMilJson = JSON.parse(coldMil.body.toString('utf8'));
  assert.equal(coldMilJson.ac.length, 1);

  // Network comes online: live poll updates cache and marks status fresh/segar
  mode = 'online';
  nowMs += 16 * 60000; // OpenSky quota gate: at most one bbox poll per 15 min
  const live = await poller.getFlights();
  assert.equal(live.status, 200);
  assert.equal(live.headers['x-feed-cache'], 'MISS');
  assert.equal(live.headers['x-opensky-stale'], undefined);
  const liveJson = JSON.parse(live.body.toString('utf8'));
  assert.equal(liveJson.states.length, 1);
  assert.equal(poller.getStatus().state, 'fresh');
  // Adaptive tier for remaining=900 is 90s
  assert.equal(poller.getStatus().ttlMs, 90000);
});

test('ARGOSWIRE 4: vessels feed serves honest stale seed when Open Waters AIS unreachable, never claiming live', async () => {
  assert.equal(typeof bridge.createVesselsFeedPoller, 'function');
  const seedPath = path.join(PRESENCE_DIR, 'gev-vessels-idn-seed.json');
  assert.equal(fs.existsSync(seedPath), true);
  const seedRaw = fs.readFileSync(seedPath, 'utf8');
  assert.equal(/argos/i.test(seedRaw), false);

  const poller = bridge.createVesselsFeedPoller({
    seedFile: seedPath,
    loadKey: () => null,
    fetchUpstream: async () => ({ status: 503, body: JSON.stringify({ rows: [], status: 'missing-key', error: 'AISSTREAM_API_KEY is not set' }) }),
    openWatersFetch: async () => { throw new Error('OFFLINE'); },
  });

  const snap = await poller.getVessels();
  assert.equal(snap.status, 200);
  assert.equal(snap.headers['x-feed-cache'], 'STALE');
  const payload = JSON.parse(snap.body.toString('utf8'));
  assert.equal(payload.rows.length, 589);
  assert.equal(payload.refreshing, true);
  assert.equal(payload.stale, true);
  assert.equal(payload.status, 'stale');
  assert.equal(payload.newestPositionAt, 1796652376000);
  assert.notEqual(poller.getStatus().state, 'fresh');
});

test('ARGOSWIRE 5: fires polling feed parses NASA ESDIS keyless 24h CSV when upstream lacks key and falls back honestly to stale seed', async () => {
  assert.equal(typeof bridge.createFirmsFeedPoller, 'function');
  const seedPath = path.join(PRESENCE_DIR, 'gev-fires-idn-seed.json');
  assert.equal(fs.existsSync(seedPath), true);
  const seedRaw = fs.readFileSync(seedPath, 'utf8');
  assert.equal(/argos/i.test(seedRaw), false);

  let online = false;
  const nowMs = Date.UTC(2026, 11, 9, 0, 30, 0);
  const sampleCsvViirs = [
    'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight',
    '-2.1425,105.9515,340.1,0.4,0.4,2026-12-08,2215,N20,nominal,2.0NRT,295.2,42.5,D',
    '15.5000,101.0000,330.0,0.4,0.4,2026-12-08,2215,N20,high,2.0NRT,290.0,15.0,D',
  ].join('\n');
  const sampleCsvModis = [
    'latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,confidence,version,bright_t31,frp,daynight',
    '-3.3089,104.5172,325.4,1.0,1.0,2026-12-08,2310,A,82,6.1NRT,298.1,55.2,N',
  ].join('\n');

  const poller = bridge.createFirmsFeedPoller({
    seedFile: seedPath,
    now: () => nowMs,
    fetchText: async (url) => {
      if (!online) throw new Error('OFFLINE');
      if (url.includes('J1_VIIRS')) return { ok: true, status: 200, text: sampleCsvViirs };
      if (url.includes('J2_VIIRS')) return { ok: true, status: 200, text: 'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight\n' };
      if (url.includes('MODIS')) return { ok: true, status: 200, text: sampleCsvModis };
      throw new Error('UNEXPECTED_' + url);
    },
  });

  // Offline cold start -> serves seed with stale:true and fixed `at` epoch (never LIVE)
  const cold = await poller.getFirms();
  assert.equal(cold.status, 200);
  assert.equal(cold.headers['x-feed-cache'], 'STALE');
  const coldJson = JSON.parse(cold.body.toString('utf8'));
  assert.equal(coldJson.count, 364);
  assert.equal(coldJson.fires.length, 364);
  assert.equal(coldJson.stale, true);
  assert.equal(coldJson.at, 1796651214000);
  assert.equal(poller.getStatus().state, 'stale');

  // Online -> fetches NASA ESDIS 24h CSVs, maps instrument VIIRS/MODIS, serves fresh
  online = true;
  const fresh = await poller.getFirms({ forceRefresh: true });
  assert.equal(fresh.status, 200);
  const freshJson = JSON.parse(fresh.body.toString('utf8'));
  assert.equal(freshJson.stale, false);
  assert.equal(freshJson.fires.length, 3);
  assert.equal(freshJson.fires[0].instrument, 'VIIRS');
  assert.equal(freshJson.fires[2].instrument, 'MODIS');
  assert.equal(poller.getStatus().state, 'fresh');
});

test('ARGOSWIRE 6: earthquakes polling aggregator merges USGS (60s) + BMKG TEWS (120s) with cross-dedup and offline seed fallback', async () => {
  assert.equal(typeof bridge.createQuakesFeedPoller, 'function');
  const seedPath = path.join(PRESENCE_DIR, 'gev-quakes-idn-seed.geojson');
  assert.equal(fs.existsSync(seedPath), true);
  const seedRaw = fs.readFileSync(seedPath, 'utf8');
  assert.equal(/argos/i.test(seedRaw), false);

  let online = false;
  const tEvent = Date.parse('2026-12-08T16:27:39Z');
  const usgsPayload = {
    type: 'FeatureCollection',
    metadata: { generated: tEvent + 60000, title: 'USGS All Earthquakes, Past Day', status: 200, count: 2 },
    features: [
      {
        type: 'Feature',
        id: 'us6000live1',
        properties: { mag: 5.1, place: '45 km SSW of Bengkulu, Indonesia', time: tEvent },
        geometry: { type: 'Point', coordinates: [102.15, -4.15, 35.0] },
      },
      {
        type: 'Feature',
        id: 'us6000live2',
        properties: { mag: 4.8, place: '120 km E of Bitung, Indonesia', time: tEvent - 3600000 },
        geometry: { type: 'Point', coordinates: [126.2, 1.45, 62.0] },
      },
    ],
  };
  const bmkgPayload = {
    Infogempa: {
      gempa: [
        // Duplicate of us6000live1: within 60s and within 50km -> must be deduplicated
        {
          DateTime: '2026-12-08T16:27:55+00:00',
          Coordinates: '-4.17,102.18',
          Magnitude: '5.0',
          Kedalaman: '33 km',
          Wilayah: '47 km BaratDaya BENGKULU',
        },
        // Distinct Indonesian local earthquake from BMKG -> must enrich the feed
        {
          DateTime: '2026-12-08T17:10:00+00:00',
          Coordinates: '-6.85,106.55',
          Magnitude: '3.6',
          Kedalaman: '12 km',
          Wilayah: 'Pusat gempa berada di darat 18 km Tenggara Kab. Sukabumi',
        },
      ],
    },
  };

  const poller = bridge.createQuakesFeedPoller({
    seedFile: seedPath,
    now: () => tEvent + 90000,
    fetchText: async (url) => {
      if (!online) throw new Error('OFFLINE');
      if (url.includes('earthquake.usgs.gov')) return { ok: true, status: 200, text: JSON.stringify(usgsPayload) };
      if (url.includes('/publik/gempa/m5')) return { ok: true, status: 200, text: JSON.stringify(bmkgPayload) };
      if (url.includes('/publik/gempa/dirasakan')) return { ok: true, status: 200, text: JSON.stringify({ Infogempa: { gempa: [] } }) };
      throw new Error('UNEXPECTED_' + url);
    },
  });

  // Offline cold start -> serves seed with metadata.stale=true and original seismic timestamps
  const cold = await poller.getQuakes();
  assert.equal(cold.status, 200);
  assert.equal(cold.headers['x-feed-cache'], 'STALE');
  const coldGeo = JSON.parse(cold.body.toString('utf8'));
  assert.equal(coldGeo.features.length, 2);
  assert.equal(coldGeo.metadata.stale, true);
  assert.equal(coldGeo.features[0].properties.time, 1796627425624);
  assert.equal(poller.getStatus().state, 'stale');

  // Online -> merges 2 USGS + 1 distinct BMKG (deduping the overlapping Bengkulu event) = 3 features
  online = true;
  const live = await poller.getQuakes({ forceRefresh: true });
  assert.equal(live.status, 200);
  assert.equal(live.headers['x-feed-cache'], 'MISS');
  const liveGeo = JSON.parse(live.body.toString('utf8'));
  assert.equal(liveGeo.features.length, 3);
  assert.equal(liveGeo.metadata.stale, false);
  assert.equal(poller.getStatus().state, 'fresh');
});

test('ARGOSWIRE 7: bridge proxy serves datacenters enrichment, dams enrichment, feed status endpoint, and rewrites earthquake feed URL', async () => {
  // Stand up a tiny mock upstream server + isolated bridge proxy port
  const mockUpstream = http.createServer((req, res) => {
    if (req.url === '/assets/dams-4IdHyOlO.geojsonl') {
      const line = JSON.stringify({ id: 1, type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: { name: 'Base Dam', osm_id: 1 } }) + '\n';
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(line);
      return;
    }
    if (req.url === '/assets/datacenters-BxomFM35.geojsonl') {
      const line = JSON.stringify({ id: 2, type: 'Feature', geometry: { type: 'Point', coordinates: [1, 1] }, properties: { id: 2, type: 'data_center', osm_id: 2 } }) + '\n';
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(line);
      return;
    }
    if (req.url === '/assets/index-BiNYskJV.js') {
      const js = 'const h9t="https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson";';
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'content-length': Buffer.byteLength(js) });
      res.end(js);
      return;
    }
    const html = '<html><body><title>God\'s Eye View</title></body></html>';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html) });
    res.end(html);
  });

  await new Promise(r => mockUpstream.listen(0, '127.0.0.1', r));
  const upstreamPort = mockUpstream.address().port;

  // Pick a free ephemeral port for a fresh require of the bridge proxy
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
    assert.equal(st.url, `http://127.0.0.1:${testProxyPort}`);

    const damsRes = await fetch(`http://127.0.0.1:${testProxyPort}/assets/dams-4IdHyOlO.geojsonl`);
    assert.equal(damsRes.status, 200);
    assert.equal(damsRes.headers.get('x-damar-dams'), 'idn-enriched');
    const damsLines = (await damsRes.text()).trim().split(/\r?\n/);
    // 1 mock base + 880 IDN enriched = 881
    assert.equal(damsLines.length, 881);

    const dcRes = await fetch(`http://127.0.0.1:${testProxyPort}/assets/datacenters-BxomFM35.geojsonl`);
    assert.equal(dcRes.status, 200);
    assert.equal(dcRes.headers.get('x-damar-datacenters'), 'idn-enriched');
    const dcLines = (await dcRes.text()).trim().split(/\r?\n/);
    // 1 mock base + 24 IDN enriched = 25
    assert.equal(dcLines.length, 25);

    const statusRes = await fetch(`http://127.0.0.1:${testProxyPort}/damar-data/feed-status.json`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(Array.isArray(statusJson.feeds), true);
    // 4 polling + 14 static snapshot layers (ARGOSLAYERS)
    assert.equal(statusJson.feeds.length, 18);

    const htmlRes = await fetch(`http://127.0.0.1:${testProxyPort}/`);
    const htmlText = await htmlRes.text();
    assert.equal(htmlText.includes('id="damar-feed-status"'), true);
    assert.equal(/argos/i.test(htmlText), false);
  } finally {
    inst.stop();
    mockUpstream.close();
    if (prevProxyPort === undefined) delete process.env.DAMAR_GODS_EYE_PROXY_PORT;
    else process.env.DAMAR_GODS_EYE_PROXY_PORT = prevProxyPort;
    if (prevUrl === undefined) delete process.env.DAMAR_GODS_EYE_URL;
    else process.env.DAMAR_GODS_EYE_URL = prevUrl;
  }

  // Test applyDamarPatches directly for earthquake URL rewrite and inline script syntax
  const patchedJs = bridge.applyDamarPatches(
    'const h9t="https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson";',
    '/assets/index-BiNYskJV.js',
  );
  assert.equal(patchedJs.includes('"/damar-data/earthquakes.geojson"'), true);

  // Verify every DAMAR_*_SCRIPT template literal in gods-eye-bridge.cjs parses cleanly
  // with double-escaped regexes intact (no single-backslash \B -> \x08 or \d -> d bugs)
  const bridgeSrc = fs.readFileSync(path.join(PRESENCE_DIR, 'gods-eye-bridge.cjs'), 'utf8');
  assert.equal(/argos/i.test(bridgeSrc), false, 'bridge source must not contain forbidden attribution');
  const scriptRe = /const (DAMAR_[A-Z_]+_SCRIPT)\s*=\s*`<script[^>]*>([\s\S]*?)<\/script>`;/g;
  let match;
  let scriptCount = 0;
  while ((match = scriptRe.exec(bridgeSrc)) !== null) {
    const evaluated = (new Function('return `' + match[2] + '`'))();
    assert.equal(evaluated.includes('\x08'), false, `${match[1]} has single-escaped \\b/\\B inside template literal`);
    assert.doesNotThrow(() => new Function(evaluated), `${match[1]} must be valid browser JS`);
    scriptCount += 1;
  }
  assert.ok(scriptCount >= 9, `expected >= 9 DAMAR_*_SCRIPT blocks, got ${scriptCount}`);
});

test('ARGOSWIRE 8: enrichCctvSourcesPayload restores all 2522 Indonesia cameras without trimming and keyed FIRMS polls regional BBox 94.5,-11.5,141.5,6.5/2', async () => {
  assert.equal(typeof bridge.enrichCctvSourcesPayload, 'function');
  const fullPack = JSON.parse(fs.readFileSync(path.join(PRESENCE_DIR, 'gev-id-cameras.json'), 'utf8'));
  assert.equal(fullPack.length, 2522);

  // Simulate upstream capping pack='file' to 1795 alongside 100 global cameras
  const globalCams = Array.from({ length: 100 }, (_, i) => ({ id: `austin-${i}`, pack: 'austin', lat: 30.2, lon: -97.7 }));
  const partialFileCams = fullPack.slice(0, 1795).map(c => ({ id: c.id, pack: 'file', lat: c.lat, lon: c.lon, name: c.name }));
  const enriched = bridge.enrichCctvSourcesPayload({
    trimmedPacks: [
      { pack: 'austin', available: 250, served: 100 },
      { pack: 'file', available: 2522, served: 1795 },
    ],
    sources: [...globalCams, ...partialFileCams],
  });

  assert.equal(enriched.sources.length, 100 + 2522);
  assert.equal(enriched.sources.filter(s => s.pack === 'file').length, 2522);
  assert.equal(enriched.sources.filter(s => String(s.id).startsWith('id-cam-')).length, 1360);
  assert.equal(enriched.trimmedPacks.some(p => p.pack === 'file'), false);
  assert.equal(enriched.trimmedPacks.some(p => p.pack === 'austin'), true);

  // Verify keyed FIRMS polls regional Indonesia Area BBox 94.5,-11.5,141.5,6.5/2 and caches HIT
  const requestedUrls = [];
  const sampleCsv = [
    'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight',
    '-2.1425,105.9515,340.1,0.4,0.4,2026-12-08,2215,N20,nominal,2.0NRT,295.2,42.5,D',
  ].join('\n');
  const firmsPoller = bridge.createFirmsFeedPoller({
    getApiKey: () => 'vault-firms-test-key',
    fetchText: async url => {
      requestedUrls.push(url);
      return { ok: true, status: 200, text: sampleCsv };
    },
  });
  const r1 = await firmsPoller.getFirms();
  assert.equal(r1.status, 200);
  assert.equal(r1.headers['x-feed-cache'], 'MISS');
  assert.equal(requestedUrls.length, 3);
  assert.equal(requestedUrls.every(u => u.includes('/api/area/csv/vault-firms-test-key/') && u.endsWith('/94.5,-11.5,141.5,6.5/2')), true);

  const r2 = await firmsPoller.getFirms();
  assert.equal(r2.status, 200);
  assert.equal(r2.headers['x-feed-cache'], 'HIT');
  assert.equal(requestedUrls.length, 3, 'within 30m TTL must serve instant memory HIT without re-fetching');
});
