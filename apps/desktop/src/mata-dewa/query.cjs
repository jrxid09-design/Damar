'use strict';
// Mata Dewa place query helpers: resolve an Indonesian place name (or raw
// coordinates) to a point, then the Core module loads the real feed for
// that point. Pure and offline: no geocoding service is contacted, so a
// name outside the built-in list fails honestly instead of guessing.
const CITIES = [
  ['Jakarta', -6.2088, 106.8456], ['Bogor', -6.5971, 106.8060], ['Depok', -6.4025, 106.7942],
  ['Tangerang', -6.1783, 106.6319], ['Bekasi', -6.2383, 106.9756], ['Bandung', -6.9175, 107.6191],
  ['Cirebon', -6.7320, 108.5523], ['Semarang', -6.9667, 110.4167], ['Solo', -7.5755, 110.8243],
  ['Surakarta', -7.5755, 110.8243], ['Yogyakarta', -7.7956, 110.3695], ['Surabaya', -7.2575, 112.7521],
  ['Malang', -7.9666, 112.6326], ['Kediri', -7.8166, 112.0118], ['Madiun', -7.6298, 111.5239],
  ['Purwokerto', -7.4244, 109.2396], ['Tegal', -6.8694, 109.1402], ['Pekalongan', -6.8886, 109.6753],
  ['Cilacap', -7.7279, 109.0079], ['Serang', -6.1104, 106.1639], ['Cilegon', -6.0025, 106.0111],
  ['Sukabumi', -6.9277, 106.9300], ['Cianjur', -6.8222, 107.1425], ['Garut', -7.2279, 107.9087],
  ['Tasikmalaya', -7.3274, 108.2207], ['Karawang', -6.3227, 107.3376], ['Cikarang', -6.2615, 107.1523],
  ['Medan', 3.5952, 98.6722], ['Binjai', 3.6000, 98.4833], ['Pematangsiantar', 2.9595, 99.0687],
  ['Padang', -0.9471, 100.4172], ['Bukittinggi', -0.3055, 100.3692], ['Pekanbaru', 0.5071, 101.4478],
  ['Dumai', 1.6667, 101.4500], ['Batam', 1.0456, 104.0305], ['Tanjungpinang', 0.9167, 104.4500],
  ['Jambi', -1.6101, 103.6131], ['Palembang', -2.9761, 104.7754], ['Bengkulu', -3.8004, 102.2655],
  ['Bandar Lampung', -5.3971, 105.2668], ['Pangkalpinang', -2.1290, 106.1133], ['Banda Aceh', 5.5483, 95.3238],
  ['Lhokseumawe', 5.1801, 97.1507], ['Pontianak', -0.0263, 109.3425], ['Singkawang', 0.9063, 108.9853],
  ['Palangka Raya', -2.2088, 113.9213], ['Banjarmasin', -3.3186, 114.5944], ['Banjarbaru', -3.4420, 114.8320],
  ['Samarinda', -0.5022, 117.1536], ['Balikpapan', -1.2379, 116.8529], ['Tarakan', 3.3275, 117.5784],
  ['Makassar', -5.1477, 119.4327], ['Parepare', -4.0167, 119.6333], ['Palu', -0.9003, 119.8780],
  ['Kendari', -3.9985, 122.5129], ['Manado', 1.4748, 124.8421], ['Bitung', 1.4400, 125.1900],
  ['Gorontalo', 0.5435, 123.0568], ['Mamuju', -2.6750, 118.8880], ['Denpasar', -8.6500, 115.2167],
  ['Mataram', -8.5833, 116.1167], ['Kupang', -10.1772, 123.6070], ['Ambon', -3.6954, 128.1814],
  ['Ternate', 0.7900, 127.3800], ['Jayapura', -2.5333, 140.7167], ['Sorong', -0.8762, 131.2558],
  ['Manokwari', -0.8615, 134.0620], ['Merauke', -8.4933, 140.4018], ['Timika', -4.5264, 136.8870],
  ['Nabire', -3.3667, 135.5000], ['Banyuwangi', -8.2192, 114.3691], ['Jember', -8.1724, 113.7003],
  ['Probolinggo', -7.7543, 113.2159], ['Pasuruan', -7.6453, 112.9075], ['Mojokerto', -7.4726, 112.4338],
  ['Blitar', -8.0983, 112.1681], ['Magelang', -7.4706, 110.2178], ['Salatiga', -7.3305, 110.5084],
  ['Kudus', -6.8048, 110.8405], ['Jepara', -6.5886, 110.6689], ['Batang', -6.9150, 109.7333],
  ['Brebes', -6.8730, 109.0430], ['Indramayu', -6.3270, 108.3240], ['Kuningan', -6.9760, 108.4840],
  ['Majalengka', -6.8360, 108.2270], ['Subang', -6.5710, 107.7600], ['Purwakarta', -6.5560, 107.4430],
  ['Ciamis', -7.3260, 108.3530], ['Pangandaran', -7.6830, 108.6500], ['Lebak', -6.5640, 106.2500],
  ['Pandeglang', -6.3090, 106.1070], ['Bintan', 1.0833, 104.4833], ['Karimun', 1.0000, 103.4167],
  ['Natuna', 3.9500, 108.1500], ['Sibolga', 1.7427, 98.7792], ['Padangsidimpuan', 1.3785, 99.2735],
  ['Lubuklinggau', -3.2968, 102.8617], ['Prabumulih', -3.4330, 104.2330], ['Metro', -5.1130, 105.3068],
  ['Singkawang', 0.9063, 108.9853], ['Ketapang', -1.8500, 109.9833], ['Sintang', 0.0833, 111.5000],
  ['Palopo', -2.9917, 120.1917], ['Bau-Bau', -5.4667, 122.6000], ['Bima', -8.4600, 118.7270],
  ['Ende', -8.8410, 121.6620], ['Maumere', -8.6200, 122.2100], ['Waingapu', -9.6560, 120.2640],
  ['Tual', -5.6330, 132.7500], ['Tidore', 0.6833, 127.4500], ['Biak', -1.1833, 136.0833],
];
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/\b(kota|kabupaten|kab|di|ke|dari|sekitar|wilayah|daerah)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const CITY_MAP = new Map(CITIES.map(([name, lat, lon]) => [norm(name), { name, lat, lon }]));
const ALIASES = { jogja: 'yogyakarta', jogjakarta: 'yogyakarta', jkt: 'jakarta', sby: 'surabaya', smg: 'semarang',
  bdg: 'bandung', mdn: 'medan', mks: 'makassar', dps: 'denpasar', bgr: 'bogor', 'palangkaraya': 'palangka raya',
  'bandar lampung': 'bandar lampung', lampung: 'bandar lampung', aceh: 'banda aceh', solo: 'solo' };

