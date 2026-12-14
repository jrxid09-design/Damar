'use strict';
// Mata Dewa Core module: routes under /api/r9/mata-dewa/* (authenticated by r9-routes before delegation).
//  - Public feeds, public cameras and status: requester or owner, read-only, Owner consent required before any fetch.
//  - Feed keys, own cameras, own-camera snapshots and ALPR: Owner only. Keys and camera credentials are DPAPI-encrypted
//    in the key store (matadewa-<feed>, matadewa-cam-<id>) and never returned.
// Configuration is Core settings `mataDewa.*` (Owner, via Control). Feed results are cached for the configured refresh
// interval and persisted (bounded) to the Core session directory so a restart does not re-hit upstream quotas.
const fs = require('node:fs'), path = require('node:path');
const { FEEDS, FEED_IDS, KEY_FEEDS, CCTV_SOURCES, SETTINGS_DEFAULTS } = require('./feeds.cjs');
const { createProactiveAlerts } = require('./proactive/proactive-alerts.cjs');
const { createBmkgProviders } = require('./proactive/bmkg-providers.cjs');
const { createExternalChannels } = require('./proactive/alert-channels.cjs');
const { resolveMapsLink, resolvePasteInput } = require('./proactive/maps-link.cjs');
const egress = require('./egress.cjs');
const imagery = require('./imagery.cjs');
const { createCameras, PUBLIC_SOURCES } = require('./cameras.cjs');
const { createAlpr, pythonEngine } = require('./alpr.cjs');
const { createDinov3Engine } = require('./dinov3-engine.cjs');
const { createDinov3Changes } = require('./dinov3.cjs');
const mataQuery = require('./query.cjs');

const NOTICE = Object.freeze({
  privacy: 'Hanya umpan publik. Pesawat ditampilkan sebagaimana disiarkan pada ADS-B publik, kecuali pesawat dalam program privasi FAA LADD/PIA, yang tidak ditampilkan. Kapal pribadi dan yang tidak teridentifikasi bersifat anonim. Hanya cuplikan terakhir yang disimpan: tidak ada lintasan atau riwayat.',
  accuracy: 'Pengamatan pihak ketiga dan estimasi model dengan latensi dan cakupan masing-masing. Bukan pengindraan DAMAR, tidak terverifikasi di lapangan, tidak untuk navigasi, perencanaan penerbangan, atau keputusan yang menyangkut keselamatan jiwa.',
  consent: 'Mengaktifkan Mata Dewa mengizinkan DAMAR Core menghubungi hanya host publik yang tercantum di sini melalui HTTPS. Permintaan mengungkapkan alamat IP publik Anda dan koordinat area minat Anda kepada layanan-layanan tersebut. Kunci yang Anda tambahkan hanya dikirim ke penyedianya sendiri.',
  cctv: 'Kamera Anda: Anda bertanggung jawab atas penggunaan yang sah. Merekam orang dapat memerlukan rambu pemberitahuan, dasar hukum (mis. Pasal 6 GDPR), minimisasi data, dan penghormatan terhadap privasi tetangga. Jangan arahkan kamera ke ruang publik atau properti orang lain melebihi yang diizinkan hukum setempat. Kamera publik yang ditampilkan di sini adalah umpan resmi yang dimaksudkan penerbitnya untuk dilihat; DAMAR hanya menampilkan gambar diam terakhir dan tidak pernah merekamnya.',
  alpr: 'Pengenalan pelat nomor memproses data pribadi. Gunakan hanya pada kamera Anda sendiri, di tempat yang diizinkan hukum setempat, dengan rambu pemberitahuan bila diwajibkan. Pelat dibaca secara lokal, disimpan selama masa retensi yang Anda tetapkan (bawaan 30 hari), lalu dihapus. DAMAR tidak mencari pemilik kendaraan dan tidak pernah menjalankan ALPR pada kamera publik.',
});
const codeOf = e => (e instanceof SyntaxError ? 'UPSTREAM_MALFORMED' : /^[A-Z0-9_]{1,64}$/.test(e?.code || '') ? e.code : 'FEED_FAILED');
const fail = (code, status) => Object.assign(Error(code), { status });
const CACHE_MAX_BYTES = 8 * 1024 * 1024;

// Short WebSocket listening window (AISStream). Host must be allowlisted; frames and bytes are capped.
function wsWindow(url, subscription, { windowMs = 8000, maxBytes = 4 * 1024 * 1024, maxMessages = 5000, WebSocketImpl = globalThis.WebSocket } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'wss:' || (u.port && u.port !== '443') || !egress.HOSTS.includes(u.hostname)) return Promise.reject(Object.assign(Error('EGRESS_HOST_NOT_ALLOWED'), { code: 'EGRESS_HOST_NOT_ALLOWED' }));
  if (typeof WebSocketImpl !== 'function') return Promise.reject(Object.assign(Error('WEBSOCKET_UNAVAILABLE'), { code: 'WEBSOCKET_UNAVAILABLE' }));
  return new Promise((resolve, reject) => {
    const out = []; let bytes = 0, done = false, opened = false;
    const ws = new WebSocketImpl(url);
    const end = err => { if (done) return; done = true; clearTimeout(timer); try { ws.close(); } catch {} err ? reject(err) : resolve(out); };
    const timer = setTimeout(() => end(opened ? null : Object.assign(Error('EGRESS_TIMEOUT'), { code: 'EGRESS_TIMEOUT' })), windowMs);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { opened = true; ws.send(JSON.stringify(subscription)); };
    ws.onmessage = ev => {
      const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
      bytes += text.length; if (bytes > maxBytes || out.length >= maxMessages) return end();
      try { const m = JSON.parse(text); if (m && m.error) return end(Object.assign(Error('UPSTREAM_AUTH_REJECTED'), { code: 'UPSTREAM_AUTH_REJECTED' })); out.push(m); } catch {}
    };
    ws.onerror = () => end(Object.assign(Error('EGRESS_NETWORK_ERROR'), { code: 'EGRESS_NETWORK_ERROR' }));
    ws.onclose = () => end();
  });
}