function resolvePlace(input = {}) {
  const lat = Number(input.lat), lon = Number(input.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)
    return { name: String(input.place || 'Koordinat').slice(0, 80), lat, lon, via: 'koordinat' };
  const raw = String(input.place || input.query || input.text || '').trim();
  if (!raw) return null;
  const m = /(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)/.exec(raw);
  if (m && Math.abs(Number(m[1])) <= 90 && Math.abs(Number(m[2])) <= 180)
    return { name: 'Koordinat ' + m[1] + ', ' + m[2], lat: Number(m[1]), lon: Number(m[2]), via: 'koordinat' };
  const key = norm(raw);
  const hit = CITY_MAP.get(ALIASES[key] || key);
  if (hit) return { ...hit, via: 'daftar kota Indonesia' };
  // Whole-word containment: "cuaca di Semarang besok" still resolves, but a
  // substring inside another word never does.
  const words = ' ' + key + ' ';
  let best = null;
  for (const [k, v] of CITY_MAP) if (words.includes(' ' + k + ' ') && (!best || k.length > best.k.length)) best = { k, v };
  if (best) return { ...best.v, via: 'daftar kota Indonesia' };
  return null;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180, dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return Math.round(6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}

const KIND_ALIASES = {
  cuaca: 'cuaca', weather: 'cuaca', hujan: 'cuaca', suhu: 'cuaca',
  petir: 'petir', sambaran: 'petir', lightning: 'petir', geledek: 'petir',
  gempa: 'gempa', earthquake: 'gempa', banjir: 'banjir', flood: 'banjir',
  cctv: 'cctv', kamera: 'cctv', penerbangan: 'penerbangan', pesawat: 'penerbangan', flights: 'penerbangan',
  kapal: 'kapal', ais: 'kapal', vessels: 'kapal', kebakaran: 'kebakaran', api: 'kebakaran', fires: 'kebakaran',
  satelit: 'satelit', satellites: 'satelit', tempat: 'tempat', lokasi: 'tempat', place: 'tempat',
  status: 'status', udara: 'udara', 'kualitas udara': 'udara', lalu: 'lalu-lintas', traffic: 'lalu-lintas',
};
function normalizeKind(kind, text) {
  const k = KIND_ALIASES[String(kind || '').toLowerCase().trim()];
  if (k) return k;
  const t = ' ' + norm(text) + ' ';
  for (const [word, mapped] of Object.entries(KIND_ALIASES)) if (t.includes(' ' + word + ' ')) return mapped;
  return null;
}
// Feed chain per kind: first feed that answers wins; the rest are honest
// fallbacks, never silent substitutes (the result names the source used).
const KIND_FEEDS = Object.freeze({
  cuaca: ['weather', 'openMeteo'], petir: ['lightning'], gempa: ['bmkgEarthquakes', 'earthquakes'],
  banjir: ['disasters'], penerbangan: ['flights'], kapal: ['vessels'], kebakaran: ['fires'],
  satelit: ['satellites'], udara: ['airQuality', 'openaq'], 'lalu-lintas': ['traffic'],
});
const KIND_LABEL = Object.freeze({ cuaca: 'Cuaca', petir: 'Sambaran petir', gempa: 'Gempa bumi', banjir: 'Banjir dan bencana',
  cctv: 'CCTV', penerbangan: 'Penerbangan', kapal: 'Kapal AIS', kebakaran: 'Kebakaran aktif', satelit: 'Satelit',
  tempat: 'Tempat', status: 'Status Mata Dewa', udara: 'Kualitas udara', 'lalu-lintas': 'Lalu lintas' });

// Vault keys arrive in two shapes: Core stores "clientId\nclientSecret",
// the Presence bridge stored JSON {client_id, client_secret}. Reading the
// JSON shape as id/secret sent the whole JSON as client_id and Xweather
// rejected every lightning query. Normalize both to "id\nsecret".
function normalizeStoredKey(raw) {
  if (typeof raw !== 'string' || !raw) return raw || null;
  const t = raw.trim();
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t);
      const id = j.client_id || j.clientId || j.apiKey || j.api_key;
      const secret = j.client_secret || j.clientSecret || '';
      if (typeof id === 'string' && id) return secret ? id + '\n' + secret : id;
    } catch { /* fall through: return as stored */ }
  }
  return raw;
}


// Layer catalog: the single source the self-registry, the dock intent and
// the audit test read, so a layer that exists on the globe but is missing
// here fails the registry test instead of becoming invisible to Damar.
const LAYERS = Object.freeze([
  { id: 'flights', label: 'Penerbangan Langsung', shape: 'point', endpoint: '/api/flights', status: 'live-or-stale', keywords: ['penerbangan', 'pesawat', 'flight'] },
  { id: 'ais-live-vessels', label: 'Kapal AIS Langsung', shape: 'point', endpoint: '/api/vessels', status: 'live-or-stale', keywords: ['kapal', 'ais', 'vessel'] },
  { id: 'local-firms', label: 'Kebakaran Aktif FIRMS', shape: 'point', endpoint: '/api/firms', status: 'live-or-stale', keywords: ['kebakaran', 'titik api', 'firms'] },
  { id: 'earthquakes', label: 'Gempa Bumi (24 jam)', shape: 'point', endpoint: '/damar-data/earthquakes.geojson', status: 'live-or-stale', keywords: ['gempa', 'earthquake'] },
  { id: 'gev-airports', label: 'Bandara', shape: 'point', endpoint: '/damar-data/layers/airports.geojson', status: 'static', keywords: ['bandara', 'airport'] },
  { id: 'gev-power', label: 'Pembangkit Listrik', shape: 'point', endpoint: '/damar-data/layers/power.geojson', status: 'static', keywords: ['pembangkit', 'power'] },
  { id: 'gev-ports', label: 'Pelabuhan', shape: 'point', endpoint: '/damar-data/layers/ports.geojson', status: 'static', keywords: ['pelabuhan', 'port'] },
  { id: 'gev-energy', label: 'Energi dan Pipa', shape: 'mixed', endpoint: '/damar-data/layers/energy.geojson', status: 'static', keywords: ['energi', 'pipa', 'pipeline'] },
  { id: 'gev-resources', label: 'Sumber Daya Strategis', shape: 'point', endpoint: '/damar-data/layers/resources.geojson', status: 'static', keywords: ['sumber daya', 'tambang', 'resources'] },
  { id: 'gev-nuclear', label: 'Nuklir', shape: 'point', endpoint: '/damar-data/layers/nuclear.geojson', status: 'static', keywords: ['nuklir', 'nuclear'] },
  { id: 'gev-darkvessels', label: 'Kapal Gelap', shape: 'point', endpoint: '/damar-data/layers/darkvessels.geojson', status: 'static', keywords: ['kapal gelap', 'dark vessel'] },
  { id: 'gev-sanctions', label: 'Sanksi', shape: 'point', endpoint: '/damar-data/layers/sanctions.geojson', status: 'static', keywords: ['sanksi', 'sanctions'] },
  { id: 'gev-straits', label: 'Selat Strategis', shape: 'mixed', endpoint: '/damar-data/layers/straits.geojson', status: 'static', keywords: ['selat', 'straits'] },
  { id: 'gev-navarea', label: 'NAVAREA', shape: 'mixed', endpoint: '/damar-data/layers/navarea.geojson', status: 'static', keywords: ['navarea', 'peringatan navigasi'] },
  { id: 'gev-conflict', label: 'Konflik dan OSINT', shape: 'point', endpoint: '/damar-data/layers/conflict.geojson', status: 'static', keywords: ['konflik', 'osint'] },
  { id: 'gev-markets', label: 'Pasar dan VIP', shape: 'point', endpoint: '/damar-data/layers/markets.geojson', status: 'static', keywords: ['pasar', 'markets', 'vip'] },
  { id: 'gev-cyber', label: 'Intelijen Siber', shape: 'point', endpoint: '/damar-data/layers/cyber.geojson', status: 'static', keywords: ['siber', 'cyber'] },
  { id: 'gev-hazard', label: 'Radiasi dan Wabah', shape: 'point', endpoint: '/damar-data/layers/hazard.geojson', status: 'static', keywords: ['radiasi', 'wabah', 'hazard'] },
  { id: 'damar-flood', label: 'Banjir dan Air', shape: 'mixed', endpoint: '/damar-data/river-live.json', status: 'live-or-stale', keywords: ['banjir', 'sungai', 'flood'] },
  { id: 'damar-rail', label: 'Kereta', shape: 'mixed', endpoint: '/damar-data/rail.json', status: 'live-or-stale', keywords: ['kereta', 'rail', 'stasiun'] },
  { id: 'damar-bus', label: 'Bus', shape: 'point', endpoint: '/damar-data/bus.json', status: 'live-or-stale', keywords: ['bus', 'transjakarta'] },
  { id: 'damar-lightning', label: 'Sambaran Petir', shape: 'point', endpoint: '/damar-data/lightning.json', status: 'live-or-stale', keywords: ['petir', 'sambaran', 'lightning'] },
  { id: 'damar-watch', label: 'Titik Pantau', shape: 'point', endpoint: null, status: 'live-or-stale', keywords: ['titik pantau', 'watch'] },
]);

module.exports = { CITIES, resolvePlace, haversineKm, normalizeKind, KIND_FEEDS, KIND_LABEL, KIND_ALIASES, LAYERS, normalizeStoredKey, norm };