function createMataDewa({ settings, fetch = egress.fetchPublic, ws = wsWindow, now = Date.now, timeoutMs = 10000, keyStore = null, cacheFile = null, profileDir = null, python = null,
  cameras: camerasIn = null, alprEngine = null, alprDir = null, onAlert = null, proactiveAutostart = false, notchChannel = null, dinov3Engine = null, dinov3Dir = null, imageryVerifier = null }) {
  const cache = new Map(), inflight = new Map(), keys = new Map();
  const config = () => settings?.mataDewa?.()?.mataDewa || SETTINGS_DEFAULTS();
  // ---- proactive alerts (Fase 6): autonomous Core engine over these feeds ----
  let gpsReport = null; // latest mobile-node GPS report (in-memory; the node re-reports on its cadence)
  // Watch points (adm4) whose CURRENT forecast was already served from BMKG
  // by the `forecast` provider in this freshness window; the `bmkgForecast`
  // engine input then stays empty for that point, so one BMKG storm is
  // never alerted twice (Indonesia-first dedupe, Owner rule 2026-11-28).
  const bmkgServedAdm4 = new Map();
  const bmkgProviders = createBmkgProviders({ fetchText: (url) => fetch(url, { timeoutMs, headers: { 'user-agent': egress.userAgent(config().contactUrl) }, maxBytes: 1024 * 1024 }) });
  const proactive = createProactiveAlerts({
    getSettings: () => { const c = config(); return { ...c, alerts: { ...(c.alerts || {}), enabled: !!(c.alerts?.enabled && c.consent) } }; },
    getProfile: () => { try { return settings?.presence?.()?.presence || {}; } catch { return {}; } },
    getGps: () => gpsReport,
    providers: {
      quakes: async () => {
        // Indonesia first (Owner rule 2026-11-28): BMKG is the primary
        // source; a USGS item duplicating a BMKG report (same event window,
        // area and size) is dropped so BMKG's version, with BMKG's own
        // wording, is the one alerted; the rest of USGS backfills. If BMKG
        // is unreachable the full USGS list passes through unchanged.
        const [usgs, bmkg] = await Promise.all([
          load('earthquakes', null, config()).then(v => v.items || []).catch(() => []),
          load('bmkgEarthquakes', null, config()).then(v => v.items || []).catch(() => []),
        ]);
        if (!bmkg.length) return usgs;
        const dup = (u, b) => { const dt = Math.abs(Date.parse(u.time) - Date.parse(b.time)); if (!Number.isFinite(dt) || dt > 20 * 60e3) return false;
          const dKm = Math.hypot((u.lat - b.lat) * 111, (u.lon - b.lon) * 111 * Math.cos(u.lat * Math.PI / 180));
          return dKm <= 100 && Math.abs((u.magnitude ?? 0) - (b.magnitude ?? 0)) <= 1.2; };
        return usgs.filter(u => !bmkg.some(b => dup(u, b)));
      },
      forecast: async (loc) => {
        // Indonesia first: a watch point carrying a BMKG village code
        // (adm4) is served by BMKG's own forecast (its official wording is
        // carried on the items); MET Norway backfills every other location
        // and any BMKG failure.
        if (loc.adm4) {
          try {
            const rows = await bmkgProviders.bmkgForecast(loc);
            if (rows.length) {
              bmkgServedAdm4.set(loc.adm4, Date.now());
              return rows.map(r => ({ time: r.time, precipitationMm: r.precipitationMm ?? null, symbol: (r.weatherCode === 95 || r.weatherCode === 97) ? 'thunderstorm' : null, windKmh: r.windKmh ?? null, source: 'BMKG' }));
            }
          } catch { /* BMKG unreachable: global backfill below */ }
        }
        const text = await fetch('https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=' + loc.lat.toFixed(4) + '&lon=' + loc.lon.toFixed(4), { timeoutMs, headers: { 'user-agent': egress.userAgent(config().contactUrl) }, maxBytes: 512 * 1024 });
        const ts = (JSON.parse(text).properties?.timeseries) || [];
        return ts.map(e => { const n1 = e.data?.next_1_hours || {}; const inst = e.data?.instant?.details || {}; return { time: e.time, precipitationMm: typeof n1.details?.precipitation_amount === 'number' ? n1.details.precipitation_amount : null, symbol: n1.summary?.symbol_code || null, windKmh: typeof inst.wind_speed === 'number' ? Math.round(inst.wind_speed * 36) / 10 : null }; });
      },
      hotspots: async (loc) => { const v = await load('fires', { lat: loc.lat, lon: loc.lon, radiusKm: loc.radiusKm }, config()).catch(() => null); return ((v && v.items) || []).map(i => ({ lat: i.lat, lon: i.lon, frp: typeof i.frp === 'number' ? i.frp : null, time: i.time || i.acqDate || null })); },
      // scenes: live since the God's Eye parity build (Owner order 2026-11-28): the
      // NASA CMR HLS granule catalog (keyless, egress-allowlisted) feeds the
      // imagery-observation rule - a new dated Sentinel-2 / Landsat pass over an
      // asset point is recorded as an observation, never a damage claim.
      scenes: async (loc) => { if (!config().alerts?.imageryAlerts) return []; return imagery.latestScenes(loc, { fetch: (url, o = {}) => fetch(url, { timeoutMs: 20000, ...o, headers: { 'user-agent': egress.userAgent(config().contactUrl), ...(o.headers || {}) } }) }); },
      // DINOv3 change detection (Owner vision decision 2026-11-25): chip-pair
      // feature comparison per asset point via the local engine; gated by the
      // same imageryAlerts switch as the scenes provider. The provider owns
      // pair bookkeeping, the durable score record and VLM verification of
      // above-threshold candidates; the imagery-change rule decides.
      imageryChanges: async (loc) => { if (!config().alerts?.imageryAlerts) return []; return dinov3Changes.provider(loc); },
      // BMKG (official public data): quake list incl. BMKG's own tsunami
      // Potensi wording + village forecast for watch points carrying adm4.
      ...bmkgProviders,
      bmkgForecast: async (loc) => { const at = loc.adm4 ? bmkgServedAdm4.get(loc.adm4) : null; if (at && Date.now() - at < 30 * 60e3) return []; return bmkgProviders.bmkgForecast(loc); },
      // Lightning strikes for the alert engine: the keyed Xweather layer
      // only; without a stored key the layer honestly stays dark.
      strikes: async (loc) => { if (!hasKey('lightning')) return []; const v = await load('lightning', { lat: loc.lat, lon: loc.lon, radiusKm: loc.radiusKm }, config()).catch(() => null); return ((v && v.items) || []).map(i => ({ lat: i.lat, lon: i.lon, time: i.time })); },
      // volcanoes: intentionally not wired live yet - no public machine-readable PVMBG feed could be
      // verified (MAGMA Indonesia publishes for humans; its API guesses return 403/404). The rule,
      // the coordinate catalog and the normalizer are implemented and fixture-tested; composing a
      // live provider is a feed-availability decision, like scenes above.
    },
    // DAMAR's OWN external channels: targets from DAMAR's centralized
    // settings, tokens from DAMAR's own vault by name. Unconfigured =
    // status "ready" (siap diaktifkan); nothing is ever borrowed from
    // another system's credentials or channels.
    channels: { ...createExternalChannels({
      getChannelsConfig: () => config().alerts || {},
      resolveSecret: (name) => { try { return keyStore?.load(name) || null; } catch { return null; } },
    }), ...(notchChannel && typeof notchChannel.send === 'function' ? { notch: notchChannel } : {}) },
  });
  { const ac = config().alerts; if (proactiveAutostart && ac?.enabled) proactive.start((ac.tickMinutes || 10) * 60000); }
  const cameras = camerasIn || createCameras({ profileDir, keyStore });
  const alpr = createAlpr({ profileDir, cameras, settings: config, engine: alprEngine || pythonEngine({ basePython: python, ...(alprDir ? { dir: alprDir } : {}) }), now, onAlert });
  const dinov3EngineInst = dinov3Engine || createDinov3Engine({ basePython: python, ...(dinov3Dir ? { dir: dinov3Dir } : {}) });
  const dinov3Changes = createDinov3Changes({ engine: dinov3EngineInst,
    latestScenes: (loc) => imagery.latestScenes(loc, { fetch: (url, o = {}) => fetch(url, { timeoutMs: 20000, ...o, headers: { 'user-agent': egress.userAgent(config().contactUrl), ...(o.headers || {}) } }) }),
    fetchChip: (loc, o) => imagery.fetchChip(loc, o, { fetch: (url, oo = {}) => fetch(url, { timeoutMs: 30000, ...oo, headers: { 'user-agent': egress.userAgent(config().contactUrl), ...(oo.headers || {}) } }) }),
    verify: imageryVerifier, storeDir: profileDir ? path.join(profileDir, 'dinov3') : null, now,
    getConfig: () => ({ threshold: config().alerts?.imageryChangeThreshold, model: config().alerts?.imageryChangeModel }) });

  // ---- persisted cache (latest snapshot + timestamps), bounded ----
  try { const v = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (v?.version === 1) for (const [k, e] of Object.entries(v.entries || {})) if (e && Number.isFinite(e.at) && FEEDS[k.split('|')[0]]) cache.set(k, e); } catch {}
  let saveTimer = null;
  function persist() {
    if (!cacheFile || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const entries = [...cache.entries()].sort((a, b) => b[1].at - a[1].at); let doc;
      while (true) { doc = JSON.stringify({ version: 1, entries: Object.fromEntries(entries) }); if (doc.length <= CACHE_MAX_BYTES || !entries.length) break; entries.pop(); }
      try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile + '.tmp', doc); fs.renameSync(cacheFile + '.tmp', cacheFile); } catch {}
    }, 500);
    saveTimer.unref?.();
  }

  const keyId = id => 'matadewa-' + id;
  const hasKey = id => keys.has(id) ? !!keys.get(id) : !!keyStore?.has(keyId(id));
  function keyFor(id) { if (!keys.has(id)) keys.set(id, mataQuery.normalizeStoredKey(keyStore?.load(keyId(id)) || null)); return keys.get(id); }

  function view(entry, area) {
    const good = entry.ok ? entry : entry.last;
    return { area: area ? { id: area.id, name: area.name, lat: area.lat, lon: area.lon, radiusKm: area.radiusKm } : null,
      state: entry.ok ? 'OK' : good ? 'STALE' : 'ERROR', error: entry.ok ? null : entry.error,
      fetchedAt: good ? new Date(good.at).toISOString() : null, ageSec: good ? Math.round((now() - good.at) / 1000) : null,
      count: good ? good.items.length : 0, withheld: good?.withheld || 0, anonymous: good?.anonymous || 0, items: good ? good.items : [] };
  }

  function load(id, area, cfg) {
    const f = FEEDS[id];
    const key = id + '|' + (area ? [area.lat, area.lon, area.radiusKm].join(',') : id === 'satellites' ? cfg.satelliteGroup : '');
    const c = cache.get(key), ttl = (cfg.refreshSec[id] || f.defaultRefreshSec) * 1000;
    if (c && now() - c.at < (c.ok ? ttl : f.minRefreshSec * 1000)) return Promise.resolve(view(c, area));
    if (inflight.has(key)) return inflight.get(key).then(e => view(e, area));
    const ua = { 'user-agent': egress.userAgent(cfg.contactUrl) };
    const ctx = { fetch: (url, o = {}) => fetch(url, { timeoutMs, ...o, headers: { ...ua, ...(o.headers || {}) } }), ws, key: f.credential ? keyFor(id) : null, now };
    const p = Promise.resolve().then(() => f.load ? f.load(area, cfg, ctx) : ctx.fetch(f.url(area, cfg), { maxBytes: f.maxBytes }).then(t => f.parse(t))).then(items => (
      { ok: true, at: now(), items: [...items], withheld: items.withheld || 0, anonymous: items.anonymous || 0 }
    )).catch(e => ({ ok: false, at: now(), error: codeOf(e), last: c?.ok ? c : c?.last || null }))
      .then(e => { cache.set(key, e); inflight.delete(key); persist(); return e; });
    inflight.set(key, p);
    return p.then(e => view(e, area));
  }

  function status(who) {
    const cfg = config();
    alpr.schedule();
    return { consent: cfg.consent, satelliteGroup: cfg.satelliteGroup, areas: cfg.areas, watchPoints: cfg.watchPoints, notice: NOTICE, egressHosts: [...egress.HOSTS], contactUrl: cfg.contactUrl, userAgent: egress.userAgent(cfg.contactUrl),
      ...(who === 'owner' ? { alertsCfg: cfg.alerts } : {}),
      cctv: { sources: cfg.cctvSources, noticeAt: cfg.cctvNoticeAt, available: Object.entries(PUBLIC_SOURCES).map(([id, s]) => ({ id, label: s.label, region: s.region, attribution: s.attribution, license: s.license, terms: s.terms })), ffmpeg: cameras.ffmpeg() },
      alpr: { noticeAt: cfg.alprNoticeAt, retentionDays: cfg.alprRetentionDays, intervalSec: cfg.alprIntervalSec, ...(who === 'owner' ? { ...alpr.status(), installHosts: alpr.engine?.INSTALL_HOSTS || [] } : { unacknowledgedAlerts: alpr.status().unacknowledgedAlerts }) },
      dinov3: { model: cfg.alerts?.imageryChangeModel || 'vits16', threshold: cfg.alerts?.imageryChangeThreshold ?? 0.18, scores: dinov3Changes.status().scores, attribution: 'Built with DINOv3',
        ...(who === 'owner' ? { engine: dinov3EngineInst.status(), installHosts: dinov3EngineInst.INSTALL_HOSTS || [] } : {}) },
      feeds: FEED_IDS.map(id => { const f = FEEDS[id];
        return { id, label: f.label, enabled: cfg.feeds.includes(id), perArea: f.perArea, host: f.host, attribution: f.attribution, license: f.license, commercial: f.commercial, limits: f.limits,
          refreshSec: cfg.refreshSec[id] || f.defaultRefreshSec, minRefreshSec: f.minRefreshSec,
          credential: f.credential ? { fields: f.credential.fields, signupUrl: f.credential.signupUrl, hasKey: hasKey(id) } : 'none' }; }) };
  }

  async function feed(id) {
    const cfg = config();
    if (!cfg.consent) throw fail('MATA_DEWA_CONSENT_REQUIRED', 409);
    if (!cfg.feeds.includes(id)) throw fail('FEED_DISABLED', 409);
    const f = FEEDS[id];
    if (f.credential && !hasKey(id)) throw Object.assign(fail('FEED_KEY_REQUIRED', 409), { data: { signupUrl: f.credential.signupUrl } });
    const results = await Promise.all(f.perArea ? cfg.areas.map(a => load(id, a, cfg)) : [load(id, null, cfg)]);
    return { feed: id, label: f.label, attribution: f.attribution, license: f.license, host: f.host, results };
  }

  // Place query for Damar's mata_dewa_query tool: any Indonesian city name
  // or coordinates, answered from the real Core feeds for THAT point (not
  // only the configured areas). Consent still gates every fetch; a feed the
  // owner toggled off in the layer panel still answers a direct question,
  // and a missing key / empty result is reported honestly, never filled in.
  async function query(input = {}, who = 'requester') {
    const cfg = config();
    if (!cfg.consent) throw fail('MATA_DEWA_CONSENT_REQUIRED', 409);
    const kind = mataQuery.normalizeKind(input.kind, input.text || input.query || input.place);
    if (!kind) throw fail('MATA_DEWA_KIND_UNKNOWN', 400);
    const place = mataQuery.resolvePlace(input) ||
      (cfg.areas?.[0] ? { name: cfg.areas[0].name, lat: cfg.areas[0].lat, lon: cfg.areas[0].lon, via: 'area konfigurasi' } : null);
    if (!place) throw fail('MATA_DEWA_PLACE_UNKNOWN', 400);
    const radiusKm = Math.max(5, Math.min(460, Number(input.radiusKm) || (kind === 'petir' ? 100 : 150)));
    const limit = Math.max(1, Math.min(50, Number(input.limit) || 10));
    const base = { kind, label: mataQuery.KIND_LABEL[kind] || kind, place, radiusKm,
      queriedAt: new Date(now()).toISOString() };
    if (kind === 'tempat') return { ...base, ok: true, source: place.via, freshness: 'statis', count: 1,
      items: [{ name: place.name, lat: place.lat, lon: place.lon }], note: 'Koordinat dari ' + place.via + '.' };
    if (kind === 'status') { const st = status(who); return { ...base, ok: true, source: 'Mata Dewa Core', freshness: 'segar',
      count: st.feeds.filter(f => f.enabled).length, items: st.feeds.map(f => ({ id: f.id, label: f.label, enabled: f.enabled,
      hasKey: f.credential === 'none' ? null : !!f.credential.hasKey })), areas: st.areas, cctvSources: st.cctv.sources }; }
    if (kind === 'cctv') return { ...base, ok: true, source: 'Mata Dewa Core (sumber CCTV publik + kamera owner)',
      freshness: 'segar', count: (cfg.cctvSources || []).length,
      items: (cfg.cctvSources || []).map(id => ({ id })), ownCameras: who === 'owner' ? cameras.own().length : null,
      note: (cfg.cctvSources || []).length ? 'Sumber CCTV publik aktif di konfigurasi; buka lapisan CCTV di globe untuk titik kameranya.'
        : 'Belum ada sumber CCTV publik yang diaktifkan di konfigurasi Mata Dewa.' };
    const feedIds = mataQuery.KIND_FEEDS[kind] || [];
    let lastErr = null;
    for (const id of feedIds) {
      const f = FEEDS[id]; if (!f) continue;
      if (f.credential && !hasKey(id)) { lastErr = 'FEED_KEY_REQUIRED'; continue; }
      const area = f.perArea ? { id: 'query', name: place.name, lat: place.lat, lon: place.lon, radiusKm } : null;
      const r = await load(id, area, cfg);
      if (r.state === 'ERROR') { lastErr = r.error || 'FEED_FAILED'; continue; }
      let items = (r.items || []).map(it => {
        const lat = Number(it.lat), lon = Number(it.lon);
        return Number.isFinite(lat) && Number.isFinite(lon)
          ? { ...it, distanceKm: mataQuery.haversineKm(place.lat, place.lon, lat, lon) } : { ...it };
      });
      if (kind === 'banjir') items = items.filter(it => it.type === 'FL' || /flood|banjir/i.test(String(it.name || '')));
      if (f.perArea || kind === 'gempa' || kind === 'banjir')
        items = items.filter(it => it.distanceKm === undefined || it.distanceKm <= Math.max(radiusKm, kind === 'gempa' ? 1000 : radiusKm));
      const timeOf = it => Date.parse(it.time || it.acquired || it.from || it.updated || '') || 0;
      items.sort((a, b) => kind === 'petir' ? timeOf(b) - timeOf(a)
        : (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9) || timeOf(b) - timeOf(a));
      const total = items.length;
      items = items.slice(0, limit);
      const latest = items.length ? items.reduce((m, it) => (timeOf(it) > timeOf(m) ? it : m), items[0]) : null;
      const observedMs = latest ? timeOf(latest) : (r.fetchedAt ? Date.parse(r.fetchedAt) : null);
      const ageSec = r.ageSec ?? (observedMs ? Math.max(0, Math.round((now() - observedMs) / 1000)) : null);
      const freshness = r.state === 'STALE' ? 'basi' : total === 0 ? 'kosong' : 'segar';
      const notes = {
        petir: total ? 'Sambaran terdeteksi Xweather dalam radius ' + radiusKm + ' km; yang paling akhir di items[0]/latest.'
          : 'Tidak ada sambaran terdeteksi Xweather dalam radius ' + radiusKm + ' km pada jendela pantau provider saat ini. Itu bukan bukti tidak pernah ada petir sebelumnya.',
        cuaca: 'Cuaca titik ' + place.name + ' dari feed ' + f.label + '.',
        gempa: total ? 'Gempa dalam radius saring dari ' + place.name + ', terdekat dulu.' : 'Tidak ada gempa tercatat dalam radius saring dari ' + place.name + ' pada feed saat ini.',
        banjir: total ? 'Peringatan banjir GDACS dalam radius saring.' : 'Tidak ada peringatan banjir GDACS dalam radius saring saat ini; data sungai lokal hanya untuk wilayah yang punya sensor terhubung.',
      };
      return { ...base, ok: true, feed: id, source: f.attribution, host: f.host, freshness,
        fetchedAt: r.fetchedAt, observedAt: observedMs ? new Date(observedMs).toISOString() : null,
        ageSec, count: total, items, latest, note: notes[kind] || ('Data ' + f.label + ' untuk ' + place.name + '.') };
    }
    return { ...base, ok: false, freshness: 'error', count: 0, items: [], error: lastErr || 'FEED_UNAVAILABLE',
      note: lastErr === 'FEED_KEY_REQUIRED'
        ? 'Feed ' + base.label + ' butuh kunci provider yang belum tersimpan di vault Mata Dewa.'
        : 'Feed ' + base.label + ' gagal dibaca saat ini (' + (lastErr || 'FEED_UNAVAILABLE') + '); tidak ada data pengganti yang dikarang.' };
  }

  function setKey(id, input) {
    const f = FEEDS[id]; if (!f?.credential) throw fail('FEED_NOT_FOUND', 404);
    if (!keyStore) throw fail('KEY_STORE_UNAVAILABLE', 503);
    const tok = v => typeof v === 'string' && /^[\x21-\x7e]{4,256}$/.test(v);
    if (input.forget === true && Object.keys(input).length === 1) keyStore.forget(keyId(id));
    else if (f.credential.fields.join() === 'apiKey' && Object.keys(input).join() === 'apiKey' && tok(input.apiKey)) keyStore.save(keyId(id), input.apiKey);
    else if (f.credential.fields.join() === 'clientId,clientSecret' && Object.keys(input).sort().join() === 'clientId,clientSecret' && tok(input.clientId) && tok(input.clientSecret)) keyStore.save(keyId(id), input.clientId + '\n' + input.clientSecret);
    else throw fail('FEED_KEY_INVALID', 400);
    keys.delete(id);
    for (const k of [...cache.keys()]) if (k.startsWith(id + '|')) cache.delete(k);
    return { feed: id, hasKey: hasKey(id) };
  }

  // "Uji" (Owner order 2026-11-28): validate the STORED key against the real
  // provider with the smallest honest probe and report a stable result code
  // the Control view words in Indonesian. The key value never leaves the
  // vault; it is only placed in the outbound request, like a feed load.
  async function testKey(id) {
    const f = FEEDS[id]; if (!f?.credential) throw fail('FEED_NOT_FOUND', 404);
    const key = keyFor(id); if (!key) throw fail('FEED_KEY_REQUIRED', 409);
    const ua = { 'user-agent': egress.userAgent(config().contactUrl) };
    const JKT = { lat: -6.2, lon: 106.8, radiusKm: 100 };
    try {
      if (id === 'fires') {
        // FIRMS answers an invalid key with HTTP 200 and an error text, so
        // the probe checks for the real CSV header of a tiny Jakarta box.
        const text = await fetch('https://firms.modaps.eosdis.nasa.gov/api/area/csv/' + encodeURIComponent(key) + '/VIIRS_SNPP_NRT/106.3,-6.6,107.3,-5.8/1', { timeoutMs: 20000, headers: ua, maxBytes: 1024 * 1024 });
        return /^latitude,longitude,/m.test(text) ? { feed: id, ok: true, code: 'OK' } : { feed: id, ok: false, code: 'UPSTREAM_KEY_REJECTED' };
      }
      if (id === 'traffic') {
        JSON.parse(await fetch('https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point=' + JKT.lat + ',' + JKT.lon + '&unit=KMPH&key=' + encodeURIComponent(key), { timeoutMs, headers: ua, maxBytes: 256 * 1024 }));
        return { feed: id, ok: true, code: 'OK' };
      }
      if (id === 'openaq') {
        JSON.parse(await fetch('https://api.openaq.org/v3/locations?coordinates=' + JKT.lat + ',' + JKT.lon + '&radius=25000&limit=1', { timeoutMs, headers: { ...ua, 'x-api-key': key }, maxBytes: 256 * 1024 }));
        return { feed: id, ok: true, code: 'OK' };
      }
      if (id === 'opensky') {
        const [cid, cs] = key.split('\n');
        await fetch('https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token', { method: 'POST', timeoutMs, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials&client_id=' + encodeURIComponent(cid) + '&client_secret=' + encodeURIComponent(cs || ''), maxBytes: 256 * 1024 });
        return { feed: id, ok: true, code: 'OK' };
      }
      if (id === 'vessels') {
        // AISStream: the subscription is accepted only with a valid key;
        // the window helper resolves on open/message and rejects on an
        // upstream auth error. A quiet ocean (no messages) still proves it.
        await wsWindow('wss://stream.aisstream.io/v0/stream', { APIKey: key, BoundingBoxes: [[[JKT.lat - 1, JKT.lon - 1], [JKT.lat + 1, JKT.lon + 1]]] }, { windowMs: 8000, maxMessages: 1, maxBytes: 65536 });
        return { feed: id, ok: true, code: 'OK' };
      }
      if (id === 'lightning') {
        const items = await f.load(JKT, config(), { fetch: (url, o = {}) => fetch(url, { timeoutMs: 20000, ...o, headers: { ...ua, ...(o.headers || {}) } }), key, now });
        return { feed: id, ok: true, code: 'OK', strikes: items.length };
      }
      return { feed: id, ok: false, code: 'TEST_UNSUPPORTED' };
    } catch (e) { return { feed: id, ok: false, code: codeOf(e) }; }
  }

  // JSON frame for Control (its CSP allows same-origin fetch only; the view draws it via createImageBitmap on a canvas).
  const frame = (json, buf) => json(200, { success: true, data: { jpeg: buf.toString('base64'), bytes: buf.length, at: new Date(now()).toISOString() } });
  const sendJpeg = (res, buf) => { res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': buf.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" }); res.end(buf); return true; };

  // Delegated from r9-routes after authentication. json = r9's envelope writer; { who, body } = role + bounded JSON reader.
  async function handle(req, res, url, json, { who = 'requester', body = null } = {}) {
    const p = url.pathname, owner = who === 'owner', cfg = config();
    // keys/<feed>: POST only. cameras, alpr: GET (read) or POST (Owner change). Everything else: GET only.
    const allowed = /^\/api\/r9\/mata-dewa\/keys\/[A-Za-z]{1,24}(\/test)?$/.test(p) ? ['POST'] : /^\/api\/r9\/mata-dewa\/(cameras|alpr|proactive|dinov3|location\/gps|watchpoints\/import-link|watchpoints\/resolve|query)$/.test(p) ? ['GET', 'POST'] : ['GET'];
    const isPost = req.method === 'POST';
    // Only the public camera list takes a query (?q=<text>&page=<n>, server-side search + pagination).
    const listRoute = /^\/api\/r9\/mata-dewa\/cameras\/public\/[a-z-]{1,24}$/.test(p);
    // The imagery chip takes exactly ?point=<area-or-watchpoint-id>&day=<YYYY-MM-DD>&product=<S30|L30>.
    const chipRoute = /^\/api\/r9\/mata-dewa\/imagery\/chip(\/frame)?$/.test(p);
    if ((url.search && !listRoute && !chipRoute) || !allowed.includes(req.method)) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
    const qp = url.searchParams, q = qp.get('q') || '', page = Number(qp.get('page') || 1);
    if (listRoute && ([...qp.keys()].some(k => k !== 'q' && k !== 'page') || q.length > 60 || /[\x00-\x1f\x7f]/.test(q) || !Number.isSafeInteger(page) || page < 1 || page > 1000))
      return json(400, { success: false, error: 'CAMERA_QUERY_INVALID' });
    if (chipRoute && ([...qp.keys()].some(k => !['point', 'day', 'product'].includes(k)) || !/^[a-z0-9-]{1,24}$/.test(qp.get('point') || '') ||
      !/^\d{4}-\d{2}-\d{2}$/.test(qp.get('day') || '') || !Number.isFinite(Date.parse(qp.get('day'))) || Date.parse(qp.get('day')) > now() || !imagery.PRODUCTS[qp.get('product') || '']))
      return json(400, { success: false, error: 'IMAGERY_QUERY_INVALID' });
    if (!isPost && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) return json(413, { success: false, error: 'BODY_NOT_ALLOWED' });
    const ownerOnly = () => { if (!owner) throw fail('OWNER_REQUIRED', 403); };
    const consent = () => { if (!cfg.consent) throw fail('MATA_DEWA_CONSENT_REQUIRED', 409); };
    let m;
    try {
      if (p === '/api/r9/mata-dewa/status') return json(200, { success: true, data: status(who) });
      if (p === '/api/r9/mata-dewa/query') { if (!body) throw fail('BODY_UNAVAILABLE', 503); return json(200, { success: true, data: await query(await body(req, 4096), who) }); }
      if ((m = /^\/api\/r9\/mata-dewa\/feeds\/([A-Za-z]{1,24})$/.exec(p)) && Object.prototype.hasOwnProperty.call(FEEDS, m[1])) return json(200, { success: true, data: await feed(m[1]) });
      if (chipRoute) {
        consent();
        const loc = (cfg.areas || []).map(a => ({ id: a.id, lat: a.lat, lon: a.lon })).concat((cfg.watchPoints || []).map(w => ({ id: w.id, lat: w.lat, lon: w.lon }))).find(x => x.id === qp.get('point'));
        if (!loc) throw fail('IMAGERY_POINT_NOT_FOUND', 404);
        const buf = await imagery.fetchChip(loc, { day: qp.get('day'), product: qp.get('product') },
          { fetch: (url, o = {}) => fetch(url, { timeoutMs: 30000, ...o, headers: { 'user-agent': egress.userAgent(cfg.contactUrl), ...(o.headers || {}) } }) });
        return p.endsWith('/frame') ? frame(json, buf) : sendJpeg(res, buf);
      }
      if ((m = /^\/api\/r9\/mata-dewa\/keys\/([A-Za-z]{1,24})\/test$/.exec(p))) { ownerOnly(); return json(200, { success: true, data: await testKey(m[1]) }); }
      if ((m = /^\/api\/r9\/mata-dewa\/keys\/([A-Za-z]{1,24})$/.exec(p))) { ownerOnly(); if (!body) throw fail('BODY_UNAVAILABLE', 503); return json(200, { success: true, data: setKey(m[1], await body(req, 2048)) }); }
      if (p === '/api/r9/mata-dewa/cameras' && !isPost)
        return json(200, { success: true, data: { sources: cfg.cctvSources, own: owner ? cameras.own() : [], ffmpeg: cameras.ffmpeg() } });
      if (p === '/api/r9/mata-dewa/cameras') {
        ownerOnly(); if (!cfg.cctvNoticeAt) throw fail('CCTV_NOTICE_REQUIRED', 409);
        const input = await body(req, 4096);
        if (input.alpr === true && !cfg.alprNoticeAt) throw fail('ALPR_NOTICE_REQUIRED', 409);
        return json(200, { success: true, data: cameras.register(input) });
      }
      if ((m = /^\/api\/r9\/mata-dewa\/cameras\/public\/([a-z-]{1,24})(?:\/([A-Za-z0-9._-]{1,40})\/(snapshot|frame))?$/.exec(p))) {
        consent(); if (!CCTV_SOURCES.includes(m[1])) throw fail('CAMERA_SOURCE_NOT_FOUND', 404); if (!cfg.cctvSources.includes(m[1])) throw fail('CAMERA_SOURCE_DISABLED', 409);
        if (m[2]) { const buf = await cameras.publicSnapshot(m[1], m[2]); return m[3] === 'frame' ? frame(json, buf) : sendJpeg(res, buf); }
        const s = PUBLIC_SOURCES[m[1]];
        const needle = q.toLowerCase(), all = (await cameras.publicList(m[1])).filter(c => !needle || c.name.toLowerCase().includes(needle) || c.id.toLowerCase().includes(needle));
        const PAGE = 24, pages = Math.max(1, Math.ceil(all.length / PAGE));
        return json(200, { success: true, data: { source: m[1], label: s.label, attribution: s.attribution, license: s.license, q, page, pages, total: all.length,
          cameras: all.slice((page - 1) * PAGE, page * PAGE).map(({ imageUrl, streamUrl, ref, ...c }) => c) } });
      }
      if ((m = /^\/api\/r9\/mata-dewa\/cameras\/own\/(cam-[a-f0-9]{12})\/(snapshot|frame)$/.exec(p))) {
        ownerOnly(); if (!cfg.cctvNoticeAt) throw fail('CCTV_NOTICE_REQUIRED', 409);
        const buf = await cameras.ownSnapshot(m[1]); return m[2] === 'frame' ? frame(json, buf) : sendJpeg(res, buf);
      }
      if (p === '/api/r9/mata-dewa/proactive') {
    if (!owner) return json(403, { success: false, error: 'OWNER_REQUIRED' });
    if (isPost) { const summary = await proactive.tick('manual'); return json(200, { success: true, data: { summary } }); }
    return json(200, { success: true, data: { status: proactive.status(), deliveries: proactive.recentDeliveries(50) } });
  }
  if (p === '/api/r9/mata-dewa/location/gps' && isPost) {
    if (!owner) return json(403, { success: false, error: 'OWNER_REQUIRED' });
    if (!body) throw fail('BODY_UNAVAILABLE', 503);
    const b = await body(req, 2048);
    if (!Number.isFinite(b.lat) || Math.abs(b.lat) > 90 || !Number.isFinite(b.lon) || Math.abs(b.lon) > 180) return json(400, { success: false, error: 'GPS_INVALID' });
    gpsReport = { lat: b.lat, lon: b.lon, at: Number.isFinite(b.at) ? b.at : Date.now(), ...(Number.isFinite(b.radiusKm) ? { radiusKm: Math.min(1000, Math.max(10, b.radiusKm)) } : {}) };
    return json(200, { success: true, data: { recorded: true } });
  }
  if (p === '/api/r9/mata-dewa/watchpoints/resolve' && isPost) {
    if (!owner) return json(403, { success: false, error: 'OWNER_REQUIRED' });
    if (!body) throw fail('BODY_UNAVAILABLE', 503);
    const b = await body(req, 4096);
    const httpGet = async (u) => { const r = await globalThis.fetch(u, { redirect: 'manual', signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined }); let text = ''; if (r.status === 200) text = (await r.text()).slice(0, 1024 * 1024); return { status: r.status, location: r.headers.get('location') || undefined, body: text }; };
    const refArea = (config().areas || [])[0];
    const resolved = await resolvePasteInput(typeof b.input === 'string' ? b.input : '', { httpGet, reference: refArea ? { lat: refArea.lat, lon: refArea.lon } : null });
    if (!resolved.ok) return json(400, { success: false, error: resolved.error });
    return json(200, { success: true, data: { kind: resolved.kind, sourceUrl: resolved.sourceUrl || null, points: resolved.points.map(pt => ({ name: pt.name, lat: pt.lat, lon: pt.lon, kind: pt.kind })) } });
  }
  if (p === '/api/r9/mata-dewa/watchpoints/import-link' && isPost) {
    if (!owner) return json(403, { success: false, error: 'OWNER_REQUIRED' });
    if (!body) throw fail('BODY_UNAVAILABLE', 503);
    const b = await body(req, 4096);
    const httpGet = async (u) => { const r = await globalThis.fetch(u, { redirect: 'manual', signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined }); let text = ''; if (r.status === 200) text = (await r.text()).slice(0, 1024 * 1024); return { status: r.status, location: r.headers.get('location') || undefined, body: text }; };
    const resolved = await resolveMapsLink(typeof b.url === 'string' ? b.url : '', { httpGet });
    if (!resolved.ok) return json(400, { success: false, error: resolved.error });
    const profile = b.profile === 'personal' ? 'personal' : 'asset';
    const cleanName = (n) => { const c = String(n || '').replace(/[^\p{L}\p{N} .,'()_-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40); return c || 'Titik pantau'; };
    const cur = [...(config().watchPoints || [])];
    let imported = 0, skipped = 0;
    for (const pt of resolved.points) {
      if (cur.length >= 200) { skipped++; continue; }
      if (cur.some(w => Math.abs(w.lat - pt.lat) < 0.0001 && Math.abs(w.lon - pt.lon) < 0.0001)) { skipped++; continue; }
      const name = cleanName(pt.name);
      let id = 'wp-' + (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 18) || 'point'); let n = 2;
      while (cur.some(w => w.id === id)) id = 'wp-' + (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 15) || 'point') + '-' + (n++);
      cur.push({ id, name, lat: pt.lat, lon: pt.lon, radiusKm: profile === 'asset' ? 50 : 25, profile, sourceUrl: resolved.sourceUrl });
      imported++;
    }
    if (imported) { if (typeof settings.update === 'function') settings.update({ mataDewa: { watchPoints: cur } }); else if (typeof settings.set === 'function') settings.set({ watchPoints: cur }); else return json(501, { success: false, error: 'SETTINGS_READ_ONLY' }); }
    return json(200, { success: true, data: { kind: resolved.kind, mapTitle: resolved.mapTitle || null, imported, skipped, total: cur.length } });
  }
      if (p === '/api/r9/mata-dewa/dinov3') {
        ownerOnly();
        if (isPost) { const input = await body(req, 2048); if (input.action === 'install-engine') return json(202, { success: true, data: await dinov3EngineInst.install() }); throw fail('ACTION_UNKNOWN', 400); }
        return json(200, { success: true, data: { engine: dinov3EngineInst.status(), scores: dinov3Changes.recentScores(50), model: cfg.alerts?.imageryChangeModel || 'vits16', threshold: cfg.alerts?.imageryChangeThreshold ?? 0.18, attribution: 'Built with DINOv3' } });
      }
      if (p.startsWith('/api/r9/mata-dewa/alpr')) {
        ownerOnly(); alpr.schedule();
    if (p === '/api/r9/mata-dewa/alpr' && !isPost) return json(200, { success: true, data: { status: alpr.status(), entries: alpr.entries(), watchlist: alpr.watchlist(), alerts: alpr.alerts().slice(0, 100) } });
        if (p === '/api/r9/mata-dewa/alpr') {
          const input = await body(req, 2048);
          // Owner-consented engine install (venv + pinned packages + model weights; network to the disclosed hosts).
          if (input.action === 'install-engine') { if (!cfg.alprNoticeAt) throw fail('ALPR_NOTICE_REQUIRED', 409); if (!alpr.engine?.install) throw fail('ALPR_ENGINE_UNAVAILABLE', 503); return json(202, { success: true, data: await alpr.engine.install() }); }
          return json(200, { success: true, data: alpr.action(input) });
        }
        if (p === '/api/r9/mata-dewa/alpr/alerts') return json(200, { success: true, data: { alerts: alpr.alerts().slice(0, 100), unacknowledged: alpr.status().unacknowledgedAlerts } });
        if (p === '/api/r9/mata-dewa/alpr/export') return json(200, { success: true, data: alpr.exportAll() });
        if ((m = /^\/api\/r9\/mata-dewa\/alpr\/crops\/(alpr_[a-f0-9]{16})(\/frame)?$/.exec(p))) return m[2] ? frame(json, alpr.crop(m[1])) : sendJpeg(res, alpr.crop(m[1]));
      }
      return json(404, { success: false, error: 'NOT_FOUND' });
    } catch (e) {
      if (e.status) return json(e.status, { success: false, error: e.message, ...(e.data ? { data: e.data } : {}) });
      throw e;
    }
  }

  return { handle, status, feed, query, setKey, testKey, cameras, alpr, wsWindow, proactive, dinov3: { engine: dinov3EngineInst, changes: dinov3Changes } };
}

module.exports = { createMataDewa, NOTICE, wsWindow };
