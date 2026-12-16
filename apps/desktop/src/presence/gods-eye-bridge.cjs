'use strict';
// Damar-side integration bridge for bilawalsidhu/gods-eye-view (OE-7).
// Never modifies the external God's Eye repository: probes loopback ports or
// launches the external app as an isolated child process and bridges Damar
// Core watchpoints/alerts to Presence and Notch.
//
// OE-23 (2026-12-01): the upstream app hardens its dev AND preview servers
// with X-Frame-Options: DENY and CSP frame-ancestors 'none' (build/vite.js
// BROWSER_HEADERS), so a raw iframe of the vite server renders an empty
// document. The bridge therefore exposes the app to Presence through a
// loopback reverse proxy that rewrites ONLY those two framing headers;
// every other byte and header passes through untouched, and the upstream
// repository is never modified.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CANDIDATE_URLS = [
  process.env.DAMAR_GODS_EYE_URL,
  'http://127.0.0.1:5173',
  'http://127.0.0.1:4173',
].filter(u => typeof u === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(u));

const PROXY_PORT = Number(process.env.DAMAR_GODS_EYE_PROXY_PORT) || 5199;
const PROXY_URL = `http://127.0.0.1:${PROXY_PORT}`;

function findRepoDir() {
  const candidates = [
    process.env.DAMAR_GODS_EYE_DIR,
    'D:\\Damar\\gods-eye-view',
    path.join(os.homedir(), 'workspace', 'gods-eye-study'),
    'C:\\Workspace\\gods-eye-view',
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'vite.config.js'))) {
        return dir;
      }
    } catch {}
  }
  return null;
}

function probeUrl(url, timeoutMs = 1000) {
  return new Promise(resolve => {
    try {
      const req = http.get(url, { timeout: timeoutMs }, res => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 500);
      });
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.on('error', () => resolve(false));
    } catch { resolve(false); }
  });
}

function rewriteFramingHeaders(headers) {
  const out = { ...headers };
  delete out['x-frame-options'];
  // The buffered rewrite path sets its own content-length; forwarding the
  // upstream transfer-encoding as well produces an invalid response that
  // strict HTTP clients (undici fetch) reject outright.
  delete out['transfer-encoding'];
  let csp = out['content-security-policy'];
  if (typeof csp === 'string') {
    if (/frame-ancestors/.test(csp)) {
      csp = csp.replace(/frame-ancestors[^;]*/, "frame-ancestors 'self' damar-presence:");
    }
    // OE-25b: the app CSP (script-src 'self' 'unsafe-eval', no unsafe-inline)
    // silently blocks the injected Damar icon and credit script. Allow inline
    // scripts on this local-only surface so the injected script can run.
    if (/script-src/.test(csp) && !/script-src[^;]*'unsafe-inline'/.test(csp)) {
      csp = csp.replace(/script-src/, "script-src 'unsafe-inline'");
    }
    out['content-security-policy'] = csp;
  }
  return out;
}

// OE-24 (owner 2026-12-01): inside Presence the surface is branded "Mata
// Dewa" in the Presence gold-ember palette. The proxy rewrites ONLY display
// text and the neon-cyan accent tokens in served text assets; code, data and
// the upstream repository stay untouched.
// Owner 2026-12-03: the earlier serve-time text patching is REVERTED.
// English ships exactly as upstream wrote it; Bahasa Indonesia now comes
// from the app's own i18n catalog (an 'id' locale registered and served by
// this bridge, see DAMAR patching below), never from string patchwork.
const NAME_REPLACEMENTS = [];

// Owner order 2026-12-03: the upstream brand is renamed everywhere it can
// surface. These phrases contain spaces/apostrophes, so they can only be
// display text or message keys, never code identifiers (window.__godsEyeView,
// localStorage keys and tool names carry no spaces and stay untouched).
// Applied to every rewritten body and to the served Indonesian catalog, so a
// message key and its catalog entry are renamed identically and lookups keep
// working in every language.
const BRAND_REPLACEMENTS = [
  ['GOD\u2019S EYE VIEW', 'MATA DEWA VIEW'],
  ['GOD\u2019S EYE', 'MATA DEWA'],
  ["GOD'S EYE VIEW", 'MATA DEWA VIEW'],
  ["GOD'S EYE", 'MATA DEWA'],
  ['God\u2019s Eye View', 'Mata Dewa View'],
  ['God\u2019s Eye', 'Mata Dewa'],
  ["God's Eye View", 'Mata Dewa View'],
  ["God's Eye", 'Mata Dewa'],
  ['Gods Eye View', 'Mata Dewa View'],
  ['Gods Eye', 'Mata Dewa'],
];
function applyBrand(text) {
  let out = text;
  for (const [from, to] of BRAND_REPLACEMENTS) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  return out;
}
// Neon cyan / sky blue tokens -> Presence gold ember, lightness role kept.
const COLOR_MAP = {
  '#36dcff': '#f2c14e', '#00dcff': '#f2c14e', '#00d4ff': '#e8b34b', '#00f6ff': '#f2c14e',
  '#7af0ff': '#f2c14e', '#6be8ff': '#f2c14e', '#5fe6ff': '#f2c14e', '#7be8ff': '#f2c14e',
  '#71eaff': '#f2c14e', '#74dbff': '#f2c14e', '#55dff5': '#f2c14e', '#82e9f7': '#f2c14e',
  '#30c2e0': '#e0a93e', '#22e6e6': '#e0a93e', '#58cbd6': '#e0a93e', '#28b9db': '#e0a93e',
  '#79b8ff': '#e8b34b', '#79c2ff': '#e8b34b',
  '#e8fbff': '#fdf3d0', '#e8feff': '#fdf3d0', '#a8f7ff': '#fdf3d0', '#9defff': '#fdf3d0',
  '#bceeff': '#fdf3d0', '#e1f4f8': '#fdf3d0',
  '#001820': '#171106', '#031018': '#171106', '#001018': '#171106',
  '#445472': '#7a6435',
  '#00e1ff': '#f2c14e', '#00c8ff': '#f2c14e', '#00c7ff': '#f2c14e', '#00ecec': '#f2c14e',
  '#00ffff': '#f2c14e', '#20e7f2': '#f2c14e', '#22e0ff': '#f2c14e', '#2fe0ff': '#f2c14e',
  '#35d8ff': '#f2c14e', '#39d0ff': '#f2c14e', '#39d5ff': '#f2c14e', '#45d8ff': '#f2c14e',
  '#45e0ff': '#f2c14e', '#4fd8ff': '#f2c14e', '#52d4ff': '#f2c14e', '#5fd6ff': '#f2c14e',
  '#64d2ff': '#f2c14e', '#65f7ff': '#f2c14e', '#6eeaff': '#f2c14e', '#75e7ff': '#f2c14e',
  '#7fe3ff': '#f2c14e', '#8be9ff': '#f2c14e', '#8fe7ff': '#f2c14e', '#91edff': '#f2c14e',
  '#9fe8ff': '#f2c14e', '#9ff1ff': '#f2c14e', '#1fb9dd': '#f2c14e', '#31bdd0': '#f2c14e',
  '#42bfd7': '#f2c14e', '#48c7d5': '#f2c14e', '#4bc4d8': '#f2c14e', '#4cc9f0': '#f2c14e',
  '#4ecde7': '#f2c14e', '#4fc3f7': '#f2c14e', '#64cbd5': '#f2c14e', '#65d7e7': '#f2c14e',
  '#66c9d1': '#f2c14e', '#6bcde0': '#f2c14e', '#79d7df': '#f2c14e', '#7bd3ef': '#f2c14e',
  '#7fe6ed': '#f2c14e', '#7fe6ef': '#f2c14e', '#80c9e6': '#f2c14e', '#9ceaf1': '#f2c14e',
  '#9ddce4': '#f2c14e', '#a3edf4': '#f2c14e', '#d6f4f5': '#f2c14e', '#8feaf2': '#f2c14e',
  '#7fc7d2': '#f2c14e', '#6daeb5': '#e0a93e', '#43818d': '#e0a93e', '#517f84': '#e0a93e',
  '#397080': '#e0a93e',
  '#0088ff': '#e8b34b', '#0a84ff': '#e8b34b', '#44adff': '#e8b34b', '#5aa9ff': '#e8b34b',
  '#5ab8ff': '#e8b34b', '#5b8cff': '#e8b34b', '#5f8bff': '#e8b34b', '#60a5fa': '#e8b34b',
  '#7fa8ff': '#e8b34b', '#8ad4ff': '#e8b34b', '#8fcfff': '#e8b34b', '#268fce': '#e8b34b',
  '#2876a3': '#e8b34b', '#1d4f91': '#e8b34b', '#315fc1': '#e8b34b', '#238ba8': '#e0a93e',
  '#2491a8': '#e0a93e', '#1a5f78': '#e0a93e', '#0000ff': '#d4af37', '#0000f6': '#d4af37',
  '#6f8fae': '#bfa05a', '#6fa8dc': '#bfa05a', '#6985b4': '#bfa05a', '#8cb4ce': '#bfa05a',
  '#b6f5ff': '#fdf3d0', '#b9fbff': '#fdf3d0', '#bff4ff': '#fdf3d0', '#c9f6ff': '#fdf3d0',
  '#d5f7ff': '#fdf3d0', '#d8f3ff': '#fdf3d0', '#d8f9ff': '#fdf3d0', '#d8ffff': '#fdf3d0',
  '#d9f7ff': '#fdf3d0', '#dbfbff': '#fdf3d0', '#e3faff': '#fdf3d0', '#e6f5ff': '#fdf3d0',
  '#eaf6ff': '#fdf3d0', '#dceaf8': '#fdf3d0', '#dceeff': '#fdf3d0', '#dcefff': '#fdf3d0',
  '#c9dcf0': '#fdf3d0', '#d0e0ff': '#fdf3d0',
  '#04131a': '#171106', '#04141c': '#171106', '#05111a': '#171106', '#06121c': '#171106',
  '#06141b': '#171106', '#06151b': '#171106', '#071520': '#171106', '#071b25': '#171106',
  '#08141e': '#171106', '#0b1420': '#171106', '#0b1620': '#171106', '#0b1820': '#171106',
  '#0b1a2a': '#171106', '#0b202b': '#171106', '#0d1b26': '#171106', '#10212d': '#171106',
  '#10232d': '#171106', '#10242e': '#171106', '#102830': '#171106', '#132433': '#171106',
  '#132630': '#171106', '#1c2a36': '#171106', '#133a67': '#171106',
  '#153440': '#241a0c', '#1a3743': '#241a0c',
};
const TUPLE_REPLACEMENTS = [
  ['rgba(0, 212, 255', 'rgba(232, 179, 75'],
  ['rgba(0,212,255', 'rgba(232,179,75'],
  ['rgba(54, 220, 255', 'rgba(242, 193, 78'],
  ['rgba(54,220,255', 'rgba(242,193,78'],
  ['rgba(0, 220, 255', 'rgba(242, 193, 78'],
  ['rgba(0,220,255', 'rgba(242,193,78'],
  ['rgba(0, 246, 255', 'rgba(242, 193, 78'],
  ['rgba(0,246,255', 'rgba(242,193,78'],
  ['0, 212, 255', '232, 179, 75'],
  ['0,212,255', '232,179,75'],
  ['54, 220, 255', '242, 193, 78'],
  ['54,220,255', '242,193,78'],
  ['0, 220, 255', '242, 193, 78'],
  ['0,220,255', '242,193,78'],
  ['0, 246, 255', '242, 193, 78'],
  ['0,246,255', '242,193,78'],
  ['125 211 252', '242 193 78'],
  ['56 189 248', '232 179 75'],
  ['34 211 238', '242 193 78'],
  ['103 232 249', '247 220 138'],
  ['14 165 233', '224 169 62'],
  ['6 182 212', '224 169 62'],
];
const REWRITABLE_TYPE = /text\/html|text\/css|javascript|image\/svg\+xml|application\/json|text\/plain/;
const REWRITE_MAX_BYTES = 6 * 1024 * 1024;

// OE-25 (owner 2026-12-01): exhaustive palette enforcement. Any saturated
// color whose hue sits outside the gold (18-58 deg) and red (345-14 deg)
// families is remapped to gold ember at the same lightness, so no neon
// blue, green, violet or pink UI accent survives, including tokens nobody
// catalogued by hand. Achromatic colors (the black family: black, white,
// grays) pass untouched, as do golds and reds.
function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb;
  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return rgb.map(v => Math.round((v + m) * 255));
}
function goldShift(r, g, b) {
  const [h, s, l] = rgbToHsl(r / 255, g / 255, b / 255);
  if (s < 0.22) return null;
  if ((h >= 18 && h <= 58) || h >= 345 || h <= 14) return null;
  return hslToRgb(43, Math.max(s, 0.45), l);
}
function rgbHex(rgb) {
  return '#' + rgb.map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
}


// Owner 2026-12-03: Bahasa Indonesia as a REAL catalog locale of the app,
// plus Indonesia-first defaults, all applied at serve time on the Damar
// side (the upstream repo is never touched):
// - the main bundle gains 'id' in its shipped-locale list, its locale
//   names, and its lazy catalog loader (served by this bridge as
//   /assets/id-damar.js from gev-id-catalog.js beside this file);
// - the fallback start view moves from the US east coast to Indonesia;
// - the five shipped globe-tour Stories fly over Indonesian regions and
//   name them, in the recipes (main bundle) and the story catalog chunk.
// The locale seed makes 'id' the stored default on first run; a language
// the Owner later picks in the app's own picker is respected as stored.
const DAMAR_LOCALE_SEED = '<script id="damar-locale-seed">(function(){try{if(!window.localStorage.getItem(\'gev:locale:v1\'))window.localStorage.setItem(\'gev:locale:v1\',\'id\');if(!window.localStorage.getItem(\'gev:layer-state:v2\'))window.localStorage.setItem(\'gev:layer-state:v2\',\'{"v":2,"l":["air-quality","cctv","earthquakes","flights","gnss-integrity","local-datacenters","local-firms","military","military-awareness","military-installations","news","radio","recent-imagery","satellites","sea-marks","shipwrecks","telegeography-submarine-cables","traffic","weather-cyclones","weather-satellite","wildlife-sightings","wind"],"o":{"air-quality":{"view":"aqi"},"cctv":{"coverageMode":"on","showProjection":true,"autoHop":false},"flights":{"models3d":true,"models3dMode":"proximity","selectedFlightsTrackingId":null,"selectedMilitaryTrackingId":null},"local-firms":{"minFrp":0,"confidence":"all"},"radio":{"filter":"all","volume":0.8},"rail":{"transit":true,"local":true,"regional":true,"national":true,"international":true},"recent-imagery":{"west":null,"south":null,"east":null,"north":null,"a":null,"b":null,"mode":0,"split":50,"viirs":false},"satellites":{"catalog":"core","selectedSatTrackingId":null,"classes":"sitpd"},"street-level":{"mapillary":true,"providerSwitches":"","pano":"all","sinceDays":0},"traffic":{"roadMode":null,"lines":false,"dots":true},"weather-lightning":{"opacity":"strong"},"weather-radar":{"opacity":"strong"},"weather-satellite":{"infrared":100,"opacity":"strong","product":"clouds"},"wildlife-sightings":{"confirmed":false,"taxa":"all"},"wind":{"model":"gfs","overlay":"none","units":"km/h","paused":false}}}\');}catch(e){}})();</script>';
const DAMAR_MAIN_PATCHES = [
  ['["en","ar","de","es","fr","he","it","ja","pt","ru","sv","uk","zh-CN","zh-Hant"]',
   '["en","id","ar","de","es","fr","he","it","ja","pt","ru","sv","uk","zh-CN","zh-Hant"]'],
  ['Object.freeze({en:"English",ar:"', 'Object.freeze({en:"English",id:"Bahasa Indonesia",ar:"'],
  ['{lon:-82.5,lat:35,height:23e6}', '{lon:114,lat:-0.2,height:23e6}'],
  // Owner 2026-12-03: the product is Mata Dewa View; the wordmark in the
  // app header is a hard-coded upstream string, renamed at serve time.
  ['GOD\'S EYE ', 'MATA DEWA '],
  ['"https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson"', '"/damar-data/earthquakes.geojson"'],
];
const DAMAR_LOADER_RE = /Object\.freeze\(\{ar:\(\)=>(\w+)\(\(\)=>import\("\.\/ar-[^"]+"\)\,\[\]\),de:/;
const DAMAR_CAMERA_PATCHES = [
  ['[{lat:20,lon:-30,alt:19e6,heading:25,pitch:-65,roll:0,duration:6,hold:1},{lat:46,lon:2,alt:8e6,heading:40,pitch:-52,roll:0,duration:5,hold:1},{lat:35,lon:139,alt:42e5,heading:22,pitch:-46,roll:0,duration:5,hold:1},{lat:37.6,lon:-122.4,alt:17e5,heading:8,pitch:-40,roll:0,duration:5,hold:1},{lat:0,lon:-20,alt:12e6,heading:-10,pitch:-70,roll:0,duration:4,hold:0}]', '[{lat:-6.2,lon:106.85,alt:19e6,heading:25,pitch:-65,roll:0,duration:6,hold:1},{lat:-6.9,lon:107.6,alt:8e6,heading:40,pitch:-52,roll:0,duration:5,hold:1},{lat:-5.15,lon:119.4,alt:42e5,heading:22,pitch:-46,roll:0,duration:5,hold:1},{lat:-1.27,lon:116.9,alt:17e5,heading:8,pitch:-40,roll:0,duration:5,hold:1},{lat:-2.5,lon:118,alt:12e6,heading:-10,pitch:-70,roll:0,duration:4,hold:0}]'],
  ['[{lat:28,lon:-82,alt:22e6,heading:0,pitch:-82,roll:0,duration:7,hold:1},{lat:10,lon:20,alt:12e6,heading:18,pitch:-74,roll:0,duration:5,hold:1},{lat:35.7,lon:139.7,alt:65e5,heading:24,pitch:-64,roll:0,duration:5,hold:1},{lat:48.8,lon:2.3,alt:3e6,heading:32,pitch:-58,roll:0,duration:5,hold:1},{lat:30,lon:-25,alt:15e6,heading:-20,pitch:-78,roll:0,duration:4,hold:0}]', '[{lat:0.8,lon:101.4,alt:22e6,heading:0,pitch:-82,roll:0,duration:7,hold:1},{lat:-0.5,lon:113.5,alt:12e6,heading:18,pitch:-74,roll:0,duration:5,hold:1},{lat:-2.5,lon:120.5,alt:65e5,heading:24,pitch:-64,roll:0,duration:5,hold:1},{lat:-7.2,lon:109.5,alt:3e6,heading:32,pitch:-58,roll:0,duration:5,hold:1},{lat:-2,lon:117,alt:15e6,heading:-20,pitch:-78,roll:0,duration:4,hold:0}]'],
  ['[{lat:37,lon:-121,alt:52e5,heading:20,pitch:-62,roll:0,duration:5,hold:1},{lat:35.7,lon:140,alt:31e5,heading:5,pitch:-55,roll:0,duration:5,hold:1},{lat:-36.8,lon:174.7,alt:26e5,heading:-12,pitch:-50,roll:0,duration:5,hold:1},{lat:38,lon:-10,alt:9e6,heading:12,pitch:-70,roll:0,duration:4,hold:0}]', '[{lat:4.8,lon:96.5,alt:52e5,heading:20,pitch:-62,roll:0,duration:5,hold:1},{lat:-1.2,lon:120.2,alt:31e5,heading:5,pitch:-55,roll:0,duration:5,hold:1},{lat:-3.2,lon:139.5,alt:26e5,heading:-12,pitch:-50,roll:0,duration:5,hold:1},{lat:-9.5,lon:108.5,alt:9e6,heading:12,pitch:-70,roll:0,duration:4,hold:0}]'],
  ['[{lat:40.73,lon:-74,alt:15e5,heading:25,pitch:-44,roll:0,duration:5,hold:1},{lat:40.73,lon:-74,alt:55e4,heading:58,pitch:-36,roll:0,duration:4,hold:1},{lat:40.73,lon:-74,alt:26e4,heading:102,pitch:-33,roll:0,duration:4,hold:1},{lat:34.05,lon:-118.24,alt:12e5,heading:45,pitch:-42,roll:0,duration:5,hold:1},{lat:51.5,lon:-.12,alt:12e5,heading:22,pitch:-44,roll:0,duration:5,hold:0}]', '[{lat:-6.2,lon:106.85,alt:15e5,heading:25,pitch:-44,roll:0,duration:5,hold:1},{lat:-6.2,lon:106.85,alt:55e4,heading:58,pitch:-36,roll:0,duration:4,hold:1},{lat:-6.2,lon:106.85,alt:26e4,heading:102,pitch:-33,roll:0,duration:4,hold:1},{lat:-7.25,lon:112.75,alt:12e5,heading:45,pitch:-42,roll:0,duration:5,hold:1},{lat:-6.9,lon:107.6,alt:12e5,heading:22,pitch:-44,roll:0,duration:5,hold:0}]'],
  ['[{lat:35.68,lon:139.76,alt:28e4,heading:30,pitch:-26,roll:0,duration:5,hold:1},{lat:35.68,lon:139.76,alt:9e5,heading:26,pitch:-38,roll:0,duration:4,hold:1},{lat:35.68,lon:139.76,alt:38e5,heading:18,pitch:-52,roll:0,duration:5,hold:1},{lat:20,lon:110,alt:95e5,heading:8,pitch:-66,roll:0,duration:5,hold:1},{lat:5,lon:30,alt:18e6,heading:-8,pitch:-78,roll:0,duration:6,hold:0}]', '[{lat:-6.21,lon:106.85,alt:28e4,heading:30,pitch:-26,roll:0,duration:5,hold:1},{lat:-6.21,lon:106.85,alt:9e5,heading:26,pitch:-38,roll:0,duration:4,hold:1},{lat:-6.21,lon:106.85,alt:38e5,heading:18,pitch:-52,roll:0,duration:5,hold:1},{lat:4.8,lon:108.2,alt:95e5,heading:8,pitch:-66,roll:0,duration:5,hold:1},{lat:-2.5,lon:118,alt:18e6,heading:-8,pitch:-78,roll:0,duration:6,hold:0}]']
];
const DAMAR_CATALOG_PATCHES = [
  ['places:[e("The Atlantic"),e("Western Europe"),e("Japan"),e("San Francisco Bay Area"),e("Pull back over the Atlantic")]', 'places:[e("Jakarta"),e("Jawa Barat"),e("Sulawesi"),e("Kalimantan Timur"),e("Menjauh di atas Indonesia")]'],
  ['places:[e("Over Florida"),e("Over Africa"),e("Over Tokyo"),e("Over Paris"),e("Pull back over the Atlantic")]', 'places:[e("Di atas Sumatra"),e("Di atas Kalimantan"),e("Di atas Sulawesi"),e("Di atas Jawa"),e("Menjauh di atas Indonesia")]'],
  ['places:[e("California"),e("Japan"),e("New Zealand"),e("Off Portugal")]', 'places:[e("Aceh"),e("Sulawesi"),e("Papua"),e("Lepas Pantai Selatan Jawa")]'],
  ['places:[e("New York"),e("New York, closer"),e("New York, closer still"),e("Los Angeles"),e("London")]', 'places:[e("Jakarta"),e("Jakarta, lebih dekat"),e("Jakarta, makin dekat"),e("Surabaya"),e("Bandung")]'],
  ['places:[e("Tokyo"),e("Tokyo, pulling back"),e("Japan and East Asia"),e("South China Sea"),e("The whole globe")]', 'places:[e("Jakarta"),e("Jakarta, menjauh"),e("Indonesia dan Asia Tenggara"),e("Laut Natuna Utara"),e("Seluruh Indonesia")]']
];
const DAMAR_CITY_POIS_ANCHOR = '{austin:{name:"Austin",groundElevation:150,';
const DAMAR_CITY_POIS_REPLACEMENT = '{' + 'jakarta:{name:"Jakarta",groundElevation:10,viewBounds:{southwest:{lat:-6.37,lng:106.68},northeast:{lat:-6.08,lng:106.98}},pois:[{name:"Monas",lat:-6.1754,lon:106.8272,alt:800,pitch:-28,heading:180,buildingHeight:130},{name:"Masjid Istiqlal",lat:-6.1702,lon:106.8314,alt:550,pitch:-25,heading:200,buildingHeight:40},{name:"Bundaran HI",lat:-6.195,lon:106.823,alt:550,pitch:-24,heading:160,buildingHeight:30},{name:"Stadion GBK",lat:-6.2183,lon:106.8023,alt:700,pitch:-28,heading:90,buildingHeight:35},{name:"Kota Tua Jakarta",lat:-6.1352,lon:106.8133,alt:500,pitch:-25,heading:180,buildingHeight:20}]},bandung:{name:"Bandung",groundElevation:700,viewBounds:{southwest:{lat:-6.97,lng:107.55},northeast:{lat:-6.83,lng:107.68}},pois:[{name:"Gedung Sate",lat:-6.9025,lon:107.6187,alt:550,pitch:-26,heading:180,buildingHeight:30},{name:"Gedung Merdeka",lat:-6.921,lon:107.6096,alt:500,pitch:-25,heading:120,buildingHeight:20},{name:"Masjid Raya Bandung",lat:-6.9219,lon:107.6069,alt:550,pitch:-26,heading:90,buildingHeight:35},{name:"Jalan Braga",lat:-6.9177,lon:107.6098,alt:450,pitch:-24,heading:170,buildingHeight:15},{name:"Kampus ITB Ganesha",lat:-6.8915,lon:107.6107,alt:600,pitch:-27,heading:200,buildingHeight:20}]},surabaya:{name:"Surabaya",groundElevation:5,viewBounds:{southwest:{lat:-7.35,lng:112.63},northeast:{lat:-7.19,lng:112.84}},pois:[{name:"Tugu Pahlawan",lat:-7.2458,lon:112.7378,alt:500,pitch:-26,heading:180,buildingHeight:40},{name:"Monumen Kapal Selam",lat:-7.2653,lon:112.7504,alt:450,pitch:-24,heading:270,buildingHeight:15},{name:"Jembatan Suramadu",lat:-7.2273,lon:112.7797,alt:900,pitch:-28,heading:45,buildingHeight:45},{name:"Masjid Al Akbar",lat:-7.3367,lon:112.715,alt:600,pitch:-26,heading:0,buildingHeight:50},{name:"Patung Sura dan Baya",lat:-7.2959,lon:112.737,alt:500,pitch:-25,heading:90,buildingHeight:25}]},medan:{name:"Medan",groundElevation:25,viewBounds:{southwest:{lat:3.52,lng:98.62},northeast:{lat:3.64,lng:98.73}},pois:[{name:"Masjid Raya Al Mashun",lat:3.5754,lon:98.6874,alt:500,pitch:-26,heading:180,buildingHeight:35},{name:"Istana Maimun",lat:3.5752,lon:98.6837,alt:500,pitch:-25,heading:90,buildingHeight:20},{name:"Rumah Tjong A Fie",lat:3.5855,lon:98.6806,alt:450,pitch:-24,heading:200,buildingHeight:15},{name:"Lapangan Merdeka Medan",lat:3.5922,lon:98.6789,alt:550,pitch:-27,heading:180,buildingHeight:10},{name:"Menara Air Tirtanadi",lat:3.5789,lon:98.6803,alt:450,pitch:-25,heading:270,buildingHeight:30}]},bali:{name:"Bali",groundElevation:30,viewBounds:{southwest:{lat:-8.85,lng:115.05},northeast:{lat:-8.55,lng:115.32}},pois:[{name:"Garuda Wisnu Kencana",lat:-8.8104,lon:115.1676,alt:800,pitch:-27,heading:0,buildingHeight:120},{name:"Monumen Bajra Sandhi",lat:-8.6722,lon:115.234,alt:550,pitch:-26,heading:180,buildingHeight:35},{name:"Pantai Kuta",lat:-8.7184,lon:115.169,alt:600,pitch:-24,heading:270,buildingHeight:5},{name:"Pantai Sanur",lat:-8.6956,lon:115.2625,alt:600,pitch:-24,heading:90,buildingHeight:5},{name:"Tanah Lot",lat:-8.6213,lon:115.0868,alt:550,pitch:-25,heading:225,buildingHeight:20}]},' + 'austin:{name:"Austin",groundElevation:150,';
function applyDamarPatches(text, reqPath) {
  let out = text;
  if (/\/assets\/index-[^/]+\.js$/.test(reqPath)) {
    for (const [from, to] of DAMAR_MAIN_PATCHES) {
      if (out.includes(from)) out = out.split(from).join(to);
    }
    out = out.replace(DAMAR_LOADER_RE, (m, helper) =>
      m.replace('Object.freeze({', 'Object.freeze({id:()=>' + helper + '(()=>import("./id-damar.js"),[]),'));
    for (const [from, to] of DAMAR_CAMERA_PATCHES) {
      if (out.includes(from)) out = out.split(from).join(to);
    }
    if (out.includes(DAMAR_CITY_POIS_ANCHOR)) out = out.split(DAMAR_CITY_POIS_ANCHOR).join(DAMAR_CITY_POIS_REPLACEMENT);
  } else if (/\/assets\/catalog-[^/]+\.js$/.test(reqPath)) {
    for (const [from, to] of DAMAR_CATALOG_PATCHES) {
      if (out.includes(from)) out = out.split(from).join(to);
    }
  }
  return out;
}

let damsIdnCache;
function loadDamsIdn() {
  if (damsIdnCache !== undefined) return damsIdnCache;
  try { damsIdnCache = fs.readFileSync(path.join(__dirname, 'gev-dams-idn.geojsonl')); }
  catch { damsIdnCache = null; }
  return damsIdnCache;
}

let datacentersIdnCache;
function loadDatacentersIdn() {
  if (datacentersIdnCache !== undefined) return datacentersIdnCache;
  try { datacentersIdnCache = fs.readFileSync(path.join(__dirname, 'gev-datacenters-idn.geojsonl')); }
  catch { datacentersIdnCache = null; }
  return datacentersIdnCache;
}

function loadIdCamerasPack() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'gev-id-cameras.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeIdCameraSource(item) {
  const name = String(item.name || item.id || '').trim();
  const upperCode = name.toUpperCase();
  const code = upperCode.length > 28 ? `${upperCode.slice(0, 27)}…` : upperCode;
  const rawFeed = String(item.feedType || '').toLowerCase();
  const feedType = rawFeed === 'hls' || rawFeed === 'mjpeg' || rawFeed === 'mp4' || rawFeed === 'image'
    ? rawFeed
    : (item.url && /\.m3u8(\?|$)/i.test(String(item.url)) ? 'hls' : 'image');
  return {
    id: String(item.id),
    pack: 'file',
    name,
    city: String(item.city || ''),
    cityId: String(item.cityId || ''),
    provider: String(item.provider || ''),
    lat: Number(item.lat),
    lon: Number(item.lon),
    frameRefreshMs: Number.isFinite(Number(item.frameRefreshMs)) ? Number(item.frameRefreshMs) : null,
    headingDeg: Number.isFinite(Number(item.headingDeg)) ? Number(item.headingDeg) : null,
    headingConfidence: String(item.headingConfidence || ''),
    pitchDeg: Number.isFinite(Number(item.pitchDeg)) ? Number(item.pitchDeg) : null,
    fovDeg: Number.isFinite(Number(item.fovDeg)) ? Number(item.fovDeg) : null,
    rangeM: Number.isFinite(Number(item.rangeM)) ? Number(item.rangeM) : null,
    mountHeightM: Number.isFinite(Number(item.mountHeightM)) ? Number(item.mountHeightM) : null,
    groundElevationM: Number.isFinite(Number(item.groundElevationM)) ? Number(item.groundElevationM) : null,
    feedType,
    hasSnapshot: Boolean(item.snapshotUrl),
    sourceKind: String(item.sourceKind || (item.url ? 'configured' : 'fallback')),
    sourceUrl: String(item.sourceUrl || ''),
    browserMediaUrl: '',
    accuracyM: Number.isFinite(Number(item.accuracyM)) ? Number(item.accuracyM) : null,
    positionSource: String(item.positionSource || ''),
    poseSource: item.poseSource,
    model: String(item.model || ''),
    manufacturer: String(item.manufacturer || ''),
    license: String(item.license || ''),
    credit: String(item.credit || ''),
    code: String(item.code || code),
    groundHeights: item.groundHeights || null,
  };
}

function enrichCctvSourcesPayload(payload, packItems = null) {
  if (!payload || !Array.isArray(payload.sources)) return payload;
  const fullPack = Array.isArray(packItems) ? packItems : loadIdCamerasPack();
  if (!fullPack.length) return payload;
  const seenIds = new Set();
  const mergedSources = [];
  for (const s of payload.sources) {
    if (!s || !s.id || seenIds.has(s.id)) continue;
    seenIds.add(s.id);
    mergedSources.push(s);
  }
  for (const raw of fullPack) {
    if (!raw || !raw.id || seenIds.has(raw.id)) continue;
    if (!Number.isFinite(Number(raw.lat)) || !Number.isFinite(Number(raw.lon))) continue;
    seenIds.add(raw.id);
    mergedSources.push(normalizeIdCameraSource(raw));
  }
  const trimmedPacks = Array.isArray(payload.trimmedPacks)
    ? payload.trimmedPacks.filter(p => p && p.pack !== 'file')
    : [];
  return {
    ...payload,
    trimmedPacks,
    sources: mergedSources,
  };
}

let idCatalogCache;
function loadIdCatalog() {
  if (idCatalogCache !== undefined) return idCatalogCache;
  try { idCatalogCache = fs.readFileSync(path.join(__dirname, 'gev-id-catalog.js')); }
  catch { idCatalogCache = null; }
  return idCatalogCache;
}

// 14 lapisan snapshot statis (GeoJSON FeatureCollection) + pengayaan fakta kabel laut.
const GEV_LAYER_FILES = Object.freeze({
  airports: 'gev-airports.geojson',
  power: 'gev-power.geojson',
  ports: 'gev-ports.geojson',
  energy: 'gev-energy.geojson',
  resources: 'gev-resources.geojson',
  nuclear: 'gev-nuclear.geojson',
  darkvessels: 'gev-darkvessels.geojson',
  sanctions: 'gev-sanctions.geojson',
  straits: 'gev-straits.geojson',
  navarea: 'gev-navarea.geojson',
  conflict: 'gev-conflict.geojson',
  markets: 'gev-markets.geojson',
  cyber: 'gev-cyber.geojson',
  hazard: 'gev-hazard.geojson',
});
const GEV_FEED_LABELS = Object.freeze({
  airports: 'Bandara', power: 'Pembangkit Listrik', ports: 'Pelabuhan',
  energy: 'Energi dan Pipa', resources: 'Sumber Daya Strategis', nuclear: 'Nuklir',
  darkvessels: 'Kapal Gelap', sanctions: 'Sanksi', straits: 'Selat Strategis',
  navarea: 'NAVAREA', conflict: 'Konflik dan OSINT', markets: 'Pasar dan VIP',
  cyber: 'Intelijen Siber', hazard: 'Radiasi dan Wabah',
});
const gevLayerCache = Object.create(null);
function loadGevLayer(name) {
  if (!GEV_LAYER_FILES[name]) return null;
  if (name in gevLayerCache) return gevLayerCache[name];
  try { gevLayerCache[name] = fs.readFileSync(path.join(__dirname, GEV_LAYER_FILES[name])); }
  catch { gevLayerCache[name] = null; }
  return gevLayerCache[name];
}
let gevStaticFeedCache = null;
function loadGevStaticFeeds() {
  if (gevStaticFeedCache) return gevStaticFeedCache;
  const feeds = [];
  for (const name of Object.keys(GEV_LAYER_FILES)) {
    let count = 0, mtime = 0, state = 'dead';
    try {
      const file = path.join(__dirname, GEV_LAYER_FILES[name]);
      mtime = fs.statSync(file).mtimeMs;
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      count = Array.isArray(json.features) ? json.features.length : 0;
      state = 'static';
    } catch { state = 'dead'; }
    feeds.push({
      id: 'gev-' + name, label: GEV_FEED_LABELS[name] || name, count, state, mode: 'static',
      endpointLabel: '/damar-data/layers/' + name + '.geojson', cadenceLabel: 'snapshot',
      observedAtMs: Math.round(mtime), detail: 'Snapshot statis',
    });
  }
  gevStaticFeedCache = feeds;
  return feeds;
}
let cableFactsCache;
function loadCableFacts() {
  if (cableFactsCache !== undefined) return cableFactsCache;
  try { cableFactsCache = JSON.parse(fs.readFileSync(path.join(__dirname, 'gev-cable-facts.json'), 'utf8')); }
  catch { cableFactsCache = null; }
  return cableFactsCache;
}
function enrichCableGeoJson(text) {
  const facts = loadCableFacts();
  if (!facts) return text;
  let json;
  try { json = JSON.parse(text); } catch { return text; }
  const list = Array.isArray(json) ? json : (json && Array.isArray(json.features) ? json.features : null);
  if (!list) return text;
  let injected = 0;
  for (const f of list) {
    const p = f && f.properties;
    if (!p || p.id == null) continue;
    const rec = facts[p.id];
    if (!rec) continue;
    if (p.facts) continue; // dedup ketat: jangan timpa fakta yang sudah ada
    p.facts = { len: rec.len, own: rec.own, sup: rec.sup, rfs: rec.rfs, lp: rec.lp };
    injected += 1;
  }
  if (!injected) return text;
  return JSON.stringify(json);
}

function rewriteBodyText(text) {
  let out = applyBrand(text);
  for (const [from, to] of NAME_REPLACEMENTS) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  out = out.replace(/#([0-9a-f]{6})([0-9a-f]{2})?\b/gi, (m, hex, alpha) => {
    const rep = COLOR_MAP['#' + hex.toLowerCase()];
    if (rep) return rep + (alpha || '');
    const shifted = goldShift(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16));
    return shifted ? rgbHex(shifted) + (alpha || '') : m;
  });
  for (const [from, to] of TUPLE_REPLACEMENTS) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  out = out.replace(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(,\s*[\d.]+\s*)?\)/g, (m, r, g, b, a) => {
    const shifted = goldShift(Number(r), Number(g), Number(b));
    if (!shifted) return m;
    const hasA = typeof a === 'string';
    return (hasA ? 'rgba(' : 'rgb(') + shifted[0] + ',' + shifted[1] + ',' + shifted[2] + (hasA ? a : '') + ')';
  });
  return out;
}

// OE-25: Damar skin injected into the app shell. Presence-style tokens.
// Cesium credit containers stay in place; their Esri attribution text is
// emptied by the injected script (owner order 2026-12-02). Tagline subtitle
// hidden.
const DAMAR_SKIN_CSS = '<style id="damar-skin">'
  + ':root{--accent:#f2c14e!important;--accent-dim:rgba(242,193,78,.15)!important;--accent-glow:rgba(242,193,78,.4)!important;--glass-bg:rgba(15,11,5,.78)!important;--glass-border:rgba(242,193,78,.16)!important;--glass-border-hover:rgba(242,193,78,.34)!important;--scroll-thumb:rgba(242,193,78,.46)!important;--bg-dark:#0a0703!important;--menu-bg:#171106!important;--dock-label-color:rgba(247,220,160,.72)!important}'
  + '.scene-text-holdout{display:none!important}'
  + '::selection{background:rgba(242,193,78,.35)}'
  // Owner order 2026-12-03: upstream parks the Stories button at bottom:-30px,
  // so it renders half off-screen below the language picker. Static fallback:
  // horizontal row left of the locale pill; the layout script injected with
  // the shell then measures the pill (its width changes with window size) and
  // pins the Stories button exactly 8px to its left, bottoms aligned.
  + '#hStories{top:auto!important;bottom:14px!important;right:102px!important}'
  // Owner order 2026-12-03: in a small (non-maximized) window the upstream
  // fixed-size HUD collides with itself: the 360px left stack and the 330px
  // context rail meet over the globe, and the decorative telemetry corners
  // (classification block, MGRS and GSD readouts, vertical edge texts) run
  // under the panels and buttons. Below 1200px the skin hides the decorative
  // HUD pieces (mirroring upstream's own mobile-shell treatment) and narrows
  // both rails. Maximized layout is untouched.
  + '@media (max-width:1200px){'
  + '#intel-hud .hud-edge,#intel-hud .hud-top-left,#intel-hud .hud-bottom-left,#intel-hud .hud-bottom-right{display:none!important}'
  + '#left-panel-stack{width:250px!important;max-width:36vw!important}'
  + '#data-panel{--panel-expanded-width:234px!important}'
  + '#right-context-rail{width:250px!important;max-width:36vw!important}'
  + '#data-panel,#global-context-panel{width:100%!important;min-width:0!important}'
  + '}'
  + '.damar-ic{display:inline-flex;align-items:center;justify-content:center;color:#f2c14e;vertical-align:-0.18em}'
  + '.damar-ic svg{width:1.15em;height:1.15em;flex:none}'
  + 'img[src*="logo.svg"]{object-fit:contain!important}'
  + '</style>';

// OE-25: emoji used as icons are swapped for Damar-style gold SVG icons by a
// small observer injected with the shell. Text glyphs (check marks, arrows)
// are not emoji and are left alone.
// Owner order 2026-12-03: keep the Stories button glued 8px left of the
// language pill at any window size (the pill shrinks to an icon on narrow
// windows, so a fixed pixel offset leaves a wide gap). Measures the pill and
// rewrites the Stories button's right/bottom; the CSS rule in DAMAR_SKIN_CSS
// is the pre-script fallback.
const DAMAR_LAYOUT_SCRIPT = `<script id="damar-layout">(function(){
function align(){
  var b=document.querySelector('.locale-picker-button');
  var s=document.getElementById('hStories');
  if(!b||!s) return;
  var r=b.getBoundingClientRect();
  if(!r.width) return;
  s.style.setProperty('right',(window.innerWidth-r.left+8)+'px','important');
  s.style.setProperty('bottom',(window.innerHeight-r.bottom)+'px','important');
  s.style.setProperty('top','auto','important');
}
new MutationObserver(align).observe(document.documentElement,{childList:true,subtree:true});
window.addEventListener('resize',align);
document.addEventListener('DOMContentLoaded',align);
align();
setInterval(align,2000);
})();</script>`;

// Infrastruktur bersama penyatuan lapisan Damar ke panel Lapisan Data bawaan
// Mata Dewa (#data-toggles), persistensi status (localStorage damar:layers:v1),
// handler klik kiri Cesium (screenSpaceEventHandler) untuk semua entity Damar,
// dan kartu rincian metadata bersama (#damar-detail-card).
const DAMAR_UNIFY_SCRIPT = `<script id="damar-unify">(function(){
var STORE_KEY='damar:layers:v1';
var LAYER_ORDER=['damar-feed-status','damar-flood','damar-rail','damar-bus','damar-lightning','damar-watch','gev-airports','gev-power','gev-ports','gev-energy','gev-resources','gev-nuclear','gev-darkvessels','gev-sanctions','gev-straits','gev-navarea','gev-conflict','gev-markets','gev-cyber','gev-hazard'];
var GLOBAL_START=6;
var PREFIXES=['damar-flood-','damar-rail-','damar-bus-','damar-lightning-','damar-train-','damar-watch-','gev-airports-','gev-power-','gev-ports-','gev-energy-','gev-resources-','gev-nuclear-','gev-darkvessels-','gev-sanctions-','gev-straits-','gev-navarea-','gev-conflict-','gev-markets-','gev-cyber-','gev-hazard-'];
var resolvers={};
var rows={};
var hookedViewer=null;
var clickHandler=null;
var hookTimer=null;
var cardEl=null;

function esc(s){
  return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function num(v){var n=Number(v);return Number.isFinite(n)?n:null;}
function getViewer(){
  try{return window.__godsEyeView&&window.__godsEyeView.viewer||null;}catch(e){return null;}
}
function reqRender(v){
  try{
    if(window.__godsEyeView&&typeof window.__godsEyeView.requestRender==='function')window.__godsEyeView.requestRender();
    if(v&&v.scene&&typeof v.scene.requestRender==='function')v.scene.requestRender();
  }catch(e){}
}
function toCartesian(v,lng,lat,h){
  var C3=(window.Cesium&&window.Cesium.Cartesian3)||(v&&v.camera&&v.camera.position&&v.camera.position.constructor);
  if(C3&&typeof C3.fromDegrees==='function')return C3.fromDegrees(lng,lat,h||0);
  var ell=v&&v.scene&&v.scene.globe&&v.scene.globe.ellipsoid;
  if(ell&&typeof ell.cartographicToCartesian==='function'){
    return ell.cartographicToCartesian({longitude:lng*Math.PI/180,latitude:lat*Math.PI/180,height:h||0});
  }
  return null;
}
function flyTo(lng,lat,h){
  var v=getViewer();
  if(!v||!v.camera||typeof v.camera.flyTo!=='function')return;
  var dest=toCartesian(v,lng,lat,h||12000);
  if(!dest)return;
  try{v.camera.flyTo({destination:dest,duration:1.15});reqRender(v);}catch(e){}
}
function readStore(){
  try{
    var raw=window.localStorage.getItem(STORE_KEY);
    if(!raw)return {};
    var parsed=JSON.parse(raw);
    return (parsed&&typeof parsed==='object')?parsed:{};
  }catch(e){return {};}
}
function getStored(key,def){
  var s=readStore();
  return (key in s) ? Boolean(s[key]) : !(def===false);
}
function setStored(key,val){
  try{
    var s=readStore();
    s[key]=Boolean(val);
    window.localStorage.setItem(STORE_KEY,JSON.stringify(s));
  }catch(e){}
}
function injectStyle(){
  if(document.getElementById('damar-unify-style'))return;
  var st=document.createElement('style');
  st.id='damar-unify-style';
  st.textContent=''
    +'#damar-id-layers{display:flex;flex-direction:column;gap:2px}'
    +'.damar-layer-row .data-toggle-left.damar-row-trigger{cursor:pointer;user-select:none;flex:1 1 auto;min-width:0}'
    +'.damar-layer-row .data-toggle-meta.damar-row-trigger{cursor:pointer;user-select:none}'
    +'.damar-exp-chev{display:inline-flex;align-items:center;justify-content:center;margin-left:4px;font-size:10px;color:rgba(242,193,78,.72);transition:transform .15s ease;flex:none}'
    +'.damar-layer-row[data-open="true"] .damar-exp-chev{transform:rotate(180deg);color:#f2c14e}'
    +'.damar-layer-expand{display:none;flex-direction:column;min-height:0;margin-top:6px;border-top:1px solid rgba(242,193,78,.14);padding-top:5px}'
    +'.damar-layer-row[data-open="true"] .damar-layer-expand{display:flex}'
    +'.damar-scroll-box{overflow-y:auto;overscroll-behavior:contain;max-height:min(34vh,260px);min-height:0;scrollbar-width:thin;scrollbar-color:rgba(242,193,78,.45) transparent}'
    +'#damar-detail-card{position:fixed;right:16px;bottom:56px;width:320px;max-width:calc(100vw - 32px);max-height:46vh;z-index:140;display:none;flex-direction:column;background:var(--glass-bg,rgba(15,11,5,.92));border:1px solid rgba(242,193,78,.34);border-radius:10px;color:#fdf3d0;font-family:Inter,system-ui,sans-serif;font-size:12px;backdrop-filter:blur(18px) saturate(1.3);-webkit-backdrop-filter:blur(18px) saturate(1.3);box-shadow:0 10px 34px rgba(0,0,0,.62),0 0 0 1px rgba(242,193,78,.08) inset;overflow:hidden;box-sizing:border-box;pointer-events:auto}'
    +'#damar-detail-card[data-visible="true"]{display:flex}'
    +'.ddc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding:10px 12px 8px;background:rgba(242,193,78,.07);border-bottom:1px solid rgba(242,193,78,.15)}'
    +'.ddc-head-main{min-width:0;flex:1 1 auto;display:flex;flex-direction:column;gap:3px}'
    +'.ddc-badge{display:inline-flex;align-items:center;align-self:flex-start;font-family:"JetBrains Mono",monospace;font-size:9.5px;font-weight:600;letter-spacing:.4px;text-transform:uppercase;padding:1px 6px;border-radius:999px;border:1px solid currentColor;line-height:1.4}'
    +'.ddc-title{font-size:13px;font-weight:600;color:#fdf3d0;line-height:1.25;word-break:break-word}'
    +'.ddc-sub{font-size:10.5px;color:rgba(253,243,208,.68);line-height:1.3}'
    +'.ddc-close{appearance:none;background:rgba(255,255,255,.04);border:1px solid rgba(242,193,78,.28);color:#f2c14e;width:24px;height:24px;border-radius:6px;cursor:pointer;font-size:14px;line-height:1;display:inline-flex;align-items:center;justify-content:center;flex:none}'
    +'.ddc-close:hover{background:rgba(242,193,78,.18);color:#fdf3d0}'
    +'.ddc-body{overflow-y:auto;overscroll-behavior:contain;flex:1 1 auto;min-height:0;padding:8px 12px 10px;display:flex;flex-direction:column;gap:6px;scrollbar-width:thin;scrollbar-color:rgba(242,193,78,.45) transparent}'
    +'.ddc-grid{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;font-size:11px;line-height:1.35}'
    +'.ddc-k{color:rgba(253,243,208,.58);white-space:nowrap}'
    +'.ddc-v{color:#fdf3d0;text-align:right;font-family:"JetBrains Mono",monospace;font-size:10.5px;word-break:break-word}'
    +'.ddc-v.ddc-sans{font-family:Inter,system-ui,sans-serif;font-size:11px}'
    +'.ddc-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:2px}'
    +'.ddc-chip{display:inline-block;font-size:9.5px;font-weight:700;padding:1px 6px;border-radius:999px;color:#fff;line-height:1.45;text-shadow:0 1px 2px rgba(0,0,0,.45)}'
    +'.ddc-sec-title{font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:rgba(242,193,78,.85);margin-top:4px;padding-top:6px;border-top:1px solid rgba(242,193,78,.12)}'
    +'.ddc-dep-list{display:flex;flex-direction:column;gap:3px}'
    +'.ddc-dep-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 6px;border-radius:5px;background:rgba(255,255,255,.03);font-size:10.5px}'
    +'.ddc-dep-main{min-width:0;flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#fdf3d0}'
    +'.ddc-dep-time{font-family:"JetBrains Mono",monospace;color:#f2c14e;flex:none;font-size:10.5px}'
    +'.ddc-notice{padding:5px 7px;border-radius:6px;background:rgba(242,193,78,.09);border:1px solid rgba(242,193,78,.2);color:#f7dc8a;font-size:10px;line-height:1.35}'
    +'.ddc-foot{display:flex;justify-content:flex-end;padding:6px 12px 8px;border-top:1px solid rgba(242,193,78,.12);background:rgba(255,255,255,.015)}'
    +'.ddc-fly{appearance:none;background:rgba(242,193,78,.14);border:1px solid rgba(242,193,78,.35);color:#f2c14e;border-radius:6px;padding:3px 9px;font-size:10.5px;font-weight:600;cursor:pointer}'
    +'.ddc-fly:hover{background:rgba(242,193,78,.25);color:#fdf3d0}';
  (document.head||document.documentElement).appendChild(st);
}
function ensureGroup(){
  injectStyle();
  var toggles=document.getElementById('data-toggles');
  if(!toggles)return null;
  var grp=document.getElementById('damar-id-layers');
  if(!grp){
    grp=document.createElement('div');
    grp.id='damar-id-layers';
    var h3=document.createElement('h3');
    h3.className='data-layer-group-heading';
    h3.setAttribute('data-group','group:Favorit');
    h3.textContent='Favorit';
    grp.appendChild(h3);
    for(var i=0;i<LAYER_ORDER.length;i++){
      if(i===GLOBAL_START){
        var h3g=document.createElement('h3');
        h3g.className='data-layer-group-heading';
        h3g.setAttribute('data-group','group:Data Global');
        h3g.textContent='Data Global';
        grp.appendChild(h3g);
      }
      var slot=document.createElement('div');
      slot.setAttribute('data-damar-slot',LAYER_ORDER[i]);
      grp.appendChild(slot);
    }
  }
  if(grp.parentNode!==toggles){
    if(toggles.firstChild)toggles.insertBefore(grp,toggles.firstChild);
    else toggles.appendChild(grp);
  }
  return grp;
}
function mountRow(layerId,rowEl){
  rows[layerId]=rowEl;
  var grp=ensureGroup();
  if(!grp)return false;
  var slot=grp.querySelector('[data-damar-slot="'+layerId+'"]');
  if(!slot)return false;
  if(rowEl.parentNode!==slot){
    slot.innerHTML='';
    slot.appendChild(rowEl);
  }
  return true;
}
function ensureAllMounted(){
  var grp=ensureGroup();
  if(!grp)return;
  for(var i=0;i<LAYER_ORDER.length;i++){
    var id=LAYER_ORDER[i];
    if(rows[id])mountRow(id,rows[id]);
  }
}
function ensureCard(){
  injectStyle();
  if(!cardEl||!cardEl.parentNode){
    cardEl=document.getElementById('damar-detail-card');
    if(!cardEl){
      cardEl=document.createElement('aside');
      cardEl.id='damar-detail-card';
      cardEl.setAttribute('role','dialog');
      cardEl.setAttribute('aria-label','Rincian Titik Peta');
      cardEl.setAttribute('data-visible','false');
      cardEl.addEventListener('click',function(ev){
        var closeBtn=ev.target&&ev.target.closest?ev.target.closest('.ddc-close'):null;
        if(closeBtn){hideCard();return;}
        var flyBtn=ev.target&&ev.target.closest?ev.target.closest('.ddc-fly'):null;
        if(flyBtn){
          var lat=num(flyBtn.getAttribute('data-lat'));
          var lng=num(flyBtn.getAttribute('data-lng'));
          var fh=num(flyBtn.getAttribute('data-fh'))||12000;
          if(lat!==null&&lng!==null)flyTo(lng,lat,fh);
        }
      });
      if(document.body)document.body.appendChild(cardEl);
    }
  }
  return cardEl;
}
function hideCard(){
  if(cardEl)cardEl.setAttribute('data-visible','false');
}
function showCard(info){
  var el=ensureCard();
  if(!el||!info)return;
  var badgeCol=info.badgeColor||'#f2c14e';
  var rowsHtml='';
  var list=Array.isArray(info.rows)?info.rows:[];
  for(var i=0;i<list.length;i++){
    var r=list[i];
    if(!r||r.v==null||r.v==='')continue;
    rowsHtml+='<div class="ddc-k">'+esc(r.k)+'</div><div class="ddc-v'+(r.sans?' ddc-sans':'')+'">'+esc(r.v)+'</div>';
  }
  var html=''
    +'<div class="ddc-head">'
    +'<div class="ddc-head-main">'
    +(info.badge?'<span class="ddc-badge" style="color:'+esc(badgeCol)+'">'+esc(info.badge)+'</span>':'')
    +'<div class="ddc-title">'+esc(info.title||'-')+'</div>'
    +(info.subtitle?'<div class="ddc-sub">'+esc(info.subtitle)+'</div>':'')
    +'</div>'
    +'<button type="button" class="ddc-close" aria-label="Tutup" title="Tutup">\u00D7</button>'
    +'</div>'
    +'<div class="ddc-body">'
    +(rowsHtml?'<div class="ddc-grid">'+rowsHtml+'</div>':'')
    +(info.extraHtml||'')
    +(info.notice?'<div class="ddc-notice">'+esc(info.notice)+'</div>':'')
    +'</div>';
  if(num(info.lat)!==null&&num(info.lng)!==null){
    html+='<div class="ddc-foot"><button type="button" class="ddc-fly" data-lat="'+esc(info.lat)+'" data-lng="'+esc(info.lng)+'" data-fh="'+esc(info.flyHeight||12000)+'">Fokus ke titik</button></div>';
  }
  el.innerHTML=html;
  el.setAttribute('data-visible','true');
}
function extractDamarId(picked){
  if(!picked)return null;
  var cand=null;
  if(picked.id&&typeof picked.id==='object'&&typeof picked.id.id==='string')cand=picked.id.id;
  else if(typeof picked.id==='string')cand=picked.id;
  if(!cand)return null;
  for(var i=0;i<PREFIXES.length;i++){
    if(cand.indexOf(PREFIXES[i])===0)return cand;
  }
  return null;
}
function resolveEntity(entId){
  if(typeof entId!=='string')return null;
  for(var pfx in resolvers){
    if(entId.indexOf(pfx)===0&&typeof resolvers[pfx]==='function'){
      try{return resolvers[pfx](entId);}catch(e){return null;}
    }
  }
  return null;
}
function hookViewerClick(){
  if(hookTimer){clearTimeout(hookTimer);hookTimer=null;}
  var v=getViewer();
  if(!v||!v.scene||!v.scene.canvas){
    hookTimer=setTimeout(hookViewerClick,900);
    return;
  }
  if(hookedViewer===v)return;
  if(clickHandler){try{clickHandler.destroy();}catch(e){}clickHandler=null;}
  var SSEH=(window.Cesium&&window.Cesium.ScreenSpaceEventHandler)||(v.screenSpaceEventHandler&&v.screenSpaceEventHandler.constructor);
  if(!SSEH){
    hookTimer=setTimeout(hookViewerClick,1500);
    return;
  }
  var LEFT_CLICK=(window.Cesium&&window.Cesium.ScreenSpaceEventType&&window.Cesium.ScreenSpaceEventType.LEFT_CLICK!=null)?window.Cesium.ScreenSpaceEventType.LEFT_CLICK:2;
  hookedViewer=v;
  clickHandler=new SSEH(v.scene.canvas);
  clickHandler.setInputAction(function(movement){
    if(!movement||!movement.position)return;
    var picked=null;
    try{picked=v.scene.pick(movement.position);}catch(e){picked=null;}
    var damarId=extractDamarId(picked);
    if(!damarId&&!picked){
      // Empty map area clicked: close our card and leave upstream untouched.
      hideCard();
      return;
    }
    if(!damarId){
      // Check drillPick only if top pick had no entity id (e.g. terrain/tileset);
      // if top pick IS a non-Damar entity, let upstream handle it untouched.
      var isNativeEntity=Boolean(picked&&picked.id&&(typeof picked.id==='string'||typeof picked.id==='object'));
      if(isNativeEntity){
        hideCard();
        return;
      }
      try{
        if(typeof v.scene.drillPick==='function'){
          var list=v.scene.drillPick(movement.position,6)||[];
          for(var i=0;i<list.length;i++){
            var cid=extractDamarId(list[i]);
            if(cid){damarId=cid;break;}
          }
        }
      }catch(e){}
      if(!damarId){
        hideCard();
        return;
      }
    }
    var detail=resolveEntity(damarId);
    if(detail){showCard(detail);if(num(detail.lat)!==null&&num(detail.lng)!==null)flyTo(detail.lng,detail.lat,detail.flyHeight||60000);}
    else hideCard();
  },LEFT_CLICK);
}
window.__damarUnify={
  getStored:getStored,
  setStored:setStored,
  mountRow:mountRow,
  registerResolver:function(prefix,fn){resolvers[prefix]=fn;},
  showCard:showCard,
  hideCard:hideCard,
  flyTo:flyTo,
  esc:esc,
  num:num,
  resolveEntity:resolveEntity,
  extractDamarId:extractDamarId
};
function boot(){
  injectStyle();
  ensureAllMounted();
  hookViewerClick();
  // Shared projection root: with terrain depth testing off, points/lines on
  // the far side of the globe render through it and look detached/floating.
  setInterval(function(){var v=getViewer();try{if(v&&v.scene&&v.scene.globe)v.scene.globe.depthTestAgainstTerrain=true;}catch(e){}},1500);
  new MutationObserver(function(){ensureAllMounted();}).observe(document.documentElement,{childList:true,subtree:true});
  document.addEventListener('keydown',function(ev){if(ev.key==='Escape')hideCard();});
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

// Lapisan "Banjir dan Air" terpadu di panel Lapisan Data Mata Dewa:
// data sungai/hujan/pompa dari /damar-data/river-live.json + titik Cesium damar-flood-*.
const DAMAR_FLOOD_SCRIPT = `<script id="damar-flood">(function(){
var LAYER_ID='damar-flood';
var STORE_ID='flood';
var PREFIX='damar-flood-';
var POLL_MS=300000;
var state={open:false,layerOn:false,tab:'posts',data:null,err:false,loading:false,timer:null,viewerTimer:null,rowEl:null,entityMeta:{}};
var STATUS_META={
  bahaya:{label:'Bahaya',color:'#ef4444',rank:0},
  siaga:{label:'Siaga',color:'#f97316',rank:1},
  waspada:{label:'Waspada',color:'#eab308',rank:2},
  normal:{label:'Normal',color:'#22c55e',rank:3},
  stale:{label:'Stale',color:'#9ca3af',rank:4}
};

function esc(s){
  return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function num(v){var n=Number(v);return Number.isFinite(n)?n:null;}
function fmtCoord(lat,lng){
  var la=num(lat),lo=num(lng);
  if(la===null||lo===null)return '-';
  return la.toFixed(5)+', '+lo.toFixed(5);
}
function deriveStatus(p){
  var raw=String(p&&p.status||'').toLowerCase().trim();
  if(raw&&raw!=='none'&&STATUS_META[raw])return raw;
  var lv=p&&p.levels;
  var cm=num(p&&p.cm);
  if(lv&&cm!==null){
    if(num(lv.bahaya)!==null&&cm>=Number(lv.bahaya))return 'bahaya';
    if(num(lv.siaga)!==null&&cm>=Number(lv.siaga))return 'siaga';
    if(num(lv.waspada)!==null&&cm>=Number(lv.waspada))return 'waspada';
    return 'normal';
  }
  return 'normal';
}
function formatWib(iso){
  if(!iso)return 'Data tidak tersedia';
  var d=new Date(iso);
  if(isNaN(d.getTime()))return 'Data tidak tersedia';
  var wib=new Date(d.getTime()+7*3600000);
  var hh=String(wib.getUTCHours()).padStart(2,'0');
  var mm=String(wib.getUTCMinutes()).padStart(2,'0');
  return 'Data per '+hh+':'+mm+' WIB';
}
function mergePosts(d){
  var a=Array.isArray(d&&d.posts)?d.posts:[];
  var b=Array.isArray(d&&d.outside)?d.outside:[];
  return a.concat(b);
}
function getViewer(){
  try{return window.__godsEyeView&&window.__godsEyeView.viewer||null;}catch(e){return null;}
}
function reqRender(v){
  try{
    if(window.__godsEyeView&&typeof window.__godsEyeView.requestRender==='function')window.__godsEyeView.requestRender();
    if(v&&v.scene&&typeof v.scene.requestRender==='function')v.scene.requestRender();
  }catch(e){}
}
function toCartesian(v,lng,lat,h){
  var C3=(window.Cesium&&window.Cesium.Cartesian3)||(v&&v.camera&&v.camera.position&&v.camera.position.constructor);
  if(C3&&typeof C3.fromDegrees==='function')return C3.fromDegrees(lng,lat,h||0);
  var ell=v&&v.scene&&v.scene.globe&&v.scene.globe.ellipsoid;
  if(ell&&typeof ell.cartographicToCartesian==='function'){
    return ell.cartographicToCartesian({longitude:lng*Math.PI/180,latitude:lat*Math.PI/180,height:h||0});
  }
  return null;
}
function toColor(v,hex,alpha){
  var Col=(window.Cesium&&window.Cesium.Color)||(v&&v.scene&&v.scene.backgroundColor&&v.scene.backgroundColor.constructor);
  if(Col&&typeof Col.fromCssColorString==='function'){
    var c=Col.fromCssColorString(hex);
    if(typeof alpha==='number'&&c&&typeof c.withAlpha==='function')return c.withAlpha(alpha);
    return c;
  }
  var s=String(hex||'#ffffff').replace('#','');
  return {red:parseInt(s.slice(0,2),16)/255,green:parseInt(s.slice(2,4),16)/255,blue:parseInt(s.slice(4,6),16)/255,alpha:typeof alpha==='number'?alpha:1};
}
function makeOffset(x,y){
  return (window.Cesium&&window.Cesium.Cartesian2)?new window.Cesium.Cartesian2(x,y):{x:x,y:y};
}
function clearEntities(){
  state.entityMeta={};
  var v=getViewer();
  if(!v||!v.entities)return;
  try{
    v.entities.suspendEvents();
    var vals=v.entities.values||[];
    var ids=[];
    for(var i=0;i<vals.length;i++){
      var id=vals[i]&&vals[i].id;
      if(typeof id==='string'&&id.indexOf(PREFIX)===0)ids.push(id);
    }
    for(var j=0;j<ids.length;j++)v.entities.removeById(ids[j]);
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function syncEntities(){
  if(state.viewerTimer){clearTimeout(state.viewerTimer);state.viewerTimer=null;}
  if(!state.layerOn){clearEntities();return;}
  if(!state.data)return;
  var v=getViewer();
  if(!v||!v.entities){
    state.viewerTimer=setTimeout(syncEntities,1000);
    return;
  }
  clearEntities();
  var posts=mergePosts(state.data);
  var rain=Array.isArray(state.data.rain)?state.data.rain:[];
  var pumps=Array.isArray(state.data.pumps)?state.data.pumps:[];
  var outlineDark=toColor(v,'#0a0703',0.9);
  var labelFill=toColor(v,'#fdf3d0',0.95);
  var rainCol=toColor(v,'#38bdf8',0.95);
  var pumpOnCol=toColor(v,'#a855f7',0.95);
  var pumpOffCol=toColor(v,'#6b7280',0.85);
  var pxOff=makeOffset(0,-12);
  try{
    v.entities.suspendEvents();
    for(var i=0;i<posts.length;i++){
      var p=posts[i];
      var lat=num(p.lat),lng=num(p.lng);
      if(lat===null||lng===null)continue;
      var pos=toCartesian(v,lng,lat,10);
      if(!pos)continue;
      var st=deriveStatus(p);
      var meta=STATUS_META[st]||STATUS_META.normal;
      var entId=PREFIX+'post-'+(p.id||i);
      state.entityMeta[entId]={kind:'post',item:p,statusKey:st};
      v.entities.add({
        id:entId,
        name:String(p.name||'Pos Air'),
        position:pos,
        point:{pixelSize:8,color:toColor(v,meta.color,0.95),outlineColor:outlineDark,outlineWidth:1.5,disableDepthTestDistance:0,heightReference:1},
        label:{text:String(p.name||''),font:'11px Inter, sans-serif',fillColor:labelFill,outlineColor:outlineDark,outlineWidth:2,style:2,pixelOffset:pxOff,horizontalOrigin:0,verticalOrigin:1,disableDepthTestDistance:0,heightReference:1}
      });
    }
    for(var j=0;j<rain.length;j++){
      var r=rain[j];
      var mm=num(r.mm_today)||0;
      if(!r.raining&&!(mm>0))continue;
      var rlat=num(r.lat),rlng=num(r.lng);
      if(rlat===null||rlng===null)continue;
      var rpos=toCartesian(v,rlng,rlat,10);
      if(!rpos)continue;
      var rId=PREFIX+'rain-'+(r.id||j);
      state.entityMeta[rId]={kind:'rain',item:r};
      v.entities.add({
        id:rId,
        name:String(r.name||'Pos Hujan'),
        position:rpos,
        point:{pixelSize:7,color:rainCol,outlineColor:outlineDark,outlineWidth:1.5,disableDepthTestDistance:0,heightReference:1}
      });
    }
    for(var k=0;k<pumps.length;k++){
      var pm=pumps[k];
      var plat=num(pm.lat),plng=num(pm.lng);
      if(plat===null||plng===null)continue;
      var ppos=toCartesian(v,plng,plat,10);
      if(!ppos)continue;
      var isOn=(num(pm.on)||0)>0;
      var pId=PREFIX+'pump-'+(pm.id||k);
      state.entityMeta[pId]={kind:'pump',item:pm};
      v.entities.add({
        id:pId,
        name:String(pm.name||'Rumah Pompa'),
        position:ppos,
        point:{pixelSize:isOn?7:5,color:isOn?pumpOnCol:pumpOffCol,outlineColor:outlineDark,outlineWidth:1,disableDepthTestDistance:0,heightReference:1}
      });
    }
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function resolveFloodEntity(entId){
  var rec=state.entityMeta[entId];
  if(!rec||!rec.item)return null;
  var it=rec.item;
  if(rec.kind==='post'){
    var meta=STATUS_META[rec.statusKey]||STATUS_META.normal;
    var cm=num(it.cm),prev=num(it.prev_cm);
    var cmTxt=cm!==null?(Math.round(cm*10)/10)+' cm':'-';
    var trendTxt='Tetap';
    if(cm!==null&&prev!==null){
      if(cm>prev)trendTxt='Naik (dari '+(Math.round(prev*10)/10)+' cm)';
      else if(cm<prev)trendTxt='Turun (dari '+(Math.round(prev*10)/10)+' cm)';
    }
    var sub=[it.river,it.area].filter(Boolean).join(' \u00B7 ');
    return {
      badge:'Pos Air \u00B7 '+meta.label,
      badgeColor:meta.color,
      title:it.name||'Pos Air',
      subtitle:sub||'Sungai',
      lat:it.lat,lng:it.lng,flyHeight:15000,
      rows:[
        {k:'Jenis',v:'Pos Duga Air',sans:true},
        {k:'Status',v:meta.label,sans:true},
        {k:'Tinggi Muka Air',v:cmTxt},
        {k:'Tren',v:trendTxt,sans:true},
        {k:'Koordinat',v:fmtCoord(it.lat,it.lng)},
        {k:'Pembaruan',v:formatWib(it.at||(state.data&&state.data.at)),sans:true}
      ]
    };
  }
  if(rec.kind==='rain'){
    var mm=num(it.mm_today);
    var mmTxt=mm!==null?(Math.round(mm*10)/10)+' mm':'0 mm';
    return {
      badge:'Pos Hujan',
      badgeColor:'#38bdf8',
      title:it.name||'Pos Hujan',
      subtitle:it.raining?'Sedang hujan':'Curah hujan hari ini',
      lat:it.lat,lng:it.lng,flyHeight:15000,
      rows:[
        {k:'Jenis',v:'Pos Curah Hujan',sans:true},
        {k:'Status',v:it.raining?'Sedang hujan':'Tidak hujan',sans:true},
        {k:'Curah Hari Ini',v:mmTxt},
        {k:'Koordinat',v:fmtCoord(it.lat,it.lng)},
        {k:'Pembaruan',v:formatWib(it.at||(state.data&&state.data.at)),sans:true}
      ]
    };
  }
  if(rec.kind==='pump'){
    var on=num(it.on)||0,tot=num(it.total)||0;
    return {
      badge:'Rumah Pompa',
      badgeColor:on>0?'#a855f7':'#9ca3af',
      title:it.name||'Rumah Pompa',
      subtitle:on>0?'Pompa beroperasi':'Siaga / tidak aktif',
      lat:it.lat,lng:it.lng,flyHeight:15000,
      rows:[
        {k:'Jenis',v:'Rumah Pompa',sans:true},
        {k:'Unit Aktif',v:on+' dari '+tot+' unit'},
        {k:'Koordinat',v:fmtCoord(it.lat,it.lng)},
        {k:'Pembaruan',v:formatWib(it.at||(state.data&&state.data.at)),sans:true}
      ]
    };
  }
  return null;
}
function flyTo(lng,lat){
  if(window.__damarUnify)window.__damarUnify.flyTo(lng,lat,15000);
}
function injectStyle(){
  if(document.getElementById('damar-flood-style'))return;
  var st=document.createElement('style');
  st.id='damar-flood-style';
  st.textContent=''
    +'.df-meta{display:flex;align-items:center;justify-content:space-between;padding:4px 4px 5px;font-size:10px;color:rgba(253,243,208,.7);border-bottom:1px solid rgba(242,193,78,.1)}'
    +'.df-refresh{background:none;border:1px solid rgba(242,193,78,.25);color:#f2c14e;border-radius:5px;padding:1px 6px;font-size:10px;cursor:pointer}'
    +'.df-refresh:hover{background:rgba(242,193,78,.15)}'
    +'.df-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:5px 2px;border-bottom:1px solid rgba(242,193,78,.1)}'
    +'.df-tab{background:rgba(255,255,255,.03);border:1px solid rgba(242,193,78,.15);color:rgba(253,243,208,.75);border-radius:6px;padding:4px 3px;font-size:10px;font-weight:500;cursor:pointer;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    +'.df-tab[aria-selected="true"]{background:rgba(242,193,78,.18);border-color:#f2c14e;color:#fdf3d0;font-weight:600}'
    +'.df-list{overflow-y:auto;overscroll-behavior:contain;max-height:min(34vh,260px);min-height:0;padding:4px 2px;display:flex;flex-direction:column;gap:3px;scrollbar-width:thin;scrollbar-color:rgba(242,193,78,.45) transparent}'
    +'.df-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 6px;border-radius:6px;background:rgba(255,255,255,.025);border:1px solid transparent;cursor:pointer;text-align:left;color:inherit;width:100%;box-sizing:border-box}'
    +'.df-row:hover{background:rgba(242,193,78,.11);border-color:rgba(242,193,78,.28)}'
    +'.df-main{min-width:0;flex:1 1 auto}'
    +'.df-name{font-size:11px;font-weight:500;color:#fdf3d0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    +'.df-sub{font-size:9.5px;color:rgba(253,243,208,.62);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    +'.df-right{display:flex;align-items:center;gap:4px;flex:none;font-family:"JetBrains Mono",monospace;font-size:10.5px}'
    +'.df-trend-up{color:#f97316}.df-trend-dn{color:#22c55e}.df-trend-eq{color:#9ca3af}'
    +'.df-chip{font-family:Inter,system-ui,sans-serif;font-size:9px;font-weight:600;padding:1px 5px;border-radius:999px;border:1px solid currentColor;line-height:1.45}'
    +'.df-empty{padding:12px 8px;text-align:center;color:rgba(253,243,208,.68);font-size:10.5px}';
  (document.head||document.documentElement).appendChild(st);
}
function ensureRow(){
  injectStyle();
  if(!state.rowEl){
    var el=document.createElement('div');
    el.className='data-toggle-row damar-layer-row';
    el.setAttribute('data-layer-id',LAYER_ID);
    el.setAttribute('data-layer-name','Banjir dan Air');
    el.setAttribute('data-open','false');
    el.innerHTML=''
      +'<div class="data-toggle-top">'
      +'<div class="data-toggle-left damar-row-trigger" role="button" tabindex="0" aria-expanded="false">'
      +'<span class="data-icon" aria-hidden="true"><span class="damar-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg></span></span>'
      +'<span class="data-name">Banjir dan Air</span>'
      +'<span class="damar-exp-chev" aria-hidden="true">\u25BC</span>'
      +'</div>'
      +'<div class="data-toggle-right">'
      +'<span class="data-count data-count-empty">\u2014</span>'
      +'<button type="button" class="data-toggle-btn" data-feed-state="off" aria-pressed="false" title="Aktifkan lapisan Banjir dan Air">NONAKTIF</button>'
      +'</div>'
      +'</div>'
      +'<div class="data-toggle-meta damar-row-trigger">Pos air, hujan, pompa \u00B7 trafik.live</div>'
      +'<div class="damar-layer-expand">'
      +'<div class="df-meta"><span class="df-stamp">Siap memuat</span><button type="button" class="df-refresh">Muat ulang</button></div>'
      +'<div class="df-tabs" role="tablist">'
      +'<button type="button" class="df-tab" data-tab="posts" role="tab" aria-selected="true">Pos Air (0)</button>'
      +'<button type="button" class="df-tab" data-tab="rain" role="tab" aria-selected="false">Hujan (0)</button>'
      +'<button type="button" class="df-tab" data-tab="pumps" role="tab" aria-selected="false">Pompa (0)</button>'
      +'</div>'
      +'<div class="df-list"></div>'
      +'</div>';
    var tog=el.querySelector('.data-toggle-btn');
    var triggers=el.querySelectorAll('.damar-row-trigger');
    function toggleOpen(){
      state.open=!state.open;
      el.setAttribute('data-open',state.open?'true':'false');
      var lt=el.querySelector('.data-toggle-left');
      if(lt)lt.setAttribute('aria-expanded',state.open?'true':'false');
      if(state.open&&!state.data&&!state.loading)loadData();
      renderPanel();
    }
    for(var i=0;i<triggers.length;i++){
      triggers[i].addEventListener('click',toggleOpen);
      triggers[i].addEventListener('keydown',function(ev){
        if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();toggleOpen();}
      });
    }
    tog.addEventListener('click',function(ev){
      ev.stopPropagation();
      state.layerOn=!state.layerOn;
      if(window.__damarUnify)window.__damarUnify.setStored(STORE_ID,state.layerOn);
      if(state.layerOn){
        if(!state.data&&!state.loading)loadData();
        else syncEntities();
      }else{
        clearEntities();
      }
      renderPanel();
    });
    el.querySelector('.df-refresh').addEventListener('click',function(){loadData();});
    var tabs=el.querySelectorAll('.df-tab');
    for(var t=0;t<tabs.length;t++){
      tabs[t].addEventListener('click',function(){
        state.tab=this.getAttribute('data-tab')||'posts';
        renderPanel();
      });
    }
    el.querySelector('.df-list').addEventListener('click',function(ev){
      var row=ev.target&&ev.target.closest?ev.target.closest('.df-row'):null;
      if(!row)return;
      var lat=num(row.getAttribute('data-lat'));
      var lng=num(row.getAttribute('data-lng'));
      var entId=row.getAttribute('data-ent-id');
      if(lat!==null&&lng!==null)flyTo(lng,lat);
      if(entId&&window.__damarUnify){
        var det=resolveFloodEntity(entId);
        if(det)window.__damarUnify.showCard(det);
      }
    });
    state.rowEl=el;
  }
  if(window.__damarUnify)window.__damarUnify.mountRow(LAYER_ID,state.rowEl);
  return state.rowEl;
}
function syncToggleUi(el){
  var tog=el&&el.querySelector('.data-toggle-btn');
  var cnt=el&&el.querySelector('.data-count');
  var posts=mergePosts(state.data);
  if(cnt){
    if(state.data){
      cnt.textContent=String(posts.length);
      cnt.classList.remove('data-count-empty');
    }else{
      cnt.textContent='\u2014';
      cnt.classList.add('data-count-empty');
    }
  }
  if(!tog)return;
  tog.className='data-toggle-btn';
  tog.setAttribute('aria-pressed',state.layerOn?'true':'false');
  if(!state.layerOn){
    tog.setAttribute('data-feed-state','off');
    tog.textContent='NONAKTIF';
  }else if(state.loading&&!state.data){
    tog.classList.add('active','feed-loading');
    tog.setAttribute('data-feed-state','loading');
    tog.textContent='MEMUAT';
  }else if(state.err&&!state.data){
    tog.classList.add('active','feed-unavailable');
    tog.setAttribute('data-feed-state','unavailable');
    tog.textContent='TIDAK TERSEDIA';
  }else if(state.err){
    tog.classList.add('active','feed-stale');
    tog.setAttribute('data-feed-state','stale');
    tog.textContent='USANG';
  }else{
    tog.classList.add('active','feed-live');
    tog.setAttribute('data-feed-state','live');
    tog.textContent='LANGSUNG';
  }
}
function renderPanel(){
  var el=ensureRow();
  if(!el)return;
  syncToggleUi(el);
  var stamp=el.querySelector('.df-stamp');
  var list=el.querySelector('.df-list');
  var posts=mergePosts(state.data);
  var rain=Array.isArray(state.data&&state.data.rain)?state.data.rain:[];
  var pumps=Array.isArray(state.data&&state.data.pumps)?state.data.pumps:[];
  var tabBtns=el.querySelectorAll('.df-tab');
  var labels={posts:'Pos Air ('+posts.length+')',rain:'Hujan ('+rain.length+')',pumps:'Pompa ('+pumps.length+')'};
  for(var t=0;t<tabBtns.length;t++){
    var k=tabBtns[t].getAttribute('data-tab');
    tabBtns[t].textContent=labels[k]||k;
    tabBtns[t].setAttribute('aria-selected',k===state.tab?'true':'false');
  }
  if(state.loading&&!state.data){
    stamp.textContent='Memuat data...';
    list.innerHTML='<div class="df-empty">Memuat data sungai dan banjir...</div>';
    return;
  }
  if(state.err&&!state.data){
    stamp.textContent='Data tidak tersedia';
    list.innerHTML='<div class="df-empty">Data tidak tersedia. Coba muat ulang beberapa saat lagi.</div>';
    return;
  }
  if(!state.data){
    stamp.textContent='Siap memuat';
    list.innerHTML='<div class="df-empty">Klik untuk memuat data terkini.</div>';
    return;
  }
  stamp.textContent=formatWib(state.data.at)+(state.err?' (cache)':'');
  var html='';
  if(state.tab==='posts'){
    var sortedP=posts.slice().sort(function(a,b){
      var ra=(STATUS_META[deriveStatus(a)]||STATUS_META.normal).rank;
      var rb=(STATUS_META[deriveStatus(b)]||STATUS_META.normal).rank;
      if(ra!==rb)return ra-rb;
      return String(a.name||'').localeCompare(String(b.name||''));
    });
    for(var i=0;i<sortedP.length;i++){
      var p=sortedP[i];
      var st=deriveStatus(p);
      var meta=STATUS_META[st]||STATUS_META.normal;
      var cm=num(p.cm),prev=num(p.prev_cm);
      var trCls='df-trend-eq',trTxt='\u2013';
      if(cm!==null&&prev!==null){
        if(cm>prev){trCls='df-trend-up';trTxt='\u25B2';}
        else if(cm<prev){trCls='df-trend-dn';trTxt='\u25BC';}
      }
      var cmTxt=cm!==null?(Math.round(cm*10)/10)+' cm':'-';
      var sub=[p.river,p.area].filter(Boolean).join(' \u00B7 ');
      var pEntId=PREFIX+'post-'+(p.id||i);
      html+='<button type="button" class="df-row" data-ent-id="'+esc(pEntId)+'" data-lat="'+esc(p.lat)+'" data-lng="'+esc(p.lng)+'">'
        +'<span class="df-main"><div class="df-name">'+esc(p.name||'Pos Air')+'</div><div class="df-sub">'+esc(sub||'Sungai')+'</div></span>'
        +'<span class="df-right"><span>'+esc(cmTxt)+'</span><span class="'+trCls+'">'+trTxt+'</span><span class="df-chip" style="color:'+meta.color+'">'+meta.label+'</span></span>'
        +'</button>';
    }
  }else if(state.tab==='rain'){
    var sortedR=rain.slice().sort(function(a,b){
      var ar=a.raining?1:0,br=b.raining?1:0;
      if(ar!==br)return br-ar;
      var am=num(a.mm_today)||0,bm=num(b.mm_today)||0;
      if(am!==bm)return bm-am;
      return String(a.name||'').localeCompare(String(b.name||''));
    });
    for(var j=0;j<sortedR.length;j++){
      var r=sortedR[j];
      var mm=num(r.mm_today);
      var mmTxt=mm!==null?(Math.round(mm*10)/10)+' mm':'0 mm';
      var wet=Boolean(r.raining)||(mm!==null&&mm>0);
      var rEntId=PREFIX+'rain-'+(r.id||j);
      html+='<button type="button" class="df-row" data-ent-id="'+esc(rEntId)+'" data-lat="'+esc(r.lat)+'" data-lng="'+esc(r.lng)+'">'
        +'<span class="df-main"><div class="df-name">'+esc(r.name||'Pos Hujan')+'</div><div class="df-sub">'+(r.raining?'Sedang hujan':'Curah hujan hari ini')+'</div></span>'
        +'<span class="df-right"><span style="color:'+(wet?'#38bdf8':'#9ca3af')+'">'+esc(mmTxt)+'</span></span>'
        +'</button>';
    }
  }else{
    var sortedM=pumps.slice().sort(function(a,b){
      var ao=num(a.on)||0,bo=num(b.on)||0;
      if(ao!==bo)return bo-ao;
      return String(a.name||'').localeCompare(String(b.name||''));
    });
    for(var k=0;k<sortedM.length;k++){
      var pm=sortedM[k];
      var on=num(pm.on)||0,tot=num(pm.total)||0;
      var col=on>0?'#a855f7':'#9ca3af';
      var mEntId=PREFIX+'pump-'+(pm.id||k);
      html+='<button type="button" class="df-row" data-ent-id="'+esc(mEntId)+'" data-lat="'+esc(pm.lat)+'" data-lng="'+esc(pm.lng)+'">'
        +'<span class="df-main"><div class="df-name">'+esc(pm.name||'Rumah Pompa')+'</div><div class="df-sub">Aktif '+on+' dari '+tot+' unit</div></span>'
        +'<span class="df-right"><span class="df-chip" style="color:'+col+'">'+on+'/'+tot+'</span></span>'
        +'</button>';
    }
  }
  list.innerHTML=html||'<div class="df-empty">Data tidak tersedia</div>';
}
function loadData(){
  if(state.loading)return;
  state.loading=true;
  renderPanel();
  var ctl=('AbortController' in window)?new AbortController():null;
  var killer=ctl?setTimeout(function(){try{ctl.abort();}catch(e){}},15000):null;
  fetch('/damar-data/river-live.json',{cache:'no-store',signal:ctl?ctl.signal:undefined})
    .then(function(res){
      if(!res.ok)throw new Error('HTTP_'+res.status);
      return res.json();
    })
    .then(function(json){
      if(killer)clearTimeout(killer);
      if(!json||typeof json!=='object'||(!Array.isArray(json.posts)&&!Array.isArray(json.rain)&&!Array.isArray(json.pumps))){
        throw new Error('BAD_PAYLOAD');
      }
      state.data=json;
      state.err=false;
      state.loading=false;
      renderPanel();
      if(state.layerOn)syncEntities();
    })
    .catch(function(){
      if(killer)clearTimeout(killer);
      state.err=true;
      state.loading=false;
      renderPanel();
    });
}
function boot(){
  if(window.__damarUnify){
    state.layerOn=window.__damarUnify.getStored(STORE_ID);
    window.__damarUnify.registerResolver(PREFIX,resolveFloodEntity);
  }
  ensureRow();
  renderPanel();
  if(state.layerOn)loadData();
  if(!state.timer)state.timer=setInterval(function(){if(state.open||state.layerOn)loadData();},POLL_MS);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

// Lapisan "Bus TransJakarta" di panel Lapisan Data Mata Dewa: status feed
// posisi dari trafik.live apa adanya (mati berarti mati, tanpa bus gambar
// dari jadwal) + fakta jaringan GTFS statis. Posisi kendaraan hanya
// digambar bila rute data mengembalikan posisi asli.
const DAMAR_BUS_SCRIPT = `<script id="damar-bus">(function(){
var LAYER_ID='damar-bus';
var STORE_ID='bus';
var PREFIX='damar-bus-';
var POLL_MS=60000;
var state={layerOn:true,open:false,data:null,err:false,loading:false,rowEl:null,timer:null,viewerTimer:null,entityMeta:{}};
function esc(s){
  return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function num(v){var n=Number(v);return Number.isFinite(n)?n:null;}
function fmtInt(v){
  var n=num(v);
  if(n===null)return '-';
  return String(Math.round(n)).replace(/\\B(?=(\\d{3})+(?!\\d))/g,'.');
}
function formatWib(iso){
  if(!iso)return 'Data tidak tersedia';
  var d=new Date(iso);
  if(isNaN(d.getTime()))return 'Data tidak tersedia';
  var wib=new Date(d.getTime()+7*3600000);
  var hh=String(wib.getUTCHours()).padStart(2,'0');
  var mm=String(wib.getUTCMinutes()).padStart(2,'0');
  return 'Data per '+hh+':'+mm+' WIB';
}
function fmtCoord(lat,lng){
  var la=num(lat),lo=num(lng);
  if(la===null||lo===null)return '-';
  return la.toFixed(5)+', '+lo.toFixed(5);
}
function getViewer(){
  try{return window.__godsEyeView&&window.__godsEyeView.viewer||null;}catch(e){return null;}
}
function reqRender(v){
  try{
    if(window.__godsEyeView&&typeof window.__godsEyeView.requestRender==='function')window.__godsEyeView.requestRender();
    if(v&&v.scene&&typeof v.scene.requestRender==='function')v.scene.requestRender();
  }catch(e){}
}
function toCartesian(v,lng,lat,h){
  var C3=(window.Cesium&&window.Cesium.Cartesian3)||(v&&v.camera&&v.camera.position&&v.camera.position.constructor);
  if(C3&&typeof C3.fromDegrees==='function')return C3.fromDegrees(lng,lat,h||0);
  var ell=v&&v.scene&&v.scene.globe&&v.scene.globe.ellipsoid;
  if(ell&&typeof ell.cartographicToCartesian==='function'){
    return ell.cartographicToCartesian({longitude:lng*Math.PI/180,latitude:lat*Math.PI/180,height:h||0});
  }
  return null;
}
function toColor(v,hex,alpha){
  var Col=(window.Cesium&&window.Cesium.Color)||(v&&v.scene&&v.scene.backgroundColor&&v.scene.backgroundColor.constructor);
  if(Col&&typeof Col.fromCssColorString==='function'){
    var c=Col.fromCssColorString(hex);
    if(typeof alpha==='number'&&c&&typeof c.withAlpha==='function')return c.withAlpha(alpha);
    return c;
  }
  var s=String(hex||'#ffffff').replace('#','');
  return {red:parseInt(s.slice(0,2),16)/255,green:parseInt(s.slice(2,4),16)/255,blue:parseInt(s.slice(4,6),16)/255,alpha:typeof alpha==='number'?alpha:1};
}
function makeOffset(x,y){
  return (window.Cesium&&window.Cesium.Cartesian2)?new window.Cesium.Cartesian2(x,y):{x:x,y:y};
}
function flyTo(lng,lat){
  if(window.__damarUnify)window.__damarUnify.flyTo(lng,lat,12000);
}
function clearEntities(){
  state.entityMeta={};
  var v=getViewer();
  if(!v||!v.entities)return;
  try{
    v.entities.suspendEvents();
    var vals=v.entities.values||[];
    var ids=[];
    for(var i=0;i<vals.length;i++){
      var id=vals[i]&&vals[i].id;
      if(typeof id==='string'&&id.indexOf(PREFIX)===0)ids.push(id);
    }
    for(var j=0;j<ids.length;j++)v.entities.removeById(ids[j]);
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function syncEntities(){
  if(state.viewerTimer){clearTimeout(state.viewerTimer);state.viewerTimer=null;}
  if(!state.layerOn){clearEntities();return;}
  if(!state.data)return;
  var v=getViewer();
  if(!v||!v.entities){
    state.viewerTimer=setTimeout(syncEntities,1000);
    return;
  }
  clearEntities();
  var vehicles=Array.isArray(state.data.vehicles)?state.data.vehicles:[];
  var outlineDark=toColor(v,'#0a0703',0.9);
  var labelFill=toColor(v,'#fdf3d0',0.95);
  var busCol=toColor(v,'#f2c14e',0.95);
  var pxOff=makeOffset(0,-12);
  try{
    v.entities.suspendEvents();
    for(var i=0;i<vehicles.length;i++){
      var b=vehicles[i];
      var lat=num(b.lat),lng=num(b.lng);
      if(lat===null||lng===null)continue;
      var pos=toCartesian(v,lng,lat,10);
      if(!pos)continue;
      var entId=PREFIX+'veh-'+(b.id||i);
      state.entityMeta[entId]={kind:'vehicle',item:b};
      v.entities.add({
        id:entId,
        name:String(b.label||b.route||'Bus TransJakarta'),
        position:pos,
        point:{pixelSize:9,color:busCol,outlineColor:outlineDark,outlineWidth:1.5,disableDepthTestDistance:0,heightReference:1},
        label:{text:String(b.route||''),font:'11px Inter, sans-serif',fillColor:labelFill,outlineColor:outlineDark,outlineWidth:2,style:2,pixelOffset:pxOff,horizontalOrigin:0,verticalOrigin:1,disableDepthTestDistance:0,heightReference:1}
      });
    }
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function resolveBusEntity(entId){
  var rec=state.entityMeta[entId];
  if(!rec||!rec.item)return null;
  var it=rec.item;
  return {
    badge:'Bus TransJakarta',
    badgeColor:'#f2c14e',
    title:it.label||('Bus '+(it.route||'')),
    subtitle:'Posisi langsung dari feed',
    lat:it.lat,lng:it.lng,flyHeight:12000,
    rows:[
      {k:'Rute',v:String(it.route||'-'),sans:true},
      {k:'Kendaraan',v:String(it.id||'-')},
      {k:'Koordinat',v:fmtCoord(it.lat,it.lng)},
      {k:'Pembaruan',v:formatWib(it.at||(state.data&&state.data.at)),sans:true}
    ]
  };
}
function ensureRow(){
  if(!state.rowEl){
    var el=document.createElement('div');
    el.className='data-toggle-row damar-layer-row';
    el.setAttribute('data-layer-id',LAYER_ID);
    el.setAttribute('data-layer-name','Bus TransJakarta');
    el.setAttribute('data-open','false');
    el.innerHTML=''
      +'<div class="data-toggle-top">'
      +'<div class="data-toggle-left damar-row-trigger" role="button" tabindex="0" aria-expanded="false">'
      +'<span class="data-icon" aria-hidden="true"><span class="damar-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M4 10h16"/><path d="M7 21l1-3"/><path d="M17 21l-1-3"/><circle cx="8" cy="14" r="0.4"/><circle cx="16" cy="14" r="0.4"/></svg></span></span>'
      +'<span class="data-name">Bus TransJakarta</span>'
      +'<span class="damar-exp-chev" aria-hidden="true">\u25BC</span>'
      +'</div>'
      +'<div class="data-toggle-right">'
      +'<span class="data-count data-count-empty">\u2014</span>'
      +'<button type="button" class="data-toggle-btn" data-feed-state="off" aria-pressed="false" title="Aktifkan lapisan Bus TransJakarta">NONAKTIF</button>'
      +'</div>'
      +'</div>'
      +'<div class="data-toggle-meta damar-row-trigger">Status feed posisi \u00B7 trafik.live</div>'
      +'<div class="damar-layer-expand">'
      +'<div class="df-meta"><span class="df-stamp">Siap memuat</span><button type="button" class="df-refresh">Muat ulang</button></div>'
      +'<div class="df-list"></div>'
      +'</div>';
    var tog=el.querySelector('.data-toggle-btn');
    var triggers=el.querySelectorAll('.damar-row-trigger');
    function toggleOpen(){
      state.open=!state.open;
      el.setAttribute('data-open',state.open?'true':'false');
      var lt=el.querySelector('.data-toggle-left');
      if(lt)lt.setAttribute('aria-expanded',state.open?'true':'false');
      if(state.open&&!state.data&&!state.loading)loadData();
      renderPanel();
    }
    for(var i=0;i<triggers.length;i++){
      triggers[i].addEventListener('click',toggleOpen);
      triggers[i].addEventListener('keydown',function(ev){
        if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();toggleOpen();}
      });
    }
    tog.addEventListener('click',function(ev){
      ev.stopPropagation();
      state.layerOn=!state.layerOn;
      if(window.__damarUnify)window.__damarUnify.setStored(STORE_ID,state.layerOn);
      if(state.layerOn){
        if(!state.data&&!state.loading)loadData();
        else syncEntities();
      }else{
        clearEntities();
      }
      renderPanel();
    });
    el.querySelector('.df-refresh').addEventListener('click',function(){loadData();});
    el.querySelector('.df-list').addEventListener('click',function(ev){
      var row=ev.target&&ev.target.closest?ev.target.closest('.df-row'):null;
      if(!row)return;
      var lat=num(row.getAttribute('data-lat'));
      var lng=num(row.getAttribute('data-lng'));
      var entId=row.getAttribute('data-ent-id');
      if(lat!==null&&lng!==null)flyTo(lng,lat);
      if(entId&&window.__damarUnify){
        var det=resolveBusEntity(entId);
        if(det)window.__damarUnify.showCard(det);
      }
    });
    state.rowEl=el;
  }
  if(window.__damarUnify)window.__damarUnify.mountRow(LAYER_ID,state.rowEl);
  return state.rowEl;
}
function syncToggleUi(el){
  var tog=el&&el.querySelector('.data-toggle-btn');
  var cnt=el&&el.querySelector('.data-count');
  var feed=state.data&&state.data.feed;
  if(cnt){
    if(state.data&&feed){
      cnt.textContent=String(feed.buses||0);
      cnt.classList.remove('data-count-empty');
    }else{
      cnt.textContent='\u2014';
      cnt.classList.add('data-count-empty');
    }
  }
  if(!tog)return;
  tog.className='data-toggle-btn';
  tog.setAttribute('aria-pressed',state.layerOn?'true':'false');
  if(!state.layerOn){
    tog.setAttribute('data-feed-state','off');
    tog.textContent='NONAKTIF';
  }else if(state.loading&&!state.data){
    tog.classList.add('active','feed-loading');
    tog.setAttribute('data-feed-state','loading');
    tog.textContent='MEMUAT';
  }else if(state.err&&!state.data){
    tog.classList.add('active','feed-unavailable');
    tog.setAttribute('data-feed-state','unavailable');
    tog.textContent='TIDAK TERSEDIA';
  }else if(feed&&!feed.ok){
    tog.classList.add('active','feed-unavailable');
    tog.setAttribute('data-feed-state','unavailable');
    tog.textContent='FEED MATI';
  }else if(state.err){
    tog.classList.add('active','feed-stale');
    tog.setAttribute('data-feed-state','stale');
    tog.textContent='USANG';
  }else{
    tog.classList.add('active','feed-live');
    tog.setAttribute('data-feed-state','live');
    tog.textContent='LANGSUNG';
  }
}
function renderPanel(){
  var el=ensureRow();
  if(!el)return;
  syncToggleUi(el);
  var stamp=el.querySelector('.df-stamp');
  var list=el.querySelector('.df-list');
  if(state.loading&&!state.data){
    stamp.textContent='Memuat data...';
    list.innerHTML='<div class="df-empty">Memuat status feed bus...</div>';
    return;
  }
  if(state.err&&!state.data){
    stamp.textContent='Data tidak tersedia';
    list.innerHTML='<div class="df-empty">Data tidak tersedia. Coba muat ulang beberapa saat lagi.</div>';
    return;
  }
  if(!state.data){
    stamp.textContent='Siap memuat';
    list.innerHTML='<div class="df-empty">Klik untuk memuat data terkini.</div>';
    return;
  }
  stamp.textContent=formatWib(state.data.at)+(state.err?' (cache)':'');
  var feed=state.data.feed||{};
  var net=state.data.network||null;
  var live=Boolean(feed.ok&&feed.connected);
  var html='';
  html+='<div class="df-row" style="cursor:default">'
    +'<span class="df-main"><div class="df-name">Status feed</div><div class="df-sub">trafik.live \u00B7 mode '+esc(feed.mode||'live')+'</div></span>'
    +'<span class="df-right"><span class="df-chip" style="color:'+(live?'#22c55e':'#f87171')+'">'+(live?'HIDUP':'MATI')+'</span></span>'
    +'</div>';
  html+='<div class="df-row" style="cursor:default">'
    +'<span class="df-main"><div class="df-name">Bus terhubung</div><div class="df-sub">Pesan terakhir: '+esc(feed.lastMsgAt?formatWib(feed.lastMsgAt):'belum ada')+'</div></span>'
    +'<span class="df-right"><span>'+esc(String(feed.buses||0))+'</span></span>'
    +'</div>';
  if(net){
    html+='<div class="df-row" style="cursor:default">'
      +'<span class="df-main"><div class="df-name">Jaringan TransJakarta</div><div class="df-sub">GTFS statis resmi</div></span>'
      +'<span class="df-right"><span>'+esc(fmtInt(net.routes)+' rute')+'</span><span>'+esc(fmtInt(net.stops)+' halte')+'</span></span>'
      +'</div>';
  }
  var vehicles=Array.isArray(state.data.vehicles)?state.data.vehicles:[];
  for(var i=0;i<vehicles.length;i++){
    var b=vehicles[i];
    var entId=PREFIX+'veh-'+(b.id||i);
    html+='<button type="button" class="df-row" data-ent-id="'+esc(entId)+'" data-lat="'+esc(b.lat)+'" data-lng="'+esc(b.lng)+'">'
      +'<span class="df-main"><div class="df-name">'+esc(b.label||('Bus '+(b.route||'')))+'</div><div class="df-sub">'+esc(b.route||'')+'</div></span>'
      +'<span class="df-right"><span class="df-chip" style="color:#22c55e">LIVE</span></span>'
      +'</button>';
  }
  if(!live){
    html+='<div class="df-empty">Feed posisi bus mati di sumbernya, jadi tidak ada bus yang digambar. Situs sumber menampilkan bus dari jadwal; panel ini tidak. Posisi asli tampil otomatis begitu feed hidup.</div>';
  }
  list.innerHTML=html;
}
function loadData(){
  if(state.loading)return;
  state.loading=true;
  renderPanel();
  var ctl=('AbortController' in window)?new AbortController():null;
  var killer=ctl?setTimeout(function(){try{ctl.abort();}catch(e){}},15000):null;
  fetch('/damar-data/bus.json',{cache:'no-store',signal:ctl?ctl.signal:undefined})
    .then(function(res){
      if(!res.ok)throw new Error('HTTP_'+res.status);
      return res.json();
    })
    .then(function(json){
      if(killer)clearTimeout(killer);
      if(!json||typeof json!=='object'||!json.feed||typeof json.feed!=='object'){
        throw new Error('BAD_PAYLOAD');
      }
      state.data=json;
      state.err=false;
      state.loading=false;
      renderPanel();
      if(state.layerOn)syncEntities();
    })
    .catch(function(){
      if(killer)clearTimeout(killer);
      state.err=true;
      state.loading=false;
      renderPanel();
    });
}
function boot(){
  if(window.__damarUnify){
    state.layerOn=window.__damarUnify.getStored(STORE_ID);
    window.__damarUnify.registerResolver(PREFIX,resolveBusEntity);
  }
  ensureRow();
  renderPanel();
  if(state.layerOn)loadData();
  if(!state.timer)state.timer=setInterval(function(){if(state.open||state.layerOn)loadData();},POLL_MS);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

// Lapisan "Kereta" terpadu di panel Lapisan Data Mata Dewa: jaringan rel
// Jabodetabek (GAPEKA 2026) dari /damar-data/rail.json + polyline jalur &
// stasiun (damar-rail-*) + kereta berjalan dari jadwal (damar-train-*).
const DAMAR_RAIL_SCRIPT = `<script id="damar-rail">(function(){
var LAYER_ID='damar-rail';
var STORE_ID='rail';
var PREFIX='damar-rail-';
var TRAIN_PREFIX='damar-train-';
var TRAIN_TICK_MS=5000;
var MAX_ACTIVE_TRAINS=120;
var SYSTEMS=[
  {id:'krl',name:'KRL Commuter Line'},
  {id:'mrt',name:'MRT Jakarta'},
  {id:'jbdb',name:'LRT Jabodebek'},
  {id:'lrtj',name:'LRT Jakarta'},
  {id:'bandara',name:'KA Bandara Soekarno-Hatta'},
  {id:'kai',name:'KA Antarkota'}
];
var DAY_LABEL={0:'Setiap hari',1:'Senin\u2013Jumat',2:'Sabtu\u2013Minggu'};
var DAY_SHORT={0:'',1:'Sen\u2013Jum',2:'Sab\u2013Min'};
var state={
  open:false,layerOn:false,
  tab:'lines',query:'',
  data:null,err:false,loading:false,
  enabledLines:{},
  selectedStation:null,
  selectedTrainIdx:null,
  stationMap:{},
  departuresByStation:{},
  trackByPair:{},
  activeTrainMap:{},
  activeTrainCount:0,
  viewerTimer:null,
  trainTimer:null,
  rowEl:null
};

function esc(s){
  return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function num(v){var n=Number(v);return Number.isFinite(n)?n:null;}
function fmtCoord(lat,lng){
  var la=num(lat),lo=num(lng);
  if(la===null||lo===null)return '-';
  return la.toFixed(5)+', '+lo.toFixed(5);
}
function pairKey(a,b){return a<b?a+'/'+b:b+'/'+a;}
function getViewer(){
  try{return window.__godsEyeView&&window.__godsEyeView.viewer||null;}catch(e){return null;}
}
function reqRender(v){
  try{
    if(window.__godsEyeView&&typeof window.__godsEyeView.requestRender==='function')window.__godsEyeView.requestRender();
    if(v&&v.scene&&typeof v.scene.requestRender==='function')v.scene.requestRender();
  }catch(e){}
}
function toCartesian(v,lng,lat,h){
  var C3=(window.Cesium&&window.Cesium.Cartesian3)||(v&&v.camera&&v.camera.position&&v.camera.position.constructor);
  if(C3&&typeof C3.fromDegrees==='function')return C3.fromDegrees(lng,lat,h||0);
  var ell=v&&v.scene&&v.scene.globe&&v.scene.globe.ellipsoid;
  if(ell&&typeof ell.cartographicToCartesian==='function'){
    return ell.cartographicToCartesian({longitude:lng*Math.PI/180,latitude:lat*Math.PI/180,height:h||0});
  }
  return null;
}
function toColor(v,hex,alpha){
  var Col=(window.Cesium&&window.Cesium.Color)||(v&&v.scene&&v.scene.backgroundColor&&v.scene.backgroundColor.constructor);
  if(Col&&typeof Col.fromCssColorString==='function'){
    var c=Col.fromCssColorString(hex);
    if(typeof alpha==='number'&&c&&typeof c.withAlpha==='function')return c.withAlpha(alpha);
    return c;
  }
  var s=String(hex||'#ffffff').replace('#','');
  return {red:parseInt(s.slice(0,2),16)/255,green:parseInt(s.slice(2,4),16)/255,blue:parseInt(s.slice(4,6),16)/255,alpha:typeof alpha==='number'?alpha:1};
}
function makeOffset(x,y){
  return (window.Cesium&&window.Cesium.Cartesian2)?new window.Cesium.Cartesian2(x,y):{x:x,y:y};
}
function makeDistCond(near,far){
  return (window.Cesium&&window.Cesium.DistanceDisplayCondition)?new window.Cesium.DistanceDisplayCondition(near,far):undefined;
}
function flyTo(lng,lat,height){
  if(window.__damarUnify)window.__damarUnify.flyTo(lng,lat,height||8000);
}
function clearEntities(onlyPrefix){
  var v=getViewer();
  if(!v||!v.entities)return;
  var pfx=onlyPrefix||PREFIX;
  try{
    v.entities.suspendEvents();
    var vals=v.entities.values||[];
    var ids=[];
    for(var i=0;i<vals.length;i++){
      var id=vals[i]&&vals[i].id;
      if(typeof id==='string'&&id.indexOf(pfx)===0)ids.push(id);
    }
    for(var j=0;j<ids.length;j++)v.entities.removeById(ids[j]);
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function stopTrainTimer(){
  if(state.trainTimer){clearInterval(state.trainTimer);state.trainTimer=null;}
}
function startTrainTimer(){
  stopTrainTimer();
  state.trainTimer=setInterval(function(){
    if(state.layerOn&&state.data)syncTrains();
  },TRAIN_TICK_MS);
}
function indexData(d){
  state.stationMap={};
  state.departuresByStation={};
  state.trackByPair={};
  var lines=Array.isArray(d.lines)?d.lines:[];
  for(var li=0;li<lines.length;li++){
    if(state.enabledLines[li]===undefined)state.enabledLines[li]=true;
  }
  var stations=Array.isArray(d.stations)?d.stations:[];
  for(var si=0;si<stations.length;si++){
    state.stationMap[stations[si].code]=stations[si];
  }
  var tracks=Array.isArray(d.tracks)?d.tracks:[];
  for(var ti=0;ti<tracks.length;ti++){
    var trk=tracks[ti];
    var k=pairKey(trk.from,trk.to);
    if(!state.trackByPair[k])state.trackByPair[k]=trk;
  }
  var trains=Array.isArray(d.trains)?d.trains:[];
  for(var i=0;i<trains.length;i++){
    var t=trains[i];
    var stops=Array.isArray(t.stops)?t.stops:[];
    for(var j=0;j<stops.length-1;j++){
      var sp=stops[j];
      if(!sp||sp.pass)continue;
      if(!state.departuresByStation[sp.code])state.departuresByStation[sp.code]=[];
      state.departuresByStation[sp.code].push({trainIdx:i,stopIdx:j,time:sp.time,sec:Number(sp.sec)||0});
    }
  }
  for(var code in state.departuresByStation){
    state.departuresByStation[code].sort(function(a,b){
      if(a.sec!==b.sec)return a.sec-b.sec;
      var ta=trains[a.trainIdx],tb=trains[b.trainIdx];
      return String(ta&&ta.no||'').localeCompare(String(tb&&tb.no||''));
    });
  }
}
function getWibClock(nowMs){
  var wib=new Date((nowMs||Date.now())+7*3600000);
  var sec=wib.getUTCHours()*3600+wib.getUTCMinutes()*60+wib.getUTCSeconds();
  var day=wib.getUTCDay();
  var prev=(day+6)%7;
  return {sec:sec,isWkndToday:(day===0||day===6),isWkndYest:(prev===0||prev===6)};
}
function dayMatches(days,isWknd){
  if(days===1&&isWknd)return false;
  if(days===2&&!isWknd)return false;
  return true;
}
function interpPolyline(pts,frac){
  if(!pts||!pts.length)return null;
  if(pts.length===1||frac<=0)return [pts[0][0],pts[0][1]];
  if(frac>=1)return [pts[pts.length-1][0],pts[pts.length-1][1]];
  var lens=[];
  var total=0;
  for(var i=1;i<pts.length;i++){
    var dLat=pts[i][0]-pts[i-1][0];
    var midLat=(pts[i][0]+pts[i-1][0])*0.5*Math.PI/180;
    var dLng=(pts[i][1]-pts[i-1][1])*Math.cos(midLat);
    var segLen=Math.sqrt(dLat*dLat+dLng*dLng);
    lens.push(segLen);
    total+=segLen;
  }
  if(!(total>0))return [pts[0][0],pts[0][1]];
  var target=frac*total;
  var acc=0;
  for(var j=0;j<lens.length;j++){
    var sl=lens[j];
    if(acc+sl>=target||j===lens.length-1){
      var f=sl>0?(target-acc)/sl:0;
      if(f<0)f=0;if(f>1)f=1;
      return [
        pts[j][0]+(pts[j+1][0]-pts[j][0])*f,
        pts[j][1]+(pts[j+1][1]-pts[j][1])*f
      ];
    }
    acc+=sl;
  }
  return [pts[pts.length-1][0],pts[pts.length-1][1]];
}
function computeActiveTrains(nowMs){
  var out=[];
  if(!state.data||!Array.isArray(state.data.trains))return out;
  var clk=getWibClock(nowMs);
  var trains=state.data.trains;
  var lines=state.data.lines||[];
  for(var i=0;i<trains.length;i++){
    var tr=trains[i];
    if(!tr||!state.enabledLines[tr.line])continue;
    var stops=tr.stops;
    if(!Array.isArray(stops)||stops.length<2)continue;
    var s0=Number(stops[0].sec);
    var s1=Number(stops[stops.length-1].sec);
    var evalSec=-1;
    if(dayMatches(tr.days,clk.isWkndToday)&&clk.sec>=s0&&clk.sec<=s1){
      evalSec=clk.sec;
    }else if(dayMatches(tr.days,clk.isWkndYest)&&(clk.sec+86400)>=s0&&(clk.sec+86400)<=s1){
      evalSec=clk.sec+86400;
    }
    if(evalSec<0)continue;
    var segIdx=0;
    for(var k=0;k<stops.length-1;k++){
      if(evalSec>=Number(stops[k].sec)&&evalSec<=Number(stops[k+1].sec)){
        segIdx=k;
        break;
      }
    }
    var prevSp=stops[segIdx];
    var nextSp=stops[segIdx+1]||prevSp;
    var dt=Number(nextSp.sec)-Number(prevSp.sec);
    var frac=dt>0?(evalSec-Number(prevSp.sec))/dt:0;
    if(frac<0)frac=0;if(frac>1)frac=1;
    var latLng=null;
    var seg=state.trackByPair[pairKey(prevSp.code,nextSp.code)];
    if(seg&&Array.isArray(seg.points)&&seg.points.length>=2){
      var pts=seg.from===prevSp.code?seg.points:seg.points.slice().reverse();
      latLng=interpPolyline(pts,frac);
    }
    if(!latLng){
      var sa=state.stationMap[prevSp.code],sb=state.stationMap[nextSp.code];
      if(!sa&&!sb)continue;
      if(sa&&sb){
        latLng=[sa.lat+(sb.lat-sa.lat)*frac,sa.lng+(sb.lng-sa.lng)*frac];
      }else{
        var only=sa||sb;
        latLng=[only.lat,only.lng];
      }
    }
    var ln=lines[tr.line]||{};
    var firstSt=state.stationMap[stops[0].code];
    var fromName=firstSt?firstSt.name:stops[0].code;
    var prevSt=state.stationMap[prevSp.code];
    var nextSt=state.stationMap[nextSp.code];
    out.push({
      entId:TRAIN_PREFIX+i+'-'+String(tr.no||''),
      trainIdx:i,
      no:tr.no,
      name:tr.name||'',
      lineName:ln.name||'',
      lineCode:ln.code||ln.id||'',
      color:ln.color||'#f2c14e',
      from:fromName,
      to:tr.to||'',
      route:tr.route||'',
      prevStopName:prevSt?prevSt.name:prevSp.code,
      prevStopCode:prevSp.code,
      prevStopTime:prevSp.time,
      nextStopName:nextSt?nextSt.name:nextSp.code,
      nextStopCode:nextSp.code,
      nextStopTime:nextSp.time,
      lat:latLng[0],
      lng:latLng[1]
    });
    if(out.length>=MAX_ACTIVE_TRAINS)break;
  }
  return out;
}
function syncTrains(){
  if(!state.layerOn||!state.data){
    state.activeTrainMap={};
    state.activeTrainCount=0;
    clearEntities(TRAIN_PREFIX);
    syncToggleUi(state.rowEl);
    return;
  }
  var v=getViewer();
  if(!v||!v.entities)return;
  var active=computeActiveTrains(Date.now());
  var nextMap={};
  var whiteOut=toColor(v,'#ffffff',0.95);
  var lblFill=toColor(v,'#fdf3d0',0.98);
  var darkOut=toColor(v,'#0a0703',0.95);
  var pxOff=makeOffset(0,-13);
  var distCond=makeDistCond(0,90000);
  try{
    v.entities.suspendEvents();
    for(var i=0;i<active.length;i++){
      var a=active[i];
      nextMap[a.entId]=a;
      var pos=toCartesian(v,a.lng,a.lat,45);
      if(!pos)continue;
      var existing=v.entities.getById(a.entId);
      if(existing){
        existing.position=pos;
      }else{
        var lblCfg={text:String(a.no||''),font:'bold 10px "JetBrains Mono", monospace',fillColor:lblFill,outlineColor:darkOut,outlineWidth:2.5,style:2,pixelOffset:pxOff,horizontalOrigin:0,verticalOrigin:1,disableDepthTestDistance:0,heightReference:1};
        if(distCond)lblCfg.distanceDisplayCondition=distCond;
        v.entities.add({
          id:a.entId,
          name:(a.name?(a.name+' ('+a.no+')'):('KA '+a.no)),
          position:pos,
          point:{pixelSize:9,color:toColor(v,a.color,0.98),outlineColor:whiteOut,outlineWidth:2,disableDepthTestDistance:0,heightReference:1},
          label:lblCfg
        });
      }
    }
    var vals=v.entities.values||[];
    var toRemove=[];
    for(var j=0;j<vals.length;j++){
      var id=vals[j]&&vals[j].id;
      if(typeof id==='string'&&id.indexOf(TRAIN_PREFIX)===0&&!nextMap[id])toRemove.push(id);
    }
    for(var r=0;r<toRemove.length;r++)v.entities.removeById(toRemove[r]);
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
  state.activeTrainMap=nextMap;
  state.activeTrainCount=active.length;
  syncToggleUi(state.rowEl);
  var activeBadge=state.rowEl&&state.rowEl.querySelector('.dr-active-count');
  if(activeBadge)activeBadge.textContent='Kereta aktif saat ini (perkiraan jadwal): '+state.activeTrainCount+' KA';
}
function resolveRailEntity(entId){
  if(!state.data)return null;
  if(entId.indexOf(PREFIX+'st-')===0){
    var code=entId.slice((PREFIX+'st-').length);
    var st=state.stationMap[code];
    if(!st)return null;
    var lines=state.data.lines||[];
    var trains=state.data.trains||[];
    var chips='';
    var sLines=Array.isArray(st.lines)?st.lines:[];
    for(var c=0;c<sLines.length;c++){
      var ln=lines[sLines[c]];
      if(ln)chips+='<span class="ddc-chip" style="background:'+esc(ln.color||'#f2c14e')+'">'+esc(ln.name||ln.code||ln.id)+'</span>';
    }
    var clk=getWibClock(Date.now());
    var deps=state.departuresByStation[code]||[];
    var upcoming=[];
    for(var d=0;d<deps.length;d++){
      var dep=deps[d];
      var dtr=trains[dep.trainIdx];
      if(!dtr||!dayMatches(dtr.days,clk.isWkndToday))continue;
      if(dep.sec>=clk.sec){
        upcoming.push({dep:dep,tr:dtr});
        if(upcoming.length>=5)break;
      }
    }
    if(!upcoming.length&&deps.length){
      for(var d2=0;d2<Math.min(5,deps.length);d2++){
        var dep2=deps[d2];
        var dtr2=trains[dep2.trainIdx];
        if(dtr2)upcoming.push({dep:dep2,tr:dtr2});
      }
    }
    var depHtml='';
    for(var u=0;u<upcoming.length;u++){
      var it=upcoming[u];
      var lbl=it.tr.name?(it.tr.name+' ('+it.tr.no+')'):('KA '+it.tr.no);
      depHtml+='<div class="ddc-dep-row"><span class="ddc-dep-main">'+esc(lbl)+' \u2192 '+esc(it.tr.to||'-')+'</span><span class="ddc-dep-time">'+esc(it.dep.time)+'</span></div>';
    }
    var extra=(chips?'<div class="ddc-chips">'+chips+'</div>':'')
      +'<div class="ddc-sec-title">Keberangkatan Terdekat (WIB)</div>'
      +(depHtml?'<div class="ddc-dep-list">'+depHtml+'</div>':'<div class="ddc-sub">Tidak ada jadwal keberangkatan tersisa.</div>');
    return {
      badge:'Stasiun \u00B7 '+st.code,
      badgeColor:'#f2c14e',
      title:st.name||'Stasiun',
      subtitle:'Kode stasiun: '+st.code,
      lat:st.lat,lng:st.lng,flyHeight:8000,
      rows:[
        {k:'Kode',v:st.code},
        {k:'Jumlah Jalur',v:String(sLines.length)},
        {k:'Koordinat',v:fmtCoord(st.lat,st.lng)}
      ],
      extraHtml:extra
    };
  }
  return null;
}
function resolveTrainEntity(entId){
  var a=state.activeTrainMap[entId];
  if(!a)return null;
  var title=a.name?(a.name+' (KA '+a.no+')'):('KA '+a.no);
  return {
    badge:(a.lineCode?a.lineCode+' \u00B7 ':'')+'Kereta Berjalan',
    badgeColor:a.color||'#f2c14e',
    title:title,
    subtitle:a.lineName||a.route||'Jadwal GAPEKA 2026',
    lat:a.lat,lng:a.lng,flyHeight:10000,
    rows:[
      {k:'Nomor KA',v:String(a.no||'-')},
      {k:'Relasi',v:a.from+' \u2192 '+a.to,sans:true},
      {k:'Stasiun Terakhir',v:a.prevStopName+' ('+a.prevStopTime+')',sans:true},
      {k:'Stasiun Berikutnya',v:a.nextStopName+' ('+a.nextStopTime+')',sans:true},
      {k:'Koordinat Perkiraan',v:fmtCoord(a.lat,a.lng)}
    ],
    notice:'Posisi kereta diperkirakan dari jadwal GAPEKA 2026, bukan pelacakan GPS langsung.'
  };
}
function syncHighlight(){
  clearEntities(PREFIX+'hl-');
  if(!state.layerOn||!state.data||state.selectedTrainIdx===null)return;
  var v=getViewer();
  if(!v||!v.entities)return;
  var tr=state.data.trains&&state.data.trains[state.selectedTrainIdx];
  if(!tr||!Array.isArray(tr.stops)||tr.stops.length<2)return;
  var posList=[];
  for(var i=1;i<tr.stops.length;i++){
    var a=tr.stops[i-1].code,b=tr.stops[i].code;
    var seg=state.trackByPair[pairKey(a,b)];
    if(seg&&Array.isArray(seg.points)&&seg.points.length){
      var pts=seg.from===a?seg.points:seg.points.slice().reverse();
      for(var p=0;p<pts.length;p++){
        var c=toCartesian(v,pts[p][1],pts[p][0],40);
        if(c)posList.push(c);
      }
    }else{
      var sa=state.stationMap[a],sb=state.stationMap[b];
      if(sa){var ca=toCartesian(v,sa.lng,sa.lat,40);if(ca)posList.push(ca);}
      if(sb){var cb=toCartesian(v,sb.lng,sb.lat,40);if(cb)posList.push(cb);}
    }
  }
  if(posList.length<2)return;
  try{
    v.entities.suspendEvents();
    v.entities.add({
      id:PREFIX+'hl-route',
      name:'Rute '+(tr.name?tr.name+' ('+tr.no+')':tr.no),
      polyline:{positions:posList,width:5,clampToGround:true,arcType:1,material:toColor(v,'#f2c14e',0.98)}
    });
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function syncEntities(){
  if(state.viewerTimer){clearTimeout(state.viewerTimer);state.viewerTimer=null;}
  if(!state.layerOn){
    stopTrainTimer();
    clearEntities(PREFIX);
    clearEntities(TRAIN_PREFIX);
    state.activeTrainMap={};
    state.activeTrainCount=0;
    return;
  }
  if(!state.data)return;
  var v=getViewer();
  if(!v||!v.entities){
    state.viewerTimer=setTimeout(syncEntities,1000);
    return;
  }
  clearEntities(PREFIX);
  var lines=Array.isArray(state.data.lines)?state.data.lines:[];
  var tracks=Array.isArray(state.data.tracks)?state.data.tracks:[];
  var stations=Array.isArray(state.data.stations)?state.data.stations:[];
  var stFill=toColor(v,'#fdf3d0',0.96);
  var stOutline=toColor(v,'#f2c14e',0.95);
  var darkOutline=toColor(v,'#0a0703',0.92);
  var lblFill=toColor(v,'#fdf3d0',0.95);
  var pxOff=makeOffset(0,-10);
  var distCond=makeDistCond(0,65000);
  try{
    v.entities.suspendEvents();
    for(var ti=0;ti<tracks.length;ti++){
      var trk=tracks[ti];
      var trkLines=Array.isArray(trk.lines)?trk.lines:[];
      var activeLineIdx=-1;
      for(var li=0;li<trkLines.length;li++){
        if(state.enabledLines[trkLines[li]]){activeLineIdx=trkLines[li];break;}
      }
      if(activeLineIdx<0)continue;
      var pts=Array.isArray(trk.points)?trk.points:[];
      if(pts.length<2)continue;
      var cPts=[];
      for(var p=0;p<pts.length;p++){
        var cp=toCartesian(v,pts[p][1],pts[p][0],15);
        if(cp)cPts.push(cp);
      }
      if(cPts.length<2)continue;
      var lineObj=lines[activeLineIdx];
      var colHex=(lineObj&&lineObj.color)||'#f2c14e';
      v.entities.add({
        id:PREFIX+'trk-'+ti,
        name:(lineObj&&lineObj.name)||'Jalur Kereta',
        polyline:{positions:cPts,width:3,clampToGround:true,arcType:1,material:toColor(v,colHex,0.92)}
      });
    }
    for(var si=0;si<stations.length;si++){
      var st=stations[si];
      var sLines=Array.isArray(st.lines)?st.lines:[];
      var visible=false;
      for(var k=0;k<sLines.length;k++){
        if(state.enabledLines[sLines[k]]){visible=true;break;}
      }
      if(!visible)continue;
      var pos=toCartesian(v,st.lng,st.lat,25);
      if(!pos)continue;
      var lblCfg={text:String(st.name||''),font:'10.5px Inter, sans-serif',fillColor:lblFill,outlineColor:darkOutline,outlineWidth:2,style:2,pixelOffset:pxOff,horizontalOrigin:0,verticalOrigin:1,disableDepthTestDistance:0,heightReference:1};
      if(distCond)lblCfg.distanceDisplayCondition=distCond;
      v.entities.add({
        id:PREFIX+'st-'+st.code,
        name:String(st.name||'Stasiun'),
        position:pos,
        point:{pixelSize:6,color:stFill,outlineColor:stOutline,outlineWidth:1.5,disableDepthTestDistance:0,heightReference:1},
        label:lblCfg
      });
    }
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
  if(state.selectedTrainIdx!==null)syncHighlight();
  syncTrains();
  startTrainTimer();
}
function selectStation(code){
  var st=state.stationMap[code];
  if(!st)return;
  state.selectedStation=code;
  state.selectedTrainIdx=null;
  clearEntities(PREFIX+'hl-');
  flyTo(st.lng,st.lat,8000);
  if(window.__damarUnify){
    var det=resolveRailEntity(PREFIX+'st-'+code);
    if(det)window.__damarUnify.showCard(det);
  }
  renderPanel();
}
function injectStyle(){
  if(document.getElementById('damar-rail-style'))return;
  var st=document.createElement('style');
  st.id='damar-rail-style';
  st.textContent=''
    +'.dr-notice{padding:5px 7px;font-size:10px;color:#f7dc8a;background:rgba(242,193,78,.09);border:1px solid rgba(242,193,78,.18);border-radius:6px;line-height:1.35;margin-bottom:5px}'
    +'.dr-active-count{font-size:10px;color:rgba(253,243,208,.78);padding:0 2px 5px;font-family:"JetBrains Mono",monospace}'
    +'.dr-slot{display:flex;flex-direction:column;min-height:0}'
    +'.dr-tabs{display:grid;grid-template-columns:repeat(2,1fr);gap:4px;padding:0 2px 5px;border-bottom:1px solid rgba(242,193,78,.1)}'
    +'.dr-tab{background:rgba(255,255,255,.03);border:1px solid rgba(242,193,78,.15);color:rgba(253,243,208,.75);border-radius:6px;padding:4px 4px;font-size:10.5px;font-weight:500;cursor:pointer;text-align:center}'
    +'.dr-tab[aria-selected="true"]{background:rgba(242,193,78,.18);border-color:#f2c14e;color:#fdf3d0;font-weight:600}'
    +'.dr-search{padding:5px 2px;border-bottom:1px solid rgba(242,193,78,.1)}'
    +'.dr-search input{width:100%;box-sizing:border-box;background:rgba(255,255,255,.05);border:1px solid rgba(242,193,78,.22);border-radius:6px;padding:4px 8px;color:#fdf3d0;font-size:11px;outline:none}'
    +'.dr-search input:focus{border-color:#f2c14e}'
    +'.dr-content{overflow-y:auto;overscroll-behavior:contain;max-height:min(34vh,260px);min-height:0;padding:5px 2px 4px;display:flex;flex-direction:column;gap:4px;scrollbar-width:thin;scrollbar-color:rgba(242,193,78,.45) transparent}'
    +'.dr-grp-title{font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.4px;color:rgba(242,193,78,.82);padding:5px 2px 2px}'
    +'.dr-line-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;border-radius:6px;background:rgba(255,255,255,.025);border:1px solid transparent;cursor:pointer;color:inherit;width:100%;box-sizing:border-box;text-align:left}'
    +'.dr-line-row:hover{background:rgba(242,193,78,.09);border-color:rgba(242,193,78,.24)}'
    +'.dr-line-left{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto}'
    +'.dr-chip{display:inline-block;font-size:9px;font-weight:700;padding:1px 5px;border-radius:999px;color:#fff;flex:none;line-height:1.45;text-shadow:0 1px 2px rgba(0,0,0,.45)}'
    +'.dr-line-name{font-size:11px;color:#fdf3d0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    +'.dr-sw{width:28px;height:15px;border-radius:999px;background:rgba(255,255,255,.15);position:relative;flex:none;transition:background .15s ease}'
    +'.dr-sw::after{content:"";position:absolute;top:2px;left:2px;width:11px;height:11px;border-radius:50%;background:#d6c7a0;transition:transform .15s ease}'
    +'.dr-line-row[aria-pressed="true"] .dr-sw{background:rgba(242,193,78,.65)}'
    +'.dr-line-row[aria-pressed="true"] .dr-sw::after{transform:translateX(13px);background:#fdf3d0}'
    +'.dr-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 6px;border-radius:6px;background:rgba(255,255,255,.025);border:1px solid transparent;cursor:pointer;text-align:left;color:inherit;width:100%;box-sizing:border-box}'
    +'.dr-row:hover{background:rgba(242,193,78,.11);border-color:rgba(242,193,78,.28)}'
    +'.dr-row.dr-cur{background:rgba(242,193,78,.16);border-color:rgba(242,193,78,.45)}'
    +'.dr-main{min-width:0;flex:1 1 auto}'
    +'.dr-name{font-size:11px;font-weight:500;color:#fdf3d0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    +'.dr-sub{font-size:9.5px;color:rgba(253,243,208,.64);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    +'.dr-right{display:flex;align-items:center;gap:4px;flex:none;font-family:"JetBrains Mono",monospace;font-size:10.5px;color:#f2c14e}'
    +'.dr-back-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 2px;border-bottom:1px solid rgba(242,193,78,.12)}'
    +'.dr-back{background:none;border:1px solid rgba(242,193,78,.28);color:#f2c14e;border-radius:5px;padding:2px 7px;font-size:10px;cursor:pointer}'
    +'.dr-back:hover{background:rgba(242,193,78,.15)}'
    +'.dr-detail-head{padding:5px 2px;border-bottom:1px solid rgba(242,193,78,.12);display:flex;flex-direction:column;gap:4px}'
    +'.dr-chips{display:flex;flex-wrap:wrap;gap:4px}'
    +'.dr-day{font-family:Inter,system-ui,sans-serif;font-size:9px;padding:1px 5px;border-radius:999px;border:1px solid rgba(242,193,78,.35);color:#f7dc8a}'
    +'.dr-empty{padding:12px 8px;text-align:center;color:rgba(253,243,208,.68);font-size:10.5px}';
  (document.head||document.documentElement).appendChild(st);
}
function ensureRow(){
  injectStyle();
  if(!state.rowEl){
    var el=document.createElement('div');
    el.className='data-toggle-row damar-layer-row';
    el.setAttribute('data-layer-id',LAYER_ID);
    el.setAttribute('data-layer-name','Kereta');
    el.setAttribute('data-open','false');
    el.innerHTML=''
      +'<div class="data-toggle-top">'
      +'<div class="data-toggle-left damar-row-trigger" role="button" tabindex="0" aria-expanded="false">'
      +'<span class="data-icon" aria-hidden="true"><span class="damar-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 10h14M8.5 21L12 17l3.5 4"/><circle cx="9" cy="13.5" r=".7"/><circle cx="15" cy="13.5" r=".7"/></svg></span></span>'
      +'<span class="data-name">Kereta</span>'
      +'<span class="damar-exp-chev" aria-hidden="true">\u25BC</span>'
      +'</div>'
      +'<div class="data-toggle-right">'
      +'<span class="data-count data-count-empty">\u2014</span>'
      +'<button type="button" class="data-toggle-btn" data-feed-state="off" aria-pressed="false" title="Aktifkan lapisan Kereta">NONAKTIF</button>'
      +'</div>'
      +'</div>'
      +'<div class="data-toggle-meta damar-row-trigger">Rel &amp; jadwal GAPEKA 2026 \u00B7 trafik.live</div>'
      +'<div class="damar-layer-expand">'
      +'<div class="dr-notice">Posisi kereta diperkirakan dari jadwal GAPEKA 2026, bukan pelacakan GPS langsung.</div>'
      +'<div class="dr-active-count">Kereta aktif saat ini (perkiraan jadwal): -</div>'
      +'<div class="dr-slot"></div>'
      +'</div>';
    var tog=el.querySelector('.data-toggle-btn');
    var triggers=el.querySelectorAll('.damar-row-trigger');
    function toggleOpen(){
      state.open=!state.open;
      el.setAttribute('data-open',state.open?'true':'false');
      var lt=el.querySelector('.data-toggle-left');
      if(lt)lt.setAttribute('aria-expanded',state.open?'true':'false');
      if(state.open&&!state.data&&!state.loading)loadData();
      renderPanel();
    }
    for(var i=0;i<triggers.length;i++){
      triggers[i].addEventListener('click',toggleOpen);
      triggers[i].addEventListener('keydown',function(ev){
        if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();toggleOpen();}
      });
    }
    tog.addEventListener('click',function(ev){
      ev.stopPropagation();
      state.layerOn=!state.layerOn;
      if(window.__damarUnify)window.__damarUnify.setStored(STORE_ID,state.layerOn);
      if(state.layerOn){
        if(!state.data&&!state.loading)loadData();
        else syncEntities();
      }else{
        stopTrainTimer();
        clearEntities(PREFIX);
        clearEntities(TRAIN_PREFIX);
        state.activeTrainMap={};
        state.activeTrainCount=0;
      }
      renderPanel();
    });
    el.querySelector('.dr-slot').addEventListener('click',function(ev){
      var t=ev.target;
      if(!t||!t.closest)return;
      var retry=t.closest('.dr-retry');
      if(retry){loadData();return;}
      var tabBtn=t.closest('.dr-tab');
      if(tabBtn){state.tab=tabBtn.getAttribute('data-tab')||'lines';renderPanel();return;}
      var lineBtn=t.closest('.dr-line-row');
      if(lineBtn){
        var idx=Number(lineBtn.getAttribute('data-line'));
        if(Number.isFinite(idx)){
          state.enabledLines[idx]=!state.enabledLines[idx];
          if(state.layerOn)syncEntities();
          renderPanel();
        }
        return;
      }
      var backSt=t.closest('[data-act="back-list"]');
      if(backSt){
        state.selectedStation=null;
        state.selectedTrainIdx=null;
        clearEntities(PREFIX+'hl-');
        renderPanel();
        return;
      }
      var backTr=t.closest('[data-act="back-station"]');
      if(backTr){
        state.selectedTrainIdx=null;
        clearEntities(PREFIX+'hl-');
        renderPanel();
        return;
      }
      var stRow=t.closest('[data-station]');
      if(stRow){
        var code=stRow.getAttribute('data-station');
        if(code)selectStation(code);
        return;
      }
      var trRow=t.closest('[data-train]');
      if(trRow){
        var tidx=Number(trRow.getAttribute('data-train'));
        if(Number.isFinite(tidx)){
          state.selectedTrainIdx=tidx;
          syncHighlight();
          renderPanel();
        }
        return;
      }
      var stopRow=t.closest('[data-stop-code]');
      if(stopRow){
        var sc=stopRow.getAttribute('data-stop-code');
        var stObj=state.stationMap[sc];
        if(stObj)flyTo(stObj.lng,stObj.lat,8000);
        return;
      }
    });
    el.querySelector('.dr-slot').addEventListener('input',function(ev){
      var inp=ev.target;
      if(inp&&inp.classList&&inp.classList.contains('dr-q')){
        state.query=inp.value||'';
        renderStationListOnly(el);
      }
    });
    state.rowEl=el;
  }
  if(window.__damarUnify)window.__damarUnify.mountRow(LAYER_ID,state.rowEl);
  return state.rowEl;
}
function syncToggleUi(el){
  var tog=el&&el.querySelector('.data-toggle-btn');
  var cnt=el&&el.querySelector('.data-count');
  if(cnt){
    if(state.layerOn&&state.data){
      cnt.textContent=state.activeTrainCount+' KA';
      cnt.classList.remove('data-count-empty');
    }else if(state.data){
      cnt.textContent=String((state.data.stations||[]).length);
      cnt.classList.remove('data-count-empty');
    }else{
      cnt.textContent='\u2014';
      cnt.classList.add('data-count-empty');
    }
  }
  if(!tog)return;
  tog.className='data-toggle-btn';
  tog.setAttribute('aria-pressed',state.layerOn?'true':'false');
  if(!state.layerOn){
    tog.setAttribute('data-feed-state','off');
    tog.textContent='NONAKTIF';
  }else if(state.loading&&!state.data){
    tog.classList.add('active','feed-loading');
    tog.setAttribute('data-feed-state','loading');
    tog.textContent='MEMUAT';
  }else if(state.err&&!state.data){
    tog.classList.add('active','feed-unavailable');
    tog.setAttribute('data-feed-state','unavailable');
    tog.textContent='TIDAK TERSEDIA';
  }else{
    tog.classList.add('active');
    tog.setAttribute('data-feed-state','on');
    tog.textContent='AKTIF';
  }
}
function buildStationRowsHtml(){
  var stations=Array.isArray(state.data&&state.data.stations)?state.data.stations:[];
  var lines=Array.isArray(state.data&&state.data.lines)?state.data.lines:[];
  var q=String(state.query||'').trim().toLowerCase();
  var sorted=stations.slice().sort(function(a,b){return String(a.name||'').localeCompare(String(b.name||''));});
  var html='';
  for(var i=0;i<sorted.length;i++){
    var st=sorted[i];
    if(q&&st.name.toLowerCase().indexOf(q)<0&&st.code.toLowerCase().indexOf(q)<0)continue;
    var chips='';
    var sLines=Array.isArray(st.lines)?st.lines:[];
    for(var j=0;j<sLines.length;j++){
      var ln=lines[sLines[j]];
      if(!ln)continue;
      chips+='<span class="dr-chip" style="background:'+esc(ln.color)+'">'+esc(ln.code||ln.id)+'</span>';
    }
    html+='<button type="button" class="dr-row" data-station="'+esc(st.code)+'">'
      +'<span class="dr-main"><div class="dr-name">'+esc(st.name)+'</div><div class="dr-sub">'+esc(st.code)+'</div></span>'
      +'<span class="dr-right">'+chips+'</span>'
      +'</button>';
  }
  return html||'<div class="dr-empty">Stasiun tidak ditemukan</div>';
}
function renderStationListOnly(el){
  var box=el&&el.querySelector('.dr-st-list');
  if(box)box.innerHTML=buildStationRowsHtml();
}
function renderPanel(){
  var el=ensureRow();
  if(!el)return;
  syncToggleUi(el);
  var activeBadge=el.querySelector('.dr-active-count');
  if(activeBadge){
    activeBadge.textContent=state.data?('Kereta aktif saat ini (perkiraan jadwal): '+(state.layerOn?state.activeTrainCount:computeActiveTrains(Date.now()).length)+' KA'):'Kereta aktif saat ini (perkiraan jadwal): -';
  }
  var slot=el.querySelector('.dr-slot');
  if(!slot)return;
  if(state.loading&&!state.data){
    slot.innerHTML='<div class="dr-empty">Memuat data jaringan kereta...</div>';
    return;
  }
  if(state.err&&!state.data){
    slot.innerHTML='<div class="dr-empty">Data kereta tidak tersedia. <button type="button" class="dr-back dr-retry" style="margin-left:6px">Muat ulang</button></div>';
    return;
  }
  if(!state.data){
    slot.innerHTML='<div class="dr-empty">Klik untuk memuat jadwal kereta.</div>';
    return;
  }
  var lines=state.data.lines||[];
  var stations=state.data.stations||[];
  var trains=state.data.trains||[];

  if(state.selectedTrainIdx!==null&&trains[state.selectedTrainIdx]){
    var tr=trains[state.selectedTrainIdx];
    var ln=lines[tr.line]||{};
    var titleTxt=tr.name?(tr.name+' ('+tr.no+')'):('KA '+tr.no);
    var dayTxt=DAY_LABEL[tr.days]||DAY_LABEL[0];
    var stopsHtml='';
    var stops=Array.isArray(tr.stops)?tr.stops:[];
    for(var s=0;s<stops.length;s++){
      var sp=stops[s];
      var stObj=state.stationMap[sp.code];
      var cur=sp.code===state.selectedStation?' dr-cur':'';
      stopsHtml+='<button type="button" class="dr-row'+cur+'" data-stop-code="'+esc(sp.code)+'">'
        +'<span class="dr-main"><div class="dr-name">'+esc(stObj?stObj.name:sp.code)+'</div><div class="dr-sub">'+esc(sp.code)+(sp.pass?' \u00B7 Melintas':'')+'</div></span>'
        +'<span class="dr-right">'+esc(sp.time)+'</span>'
        +'</button>';
    }
    slot.innerHTML=''
      +'<div class="dr-back-bar"><button type="button" class="dr-back" data-act="back-station">\u2190 Keberangkatan</button><span class="dr-day">'+esc(dayTxt)+'</span></div>'
      +'<div class="dr-detail-head">'
      +'<div style="display:flex;align-items:center;gap:6px"><span class="dr-chip" style="background:'+esc(ln.color||'#f2c14e')+'">'+esc(ln.code||ln.id||'')+'</span><strong style="font-size:11.5px">'+esc(titleTxt)+'</strong></div>'
      +'<div class="dr-sub">Tujuan '+esc(tr.to)+(tr.via?' \u00B7 via '+esc(tr.via):'')+'</div>'
      +'</div>'
      +'<div class="dr-content">'+stopsHtml+'</div>';
    return;
  }

  if(state.selectedStation&&state.stationMap[state.selectedStation]){
    var curSt=state.stationMap[state.selectedStation];
    var stChips='';
    for(var c=0;c<curSt.lines.length;c++){
      var cl=lines[curSt.lines[c]];
      if(cl)stChips+='<span class="dr-chip" style="background:'+esc(cl.color)+'">'+esc(cl.name)+'</span>';
    }
    var deps=state.departuresByStation[curSt.code]||[];
    var depsHtml='';
    for(var d=0;d<deps.length;d++){
      var dep=deps[d];
      var dtr=trains[dep.trainIdx];
      if(!dtr)continue;
      var dln=lines[dtr.line]||{};
      var dNo=dtr.name?(dtr.name+' ('+dtr.no+')'):dtr.no;
      var dDay=DAY_SHORT[dtr.days]||'';
      depsHtml+='<button type="button" class="dr-row" data-train="'+dep.trainIdx+'">'
        +'<span class="dr-main"><div class="dr-name"><span class="dr-chip" style="background:'+esc(dln.color||'#f2c14e')+';margin-right:5px">'+esc(dln.code||dln.id||'')+'</span>'+esc(dNo)+' \u2192 '+esc(dtr.to)+'</div>'
        +'<div class="dr-sub">'+esc(dtr.route||dln.name||'')+(dDay?' \u00B7 '+esc(dDay):'')+'</div></span>'
        +'<span class="dr-right">'+esc(dep.time)+'</span>'
        +'</button>';
    }
    slot.innerHTML=''
      +'<div class="dr-back-bar"><button type="button" class="dr-back" data-act="back-list">\u2190 Daftar</button><span class="dr-sub">'+deps.length+' keberangkatan</span></div>'
      +'<div class="dr-detail-head">'
      +'<div style="font-weight:600;font-size:12px;color:#fdf3d0">'+esc(curSt.name)+' <span style="color:rgba(253,243,208,.55);font-weight:400">('+esc(curSt.code)+')</span></div>'
      +'<div class="dr-chips">'+stChips+'</div>'
      +'</div>'
      +'<div class="dr-content">'+(depsHtml||'<div class="dr-empty">Tidak ada keberangkatan terjadwal dari stasiun ini.</div>')+'</div>';
    return;
  }

  var tabsHtml='<div class="dr-tabs" role="tablist">'
    +'<button type="button" class="dr-tab" data-tab="lines" role="tab" aria-selected="'+(state.tab==='lines'?'true':'false')+'">Jalur ('+lines.length+')</button>'
    +'<button type="button" class="dr-tab" data-tab="stations" role="tab" aria-selected="'+(state.tab==='stations'?'true':'false')+'">Stasiun ('+stations.length+')</button>'
    +'</div>';
  if(state.tab==='lines'){
    var grpHtml='';
    for(var g=0;g<SYSTEMS.length;g++){
      var sys=SYSTEMS[g];
      var sysRows='';
      for(var li=0;li<lines.length;li++){
        var l=lines[li];
        if(l.system!==sys.id)continue;
        var on=Boolean(state.enabledLines[li]);
        sysRows+='<button type="button" class="dr-line-row" data-line="'+li+'" aria-pressed="'+(on?'true':'false')+'">'
          +'<span class="dr-line-left"><span class="dr-chip" style="background:'+esc(l.color)+'">'+esc(l.code||l.id)+'</span><span class="dr-line-name">'+esc(l.name)+'</span></span>'
          +'<span class="dr-sw" aria-hidden="true"></span>'
          +'</button>';
      }
      if(sysRows){
        grpHtml+='<div class="dr-grp-title">'+esc(sys.name)+'</div>'+sysRows;
      }
    }
    slot.innerHTML=tabsHtml+'<div class="dr-content">'+grpHtml+'</div>';
  }else{
    slot.innerHTML=tabsHtml
      +'<div class="dr-search"><input type="search" class="dr-q" placeholder="Cari stasiun (nama/kode)..." value="'+esc(state.query)+'"></div>'
      +'<div class="dr-content dr-st-list">'+buildStationRowsHtml()+'</div>';
  }
}
function loadData(){
  if(state.loading)return;
  state.loading=true;
  renderPanel();
  var ctl=('AbortController' in window)?new AbortController():null;
  var killer=ctl?setTimeout(function(){try{ctl.abort();}catch(e){}},15000):null;
  fetch('/damar-data/rail.json',{cache:'no-store',signal:ctl?ctl.signal:undefined})
    .then(function(res){
      if(!res.ok)throw new Error('HTTP_'+res.status);
      return res.json();
    })
    .then(function(json){
      if(killer)clearTimeout(killer);
      if(!json||!Array.isArray(json.lines)||!Array.isArray(json.stations)||!Array.isArray(json.trains)){
        throw new Error('BAD_PAYLOAD');
      }
      state.data=json;
      state.err=false;
      state.loading=false;
      indexData(json);
      renderPanel();
      if(state.layerOn)syncEntities();
    })
    .catch(function(){
      if(killer)clearTimeout(killer);
      state.err=true;
      state.loading=false;
      renderPanel();
    });
}
function boot(){
  if(window.__damarUnify){
    state.layerOn=window.__damarUnify.getStored(STORE_ID);
    window.__damarUnify.registerResolver(PREFIX,resolveRailEntity);
    window.__damarUnify.registerResolver(TRAIN_PREFIX,resolveTrainEntity);
  }
  ensureRow();
  renderPanel();
  if(state.layerOn)loadData();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

// Lapisan "Sambaran Petir" terpadu di panel Lapisan Data Mata Dewa:
// polling Xweather hanya berjalan saat lapisan aktif (penjaga kuota) +
// titik entity Cesium damar-lightning-* (memudar 2-60 menit).
const DAMAR_LIGHTNING_SCRIPT = `<script id="damar-lightning">(function(){
var LAYER_ID='damar-lightning';
var STORE_ID='lightning';
var PREFIX='damar-lightning-';
var POLL_MS=60000;
var FADE_TICK_MS=15000;
var FRESH_MS=120000;
var MAX_AGE_MS=3600000;
var FLY_HEIGHT_M=400000;
var state={open:false,layerOn:false,loading:false,err:false,data:null,pollTimer:null,fadeTimer:null,viewerTimer:null,strikeMap:{},abortCtl:null,rowEl:null};

function num(v){var n=Number(v);return Number.isFinite(n)?n:null;}
function fmtCoord(lat,lon){
  var la=num(lat),lo=num(lon);
  if(la===null||lo===null)return '-';
  return la.toFixed(5)+', '+lo.toFixed(5);
}
function formatWibTime(isoOrMs,withSec){
  if(isoOrMs==null||isoOrMs==='')return '';
  var d=new Date(isoOrMs);
  if(isNaN(d.getTime()))return '';
  var wib=new Date(d.getTime()+7*3600000);
  var hh=String(wib.getUTCHours()).padStart(2,'0');
  var mm=String(wib.getUTCMinutes()).padStart(2,'0');
  if(withSec){
    var ss=String(wib.getUTCSeconds()).padStart(2,'0');
    return hh+':'+mm+':'+ss+' WIB';
  }
  return hh+':'+mm+' WIB';
}
function formatAge(tMs){
  var t=num(tMs);
  if(t===null)return '-';
  var diffMin=Math.floor(Math.max(0,Date.now()-t)/60000);
  if(diffMin<1)return '< 1 menit lalu';
  return diffMin+' menit lalu';
}
function getViewer(){
  try{return window.__godsEyeView&&window.__godsEyeView.viewer||null;}catch(e){return null;}
}
function reqRender(v){
  try{
    if(window.__godsEyeView&&typeof window.__godsEyeView.requestRender==='function')window.__godsEyeView.requestRender();
    if(v&&v.scene&&typeof v.scene.requestRender==='function')v.scene.requestRender();
  }catch(e){}
}
function toCartesian(v,lng,lat,h){
  var C3=(window.Cesium&&window.Cesium.Cartesian3)||(v&&v.camera&&v.camera.position&&v.camera.position.constructor);
  if(C3&&typeof C3.fromDegrees==='function')return C3.fromDegrees(lng,lat,h||0);
  var ell=v&&v.scene&&v.scene.globe&&v.scene.globe.ellipsoid;
  if(ell&&typeof ell.cartographicToCartesian==='function'){
    return ell.cartographicToCartesian({longitude:lng*Math.PI/180,latitude:lat*Math.PI/180,height:h||0});
  }
  return null;
}
function toColor(v,hex,alpha){
  var Col=(window.Cesium&&window.Cesium.Color)||(v&&v.scene&&v.scene.backgroundColor&&v.scene.backgroundColor.constructor);
  if(Col&&typeof Col.fromCssColorString==='function'){
    var c=Col.fromCssColorString(hex);
    if(typeof alpha==='number'&&c&&typeof c.withAlpha==='function')return c.withAlpha(alpha);
    return c;
  }
  var s=String(hex||'#ffffff').replace('#','');
  return {red:parseInt(s.slice(0,2),16)/255,green:parseInt(s.slice(2,4),16)/255,blue:parseInt(s.slice(4,6),16)/255,alpha:typeof alpha==='number'?alpha:1};
}
function clearEntities(){
  state.strikeMap={};
  var v=getViewer();
  if(!v||!v.entities)return;
  try{
    v.entities.suspendEvents();
    var vals=v.entities.values||[];
    var ids=[];
    for(var i=0;i<vals.length;i++){
      var id=vals[i]&&vals[i].id;
      if(typeof id==='string'&&id.indexOf(PREFIX)===0)ids.push(id);
    }
    for(var j=0;j<ids.length;j++)v.entities.removeById(ids[j]);
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function syncEntities(){
  if(state.viewerTimer){clearTimeout(state.viewerTimer);state.viewerTimer=null;}
  if(!state.layerOn){clearEntities();return;}
  if(!state.data)return;
  var v=getViewer();
  if(!v||!v.entities){
    state.viewerTimer=setTimeout(syncEntities,1000);
    return;
  }
  clearEntities();
  var strikes=Array.isArray(state.data.strikes)?state.data.strikes:[];
  var now=Date.now();
  try{
    v.entities.suspendEvents();
    for(var i=0;i<strikes.length;i++){
      var s=strikes[i];
      if(!s)continue;
      var lat=num(s.lat),lon=num(s.lon);
      var t=num(s.t);
      if(lat===null||lon===null||t===null)continue;
      var ageMs=now-t;
      if(ageMs>=MAX_AGE_MS)continue;
      if(ageMs<0)ageMs=0;
      var pos=toCartesian(v,lon,lat,25);
      if(!pos)continue;
      var isFresh=ageMs<FRESH_MS;
      var alpha=1;
      var hex='#fff04d';
      var outHex='#f59e0b';
      var outAlpha=0.95;
      var pxSize=8;
      if(!isFresh){
        var frac=(ageMs-FRESH_MS)/(MAX_AGE_MS-FRESH_MS);
        if(frac<0)frac=0;
        if(frac>1)frac=1;
        alpha=Math.max(0.12,0.92*(1-frac));
        hex='#fde047';
        outHex='#0a0703';
        outAlpha=Math.max(0.12,0.85*(1-frac));
        pxSize=6;
      }
      var entId=PREFIX+String(s.id||i);
      state.strikeMap[entId]={id:entId,lat:lat,lon:lon,t:t,center:s.center||'',type:s.type||'',peakamp:s.peakamp};
      v.entities.add({
        id:entId,
        name:'Sambaran Petir'+(s.center?' ('+String(s.center)+')':''),
        position:pos,
        point:{
          pixelSize:pxSize,
          color:toColor(v,hex,alpha),
          outlineColor:toColor(v,outHex,outAlpha),
          outlineWidth:isFresh?1.5:1,
          disableDepthTestDistance:0,heightReference:1
        }
      });
    }
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function resolveLightningEntity(entId){
  var pt=state.strikeMap[entId];
  if(!pt)return null;
  var rows=[
    {k:'Waktu Sambaran',v:formatWibTime(pt.t,true)||'-'},
    {k:'Umur Sambaran',v:formatAge(pt.t),sans:true},
    {k:'Koordinat',v:fmtCoord(pt.lat,pt.lon)}
  ];
  if(pt.center)rows.push({k:'Wilayah Pantau',v:pt.center,sans:true});
  if(pt.type)rows.push({k:'Jenis Pulsa',v:pt.type});
  if(num(pt.peakamp)!==null)rows.push({k:'Arus Puncak',v:String(pt.peakamp)+' A'});
  return {
    badge:'Sambaran Petir',
    badgeColor:'#fde047',
    title:'Sambaran Petir'+(pt.center?' \u00B7 '+pt.center:''),
    subtitle:'Sumber: Xweather',
    lat:pt.lat,lng:pt.lon,flyHeight:FLY_HEIGHT_M,
    rows:rows
  };
}
function stopTimers(){
  if(state.pollTimer){clearInterval(state.pollTimer);state.pollTimer=null;}
  if(state.fadeTimer){clearInterval(state.fadeTimer);state.fadeTimer=null;}
  if(state.viewerTimer){clearTimeout(state.viewerTimer);state.viewerTimer=null;}
  if(state.abortCtl){try{state.abortCtl.abort();}catch(e){}state.abortCtl=null;}
}
function startTimers(){
  stopTimers();
  state.pollTimer=setInterval(function(){if(state.layerOn)loadData();},POLL_MS);
  state.fadeTimer=setInterval(function(){if(state.layerOn&&state.data)syncEntities();},FADE_TICK_MS);
}
function injectStyle(){
  if(document.getElementById('damar-lightning-style'))return;
  var st=document.createElement('style');
  st.id='damar-lightning-style';
  st.textContent=''
    +'.dl-box{display:flex;flex-direction:column;gap:4px;padding:3px 4px 4px}'
    +'.dl-row{display:flex;align-items:center;gap:6px;font-size:10.5px;color:rgba(253,243,208,.86);line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    +'.dl-dot{width:7px;height:7px;border-radius:999px;flex:none;background:#9ca3af}'
    +'.dl-counts{font-family:"JetBrains Mono",monospace;font-size:10px;color:rgba(253,243,208,.78)}'
    +'.dl-attr{font-size:9.5px;color:rgba(253,243,208,.56)}';
  (document.head||document.documentElement).appendChild(st);
}
function ensureRow(){
  injectStyle();
  if(!state.rowEl){
    var el=document.createElement('div');
    el.className='data-toggle-row damar-layer-row';
    el.setAttribute('data-layer-id',LAYER_ID);
    el.setAttribute('data-layer-name','Sambaran Petir');
    el.setAttribute('data-open','false');
    el.innerHTML=''
      +'<div class="data-toggle-top">'
      +'<div class="data-toggle-left damar-row-trigger" role="button" tabindex="0" aria-expanded="false">'
      +'<span class="data-icon" aria-hidden="true"><span class="damar-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></span></span>'
      +'<span class="data-name">Sambaran Petir</span>'
      +'<span class="damar-exp-chev" aria-hidden="true">\u25BC</span>'
      +'</div>'
      +'<div class="data-toggle-right">'
      +'<span class="data-count data-count-empty">\u2014</span>'
      +'<button type="button" class="data-toggle-btn" data-feed-state="off" aria-pressed="false" title="Aktifkan lapisan Sambaran Petir">NONAKTIF</button>'
      +'</div>'
      +'</div>'
      +'<div class="data-toggle-meta damar-row-trigger">Sambaran petir Jawa Barat \u00B7 Xweather</div>'
      +'<div class="damar-layer-expand">'
      +'<div class="dl-box">'
      +'<div class="dl-row"><span class="dl-dot"></span><span class="dl-status">Peta mati</span></div>'
      +'<div class="dl-row dl-counts">Jawa Barat (10/30/60 mnt): - / - / -</div>'
      +'<div class="dl-row dl-attr">Data petir: Xweather</div>'
      +'</div>'
      +'</div>';
    var tog=el.querySelector('.data-toggle-btn');
    var triggers=el.querySelectorAll('.damar-row-trigger');
    function toggleOpen(){
      state.open=!state.open;
      el.setAttribute('data-open',state.open?'true':'false');
      var lt=el.querySelector('.data-toggle-left');
      if(lt)lt.setAttribute('aria-expanded',state.open?'true':'false');
      renderPanel();
    }
    for(var i=0;i<triggers.length;i++){
      triggers[i].addEventListener('click',toggleOpen);
      triggers[i].addEventListener('keydown',function(ev){
        if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();toggleOpen();}
      });
    }
    tog.addEventListener('click',function(ev){
      ev.stopPropagation();
      state.layerOn=!state.layerOn;
      if(window.__damarUnify)window.__damarUnify.setStored(STORE_ID,state.layerOn);
      if(state.layerOn){
        startTimers();
        loadData();
      }else{
        stopTimers();
        state.loading=false;
        clearEntities();
      }
      renderPanel();
    });
    state.rowEl=el;
  }
  if(window.__damarUnify)window.__damarUnify.mountRow(LAYER_ID,state.rowEl);
  return state.rowEl;
}
function renderPanel(){
  var el=ensureRow();
  if(!el)return;
  var tog=el.querySelector('.data-toggle-btn');
  var cnt=el.querySelector('.data-count');
  var dot=el.querySelector('.dl-dot');
  var stEl=el.querySelector('.dl-status');
  var cntEl=el.querySelector('.dl-counts');
  var statusText='Peta mati';
  var dotColor='#9ca3af';
  if(tog){
    tog.className='data-toggle-btn';
    tog.setAttribute('aria-pressed',state.layerOn?'true':'false');
  }
  if(state.layerOn){
    if(state.loading&&!state.data){
      statusText='Memuat data...';
      dotColor='#f2c14e';
      if(tog){tog.classList.add('active','feed-loading');tog.setAttribute('data-feed-state','loading');tog.textContent='MEMUAT';}
    }else if(state.data&&state.data.noKey){
      statusText='Kunci belum terpasang';
      dotColor='#ef4444';
      if(tog){tog.classList.add('active','feed-unavailable');tog.setAttribute('data-feed-state','unavailable');tog.textContent='TIDAK TERSEDIA';}
    }else if((state.data&&state.data.stale)||state.err){
      var tStale=state.data&&state.data.at?formatWibTime(state.data.at):'';
      statusText=tStale?'Data terakhir ('+tStale+')':'Data terakhir';
      dotColor='#f59e0b';
      if(tog){tog.classList.add('active','feed-stale');tog.setAttribute('data-feed-state','stale');tog.textContent='USANG';}
    }else if(state.data){
      var tLive=state.data.at?formatWibTime(state.data.at):'';
      statusText=tLive?'Live ('+tLive+')':'Live';
      dotColor='#22c55e';
      if(tog){tog.classList.add('active','feed-live');tog.setAttribute('data-feed-state','live');tog.textContent='LANGSUNG';}
    }else{
      if(tog){tog.classList.add('active','feed-loading');tog.setAttribute('data-feed-state','loading');tog.textContent='MEMUAT';}
    }
  }else{
    if(tog){tog.setAttribute('data-feed-state','off');tog.textContent='NONAKTIF';}
    if(state.data){
      if(state.data.noKey){
        statusText='Kunci belum terpasang';
        dotColor='#ef4444';
      }else if(state.data.stale){
        statusText='Data terakhir';
        dotColor='#f59e0b';
      }else{
        statusText='Live (Peta mati)';
        dotColor='#9ca3af';
      }
    }
  }
  if(dot)dot.style.background=dotColor;
  if(stEl)stEl.textContent=statusText;
  if(cntEl){
    var c=state.data&&state.data.counts;
    if(c){
      var m10=num(c.m10);
      var m30=num(c.m30);
      var m60=num(c.m60);
      cntEl.textContent='Jawa Barat (10/30/60 mnt): '+(m10!==null?m10:0)+' / '+(m30!==null?m30:0)+' / '+(m60!==null?m60:0);
    }else{
      cntEl.textContent='Jawa Barat (10/30/60 mnt): - / - / -';
    }
  }
  if(cnt){
    var totalStrikes=Array.isArray(state.data&&state.data.strikes)?state.data.strikes.length:null;
    if(totalStrikes!==null){
      cnt.textContent=String(totalStrikes);
      cnt.classList.remove('data-count-empty');
    }else{
      cnt.textContent='\u2014';
      cnt.classList.add('data-count-empty');
    }
  }
}
function loadData(){
  if(!state.layerOn||state.loading)return;
  state.loading=true;
  renderPanel();
  var ctl=('AbortController' in window)?new AbortController():null;
  state.abortCtl=ctl;
  var killer=ctl?setTimeout(function(){try{ctl.abort();}catch(e){}},15000):null;
  fetch('/damar-data/lightning.json',{cache:'no-store',signal:ctl?ctl.signal:undefined})
    .then(function(res){
      if(!res.ok)throw new Error('HTTP_'+res.status);
      return res.json();
    })
    .then(function(json){
      if(killer)clearTimeout(killer);
      if(state.abortCtl===ctl)state.abortCtl=null;
      if(!json||typeof json!=='object'||!Array.isArray(json.strikes))throw new Error('BAD_PAYLOAD');
      state.data=json;
      state.err=false;
      state.loading=false;
      renderPanel();
      if(state.layerOn)syncEntities();
    })
    .catch(function(){
      if(killer)clearTimeout(killer);
      if(state.abortCtl===ctl)state.abortCtl=null;
      state.err=true;
      state.loading=false;
      renderPanel();
    });
}
function boot(){
  if(window.__damarUnify){
    state.layerOn=window.__damarUnify.getStored(STORE_ID);
    window.__damarUnify.registerResolver(PREFIX,resolveLightningEntity);
  }
  ensureRow();
  renderPanel();
  if(state.layerOn){
    startTimers();
    loadData();
  }
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

const DAMAR_WATCH_SCRIPT = `<script id="damar-watch">(function(){
var LAYER_ID='damar-watch';
var STORE_ID='watch';
var PREFIX='damar-watch-';
var POINTS_KEY='damar:jaga-area:v1';
var state={open:false,layerOn:false,adding:false,msg:'',msgKind:'',points:[],pointMap:{},rowEl:null,viewerTimer:null};

function num(v){var n=Number(v);return Number.isFinite(n)?n:null;}
function fmtCoord(lat,lon){
  var la=num(lat),lo=num(lon);
  if(la===null||lo===null)return '-';
  return la.toFixed(5)+', '+lo.toFixed(5);
}
function formatWibDate(ms){
  var t=num(ms);
  if(t===null)return '';
  var d=new Date(t+7*3600000);
  var months=['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
  var hh=String(d.getUTCHours()).padStart(2,'0');
  var mm=String(d.getUTCMinutes()).padStart(2,'0');
  return d.getUTCDate()+' '+months[d.getUTCMonth()]+' '+d.getUTCFullYear()+', '+hh+':'+mm+' WIB';
}
function esc(s){
  if(window.__damarUnify&&window.__damarUnify.esc)return window.__damarUnify.esc(s);
  return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function getViewer(){
  try{return window.__godsEyeView&&window.__godsEyeView.viewer||null;}catch(e){return null;}
}
function reqRender(v){
  try{
    if(window.__godsEyeView&&typeof window.__godsEyeView.requestRender==='function')window.__godsEyeView.requestRender();
    if(v&&v.scene&&typeof v.scene.requestRender==='function')v.scene.requestRender();
  }catch(e){}
}
function toCartesian(v,lng,lat,h){
  var C3=(window.Cesium&&window.Cesium.Cartesian3)||(v&&v.camera&&v.camera.position&&v.camera.position.constructor);
  if(C3&&typeof C3.fromDegrees==='function')return C3.fromDegrees(lng,lat,h||0);
  var ell=v&&v.scene&&v.scene.globe&&v.scene.globe.ellipsoid;
  if(ell&&typeof ell.cartographicToCartesian==='function'){
    return ell.cartographicToCartesian({longitude:lng*Math.PI/180,latitude:lat*Math.PI/180,height:h||0});
  }
  return null;
}
function toColor(v,hex,alpha){
  var Col=(window.Cesium&&window.Cesium.Color)||(v&&v.scene&&v.scene.backgroundColor&&v.scene.backgroundColor.constructor);
  if(Col&&typeof Col.fromCssColorString==='function'){
    var c=Col.fromCssColorString(hex);
    if(typeof alpha==='number'&&c&&typeof c.withAlpha==='function')return c.withAlpha(alpha);
    return c;
  }
  var s=String(hex||'#ffffff').replace('#','');
  return {red:parseInt(s.slice(0,2),16)/255,green:parseInt(s.slice(2,4),16)/255,blue:parseInt(s.slice(4,6),16)/255,alpha:typeof alpha==='number'?alpha:1};
}
function loadPoints(){
  try{
    var raw=window.localStorage.getItem(POINTS_KEY);
    var arr=raw?JSON.parse(raw):[];
    if(!Array.isArray(arr))arr=[];
    state.points=[];
    for(var i=0;i<arr.length;i++){
      var p=arr[i];
      if(p&&p.id&&num(p.lat)!==null&&num(p.lon)!==null){
        state.points.push({id:String(p.id),name:String(p.name||'Titik Pantau'),lat:num(p.lat),lon:num(p.lon),url:String(p.url||''),addedAt:num(p.addedAt)||0});
      }
    }
  }catch(e){state.points=[];}
}
function savePoints(){
  try{window.localStorage.setItem(POINTS_KEY,JSON.stringify(state.points));}catch(e){}
}
function clearEntities(){
  state.pointMap={};
  var v=getViewer();
  if(!v||!v.entities)return;
  try{
    v.entities.suspendEvents();
    var vals=v.entities.values||[];
    var ids=[];
    for(var i=0;i<vals.length;i++){
      var id=vals[i]&&vals[i].id;
      if(typeof id==='string'&&id.indexOf(PREFIX)===0)ids.push(id);
    }
    for(var j=0;j<ids.length;j++)v.entities.removeById(ids[j]);
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function syncEntities(){
  if(state.viewerTimer){clearTimeout(state.viewerTimer);state.viewerTimer=null;}
  if(!state.layerOn){clearEntities();return;}
  var v=getViewer();
  if(!v||!v.entities){
    state.viewerTimer=setTimeout(syncEntities,1000);
    return;
  }
  clearEntities();
  var C=window.Cesium||null;
  try{
    v.entities.suspendEvents();
    for(var i=0;i<state.points.length;i++){
      var p=state.points[i];
      var pos=toCartesian(v,p.lon,p.lat,30);
      if(!pos)continue;
      var entId=PREFIX+p.id;
      state.pointMap[entId]=p;
      var def={
        id:entId,
        name:p.name,
        position:pos,
        point:{
          pixelSize:13,
          color:toColor(v,'#f2c14e',1),
          outlineColor:toColor(v,'#1a1206',0.95),
          outlineWidth:2,
          disableDepthTestDistance:0,heightReference:1
        }
      };
      if(C&&C.LabelStyle&&C.VerticalOrigin&&C.Cartesian2){
        def.label={
          text:p.name,
          font:'11px sans-serif',
          fillColor:toColor(v,'#fdf3d0',1),
          outlineColor:toColor(v,'#000000',0.85),
          outlineWidth:2,
          style:C.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin:C.VerticalOrigin.BOTTOM,
          pixelOffset:new C.Cartesian2(0,-20),
          disableDepthTestDistance:0,heightReference:1
        };
      }
      v.entities.add(def);
    }
  }catch(e){}finally{
    try{v.entities.resumeEvents();}catch(e){}
    reqRender(v);
  }
}
function resolveWatchEntity(entId){
  var p=state.pointMap[entId];
  if(!p)return null;
  var rows=[{k:'Koordinat',v:fmtCoord(p.lat,p.lon)}];
  if(p.addedAt)rows.push({k:'Ditambahkan',v:formatWibDate(p.addedAt),sans:true});
  if(p.url)rows.push({k:'Sumber Tautan',v:p.url.length>64?p.url.slice(0,64)+'\u2026':p.url,sans:true});
  return {
    badge:'Jaga Area',
    badgeColor:'#f2c14e',
    title:p.name,
    subtitle:'Titik pantau',
    lat:p.lat,lng:p.lon,flyHeight:8000,
    rows:rows
  };
}
function setMsg(text,kind){
  state.msg=text||'';
  state.msgKind=kind||'';
}
function injectStyle(){
  if(document.getElementById('damar-watch-style'))return;
  var st=document.createElement('style');
  st.id='damar-watch-style';
  st.textContent=''
    +'.dw-box{display:flex;flex-direction:column;gap:5px;padding:3px 4px 4px}'
    +'.dw-form{display:flex;flex-direction:column;gap:4px}'
    +'.dw-in{width:100%;box-sizing:border-box;background:rgba(255,255,255,.05);border:1px solid rgba(242,193,78,.28);border-radius:6px;color:#fdf3d0;padding:5px 7px;font-size:11px;outline:none}'
    +'.dw-in:focus{border-color:rgba(242,193,78,.65)}'
    +'.dw-in::placeholder{color:rgba(253,243,208,.4)}'
    +'.dw-add{appearance:none;background:rgba(242,193,78,.16);border:1px solid rgba(242,193,78,.45);color:#f2c14e;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:600;cursor:pointer}'
    +'.dw-add:hover{background:rgba(242,193,78,.28);color:#fdf3d0}'
    +'.dw-add[disabled]{opacity:.55;cursor:wait}'
    +'.dw-row{display:flex;align-items:center;gap:6px;font-size:10.5px;color:rgba(253,243,208,.86);line-height:1.35}'
    +'.dw-dot{width:7px;height:7px;border-radius:999px;flex:none;background:#9ca3af}'
    +'.dw-list{display:flex;flex-direction:column;gap:3px}'
    +'.dw-item{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:6px;background:rgba(255,255,255,.03)}'
    +'.dw-main{flex:1 1 auto;min-width:0}'
    +'.dw-name-t{font-size:11px;color:#fdf3d0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    +'.dw-coord{font-family:"JetBrains Mono",monospace;font-size:9.5px;color:rgba(253,243,208,.6)}'
    +'.dw-btn{appearance:none;flex:none;background:rgba(255,255,255,.06);border:1px solid rgba(253,243,208,.22);color:rgba(253,243,208,.85);border-radius:5px;padding:3px 7px;font-size:10px;cursor:pointer}'
    +'.dw-btn:hover{background:rgba(242,193,78,.2);color:#fdf3d0}'
    +'.dw-del:hover{background:rgba(239,68,68,.25);border-color:rgba(239,68,68,.5);color:#fecaca}'
    +'.dw-empty{font-size:10.5px;color:rgba(253,243,208,.5);padding:2px}'
    +'.dw-attr{font-size:9.5px;color:rgba(253,243,208,.56)}';
  (document.head||document.documentElement).appendChild(st);
}
function findPoint(pid){
  for(var i=0;i<state.points.length;i++){
    if(state.points[i].id===pid)return state.points[i];
  }
  return null;
}
function addPoint(){
  if(state.adding)return;
  var el=state.rowEl;
  if(!el)return;
  var linkIn=el.querySelector('.dw-link');
  var nameIn=el.querySelector('.dw-name');
  var input=linkIn?linkIn.value.trim():'';
  var customName=nameIn?nameIn.value.trim():'';
  if(!input){
    setMsg('Tempel tautan peta atau koordinat dulu','err');
    renderPanel();
    return;
  }
  state.adding=true;
  setMsg('Membaca tautan...','busy');
  renderPanel();
  fetch('/damar-data/jaga-resolve',{
    method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({input:input})
  })
    .then(function(res){return res.json();})
    .then(function(j){
      state.adding=false;
      if(!j||!j.ok){
        setMsg((j&&j.message)||'Koordinat tidak ditemukan di tautan itu','err');
        renderPanel();
        return;
      }
      var p={
        id:'w'+Date.now().toString(36)+Math.floor(Math.random()*100000).toString(36),
        name:customName||j.name||('Titik Pantau '+(state.points.length+1)),
        lat:num(j.lat),
        lon:num(j.lon),
        url:String(j.finalUrl||input),
        addedAt:Date.now()
      };
      state.points.push(p);
      savePoints();
      if(!state.layerOn){
        state.layerOn=true;
        if(window.__damarUnify)window.__damarUnify.setStored(STORE_ID,true);
      }
      syncEntities();
      if(linkIn)linkIn.value='';
      if(nameIn)nameIn.value='';
      setMsg('Titik ditambahkan: '+p.name,'ok');
      renderPanel();
      if(window.__damarUnify)window.__damarUnify.flyTo(p.lon,p.lat,8000);
    })
    .catch(function(){
      state.adding=false;
      setMsg('Gagal membaca tautan','err');
      renderPanel();
    });
}
function ensureRow(){
  injectStyle();
  if(!state.rowEl){
    var el=document.createElement('div');
    el.className='data-toggle-row damar-layer-row';
    el.setAttribute('data-layer-id',LAYER_ID);
    el.setAttribute('data-layer-name','Jaga Area');
    el.setAttribute('data-open','false');
    el.innerHTML=''
      +'<div class="data-toggle-top">'
      +'<div class="data-toggle-left damar-row-trigger" role="button" tabindex="0" aria-expanded="false">'
      +'<span class="data-icon" aria-hidden="true"><span class="damar-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.6-7-11a7 7 0 1 1 14 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.6"/></svg></span></span>'
      +'<span class="data-name">Jaga Area</span>'
      +'<span class="damar-exp-chev" aria-hidden="true">\u25BC</span>'
      +'</div>'
      +'<div class="data-toggle-right">'
      +'<span class="data-count data-count-empty">0</span>'
      +'<button type="button" class="data-toggle-btn" data-feed-state="off" aria-pressed="false" title="Aktifkan lapisan Jaga Area">NONAKTIF</button>'
      +'</div>'
      +'</div>'
      +'<div class="data-toggle-meta damar-row-trigger">Titik pantau dari tautan peta</div>'
      +'<div class="damar-layer-expand">'
      +'<div class="dw-box">'
      +'<div class="dw-form">'
      +'<input class="dw-in dw-link" type="text" placeholder="Tempel tautan peta (Google Maps, dll) atau koordinat">'
      +'<input class="dw-in dw-name" type="text" placeholder="Nama titik">'
      +'<button type="button" class="dw-add">Tambah Titik</button>'
      +'</div>'
      +'<div class="dw-row"><span class="dw-dot"></span><span class="dw-status">Belum ada titik pantau</span></div>'
      +'<div class="dw-list"></div>'
      +'<div class="dw-row dw-attr">Titik tersimpan di perangkat ini dan tetap ada sesudah aplikasi ditutup</div>'
      +'</div>'
      +'</div>';
    var tog=el.querySelector('.data-toggle-btn');
    var triggers=el.querySelectorAll('.damar-row-trigger');
    function toggleOpen(){
      state.open=!state.open;
      el.setAttribute('data-open',state.open?'true':'false');
      var lt=el.querySelector('.data-toggle-left');
      if(lt)lt.setAttribute('aria-expanded',state.open?'true':'false');
      renderPanel();
    }
    for(var i=0;i<triggers.length;i++){
      triggers[i].addEventListener('click',toggleOpen);
      triggers[i].addEventListener('keydown',function(ev){
        if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();toggleOpen();}
      });
    }
    tog.addEventListener('click',function(ev){
      ev.stopPropagation();
      state.layerOn=!state.layerOn;
      if(window.__damarUnify)window.__damarUnify.setStored(STORE_ID,state.layerOn);
      if(state.layerOn)syncEntities();
      else clearEntities();
      renderPanel();
    });
    var addBtn=el.querySelector('.dw-add');
    if(addBtn)addBtn.addEventListener('click',function(ev){ev.stopPropagation();addPoint();});
    var linkIn=el.querySelector('.dw-link');
    if(linkIn)linkIn.addEventListener('keydown',function(ev){
      if(ev.key==='Enter'){ev.preventDefault();addPoint();}
      ev.stopPropagation();
    });
    var nameIn=el.querySelector('.dw-name');
    if(nameIn)nameIn.addEventListener('keydown',function(ev){
      if(ev.key==='Enter'){ev.preventDefault();addPoint();}
      ev.stopPropagation();
    });
    var list=el.querySelector('.dw-list');
    if(list)list.addEventListener('click',function(ev){
      var btn=ev.target&&ev.target.closest?ev.target.closest('[data-act]'):null;
      if(!btn)return;
      ev.stopPropagation();
      var pid=btn.getAttribute('data-pid');
      var act=btn.getAttribute('data-act');
      var p=findPoint(pid);
      if(act==='del'){
        state.points=state.points.filter(function(x){return x.id!==pid;});
        savePoints();
        syncEntities();
        setMsg('Titik dihapus','ok');
        renderPanel();
      }else if(act==='fly'&&p){
        if(window.__damarUnify){
          window.__damarUnify.flyTo(p.lon,p.lat,8000);
          window.__damarUnify.showCard(resolveWatchEntity(PREFIX+p.id));
        }
      }
    });
    state.rowEl=el;
  }
  if(window.__damarUnify)window.__damarUnify.mountRow(LAYER_ID,state.rowEl);
  return state.rowEl;
}
function renderPanel(){
  var el=ensureRow();
  if(!el)return;
  var tog=el.querySelector('.data-toggle-btn');
  var cnt=el.querySelector('.data-count');
  var dot=el.querySelector('.dw-dot');
  var stEl=el.querySelector('.dw-status');
  var addBtn=el.querySelector('.dw-add');
  var list=el.querySelector('.dw-list');
  if(tog){
    tog.className='data-toggle-btn';
    tog.setAttribute('aria-pressed',state.layerOn?'true':'false');
    if(state.layerOn){
      tog.classList.add('active');
      tog.setAttribute('data-feed-state','on');
      tog.textContent='AKTIF';
    }else{
      tog.setAttribute('data-feed-state','off');
      tog.textContent='NONAKTIF';
    }
  }
  if(cnt){
    cnt.textContent=String(state.points.length);
    if(state.points.length)cnt.classList.remove('data-count-empty');
    else cnt.classList.add('data-count-empty');
  }
  if(addBtn){
    if(state.adding)addBtn.setAttribute('disabled','');
    else addBtn.removeAttribute('disabled');
    addBtn.textContent=state.adding?'Membaca...':'Tambah Titik';
  }
  if(stEl){
    var text=state.msg;
    if(!text){
      text=state.points.length?state.points.length+' titik terpantau':'Belum ada titik pantau';
    }
    stEl.textContent=text;
  }
  if(dot){
    var color='#9ca3af';
    if(state.msgKind==='ok')color='#22c55e';
    else if(state.msgKind==='err')color='#ef4444';
    else if(state.msgKind==='busy')color='#f2c14e';
    else if(state.points.length)color='#22c55e';
    dot.style.background=color;
  }
  if(list){
    if(!state.points.length){
      list.innerHTML='<div class="dw-empty">Belum ada titik</div>';
    }else{
      var html='';
      for(var i=0;i<state.points.length;i++){
        var p=state.points[i];
        html+='<div class="dw-item">'
          +'<div class="dw-main"><div class="dw-name-t">'+esc(p.name)+'</div><div class="dw-coord">'+esc(fmtCoord(p.lat,p.lon))+'</div></div>'
          +'<button type="button" class="dw-btn" data-act="fly" data-pid="'+esc(p.id)+'">Fokus</button>'
          +'<button type="button" class="dw-btn dw-del" data-act="del" data-pid="'+esc(p.id)+'">Hapus</button>'
          +'</div>';
      }
      list.innerHTML=html;
    }
  }
}
function boot(){
  loadPoints();
  if(window.__damarUnify){
    state.layerOn=window.__damarUnify.getStored(STORE_ID);
    window.__damarUnify.registerResolver(PREFIX,resolveWatchEntity);
  }
  ensureRow();
  renderPanel();
  if(state.layerOn)syncEntities();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

const DAMAR_GEVLAYERS_SCRIPT = `<script id="damar-gev-layers">
(function(){
var GEV=[
 {id:'gev-airports',label:'Bandara',color:'#38bdf8',store:'gev-airports',url:'/damar-data/layers/airports.geojson',prefix:'gev-airports-',size:5,icon:'<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/>'},
 {id:'gev-power',label:'Pembangkit Listrik',color:'#f59e0b',store:'gev-power',url:'/damar-data/layers/power.geojson',prefix:'gev-power-',size:5,icon:'<path d="M13 2L3 14h7l-1 8 10-12h-7z"/>'},
 {id:'gev-ports',label:'Pelabuhan',color:'#22d3ee',store:'gev-ports',url:'/damar-data/layers/ports.geojson',prefix:'gev-ports-',size:6,icon:'<circle cx="12" cy="5" r="2"/><path d="M12 7v14"/><path d="M5 12H2a10 10 0 0 0 20 0h-3"/>'},
 {id:'gev-energy',label:'Energi dan Pipa',color:'#a855f7',store:'gev-energy',url:'/damar-data/layers/energy.geojson',prefix:'gev-energy-',size:5,icon:'<path d="M4 18h4l3-8 3 5 2-3h4"/>'},
 {id:'gev-resources',label:'Sumber Daya Strategis',color:'#eab308',store:'gev-resources',url:'/damar-data/layers/resources.geojson',prefix:'gev-resources-',size:5,icon:'<path d="M6 3h12l4 6-10 12L2 9z"/>'},
 {id:'gev-nuclear',label:'Nuklir',color:'#84cc16',store:'gev-nuclear',url:'/damar-data/layers/nuclear.geojson',prefix:'gev-nuclear-',size:5,icon:'<circle cx="12" cy="12" r="2"/><path d="M12 10a7 7 0 0 1 6 3M12 14a7 7 0 0 1-6 3M9 13a7 7 0 0 1 0-6"/>'},
 {id:'gev-darkvessels',label:'Kapal Gelap',color:'#64748b',store:'gev-darkvessels',url:'/damar-data/layers/darkvessels.geojson',prefix:'gev-darkvessels-',size:6,icon:'<path d="M3 17h18l-2 4H5z"/><path d="M4 17l2-8h12l2 8"/><path d="M9 9V4h6v5"/>'},
 {id:'gev-sanctions',label:'Sanksi',color:'#ef4444',store:'gev-sanctions',url:'/damar-data/layers/sanctions.geojson',prefix:'gev-sanctions-',size:6,icon:'<path d="M12 2l8 4v6c0 5-3.5 8-8 10-4.5-2-8-5-8-10V6z"/>'},
 {id:'gev-straits',label:'Selat Strategis',color:'#f97316',store:'gev-straits',url:'/damar-data/layers/straits.geojson',prefix:'gev-straits-',size:5,icon:'<circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M8 19h8a4 4 0 0 0 0-8H8a4 4 0 0 1 0-8h8"/>'},
 {id:'gev-navarea',label:'NAVAREA',color:'#0ea5e9',store:'gev-navarea',url:'/damar-data/layers/navarea.geojson',prefix:'gev-navarea-',size:4,icon:'<path d="M12 2a10 10 0 0 0 0 20"/><path d="M2 12h20"/><path d="M12 12l6 6"/>'},
 {id:'gev-conflict',label:'Konflik dan OSINT',color:'#dc2626',store:'gev-conflict',url:'/damar-data/layers/conflict.geojson',prefix:'gev-conflict-',size:5,icon:'<circle cx="12" cy="12" r="8"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'},
 {id:'gev-markets',label:'Pasar dan VIP',color:'#14b8a6',store:'gev-markets',url:'/damar-data/layers/markets.geojson',prefix:'gev-markets-',size:4,icon:'<path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/>'},
 {id:'gev-cyber',label:'Intelijen Siber',color:'#8b5cf6',store:'gev-cyber',url:'/damar-data/layers/cyber.geojson',prefix:'gev-cyber-',size:5,icon:'<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 20h8M12 18v2"/><path d="M7 9l3 2-3 2M13 13h4"/>'},
 {id:'gev-hazard',label:'Radiasi dan Wabah',color:'#e11d48',store:'gev-hazard',url:'/damar-data/layers/hazard.geojson',prefix:'gev-hazard-',size:5,icon:'<path d="M12 3a9 9 0 0 0 0 18"/><circle cx="12" cy="12" r="2"/><path d="M12 10V3M10 13l-6 4M14 13l6 4"/>'}
];
var state={};
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function num(v){var n=Number(v);return Number.isFinite(n)?n:null;}
function fmtInt(v){var n=Number(v);if(!Number.isFinite(n))return '-';var s=String(Math.round(n));var out='';var c=0;for(var i=s.length-1;i>=0;i--){out=s.charAt(i)+out;c++;if(c%3===0&&i>0)out='.'+out;}return out;}
function fmtCoord(lat,lng){var la=num(lat),lo=num(lng);if(la===null||lo===null)return '-';return la.toFixed(5)+', '+lo.toFixed(5);}
function pickName(p){if(!p)return null;var ks=['name','nombre','nama','title','titulo','head_en','head_es','a','n','id','qid','mmsi','reg','iso2'];for(var i=0;i<ks.length;i++){var v=p[ks[i]];if(v!=null&&v!=='')return String(v);}return null;}
function fmtVal(v){if(v==null)return '';if(typeof v==='boolean')return v?'Ya':'Tidak';if(typeof v==='object'){try{return JSON.stringify(v);}catch(e){return String(v);}}return String(v);}
function getViewer(){try{return window.__godsEyeView&&window.__godsEyeView.viewer||null;}catch(e){return null;}}
function reqRender(v){try{if(window.__godsEyeView&&typeof window.__godsEyeView.requestRender==='function')window.__godsEyeView.requestRender();if(v&&v.scene&&typeof v.scene.requestRender==='function')v.scene.requestRender();}catch(e){}}
function toCartesian(v,lng,lat,h){var C3=(window.Cesium&&window.Cesium.Cartesian3)||(v&&v.camera&&v.camera.position&&v.camera.position.constructor);if(C3&&typeof C3.fromDegrees==='function')return C3.fromDegrees(lng,lat,h||0);var ell=v&&v.scene&&v.scene.globe&&v.scene.globe.ellipsoid;if(ell&&typeof ell.cartographicToCartesian==='function'){return ell.cartographicToCartesian({longitude:lng*Math.PI/180,latitude:lat*Math.PI/180,height:h||0});}return null;}
function toColor(v,hex,alpha){var Col=(window.Cesium&&window.Cesium.Color)||(v&&v.scene&&v.scene.backgroundColor&&v.scene.backgroundColor.constructor);if(Col&&typeof Col.fromCssColorString==='function'){var c=Col.fromCssColorString(hex);if(typeof alpha==='number'&&c&&typeof c.withAlpha==='function')return c.withAlpha(alpha);return c;}var s=String(hex||'#ffffff').replace('#','');return {red:parseInt(s.slice(0,2),16)/255,green:parseInt(s.slice(2,4),16)/255,blue:parseInt(s.slice(4,6),16)/255,alpha:typeof alpha==='number'?alpha:1};}
function anchor(c0){return {lng:num(c0&&c0[0]),lat:num(c0&&c0[1])};}
function densify(coords){
  // Pipeline/route GeoJSON often carries only its two endpoints, hundreds
  // of km apart. A straight chord between surface points cuts through the
  // globe and reads as floating/detached when rotating. Subdivide every
  // segment along the surface (max ~0.4 degree steps) so the clamped line
  // hugs the ellipsoid at any zoom or rotation.
  var out=[];
  for(var i=0;i<coords.length;i++){
    var a=coords[i];if(!a||num(a[0])===null||num(a[1])===null)continue;
    if(out.length&&i>0){
      var b=coords[i-1];
      if(b&&num(b[0])!==null&&num(b[1])!==null){
        var dLng=a[0]-b[0];if(dLng>180)dLng-=360;if(dLng<-180)dLng+=360;
        var dLat=a[1]-b[1];
        var steps=Math.min(240,Math.max(1,Math.ceil(Math.max(Math.abs(dLng),Math.abs(dLat))/0.4)));
        for(var k=1;k<steps;k++)out.push([b[0]+dLng*k/steps,b[1]+dLat*k/steps]);
      }
    }
    out.push([a[0],a[1]]);
  }
  return out;
}
function addLine(v,L,meta,coords,suffix,color,props){
  if(!coords||coords.length<2)return;
  var dense=densify(coords);
  var pos=[];
  for(var i=0;i<dense.length;i++){var c=toCartesian(v,dense[i][0],dense[i][1],0);if(c)pos.push(c);}
  if(pos.length<2)return;
  var mid=dense[Math.floor(dense.length/2)];
  var span=Math.max(Math.abs(coords[coords.length-1][0]-coords[0][0]),Math.abs(coords[coords.length-1][1]-coords[0][1]));
  var eid=L.prefix+suffix;
  meta[eid]={props:props,lat:num(mid[1]),lng:num(mid[0]),flyHeight:Math.max(60000,Math.min(1800000,span*90000))};
  v.entities.add({id:eid,polyline:{positions:pos,width:1.8,clampToGround:true,arcType:1,material:color}});
}
function addPoly(v,L,meta,ring,suffix,color,outline,props){
  if(!ring||ring.length<3)return;
  var pos=[];
  for(var i=0;i<ring.length;i++){var c=toCartesian(v,ring[i][0],ring[i][1],0);if(c)pos.push(c);}
  if(pos.length<3)return;
  var a=anchor(ring[0]);
  var eid=L.prefix+suffix;
  meta[eid]={props:props,lat:a.lat,lng:a.lng,flyHeight:25000};
  v.entities.add({id:eid,polygon:{hierarchy:pos,height:0,heightReference:1,material:toColor(v,L.color,0.22),outline:true,outlineColor:outline,outlineWidth:1}});
}
function addFeature(v,L,meta,feat,idx){
  var g=feat&&feat.geometry;if(!g)return;
  var p=feat.properties||{};
  var color=toColor(v,L.color,0.92);
  var outline=toColor(v,'#0a0703',0.85);
  var t=g.type;
  if(t==='Point'){
    var lon=num(g.coordinates[0]),lat=num(g.coordinates[1]);
    if(lon===null||lat===null)return;
    var pos=toCartesian(v,lon,lat,0);if(!pos)return;
    var eid=L.prefix+idx;
    meta[eid]={props:p,lat:lat,lng:lon,flyHeight:60000};
    v.entities.add({id:eid,position:pos,point:{pixelSize:L.size||5,color:color,outlineColor:outline,outlineWidth:1,disableDepthTestDistance:0,heightReference:1}});
  }else if(t==='LineString'){
    addLine(v,L,meta,g.coordinates,idx+'',color,p);
  }else if(t==='MultiLineString'){
    for(var i=0;i<g.coordinates.length;i++)addLine(v,L,meta,g.coordinates[i],idx+'-'+i,color,p);
  }else if(t==='Polygon'){
    addPoly(v,L,meta,g.coordinates[0],idx+'',color,outline,p);
  }else if(t==='MultiPolygon'){
    for(var j=0;j<g.coordinates.length;j++)addPoly(v,L,meta,g.coordinates[j][0],idx+'-'+j,color,outline,p);
  }
}
function clearLayer(L){
  var st=state[L.id];if(!st)return;st.meta={};
  var v=getViewer();if(!v||!v.entities)return;
  try{
    v.entities.suspendEvents();
    var vals=v.entities.values||[];var ids=[];
    for(var i=0;i<vals.length;i++){var id=vals[i]&&vals[i].id;if(typeof id==='string'&&id.indexOf(L.prefix)===0)ids.push(id);}
    for(var j=0;j<ids.length;j++)v.entities.removeById(ids[j]);
  }catch(e){}finally{try{v.entities.resumeEvents();}catch(e){}reqRender(v);}
}
function syncLayer(L){
  var v=getViewer();
  if(!v||!v.entities){setTimeout(function(){syncLayer(L);},900);return;}
  clearLayer(L);
  var st=state[L.id];
  if(!st.data||!st.data.features)return;
  try{
    v.entities.suspendEvents();
    for(var i=0;i<st.data.features.length;i++)addFeature(v,L,st.meta,st.data.features[i],i);
  }catch(e){}finally{try{v.entities.resumeEvents();}catch(e){}reqRender(v);}
}
function loadLayer(L){
  var st=state[L.id];
  if(st.loading)return;
  st.loading=true;syncRow(L);
  fetch(L.url,{cache:'no-store'}).then(function(r){if(!r.ok)throw new Error('HTTP_'+r.status);return r.json();})
    .then(function(g){st.data=g;st.err=false;st.loading=false;st.count=(g&&g.features?g.features.length:0);syncRow(L);if(st.on)syncLayer(L);})
    .catch(function(){st.err=true;st.loading=false;syncRow(L);});
}
function toggleLayer(L){
  var st=state[L.id];
  st.on=!st.on;
  if(window.__damarUnify)window.__damarUnify.setStored(L.store,st.on);
  if(st.on){if(st.data)syncLayer(L);else loadLayer(L);}
  else clearLayer(L);
  syncRow(L);
}
function syncRow(L){
  var st=state[L.id];if(!st||!st.rowEl)return;
  var cnt=st.rowEl.querySelector('.data-count');
  var tog=st.rowEl.querySelector('.data-toggle-btn');
  var meta=st.rowEl.querySelector('.data-toggle-meta');
  if(cnt){if(st.data){cnt.textContent=fmtInt(st.count);cnt.classList.remove('data-count-empty');}else{cnt.textContent='\u2014';cnt.classList.add('data-count-empty');}}
  if(tog){
    tog.className='data-toggle-btn';
    tog.setAttribute('aria-pressed',st.on?'true':'false');
    if(!st.on){tog.setAttribute('data-feed-state','off');tog.textContent='NONAKTIF';}
    else if(st.loading&&!st.data){tog.classList.add('active','feed-loading');tog.setAttribute('data-feed-state','loading');tog.textContent='MEMUAT';}
    else if(st.err&&!st.data){tog.classList.add('active','feed-unavailable');tog.setAttribute('data-feed-state','unavailable');tog.textContent='TIDAK TERSEDIA';}
    else{tog.classList.add('active','feed-static');tog.setAttribute('data-feed-state','static');tog.textContent='STATIS';}
  }
  if(meta){meta.textContent=st.data?('Snapshot statis \u00B7 '+fmtInt(st.count)+' fitur'):('Snapshot statis \u00B7 belum dimuat');}
}
function ensureRow(L){
  var st=state[L.id];if(!st)return null;
  if(st.rowEl){if(window.__damarUnify)window.__damarUnify.mountRow(L.id,st.rowEl);return st.rowEl;}
  var el=document.createElement('div');
  el.className='data-toggle-row damar-layer-row';
  el.setAttribute('data-layer-id',L.id);
  el.setAttribute('data-layer-name',L.label);
  el.innerHTML=''
    +'<div class="data-toggle-top">'
    +'<div class="data-toggle-left damar-row-trigger" role="button" tabindex="0" aria-expanded="false">'
    +'<span class="data-icon" aria-hidden="true"><span class="damar-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">'+L.icon+'</svg></span></span>'
    +'<span class="data-name">'+esc(L.label)+'</span>'
    +'</div>'
    +'<div class="data-toggle-right">'
    +'<span class="data-count data-count-empty">\u2014</span>'
    +'<button type="button" class="data-toggle-btn" data-feed-state="off" aria-pressed="false" title="Aktifkan lapisan '+esc(L.label)+'">NONAKTIF</button>'
    +'</div>'
    +'</div>'
    +'<div class="data-toggle-meta damar-row-trigger">Snapshot statis \u00B7 belum dimuat</div>';
  var triggers=el.querySelectorAll('.damar-row-trigger');
  function toggleOpen(){toggleLayer(L);}
  for(var i=0;i<triggers.length;i++){
    triggers[i].addEventListener('click',toggleOpen);
    triggers[i].addEventListener('keydown',function(ev){if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();toggleOpen();}});
  }
  el.querySelector('.data-toggle-btn').addEventListener('click',function(ev){ev.stopPropagation();toggleLayer(L);});
  st.rowEl=el;
  if(window.__damarUnify)window.__damarUnify.mountRow(L.id,el);
  return el;
}
var LABELS={name:'Nama',nombre:'Nama',nama:'Nama',title:'Judul',kategori:'Kategori',commodity:'Jenis sumber daya',sym:'Simbol',
 iso2:'Negara (kode ISO)',country:'Negara',status:'Status',risk:'Risiko',operator_en:'Operator',controlled_by:'Dikendalikan oleh',
 output_en:'Hasil / produksi',share:'Pangsa',share_pct:'Pangsa (%)',ctx_en:'Konteks',desc_en:'Keterangan',disruption_en:'Risiko gangguan',
 tipo:'Jenis',operador:'Operator',desde:'Dari',hasta:'Ke',capacidad:'Kapasitas',km:'Panjang (km)',desde_anio:'Sejak tahun',
 estado:'Status',comercial:'Status komersial',sanciones:'Sanksi',lat:'Lintang',lon:'Bujur',lng:'Bujur',type:'Jenis',code:'Kode',
 iata:'Kode IATA',icao:'Kode ICAO',city:'Kota',region:'Wilayah',capacity:'Kapasitas',fuel:'Bahan bakar',owner:'Pemilik',
 mmsi:'MMSI',imo:'IMO',flag:'Bendera',length:'Panjang',beam:'Lebar',speed:'Kecepatan',course:'Haluan',destination:'Tujuan',
 date:'Tanggal',year:'Tahun',source:'Sumber',url:'Tautan',id:'ID',qid:'Wikidata',reg:'Registrasi',a:'Nama',n:'Nama',
 head_en:'Judul',summary_en:'Ringkasan',description_en:'Keterangan',location:'Lokasi',province:'Provinsi',district:'Kabupaten/Kota',
 valor_nsvh:'Nilai dosis (nSv/jam)',media_nsvh:'Rata-rata dosis (nSv/jam)',z:'Skor z',ultima:'Terakhir diukur',red:'Jaringan pemantau',
 declaracion:'Pernyataan',deps:'Ketergantungan',markets:'Pasar',customers:'Pelanggan',value:'Nilai',count:'Jumlah',
 mag:'Magnitudo',depth:'Kedalaman',time:'Waktu',updated:'Diperbarui',kind:'Jenis',class:'Kelas',subtype:'Subjenis'};
var COMMODITY={ree:'Tanah jarang (rare earth)',u:'Uranium',li:'Litium',co:'Kobalt',ni:'Nikel',cu:'Tembaga',au:'Emas',ag:'Perak',
 pt:'Platina',pd:'Paladium',sn:'Timah',al:'Aluminium',fe:'Biji besi',mn:'Mangan',cr:'Krom',ti:'Titanium',v:'Vanadium',
 w:'Tungsten',mo:'Molibdenum',zn:'Seng',pb:'Timbal',graphite:'Grafit',gas:'Gas alam',oil:'Minyak',coal:'Batu bara'};
var STATUS_ID={active:'Aktif',offline:'Tidak beroperasi',flowing:'Mengalir',restricted:'Terbatas',suspended:'Ditangguhkan',
 planned:'Direncanakan',construction:'Dalam pembangunan',closed:'Tutup',critical:'Kritis',high:'Tinggi',moderate:'Sedang',low:'Rendah'};
function humanVal(k,v){
  if(v==null||v==='')return '';
  if(k==='commodity')return COMMODITY[String(v).toLowerCase()]||String(v);
  if(k==='status'||k==='estado'||k==='risk'||k==='comercial')return STATUS_ID[String(v).toLowerCase()]||String(v);
  if(Array.isArray(v)){
    var parts=[];
    for(var i=0;i<v.length&&i<8;i++){
      var it=v[i];
      if(it==null)continue;
      if(typeof it==='object'){
        if(it.en)parts.push(String(it.en));
        else if(it.name)parts.push(String(it.name)+(it.iso2?' ('+it.iso2+')':''));
        else if(it.iso2&&it.pct!=null)parts.push(it.iso2+' '+it.pct+'%');
        else if(it.texto)parts.push(String(it.texto));
        else {var ks=Object.keys(it).filter(function(x){return !/_es$/.test(x);});parts.push(ks.map(function(x){return (LABELS[x]||x)+': '+humanVal(x,it[x]);}).join(', '));}
      }else parts.push(String(it));
    }
    return parts.join('; ');
  }
  if(typeof v==='object'){
    if(v.valor!=null)return v.valor+' '+String(v.unidad||'').replace('_y','/tahun');
    if(v.texto)return String(v.texto)+(v.fecha?' ('+v.fecha+')':'');
    var ks2=Object.keys(v).filter(function(x){return !/_es$/.test(x);});
    return ks2.map(function(x){return (LABELS[x]||x)+': '+humanVal(x,v[x]);}).join(', ');
  }
  if(typeof v==='boolean')return v?'Ya':'Tidak';
  return String(v);
}
function detailRows(L,p,rec){
  var rows=[];var seen={};
  function push(k,v,sans){if(v==null||v===''||seen[k])return;seen[k]=1;var t=String(v);if(t.length>420)t=t.slice(0,420)+'\u2026';rows.push({k:k,v:t,sans:sans||t.length>34});}
  var name=pickName(p);
  push('Nama',name||'Belum diketahui',true);
  if(L.id==='gev-resources'){
    push('Jenis sumber daya',humanVal('commodity',p.commodity)||'Belum diketahui',true);
    push('Lokasi',(p.ctx_en?String(p.ctx_en).split('\u2014')[0].trim():'')||p.iso2||'Belum diketahui',true);
  }else if(L.id==='gev-energy'){
    push('Jenis',humanVal('tipo',p.tipo)||p.kategori||'Energi / pipa',true);
    push('Rute',(p.desde||p.hasta)?((p.desde||'?')+' \u2192 '+(p.hasta||'?')):'',true);
  }else{
    push('Jenis / kategori',p.kategori||humanVal('type',p.type)||L.label,true);
    push('Lokasi',p.city||p.location||p.country||p.iso2||'',true);
  }
  push('Koordinat',(rec.lat!=null&&rec.lng!=null)?fmtCoord(rec.lat,rec.lng):'Belum diketahui');
  push('Status',humanVal('status',p.status||p.estado)||'Belum diketahui',true);
  var order=['risk','operator_en','operador','controlled_by','output_en','share','capacidad','km','desde_anio','comercial','sanciones','ctx_en','desc_en','disruption_en','deps','markets','customers','declaracion','capacity','fuel','owner','city','country','region','iata','icao','code','mmsi','flag','destination','date','year','source','url'];
  for(var i=0;i<order.length;i++){var k=order[i];if(p[k]!=null&&p[k]!=='')push(LABELS[k]||k,humanVal(k,p[k]));}
  for(var k2 in p){
    if(k2==='kategori'||k2==='lat'||k2==='lon'||k2==='coords'||/_es$/.test(k2)||seen[LABELS[k2]||k2])continue;
    if(order.indexOf(k2)>=0||['name','nombre','nama','title','commodity','sym','iso2','status','estado','tipo','desde','hasta'].indexOf(k2)>=0)continue;
    var v2=humanVal(k2,p[k2]);if(v2)push(LABELS[k2]||k2.replace(/_/g,' '),v2);
  }
  push('Sumber data','Snapshot statis '+L.label+' (berkas '+L.url+')',true);
  push('Waktu data','Belum diketahui (snapshot, bukan data live)',true);
  return rows;
}
function resolveEntity(entId){
  if(typeof entId!=='string')return null;
  for(var i=0;i<GEV.length;i++){
    var L=GEV[i];
    if(entId.indexOf(L.prefix)===0){
      var st=state[L.id];if(!st)return null;
      var rec=st.meta[entId];if(!rec)return null;
      var p=rec.props||{};
      return {badge:L.label,badgeColor:L.color,title:(pickName(p)||L.label),subtitle:(p.kategori||L.label),lat:rec.lat,lng:rec.lng,flyHeight:rec.flyHeight,rows:detailRows(L,p,rec)};
    }
  }
  return null;
}
function boot(){
  for(var i=0;i<GEV.length;i++){
    var L=GEV[i];
    state[L.id]={on:false,data:null,err:false,loading:false,count:0,meta:{},rowEl:null};
    if(window.__damarUnify){
      state[L.id].on=window.__damarUnify.getStored(L.store,false);
      window.__damarUnify.registerResolver(L.prefix,resolveEntity);
    }
    ensureRow(L);
    syncRow(L);
    if(state[L.id].on)loadLayer(L);
  }
}
if(typeof window!=='undefined')window.__gevLayers={state:state,GEV:GEV,resolveEntity:resolveEntity,detailRows:detailRows,
 toggle:function(id){for(var i=0;i<GEV.length;i++)if(GEV[i].id===id){toggleLayer(GEV[i]);return state[id].on;}return null;},
 setOn:function(id,on){for(var i=0;i<GEV.length;i++)if(GEV[i].id===id){if(state[id].on!==!!on)toggleLayer(GEV[i]);return state[id].on;}return null;},
 isOn:function(id){return !!(state[id]&&state[id].on);},
 reload:function(id){for(var i=0;i<GEV.length;i++)if(GEV[i].id===id){state[id].data=null;loadLayer(GEV[i]);return true;}return false;}};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();
</script>`;

// Panel Status Feed Polling Jujur (Segar / Basi / Mati) untuk 4 feed snapshot
// yang diperbarui secara berkala ke endpoint publik resmi (Penerbangan, Kapal
// AIS, Kebakaran Aktif FIRMS, dan Gempa Bumi USGS + BMKG).
const DAMAR_FEED_STATUS_SCRIPT = `<script id="damar-feed-status">(function(){
var LAYER_ID='damar-feed-status';
var POLL_MS=30000;
var state={open:true,data:null,err:false,loading:false,rowEl:null,timer:null,openFeed:null,items:{},itemsLoading:{},query:{},upstreamOn:{}};
var TONE_META={fresh:{label:'SEGAR',color:'#22c55e'},stale:{label:'BASI',color:'#f59e0b'},dead:{label:'MATI',color:'#ef4444'},static:{label:'STATIS',color:'#60a5fa'}};
var UPSTREAM={flights:['flight','penerbangan','aircraft','pesawat'],'ais-live-vessels':['vessel','kapal','ais','ship'],'local-firms':['fire','kebakaran','firms','hotspot'],earthquakes:['earthquake','gempa','quake']};
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function num(v){var n=Number(v);return Number.isFinite(n)?n:null;}
function fmtInt(v){var n=Number(v);if(!Number.isFinite(n))return '-';return String(Math.round(n)).replace(/\\B(?=(\\d{3})+(?!\\d))/g,'.');}
function fmtWib(ms){var n=Number(ms);if(!Number.isFinite(n)||n<=0)return 'belum ada';var w=new Date(n+7*3600000);
 return String(w.getUTCDate()).padStart(2,'0')+'/'+String(w.getUTCMonth()+1).padStart(2,'0')+' '+String(w.getUTCHours()).padStart(2,'0')+':'+String(w.getUTCMinutes()).padStart(2,'0')+':'+String(w.getUTCSeconds()).padStart(2,'0')+' WIB';}
function endpointFor(f){
 if(f.id==='flights')return '/api/flights';
 if(f.id==='ais-live-vessels')return '/api/vessels';
 if(f.id==='firms'||f.id==='local-firms')return '/api/firms';
 if(f.id==='earthquakes')return '/damar-data/earthquakes.geojson';
 if(f.endpointLabel&&f.endpointLabel.indexOf('/damar-data/')===0)return f.endpointLabel;
 return null;
}
function itemsFrom(f,json){
 var out=[];
 if(f.id==='flights'){(json.states||[]).forEach(function(s){if(!s)return;out.push({title:String(s[1]||s[0]||'Pesawat').trim()||'Pesawat',sub:(s[2]||'')+' \\u00B7 '+(num(s[7])!=null?Math.round(s[7])+' m':'ketinggian belum diketahui'),lat:num(s[6]),lng:num(s[5]),rows:[['Negara asal',s[2]],['Ketinggian (m)',num(s[7])!=null?Math.round(s[7]):null],['Kecepatan (m/dtk)',num(s[9])!=null?Math.round(s[9]):null],['Haluan (derajat)',num(s[10])!=null?Math.round(s[10]):null],['Di darat',s[8]?'Ya':'Tidak'],['Waktu posisi',s[3]?fmtWib(s[3]*1000):null]]});});}
 else if(f.id==='ais-live-vessels'){(json.rows||[]).forEach(function(r){out.push({title:r.name||('MMSI '+r.mmsi),sub:(r.type||'Kapal')+(r.destination?' \\u2192 '+r.destination:''),lat:num(r.lat),lng:num(r.lon),rows:[['MMSI',r.mmsi],['Jenis',r.type],['Tujuan',r.destination],['Kecepatan (knot)',r.speed],['Haluan (derajat)',r.course],['Posisi terakhir',r.last_position_epoch?fmtWib(r.last_position_epoch*1000):r.last_position_UTC]]});});}
 else if(f.id==='firms'||f.id==='local-firms'){(json.fires||[]).forEach(function(r,i){out.push({title:'Titik api '+(i+1),sub:(r.satellite||'')+' '+(r.instrument||'')+' \\u00B7 FRP '+(r.frp!=null?r.frp:'-'),lat:num(r.lat),lng:num(r.lon),rows:[['Satelit',r.satellite],['Instrumen',r.instrument],['FRP (MW)',r.frp],['Keyakinan',r.confidence],['Tanggal akuisisi',r.acqDate],['Jam akuisisi (UTC)',r.acqTime],['Siang/malam',r.daynight]]});});}
 else if(json&&Array.isArray(json.features)){json.features.forEach(function(ft,i){
   var g=ft.geometry||{},p=ft.properties||{},lat=null,lng=null;
   if(g.type==='Point'&&g.coordinates){lng=num(g.coordinates[0]);lat=num(g.coordinates[1]);}
   else if(g.coordinates){var c=g.coordinates;while(Array.isArray(c)&&Array.isArray(c[0]))c=c[0];if(Array.isArray(c)){lng=num(c[0]);lat=num(c[1]);}}
   var title=p.name||p.nombre||p.nama||p.title||p.place||p.head_en||(f.label+' '+(i+1));
   var sub=p.kategori||p.place||(p.mag!=null?'M'+p.mag:'')||p.commodity||p.tipo||'';
   out.push({title:String(title),sub:String(sub),lat:lat,lng:lng,props:p,feedLabel:f.label,gevId:f.id});
 });}
 return out;
}
function loadItems(f,force){
 var ep=endpointFor(f);if(!ep)return;
 if(state.items[f.id]&&!force)return;
 if(state.itemsLoading[f.id])return;
 state.itemsLoading[f.id]=true;renderPanel();
 fetch(ep,{cache:'no-store'}).then(function(r){if(!r.ok)throw new Error('HTTP_'+r.status);return r.json();})
 .then(function(json){state.items[f.id]=itemsFrom(f,json);state.itemsLoading[f.id]=false;renderPanel();})
 .catch(function(){state.items[f.id]=[];state.itemsLoading[f.id]=false;renderPanel();});
}
function upstreamRow(feedId){
 var names=UPSTREAM[feedId]||[];var rows=document.querySelectorAll('#data-toggles .data-toggle-row');
 for(var i=0;i<rows.length;i++){if(rows[i].closest&&rows[i].closest('#damar-id-layers'))continue;
  var t=(rows[i].textContent||'').toLowerCase();
  for(var j=0;j<names.length;j++)if(t.indexOf(names[j])>=0)return rows[i];}
 return null;
}
function layerIsOn(f){
 if(f.id.indexOf('gev-')===0)return !!(window.__gevLayers&&window.__gevLayers.isOn(f.id));
 return !!state.upstreamOn[f.id];
}
function setLayer(f,on){
 if(f.id.indexOf('gev-')===0){if(window.__gevLayers)window.__gevLayers.setOn(f.id,on);return;}
 var row=upstreamRow(f.id);
 if(row){var btn=row.querySelector('.data-toggle-btn')||row.querySelector('button')||row;
   var pressed=btn.getAttribute&&btn.getAttribute('aria-pressed');
   var isOn=pressed==='true'||(btn.classList&&btn.classList.contains('active')&&!/off|nonaktif/i.test(btn.textContent||''));
   if(isOn!==on)btn.click();
   state.upstreamOn[f.id]=on;
 }else state.upstreamOn[f.id]=on;
}
function focusItem(f,it){
 var rows=[];
 if(it.props&&window.__gevLayers&&window.__gevLayers.detailRows){
   var L=null;window.__gevLayers.GEV.forEach(function(x){if(x.id===f.id)L=x;});
   if(L)rows=window.__gevLayers.detailRows(L,it.props,{lat:it.lat,lng:it.lng});
 }else{
   (it.rows||[]).forEach(function(r){if(r[1]!=null&&r[1]!=='')rows.push({k:r[0],v:String(r[1]),sans:String(r[1]).length>34});});
   rows.push({k:'Koordinat',v:(it.lat!=null&&it.lng!=null)?it.lat.toFixed(5)+', '+it.lng.toFixed(5):'Belum diketahui \\u2014 item ini tidak punya koordinat, jadi peta tidak digerakkan'});
   rows.push({k:'Sumber data',v:f.endpointLabel||f.label,sans:true});
   rows.push({k:'Status feed',v:(TONE_META[f.state]||TONE_META.dead).label+' \\u00B7 obs '+fmtWib(f.observedAtMs),sans:true});
 }
 if(window.__damarUnify){
   window.__damarUnify.showCard({badge:f.label,title:it.title,subtitle:it.sub||'',lat:it.lat,lng:it.lng,flyHeight:120000,rows:rows});
   if(it.lat!=null&&it.lng!=null)window.__damarUnify.flyTo(it.lng,it.lat,120000);
 }
}
function injectStyle(){
 if(document.getElementById('damar-feed-status-style'))return;
 var st=document.createElement('style');st.id='damar-feed-status-style';
 st.textContent=''
 +'.dfs-summary{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 4px 6px;font-size:10px;color:rgba(253,243,208,.74);border-bottom:1px solid rgba(242,193,78,.12)}'
 +'.dfs-list{display:flex;flex-direction:column;gap:4px;padding:5px 2px 2px}'
 +'.dfs-card{display:flex;flex-direction:column;gap:3px;padding:6px 7px;border-radius:6px;background:rgba(255,255,255,.028);border:1px solid rgba(242,193,78,.14);cursor:pointer}'
 +'.dfs-card:hover{border-color:rgba(242,193,78,.45)}'
 +'.dfs-top{display:flex;align-items:center;justify-content:space-between;gap:6px}'
 +'.dfs-title{font-size:11px;font-weight:600;color:#fdf3d0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
 +'.dfs-badges{display:flex;align-items:center;gap:5px;flex:none}'
 +'.dfs-count{font-family:"JetBrains Mono",monospace;font-size:10.5px;color:#f2c14e}'
 +'.dfs-badge{font-family:"JetBrains Mono",monospace;font-size:9px;font-weight:700;padding:1px 6px;border-radius:999px;border:1px solid currentColor;line-height:1.4}'
 +'.dfs-meta{font-size:9.5px;color:rgba(253,243,208,.66);line-height:1.35}'
 +'.dfs-detail{display:none;flex-direction:column;gap:5px;margin-top:4px;border-top:1px solid rgba(242,193,78,.14);padding-top:6px;cursor:default}'
 +'.dfs-card[data-open="true"] .dfs-detail{display:flex}'
 +'.dfs-actions{display:flex;gap:5px;flex-wrap:wrap}'
 +'.dfs-btn{appearance:none;background:rgba(242,193,78,.12);border:1px solid rgba(242,193,78,.35);color:#f2c14e;border-radius:6px;padding:3px 8px;font-size:10px;font-weight:600;cursor:pointer}'
 +'.dfs-btn:hover{background:rgba(242,193,78,.25)}'
 +'.dfs-search{width:100%;box-sizing:border-box;background:rgba(255,255,255,.05);border:1px solid rgba(242,193,78,.25);border-radius:6px;color:#fdf3d0;padding:5px 7px;font-size:11px}'
 +'.dfs-items{display:flex;flex-direction:column;gap:2px;max-height:220px;overflow-y:auto;scrollbar-width:thin}'
 +'.dfs-item{display:flex;flex-direction:column;gap:1px;text-align:left;appearance:none;background:rgba(255,255,255,.03);border:1px solid rgba(242,193,78,.1);border-radius:5px;color:#fdf3d0;padding:5px 7px;cursor:pointer;font-size:10.5px}'
 +'.dfs-item:hover{border-color:rgba(242,193,78,.5)}'
 +'.dfs-item small{color:rgba(253,243,208,.62);font-size:9.5px}'
 +'[data-layer-id="damar-feed-status"] .data-name{white-space:nowrap}';
 (document.head||document.documentElement).appendChild(st);
}
function ensureRow(){
 injectStyle();
 if(!state.rowEl){
  var el=document.createElement('div');
  el.className='data-toggle-row damar-layer-row';
  el.setAttribute('data-layer-id',LAYER_ID);
  el.setAttribute('data-layer-name','Status Feed');
  el.setAttribute('data-open','true');
  el.innerHTML=''
   +'<div class="data-toggle-top">'
   +'<div class="data-toggle-left damar-row-trigger" role="button" tabindex="0" aria-expanded="true">'
   +'<span class="data-icon" aria-hidden="true"><span class="damar-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg></span></span>'
   +'<span class="data-name">Status Feed</span><span class="damar-exp-chev" aria-hidden="true">\\u25BC</span></div>'
   +'<div class="data-toggle-right"><span class="data-count">18</span>'
   +'<button type="button" class="data-toggle-btn active" data-feed-state="nominal" aria-pressed="true" title="Segarkan status feed">PANTAU</button></div></div>'
   +'<div class="data-toggle-meta damar-row-trigger">Klik kartu feed: nyalakan lapisan, lihat item, fokus titik. Segar, basi, statis jujur.</div>'
   +'<div class="damar-layer-expand">'
   +'<div class="dfs-summary"><span class="dfs-stamp">Memeriksa feed...</span><button type="button" class="df-refresh dfs-btn">Segarkan</button></div>'
   +'<div class="dfs-list"></div></div>';
  var triggers=el.querySelectorAll('.damar-row-trigger');
  function toggleOpen(){state.open=!state.open;el.setAttribute('data-open',state.open?'true':'false');
   var lt=el.querySelector('.data-toggle-left');if(lt)lt.setAttribute('aria-expanded',state.open?'true':'false');}
  for(var i=0;i<triggers.length;i++){triggers[i].addEventListener('click',toggleOpen);
   triggers[i].addEventListener('keydown',function(ev){if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();toggleOpen();}});}
  el.querySelector('.data-toggle-btn').addEventListener('click',function(ev){ev.stopPropagation();refreshAll();});
  el.querySelector('.df-refresh').addEventListener('click',function(ev){ev.stopPropagation();refreshAll();});
  el.querySelector('.dfs-list').addEventListener('click',function(ev){
   var card=ev.target.closest?ev.target.closest('.dfs-card'):null;if(!card)return;
   var feedId=card.getAttribute('data-feed-id');
   var feeds=(state.data&&state.data.feeds)||[];var f=null;
   feeds.forEach(function(x){if(x.id===feedId)f=x;});if(!f)return;
   var actBtn=ev.target.closest?ev.target.closest('[data-dfs-act]'):null;
   if(actBtn){ev.stopPropagation();var act=actBtn.getAttribute('data-dfs-act');
     if(act==='toggle'){setLayer(f,!layerIsOn(f));renderPanel();}
     else if(act==='refresh'){loadItems(f,true);if(f.id.indexOf('gev-')===0&&window.__gevLayers)window.__gevLayers.reload(f.id);loadStatus();}
     return;}
   var itemBtn=ev.target.closest?ev.target.closest('.dfs-item'):null;
   if(itemBtn){ev.stopPropagation();var idx=Number(itemBtn.getAttribute('data-idx'));
     var list=filteredItems(f);if(list[idx])focusItem(f,list[idx]);return;}
   if(ev.target.closest&&ev.target.closest('.dfs-detail'))return;
   if(state.openFeed===feedId){state.openFeed=null;}
   else{state.openFeed=feedId;setLayer(f,true);loadItems(f,false);}
   renderPanel();
  });
  el.querySelector('.dfs-list').addEventListener('input',function(ev){
   if(!ev.target.classList||!ev.target.classList.contains('dfs-search'))return;
   var card=ev.target.closest('.dfs-card');if(!card)return;
   state.query[card.getAttribute('data-feed-id')]=ev.target.value;
   var pos=ev.target.selectionStart;renderPanel();
   var again=el.querySelector('.dfs-card[data-open="true"] .dfs-search');
   if(again){again.focus();try{again.setSelectionRange(pos,pos);}catch(e){}}
  });
  state.rowEl=el;
 }
 if(window.__damarUnify)window.__damarUnify.mountRow(LAYER_ID,state.rowEl);
 return state.rowEl;
}
function filteredItems(f){
 var list=state.items[f.id]||[];var q=String(state.query[f.id]||'').toLowerCase().trim();
 if(!q)return list;
 return list.filter(function(it){return (it.title+' '+(it.sub||'')).toLowerCase().indexOf(q)>=0;});
}
function renderPanel(){
 var el=ensureRow();if(!el)return;
 var stamp=el.querySelector('.dfs-stamp'),list=el.querySelector('.dfs-list'),tog=el.querySelector('.data-toggle-btn');
 if(!state.data){stamp.textContent=state.err?'Status tidak terjangkau':'Memeriksa feed...';
  list.innerHTML='<div class="df-empty">'+(state.err?'Gagal membaca status feed bridge.':'Memuat status feed...')+'</div>';return;}
 var feeds=Array.isArray(state.data.feeds)?state.data.feeds:[];
 var cnt={fresh:0,stale:0,dead:0,static:0};var html='';
 feeds.forEach(function(f){
  var stKey=String(f.state||'dead').toLowerCase();var meta=TONE_META[stKey]||TONE_META.dead;
  if(cnt[stKey]!=null)cnt[stKey]++;else cnt.dead++;
  var modeTxt=f.mode==='live'?'Polling langsung':(f.mode==='seed'?'Titik awal (seed usang)':(f.mode==='static'?'Snapshot statis (bukan live)':'Tidak tersedia'));
  var isOpen=state.openFeed===f.id;var on=layerIsOn(f);
  html+='<div class="dfs-card" data-feed-id="'+esc(f.id||'')+'" data-feed-honest="'+esc(stKey)+'" data-open="'+(isOpen?'true':'false')+'" role="button" tabindex="0" aria-expanded="'+(isOpen?'true':'false')+'">'
   +'<div class="dfs-top"><span class="dfs-title">'+esc(f.label||f.id||'Feed')+'</span>'
   +'<span class="dfs-badges"><span class="dfs-count">'+esc(fmtInt(f.count))+'</span><span class="dfs-badge" style="color:'+meta.color+'">'+esc(meta.label)+'</span></span></div>'
   +'<div class="dfs-meta">'+esc(f.endpointLabel||'')+' \\u00B7 interval '+esc(f.cadenceLabel||'-')+'</div>'
   +'<div class="dfs-meta">'+esc(modeTxt)+' \\u00B7 obs: '+esc(fmtWib(f.observedAtMs))+(f.detail?' \\u00B7 '+esc(f.detail):'')+'</div>'
   +'<div class="dfs-detail">'
   +'<div class="dfs-actions"><button type="button" class="dfs-btn" data-dfs-act="toggle">'+(on?'Matikan lapisan':'Nyalakan lapisan')+'</button>'
   +'<button type="button" class="dfs-btn" data-dfs-act="refresh">Segarkan feed ini</button></div>'
   +'<input type="search" class="dfs-search" placeholder="Cari item di '+esc(f.label||f.id)+'..." value="'+esc(state.query[f.id]||'')+'">';
  if(isOpen){
   if(state.itemsLoading[f.id])html+='<div class="dfs-meta">Memuat item asli...</div>';
   else{
    var items=filteredItems(f);
    html+='<div class="dfs-meta">'+fmtInt(items.length)+' item'+(state.query[f.id]?' cocok pencarian':'')+' \\u00B7 klik item untuk detail dan fokus peta</div><div class="dfs-items">';
    items.slice(0,80).forEach(function(it,idx){
     html+='<button type="button" class="dfs-item" data-idx="'+idx+'"><span>'+esc(it.title)+'</span><small>'+esc(it.sub||'')+((it.lat!=null&&it.lng!=null)?' \\u00B7 '+it.lat.toFixed(3)+', '+it.lng.toFixed(3):' \\u00B7 tanpa koordinat')+'</small></button>';
    });
    if(!items.length)html+='<div class="dfs-meta">Tidak ada item. Status di atas apa adanya, tidak dikarang.</div>';
    html+='</div>';
   }
  }
  html+='</div></div>';
 });
 list.innerHTML=html;
 var parts=[];if(cnt.fresh)parts.push(cnt.fresh+' segar');if(cnt.stale)parts.push(cnt.stale+' basi');
 if(cnt.dead)parts.push(cnt.dead+' mati');if(cnt.static)parts.push(cnt.static+' statis');
 stamp.textContent=parts.length?parts.join(' \\u00B7 '):'tidak ada feed';
 var dc=el.querySelector('.data-count');if(dc)dc.textContent=String(feeds.length);
 if(tog){tog.className='data-toggle-btn active';
  if(cnt.dead>0){tog.classList.add('feed-unavailable');tog.textContent=cnt.fresh+'/'+feeds.length+' SEGAR';}
  else if(cnt.stale>0){tog.classList.add('feed-stale');tog.textContent=cnt.fresh+' SEGAR \\u00B7 '+cnt.stale+' BASI';}
  else if(cnt.static>0&&cnt.fresh===0){tog.classList.add('feed-static');tog.textContent='SEMUA STATIS';}
  else if(cnt.static>0){tog.classList.add('feed-live');tog.textContent=cnt.fresh+' SEGAR \\u00B7 '+cnt.static+' STATIS';}
  else{tog.classList.add('feed-live');tog.textContent='SEMUA SEGAR';}}
}
function loadStatus(){
 if(state.loading)return;state.loading=true;
 fetch('/damar-data/feed-status.json',{cache:'no-store'})
 .then(function(r){if(!r.ok)throw new Error('HTTP_'+r.status);return r.json();})
 .then(function(json){state.data=json;state.err=false;state.loading=false;renderPanel();})
 .catch(function(){state.err=true;state.loading=false;renderPanel();});
}
function refreshAll(){
 loadStatus();
 var feeds=(state.data&&state.data.feeds)||[];
 feeds.forEach(function(f){if(state.openFeed===f.id){loadItems(f,true);
   if(f.id.indexOf('gev-')===0&&window.__gevLayers)window.__gevLayers.reload(f.id);}});
}
function boot(){ensureRow();renderPanel();loadStatus();if(!state.timer)state.timer=setInterval(loadStatus,POLL_MS);}
window.__damarFeedStatus={state:state,refreshAll:refreshAll,loadItems:loadItems,setLayer:setLayer,layerIsOn:layerIsOn};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

// Upstream command dock integration (Owner correction 2026-12-15): NO extra
// box. The built-in Mata Dewa box (mic, omnibar search, chat) is wired to
// Damar Core: mic uses Damar voice via the parent Presence, omnibar search
// understands place/layer/weather/lightning intent and moves the globe,
// chat sends a real Core turn and the answer renders in the built-in chat
// panel. Upstream's own AI provider is intercepted: one assistant, Damar.
const DAMAR_DOCK_SCRIPT = `<script id="damar-dock-script">(function(){
var CITIES={jakarta:[-6.2088,106.8456],bogor:[-6.5971,106.806],depok:[-6.4025,106.7942],tangerang:[-6.1783,106.6319],bekasi:[-6.2383,106.9756],bandung:[-6.9175,107.6191],cirebon:[-6.732,108.5523],semarang:[-6.9667,110.4167],solo:[-7.5755,110.8243],surakarta:[-7.5755,110.8243],yogyakarta:[-7.7956,110.3695],jogja:[-7.7956,110.3695],surabaya:[-7.2575,112.7521],malang:[-7.9666,112.6326],medan:[3.5952,98.6722],padang:[-0.9471,100.4172],pekanbaru:[0.5071,101.4478],batam:[1.0456,104.0305],palembang:[-2.9761,104.7754],'bandar lampung':[-5.3971,105.2668],'banda aceh':[5.5483,95.3238],pontianak:[-0.0263,109.3425],banjarmasin:[-3.3186,114.5944],samarinda:[-0.5022,117.1536],balikpapan:[-1.2379,116.8529],makassar:[-5.1477,119.4327],palu:[-0.9003,119.878],kendari:[-3.9985,122.5129],manado:[1.4748,124.8421],denpasar:[-8.65,115.2167],mataram:[-8.5833,116.1167],kupang:[-10.1772,123.607],ambon:[-3.6954,128.1814],jayapura:[-2.5333,140.7167],sorong:[-0.8762,131.2558]};
var LAYERS=[
 {keys:['petir','sambaran','lightning'],row:'damar-lightning',label:'Sambaran Petir'},
 {keys:['banjir','sungai','flood'],row:'damar-flood',label:'Banjir dan Air'},
 {keys:['kereta','rail','stasiun'],row:'damar-rail',label:'Kereta'},
 {keys:['bus','transjakarta'],row:'damar-bus',label:'Bus'},
 {keys:['penerbangan','pesawat','flight'],feed:'flights',label:'Penerbangan'},
 {keys:['kapal','ais','vessel'],feed:'ais-live-vessels',label:'Kapal AIS'},
 {keys:['kebakaran','titik api','fire','firms'],feed:'firms',label:'Kebakaran'},
 {keys:['gempa','earthquake'],feed:'earthquakes',label:'Gempa'},
 {keys:['bandara','airport'],gev:'gev-airports',label:'Bandara'},
 {keys:['pembangkit','power'],gev:'gev-power',label:'Pembangkit Listrik'},
 {keys:['pelabuhan','port'],gev:'gev-ports',label:'Pelabuhan'},
 {keys:['energi','pipa','pipeline'],gev:'gev-energy',label:'Energi dan Pipa'},
 {keys:['sumber daya','tambang','resources'],gev:'gev-resources',label:'Sumber Daya Strategis'},
 {keys:['nuklir','nuclear'],gev:'gev-nuclear',label:'Nuklir'},
 {keys:['cctv','kamera'],upstream:['cctv','camera','kamera'],label:'CCTV'}
];
var seq=0,pending={};
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function findCity(text){
 var t=' '+String(text||'').toLowerCase().replace(/[^a-z0-9]+/g,' ')+' ';var best=null;
 Object.keys(CITIES).forEach(function(k){if(t.indexOf(' '+k+' ')>=0&&(!best||k.length>best.length))best=k;});
 return best?{name:best.replace(/\\b\\w/g,function(c){return c.toUpperCase();}),lat:CITIES[best][0],lng:CITIES[best][1]}:null;
}
function fly(city,h){if(window.__damarUnify&&city)window.__damarUnify.flyTo(city.lng,city.lat,h||90000);}
function setRowLayer(rowId){
 var row=document.querySelector('[data-layer-id="'+rowId+'"]');if(!row)return false;
 var btn=row.querySelector('.data-toggle-btn');
 var on=btn&&(btn.getAttribute('aria-pressed')==='true'||/live|aktif|segar|statis/i.test(btn.textContent||'')&&!/nonaktif/i.test(btn.textContent||''));
 if(!on){var trig=row.querySelector('.damar-row-trigger')||btn;if(trig)trig.click();}
 return true;
}
function applyIntent(text){
 var t=String(text||'').toLowerCase();var city=findCity(text);var acted=[];
 LAYERS.forEach(function(L){
  if(!L.keys.some(function(k){return t.indexOf(k)>=0;}))return;
  if(L.gev&&window.__gevLayers){window.__gevLayers.setOn(L.gev,true);acted.push(L.label);}
  else if(L.row&&setRowLayer(L.row))acted.push(L.label);
  else if(L.feed&&window.__damarFeedStatus&&stateFeed(L.feed)){window.__damarFeedStatus.setLayer(stateFeed(L.feed),true);acted.push(L.label);}
  else if(L.upstream){var rows=document.querySelectorAll('#data-toggles .data-toggle-row');
    for(var i=0;i<rows.length;i++){if(rows[i].closest&&rows[i].closest('#damar-id-layers'))continue;
     var tx=(rows[i].textContent||'').toLowerCase();
     if(L.upstream.some(function(k){return tx.indexOf(k)>=0;})){var b=rows[i].querySelector('.data-toggle-btn')||rows[i].querySelector('button');if(b)b.click();acted.push(L.label);break;}}}
 });
 if(city){fly(city);acted.push(city.name);}
 return {city:city,acted:acted};
}
function stateFeed(id){var feeds=(window.__damarFeedStatus&&window.__damarFeedStatus.state.data&&window.__damarFeedStatus.state.data.feeds)||[];
 for(var i=0;i<feeds.length;i++)if(feeds[i].id===id)return feeds[i];return null;}
function openChat(){
 var panel=document.getElementById('gev-chat-panel');
 if(panel&&panel.hidden){var btn=document.getElementById('gev-chat-button');if(btn)btn.click();}
 if(panel)panel.hidden=false;
 var empty=document.getElementById('gev-chat-empty');if(empty)empty.hidden=true;
 return panel;
}
function appendMsg(role,text,msgId){
 openChat();
 var list=document.getElementById('gev-chat-messages');if(!list)return null;
 var el=msgId?document.getElementById(msgId):null;
 if(!el){el=document.createElement('div');el.className='gev-chat-message';el.setAttribute('data-role',role);
  if(msgId)el.id=msgId;
  el.innerHTML='<small>'+(role==='user'?'KAMU':'DAMAR')+'</small><span></span>';list.appendChild(el);}
 el.querySelector('span').textContent=text;
 list.scrollTop=list.scrollHeight;
 return el;
}
function setStatus(text){var s=document.getElementById('gev-chat-status');if(s)s.textContent=text||'';}
function showPanel(question,body){appendMsg('assistant',body);}
function ask(text){
 var intent=applyIntent(text);
 var id='md-'+(++seq)+'-'+Date.now();
 pending[id]={question:text};
 appendMsg('user',text);
 appendMsg('assistant','Damar berpikir...'+(intent.acted.length?' (peta: '+intent.acted.join(', ')+')':''),'damar-msg-'+id);
 setStatus('Damar Core menjawab...');
 try{window.parent.postMessage({type:'damar-matadewa-chat',id:id,text:text,
   context:{city:intent.city?intent.city.name:null,lat:intent.city?intent.city.lat:null,lng:intent.city?intent.city.lng:null,layers:intent.acted}},'*');}
 catch(e){appendMsg('assistant','Gagal mengirim ke Damar Core: '+e.message,'damar-msg-'+id);setStatus('');}
}
function voice(){
 var id='mdv-'+(++seq)+'-'+Date.now();pending[id]={question:'Suara'};
 var mic=document.getElementById('gev-voice-button');if(mic)mic.setAttribute('aria-pressed','true');
 appendMsg('assistant','Mendengarkan... bicara lalu jeda, atau klik mikrofon lagi.','damar-msg-'+id);
 try{window.parent.postMessage({type:'damar-matadewa-voice',id:id},'*');}
 catch(e){appendMsg('assistant','Gagal membuka suara Damar: '+e.message,'damar-msg-'+id);if(mic)mic.removeAttribute('aria-pressed');}
}
window.addEventListener('message',function(ev){
 var d=ev.data||{};
 if(d.type==='damar-matadewa-answer'){
  var p=pending[d.id]||{};delete pending[d.id];
  var mic=document.getElementById('gev-voice-button');if(mic)mic.removeAttribute('aria-pressed');
  if(d.transcript){applyIntent(d.transcript);appendMsg('user',d.transcript);}
  appendMsg('assistant',d.text||'(Damar tidak memberi jawaban teks)','damar-msg-'+d.id);
  setStatus('');
 }else if(d.type==='damar-matadewa-delta'){
  appendMsg('assistant',d.text||'...','damar-msg-'+d.id);
 }
});
// Satu box bawaan Mata Dewa saja (koreksi owner 2026-12-15): mic, pencarian
// omnibar, dan chat bawaan diintegrasikan ke Damar Core. Tidak ada box
// tambahan yang menimpa box bawaan.
document.addEventListener('click',function(ev){
 var sc=ev.target.closest?ev.target.closest('[data-damar-shortcut]'):null;
 if(sc){ev.preventDefault();ev.stopPropagation();ask(sc.dataset.damarShortcut);return;}
 var mic=ev.target.closest?ev.target.closest('#gev-voice-button'):null;
 if(mic){ev.preventDefault();ev.stopPropagation();voice();return;}
},true);
document.addEventListener('submit',function(ev){
 if(ev.target&&ev.target.id==='gev-chat-form'){ev.preventDefault();ev.stopPropagation();
  var inp=document.getElementById('gev-chat-input');var text=inp?inp.value.trim():'';if(inp)inp.value='';if(text)ask(text);}
},true);
document.addEventListener('keydown',function(ev){
 if(ev.key!=='Enter')return;
 var el=ev.target;
 if(el&&el.id==='gev-omnibar-input'){
  var text=el.value.trim();if(!text)return;
  if(/cuaca|hujan|suhu|petir|sambaran|gempa|banjir|cctv|penerbangan|pesawat|kapal|kebakaran|satelit|kapan|bagaimana|apa|cek|tanya/i.test(text)){
   ev.preventDefault();ev.stopPropagation();ask(text);return;}
  var intent=applyIntent(text);
  if(intent.acted.length){ev.preventDefault();ev.stopPropagation();el.value='';
   el.dispatchEvent(new Event('input',{bubbles:true}));setStatus('Peta: '+intent.acted.join(', '));}
 }
},true);
var SHORTCUTS=['Cuaca Semarang','Kapan terakhir ada sambaran petir di Bogor','Gempa Indonesia','CCTV Jakarta','Penerbangan Indonesia','Kapal Indonesia','Kebakaran Indonesia'];
function relabel(){
 var inp=document.getElementById('gev-chat-input');
 // Pintasan konteks Indonesia (owner 2026-12-15): jangan terbang ke Tokyo.
 var panel=document.getElementById('gev-chat-panel');
 if(panel){
  var btns=panel.querySelectorAll('button');
  var si=0;
  for(var bi=0;bi<btns.length;bi++){
   var bt=btns[bi].textContent||'';
   if(/tokyo|paris|florida|new york|london|san francisco|japan|atlantic/i.test(bt)&&!btns[bi].dataset.damarShortcut){
    btns[bi].dataset.damarShortcut=SHORTCUTS[si%SHORTCUTS.length];btns[bi].textContent=SHORTCUTS[si%SHORTCUTS.length];si++;}
  }
  if(!panel.querySelector('.damar-shortcuts')){
   var form=document.getElementById('gev-chat-form');
   if(form&&form.parentNode){
    var row=document.createElement('div');row.className='damar-shortcuts';
    row.style.cssText='display:flex;flex-wrap:wrap;gap:4px;padding:4px 8px';
    SHORTCUTS.forEach(function(s){
     var b=document.createElement('button');b.type='button';b.textContent=s;b.dataset.damarShortcut=s;
     b.style.cssText='font-size:10px;padding:2px 8px;border-radius:999px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.08);color:inherit;cursor:pointer';
     row.appendChild(b);});
    form.parentNode.insertBefore(row,form);
   }
  }
 }
 if(inp&&inp.placeholder.indexOf('Damar')<0)inp.placeholder='Tanya Damar tentang peta ini...';
 var head=document.querySelector('#gev-chat-panel .gev-chat-header strong');
 if(head&&head.textContent.indexOf('DAMAR')<0)head.textContent='DAMAR';
}
function boot(){relabel();setInterval(relabel,2000);}
window.__damarDock={ask:ask,voice:voice,applyIntent:applyIntent,findCity:findCity,showPanel:showPanel,openChat:openChat};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

const DAMAR_ICON_SCRIPT = `<script id="damar-icons">(function(){
var S='fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
function ic(p){return '<svg viewBox="0 0 24 24" '+S+'>'+p+'</svg>';}
var MAP={
'\u{1F6F0}':ic('<rect x="9.5" y="9.5" width="5" height="5"/><rect x="1.5" y="5.5" width="6" height="4" transform="rotate(-45 4.5 7.5)"/><rect x="16.5" y="14.5" width="6" height="4" transform="rotate(-45 19.5 16.5)"/><path d="M8 16l-2 2M16 8l2-2"/>'),
'\u2708':ic('<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/>'),
'\u{1F396}':ic('<circle cx="12" cy="14" r="4"/><path d="M8.8 10.8L6 3h4l2 4.2L14 3h4l-2.8 7.8"/>'),
'\u{1F4E1}':ic('<circle cx="12" cy="11" r="1.6"/><path d="M12 12.5V21M8.3 7.3a5.2 5.2 0 0 0 0 7.4M15.7 7.3a5.2 5.2 0 0 1 0 7.4M5.8 4.8a9.4 9.4 0 0 0 0 12.4M18.2 4.8a9.4 9.4 0 0 1 0 12.4"/>'),
'\u2693':ic('<circle cx="12" cy="5" r="2.1"/><path d="M12 7.1V21M5 12H2.5C2.5 17 6.7 21 12 21s9.5-4 9.5-9H19M5 12l-1.2 3L7 14M19 12l1.2 3L17 14M8.5 10.5h7"/>'),
'\u{1F697}':ic('<path d="M3.5 15.5l1.6-5.4A2 2 0 0 1 7 8.6h10a2 2 0 0 1 1.9 1.5l1.6 5.4M3.5 15.5h17M3.5 15.5V19M20.5 15.5V19M7 19h10"/><circle cx="7.2" cy="19" r="1.5"/><circle cx="16.8" cy="19" r="1.5"/>'),
'\u{1F68C}':ic('<rect x="4" y="3.5" width="16" height="13.5" rx="2"/><path d="M4 10.5h16M8 20.5l1.2-3.5M16 20.5L14.8 17"/><path d="M7.5 13.8h.4M16.1 13.8h.4"/>'),
'\u{1F686}':ic('<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 10h14M8.5 21L12 17l3.5 4"/><path d="M8.8 13.8h.4M14.8 13.8h.4"/>'),
'\u{1F687}':ic('<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 10h14M8.5 21L12 17l3.5 4"/><path d="M8.8 13.8h.4M14.8 13.8h.4"/>'),
'\u{1F68A}':ic('<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 10h14M8.5 21L12 17l3.5 4"/><path d="M8.8 13.8h.4M14.8 13.8h.4"/>'),
'\u{1F68B}':ic('<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 10h14M8.5 21L12 17l3.5 4"/><path d="M8.8 13.8h.4M14.8 13.8h.4"/>'),
'\u{1F69E}':ic('<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 10h14M8.5 21L12 17l3.5 4"/><path d="M8.8 13.8h.4M14.8 13.8h.4"/>'),
'\u{1F68E}':ic('<rect x="4" y="3.5" width="16" height="13.5" rx="2"/><path d="M4 10.5h16M8 20.5l1.2-3.5M16 20.5L14.8 17"/><path d="M7.5 13.8h.4M16.1 13.8h.4"/>'),
'\u{1F69D}':ic('<rect x="4" y="3.5" width="16" height="13.5" rx="2"/><path d="M4 10.5h16M8 20.5l1.2-3.5M16 20.5L14.8 17"/><path d="M7.5 13.8h.4M16.1 13.8h.4"/>'),
'\u{1F47B}':ic('<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/>'),
'\u{1F6B2}':ic('<circle cx="5.5" cy="17" r="3.4"/><circle cx="18.5" cy="17" r="3.4"/><path d="M5.5 17L9.2 9h5.6l3.7 8M9.2 9L8.2 5H6.4M14.8 9l-1.4-4.2h-2"/>'),
'\u{1F4F9}':ic('<rect x="2" y="7" width="13" height="11" rx="2"/><path d="M15 10.3l7-3.3v11l-7-3.3"/>'),
'\u{1F4F7}':ic('<rect x="3" y="8" width="18" height="12" rx="2"/><circle cx="12" cy="14" r="3.2"/><path d="M8.5 8L10 5.5h4L15.5 8"/>'),
'\u{1F30B}':ic('<path d="M3.5 20L9.8 9.5h4.4L20.5 20z"/><path d="M10.5 9.5c-1-2 .8-2.6 0-4.5M13.8 9.5c1-2-.8-2.6 0-4.5"/>'),
'\u{1F525}':'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2c2.2 4.2-3.2 5.8-3.2 9.2a5.2 5.2 0 0 0 10.4 0c0-2-1-3.6-2.1-5.2-.3 1.2-1 2.1-2 2.7.4-2.6-.7-5.4-3.1-6.7z"/></svg>',
'\u2601':ic('<path d="M6.5 18.5a4.2 4.2 0 1 1 .7-8.34A5.6 5.6 0 0 1 17.9 8.7a4.3 4.3 0 0 1-.6 9.8z"/>'),
'\u{1F32C}':ic('<path d="M3 8h8.6a2.6 2.6 0 1 0-2.5-3.4M2 12.5h13.6a2.6 2.6 0 1 1-2.5 3.4M3 17h6"/>'),
'\u{1F680}':ic('<path d="M12 2.5c2.8 1.9 4.3 5.7 4.3 9.7L12 15l-4.3-2.8C7.7 8.2 9.2 4.4 12 2.5z"/><circle cx="12" cy="9" r="1.8"/><path d="M7.7 13.5L4 18.5l3.6-1M16.3 13.5L20 18.5l-3.6-1M10.6 18.2c0 1.8 1.4 2.6 1.4 3.8 0-1.2 1.4-2 1.4-3.8"/>'),
'\u{1F5FA}':ic('<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/>'),
'\u{1F6AB}':ic('<circle cx="12" cy="12" r="8.8"/><path d="M6.2 6.2l11.6 11.6"/>'),
'\u{1F4CD}':ic('<path d="M12 21.2S5.6 15.6 5.6 10.6a6.4 6.4 0 0 1 12.8 0c0 5-6.4 10.6-6.4 10.6z"/><circle cx="12" cy="10.5" r="2.2"/>'),
'\u{1F30A}':ic('<path d="M2 9.5c2.4-2.8 4.9-2.8 7.3 0s4.9 2.8 7.3 0c1.2-1.4 2.4-2 3.4-1.7M2 15.5c2.4-2.8 4.9-2.8 7.3 0s4.9 2.8 7.3 0c1.2-1.4 2.4-2 3.4-1.7"/>'),
'\u2615':ic('<path d="M5 9.5h11V14a5.5 5.5 0 0 1-5.5 5.5h0A5.5 5.5 0 0 1 5 14zM16 10.2h1.3a2.9 2.9 0 0 1 0 5.8H16M8.2 3.2c0 1.4-1 1.6-1 3M12 3.2c0 1.4-1 1.6-1 3"/>'),
'\u26A0':ic('<path d="M12 3.8L2.8 19.5h18.4z"/><path d="M12 9.8v4.2M12 16.9v.3"/>'),
'\u{1F6F8}':ic('<ellipse cx="12" cy="15" rx="8.8" ry="3.1"/><path d="M7.2 13.2a4.9 4 0 0 1 9.6 0"/><path d="M8.8 15.4h.4M11.8 15.9h.4M14.8 15.4h.4"/>'),
'\u{1F319}':ic('<path d="M19.8 14.6A8.6 8.6 0 1 1 9.4 4.2a7 7 0 0 0 10.4 10.4z"/>'),
'\u{1F321}':ic('<path d="M10 4a2 2 0 0 1 4 0v9.2a4.6 4.6 0 1 1-4 0z"/><circle cx="12" cy="17.6" r="1.5"/>'),
'\u{1F4CE}':ic('<path d="M19.2 12.6l-7.9 7.9a5.1 5.1 0 0 1-7.2-7.2l7.9-7.9a3.4 3.4 0 0 1 4.8 4.8l-7.5 7.5a1.7 1.7 0 0 1-2.4-2.4l6.8-6.8"/>'),
'\u{1F517}':ic('<path d="M10.2 13.2a4.6 4.6 0 0 0 6.9.5l2.8-2.8a4.6 4.6 0 0 0-6.5-6.5l-1.6 1.6"/><path d="M13.8 10.8a4.6 4.6 0 0 0-6.9-.5l-2.8 2.8a4.6 4.6 0 0 0 6.5 6.5l1.6-1.6"/>'),
'\u26F4':ic('<path d="M3.5 15.5h17l-2.2 4.5H5.7zM12 15.5V6M12 6h5.5L12 10.5M7 15.5v-3"/>'),
'\u{1F6A1}':ic('<rect x="6" y="8" width="12" height="7" rx="3.5"/><path d="M12 8V4.5M4 4.5h16M9 15l-1.5 5M15 15l1.5 5"/>'),
'\u{1F68F}':ic('<path d="M9 21V5.5A1.5 1.5 0 0 1 10.5 4h6A1.5 1.5 0 0 1 18 5.5V21M9 21h9M12.5 4v4"/>'),
'\u26F7':ic('<path d="M3 19.5L9.5 8l4 6 2.6-3.6L21 19.5z"/>'),
'\u26F0':ic('<path d="M3 19.5L9.5 8l4 6 2.6-3.6L21 19.5z"/>'),
'\u2622':ic('<path d="M12 3.8L2.8 19.5h18.4z"/><path d="M12 9.8v4.2M12 16.9v.3"/>'),
'\u2623':ic('<path d="M12 3.8L2.8 19.5h18.4z"/><path d="M12 9.8v4.2M12 16.9v.3"/>'),
'\u2691':ic('<path d="M5.5 21.5v-17c4-2.2 6.8 1.8 12 0v8.8c-5.2 1.8-8-2.2-12 0"/>'),
'\u2766':ic('<path d="M12 3l1.7 6.1L20 11l-6.3 1.9L12 19l-1.7-6.1L4 11l6.3-1.9z"/>'),
'\u2726':ic('<path d="M12 3l1.7 6.1L20 11l-6.3 1.9L12 19l-1.7-6.1L4 11l6.3-1.9z"/>'),
'\u263E':ic('<path d="M19.8 14.6A8.6 8.6 0 1 1 9.4 4.2a7 7 0 0 0 10.4 10.4z"/>'),
'\u{1F534}':'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7" fill="#ff4538"/></svg>',
'\u{1F7E1}':'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7" fill="#f2c14e"/></svg>',
'\u{1F989}':ic('<circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="3.4"/><path d="M12 3.4v3M12 17.6v3M3.4 12h3M17.6 12h3"/>')
};
function stripVS(t){return t.split(String.fromCharCode(0xFE0F)).join('');}
function make(html){var s=document.createElement('span');s.className='damar-ic';s.setAttribute('aria-hidden','true');s.innerHTML=html;return s;}
function handleText(n){
  var t=n.nodeValue;if(!t)return;
  var p=n.parentNode;if(!p||(p.closest&&p.closest('script,style,textarea,.damar-ic')))return;
  var trimmed=stripVS(t.trim());
  if(MAP[trimmed]){p.replaceChild(make(MAP[trimmed]),n);return;}
  for(var e in MAP){
    if(t.indexOf(e)>=0||t.indexOf(stripVS(e))>=0){
      if(p.dataset&&p.dataset.damarIc)break;
      if(p.dataset)p.dataset.damarIc='1';
      n.nodeValue=t.split(e).join('').split(stripVS(e)).join('');
      p.insertBefore(make(MAP[e]),p.firstChild);
      break;
    }
  }
}
function scan(root){
  if(!root)return;
  if(root.nodeType===3){handleText(root);return;}
  if(!root.querySelectorAll)return;
  var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  var nodes=[];while(w.nextNode())nodes.push(w.currentNode);
  for(var i=0;i<nodes.length;i++)handleText(nodes[i]);
}
function blankEsri(){
  var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  var ns=[];while(w.nextNode())ns.push(w.currentNode);
  for(var j=0;j<ns.length;j++){
    var v=ns[j].nodeValue||'';if(!/esri/i.test(v))continue;
    var p=ns[j].parentElement;if(!p||(p.closest&&p.closest('script,style')))continue;
    if(/^\s*Powered by Esri\s*$/i.test(v)){ns[j].nodeValue='';continue;}
    if(p.closest('.gev-credits-suppliers,.gev-credits-active-suppliers,.cesium-widget-credits,.cesium-credit-logoContainer,#cesium-credits'))ns[j].nodeValue='';
  }
  var sup=document.querySelectorAll('.gev-credits-suppliers,.gev-credits-active-suppliers');
  for(var k=0;k<sup.length;k++){if(/esri/i.test(sup[k].getAttribute('title')||''))sup[k].removeAttribute('title');}
}
function swapLogo(){
  var sym=document.querySelector('symbol#gevLogo');
  if(!sym||sym.getAttribute('data-damar-logo'))return;
  sym.setAttribute('data-damar-logo','1');
  sym.innerHTML='<svg x="417" y="230" width="300" height="300" viewBox="0 0 24 24"><path fill="#f2c14e" d="M12 2c2.2 4.2-3.2 5.8-3.2 9.2a5.2 5.2 0 0 0 10.4 0c0-2-1-3.6-2.1-5.2-.3 1.2-1 2.1-2 2.7.4-2.6-.7-5.4-3.1-6.7z"/></svg>';
}
function boot(){
  scan(document.body);
  blankEsri();
  swapLogo();
  var bt=0;var bi=setInterval(function(){blankEsri();if(++bt>240)clearInterval(bi);},1000);
  var pending=[],timer=null;
  var mo=new MutationObserver(function(muts){
    for(var i=0;i<muts.length;i++){
      var m=muts[i];
      if(m.type==='characterData')pending.push(m.target);
      for(var j=0;j<m.addedNodes.length;j++)pending.push(m.addedNodes[j]);
    }
    if(timer)return;
    timer=setTimeout(function(){timer=null;var batch=pending;pending=[];for(var k=0;k<batch.length;k++)scan(batch[k]);blankEsri();swapLogo();},300);
  });
  mo.observe(document.body,{childList:true,subtree:true,characterData:true});
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();</script>`;

// OE-25: the app logo becomes the Damar icon. The bridge serves Damar's own
// icon file for /logo.svg (header, loading screen and favicon all use it);
// the upstream repository is not touched.
let damarIconCache;
function loadDamarIcon() {
  if (damarIconCache !== undefined) return damarIconCache;
  const candidates = [
    path.join(__dirname, 'renderer', 'damaricon-clean.png'),
    'C:\\Workspace\\Damar\\apps\\desktop\\src\\presence\\renderer\\damaricon-clean.png',
    'C:\\Workspace\\Damar\\apps\\desktop\\dist\\stage\\DAMAR\\src\\presence\\renderer\\damaricon-clean.png',
  ];
  for (const p of candidates) {
    try { damarIconCache = fs.readFileSync(p); return damarIconCache; } catch {}
  }
  damarIconCache = null;
  return null;
}

const RIVER_DATA_URL = 'https://trafik.live/river-data/live.json';
const RIVER_CACHE_TTL_MS = 60 * 1000;
const RAIL_DEFAULT_URL = 'https://trafik.live/assets/asset-krl-7Y4QYY2D.json';
const RAIL_PAGE_URL = 'https://trafik.live/kereta';
const RAIL_CACHE_TTL_MS = 60 * 60 * 1000;
const BUS_META_URL = 'https://trafik.live/api/meta';
const BUS_CACHE_TTL_MS = 60 * 1000;
const BUS_STATIC_TTL_MS = 6 * 60 * 60 * 1000;
const TRAFIK_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LIGHTNING_API_BASE = 'https://data.api.xweather.com/lightning/closest';
const LIGHTNING_POLL_INTERVAL_MS = 5 * 60 * 1000;
const LIGHTNING_VIEWER_TTL_MS = 10 * 60 * 1000;
const LIGHTNING_BUFFER_TTL_MS = 60 * 60 * 1000;
const LIGHTNING_CENTERS = [
  { id: 'jabodetabek', name: 'Jabodetabek', lat: -6.40, lon: 106.82, radiusKm: 100 },
  { id: 'bandung', name: 'Bandung', lat: -6.91, lon: 107.61, radiusKm: 100 },
  { id: 'cirebon', name: 'Cirebon', lat: -6.73, lon: 108.55, radiusKm: 100 },
];

async function fetchTextWithTimeout(fetchFn, url, timeoutMs = 10000, accept = 'application/json, text/plain, */*') {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
  try {
    const up = await fetchFn(url, {
      headers: {
        'User-Agent': TRAFIK_USER_AGENT,
        'Accept': accept,
      },
      signal: ctrl ? ctrl.signal : undefined,
    });
    const status = up ? up.status : 0;
    const ok = Boolean(up && up.ok);
    const text = ok ? await up.text() : '';
    return { ok, status, text };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function createRiverDataFetcher(opts = {}) {
  const url = opts.url || RIVER_DATA_URL;
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : RIVER_CACHE_TTL_MS;
  const fetchFn = opts.fetchImpl || globalThis.fetch;
  let cachedBuf = null;
  let cachedAt = 0;
  let inflight = null;

  async function get() {
    const now = Date.now();
    if (cachedBuf && (now - cachedAt) < ttlMs) {
      return { ok: true, status: 200, body: cachedBuf, cache: 'hit' };
    }
    if (!inflight) {
      inflight = (async () => {
        try {
          const up = await fetchTextWithTimeout(fetchFn, url, 10000);
          if (!up.ok) throw new Error('UPSTREAM_HTTP_' + up.status);
          JSON.parse(up.text);
          const buf = Buffer.from(up.text, 'utf8');
          cachedBuf = buf;
          cachedAt = Date.now();
          return { ok: true, status: 200, body: buf, cache: 'miss' };
        } catch {
          if (cachedBuf) {
            return { ok: true, status: 200, body: cachedBuf, cache: 'stale' };
          }
          const errBuf = Buffer.from(JSON.stringify({ ok: false, error: 'RIVER_DATA_UNAVAILABLE' }), 'utf8');
          return { ok: false, status: 502, body: errBuf, cache: 'error' };
        } finally {
          inflight = null;
        }
      })();
    }
    return inflight;
  }

  return { get };
}

function decodePolyline(encoded) {
  if (typeof encoded !== 'string' || !encoded.length) return [];
  const pts = [];
  let idx = 0;
  let lng = 0;
  let lat = 0;
  while (idx < encoded.length) {
    let shift = 0;
    let res = 0;
    let b;
    do {
      b = encoded.charCodeAt(idx++) - 63;
      res |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32 && idx < encoded.length);
    lng += (res & 1) ? ~(res >> 1) : (res >> 1);

    shift = 0;
    res = 0;
    do {
      b = encoded.charCodeAt(idx++) - 63;
      res |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32 && idx < encoded.length);
    lat += (res & 1) ? ~(res >> 1) : (res >> 1);

    // asset-krl-*.json encodes polyline coordinates in [lng, lat] order;
    // return [lat, lng] decimal pairs as consumed by the bridge payload.
    pts.push([lat / 1e5, lng / 1e5]);
  }
  return pts;
}

function formatRailHHMM(sec) {
  const s = Number(sec) || 0;
  const hh = String(Math.floor(s / 3600) % 24).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  return hh + ':' + mm;
}

function decodeRailPayload(raw) {
  if (!raw || !Array.isArray(raw.lines) || !Array.isArray(raw.stations) || !Array.isArray(raw.tracks) || !Array.isArray(raw.patterns) || !Array.isArray(raw.trains)) {
    throw new Error('INVALID_RAIL_PAYLOAD');
  }
  const lines = raw.lines.map(([id, name, color, system, code]) => ({
    id,
    name,
    color,
    system,
    code,
  }));
  const stations = raw.stations.map(([code, name, lngE5, latE5, lineIdxs]) => ({
    code,
    name,
    lat: latE5 / 1e5,
    lng: lngE5 / 1e5,
    lines: Array.isArray(lineIdxs) ? lineIdxs.slice() : [],
  }));
  const stationByCode = new Map(stations.map(s => [s.code, s]));

  // Map adjacent station pairs in train patterns to line indices so each
  // track segment knows which lines run on it.
  const pairLines = new Map();
  for (const tr of raw.trains) {
    const lineIdx = tr[1];
    const pat = raw.patterns[tr[4]];
    if (!Array.isArray(pat)) continue;
    for (let i = 1; i < pat.length; i++) {
      const a = stations[pat[i - 1]];
      const b = stations[pat[i]];
      if (!a || !b) continue;
      const key = a.code < b.code ? a.code + '/' + b.code : b.code + '/' + a.code;
      let set = pairLines.get(key);
      if (!set) { set = new Set(); pairLines.set(key, set); }
      set.add(lineIdx);
    }
  }

  const tracks = raw.tracks.map(([from, to, encoded, network]) => {
    const net = network || '';
    const key = from < to ? from + '/' + to : to + '/' + from;
    let lineList = [];
    const fromPair = pairLines.get(key);
    if (fromPair && fromPair.size) {
      lineList = Array.from(fromPair);
      if (net === 'kai') {
        const kaiOnly = lineList.filter(i => lines[i] && lines[i].system === 'kai');
        if (kaiOnly.length) lineList = kaiOnly;
      }
    } else {
      const sA = stationByCode.get(from);
      const sB = stationByCode.get(to);
      if (sA && sB) {
        const common = sA.lines.filter(i => sB.lines.includes(i));
        if (common.length) {
          lineList = common;
        } else if (net === 'kai') {
          const kaiLines = sA.lines.concat(sB.lines).filter(i => lines[i] && lines[i].system === 'kai');
          lineList = Array.from(new Set(kaiLines));
        }
      }
    }
    return {
      from,
      to,
      network: net,
      lines: lineList,
      points: decodePolyline(encoded),
    };
  });

  // Decode train schedules using the exact logic of trafik.live's kereta-*.js:
  // stop time = base 03:30 (12600s) + cumulative g += delta[o] * 30 seconds.
  // Verified against KA 1100 commuter schedule (fix 2026-12-03,
  // the first decode omitted the base and showed every time 3.5 hours early).
  // days: 0 = Setiap hari, 1 = Senin-Jumat, 2 = Sabtu-Minggu.
  const trains = raw.trains.map(tr => {
    const [no, lineIdx, toIdx, days, patIdx, deltas, route, via, toOverride, extraKai, extraMeta] = tr;
    const pat = raw.patterns[patIdx] || [];
    const dArr = Array.isArray(deltas) ? deltas : [];
    const passSet = new Set((extraMeta && Array.isArray(extraMeta.pass)) ? extraMeta.pass : []);
    let g = 12600;
    const stops = [];
    for (let o = 0; o < pat.length; o++) {
      g += (Number(dArr[o]) || 0) * 30;
      const st = stations[pat[o]];
      if (!st) continue;
      const item = { code: st.code, time: formatRailHHMM(g), sec: g };
      if (passSet.has(o)) item.pass = true;
      stops.push(item);
    }
    const toSt = stations[toIdx];
    const out = {
      no: String(no || ''),
      line: lineIdx,
      to: toOverride || (toSt ? toSt.name : ''),
      toCode: toSt ? toSt.code : '',
      days: Number(days) || 0,
      route: String(route || ''),
      via: String(via || ''),
      stops,
    };
    if (extraKai && typeof extraKai === 'object' && extraKai.name) {
      out.name = String(extraKai.name);
    }
    return out;
  });

  return {
    meta: {
      edition: (raw.meta && raw.meta.edition) || 'GAPEKA 2026',
      effectiveSince: (raw.meta && raw.meta.effective_since) || null,
      checkedAt: (raw.meta && raw.meta.checked_at) || null,
    },
    lines,
    stations,
    tracks,
    trains,
  };
}

function createRailDataFetcher(opts = {}) {
  const defaultUrl = opts.url || RAIL_DEFAULT_URL;
  const pageUrl = opts.pageUrl || RAIL_PAGE_URL;
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : RAIL_CACHE_TTL_MS;
  const fetchFn = opts.fetchImpl || globalThis.fetch;
  let activeUrl = defaultUrl;
  let cachedBuf = null;
  let cachedAt = 0;
  let inflight = null;

  async function discoverAssetUrl() {
    const page = await fetchTextWithTimeout(fetchFn, pageUrl, 12000, 'text/html, */*');
    if (!page.ok) throw new Error('RAIL_PAGE_HTTP_' + page.status);
    const origin = new URL(pageUrl).origin;
    const direct = page.text.match(/(?:\/assets\/)?(asset-krl-[A-Za-z0-9_-]+\.json)/);
    if (direct) return origin + '/assets/' + direct[1];
    const jsMatch = page.text.match(/(\/assets\/kereta-[A-Za-z0-9_-]+\.js)/);
    if (jsMatch) {
      const jsRes = await fetchTextWithTimeout(fetchFn, origin + jsMatch[1], 12000, 'text/javascript, */*');
      if (jsRes.ok) {
        const inJs = jsRes.text.match(/(?:\/assets\/)?(asset-krl-[A-Za-z0-9_-]+\.json)/);
        if (inJs) return origin + '/assets/' + inJs[1];
      }
    }
    throw new Error('RAIL_ASSET_NOT_FOUND');
  }

  async function get() {
    const now = Date.now();
    if (cachedBuf && (now - cachedAt) < ttlMs) {
      return { ok: true, status: 200, body: cachedBuf, cache: 'hit', assetUrl: activeUrl };
    }
    if (!inflight) {
      inflight = (async () => {
        try {
          let up = await fetchTextWithTimeout(fetchFn, activeUrl, 15000);
          if (!up.ok && up.status === 404) {
            const discovered = await discoverAssetUrl();
            activeUrl = discovered;
            up = await fetchTextWithTimeout(fetchFn, activeUrl, 15000);
          }
          if (!up.ok) throw new Error('UPSTREAM_HTTP_' + up.status);
          const raw = JSON.parse(up.text);
          const decoded = decodeRailPayload(raw);
          const buf = Buffer.from(JSON.stringify(decoded), 'utf8');
          cachedBuf = buf;
          cachedAt = Date.now();
          return { ok: true, status: 200, body: buf, cache: 'miss', assetUrl: activeUrl };
        } catch {
          if (cachedBuf) {
            return { ok: true, status: 200, body: cachedBuf, cache: 'stale', assetUrl: activeUrl };
          }
          const errBuf = Buffer.from(JSON.stringify({ ok: false, error: 'RAIL_DATA_UNAVAILABLE' }), 'utf8');
          return { ok: false, status: 502, body: errBuf, cache: 'error', assetUrl: activeUrl };
        } finally {
          inflight = null;
        }
      })();
    }
    return inflight;
  }

  return { get };
}

function createBusDataFetcher(opts = {}) {
  const metaUrl = opts.metaUrl || BUS_META_URL;
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : BUS_CACHE_TTL_MS;
  const staticTtlMs = Number(opts.staticTtlMs) > 0 ? Number(opts.staticTtlMs) : BUS_STATIC_TTL_MS;
  const fetchFn = opts.fetchImpl || globalThis.fetch;
  let cachedBuf = null;
  let cachedAt = 0;
  let inflight = null;
  let staticCache = null;
  let staticAt = 0;

  async function fetchNetwork(meta) {
    const now = Date.now();
    if (staticCache && (now - staticAt) < staticTtlMs) return staticCache;
    try {
      const rel = meta && typeof meta.staticUrl === 'string' ? meta.staticUrl : null;
      if (!rel) return staticCache;
      const up = await fetchTextWithTimeout(fetchFn, new URL(rel, metaUrl).href, 20000);
      if (!up.ok) return staticCache;
      const raw = JSON.parse(up.text);
      staticCache = {
        pack: typeof meta.static === 'string' ? meta.static : null,
        routes: Array.isArray(raw.routes) ? raw.routes.length : null,
        stops: Array.isArray(raw.halte) ? raw.halte.length : null,
        shapes: Array.isArray(raw.shapes) ? raw.shapes.length : null,
      };
      staticAt = Date.now();
      return staticCache;
    } catch { return staticCache; }
  }

  async function get() {
    const now = Date.now();
    if (cachedBuf && (now - cachedAt) < ttlMs) {
      return { ok: true, status: 200, body: cachedBuf, cache: 'hit' };
    }
    if (!inflight) {
      inflight = (async () => {
        try {
          const up = await fetchTextWithTimeout(fetchFn, metaUrl, 12000, 'application/json, */*');
          if (!up.ok) throw new Error('BUS_META_HTTP_' + up.status);
          const meta = JSON.parse(up.text);
          const f = (meta && typeof meta.feed === 'object' && meta.feed) || {};
          const network = await fetchNetwork(meta);
          const payload = {
            at: new Date().toISOString(),
            source: 'trafik.live',
            feed: {
              ok: f.ok === true,
              connected: f.connected === true,
              buses: Number.isFinite(Number(f.buses)) ? Number(f.buses) : 0,
              mode: typeof f.mode === 'string' ? f.mode : null,
              lastMsgAt: typeof f.lastMsgAt === 'string' ? f.lastMsgAt : null,
            },
            network,
            // Posisi kendaraan tidak pernah disintesis di sini: meta feed
            // hanya membawa status dan hitungan, dan posisi dari jadwal
            // adalah simulasi. Array ini terisi hanya dari sumber posisi
            // asli bila suatu saat tersedia.
            vehicles: [],
          };
          const buf = Buffer.from(JSON.stringify(payload), 'utf8');
          cachedBuf = buf;
          cachedAt = Date.now();
          return { ok: true, status: 200, body: buf, cache: 'miss' };
        } catch {
          if (cachedBuf) {
            return { ok: true, status: 200, body: cachedBuf, cache: 'stale' };
          }
          const errBuf = Buffer.from(JSON.stringify({ ok: false, error: 'BUS_DATA_UNAVAILABLE' }), 'utf8');
          return { ok: false, status: 502, body: errBuf, cache: 'error' };
        } finally {
          inflight = null;
        }
      })();
    }
    return inflight;
  }

  return { get };
}

function loadVaultSecret(id) {
  try {
    const ksDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DAMAR', 'provider-keys');
    let python = process.env.DAMAR_PYTHON && path.isAbsolute(process.env.DAMAR_PYTHON) ? process.env.DAMAR_PYTHON : null;
    if (!python) {
      for (const dir of String(process.env.PATH || '').split(';')) {
        if (!dir || /WindowsApps/i.test(dir)) continue;
        const exe = path.join(dir, 'python.exe');
        if (fs.existsSync(exe)) { python = exe; break; }
      }
    }
    const ks = require('../core-host/key-store.cjs').createKeyStore({ dir: ksDir, python });
    return ks.load(id) || null;
  } catch {
    return null;
  }
}

function loadLightningCredentials() {
  const raw = loadVaultSecret('matadewa-lightning');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const client_id = typeof parsed?.client_id === 'string' ? parsed.client_id.trim() : '';
    const client_secret = typeof parsed?.client_secret === 'string' ? parsed.client_secret.trim() : '';
    if (!client_id || !client_secret) return null;
    return { client_id, client_secret };
  } catch {
    return null;
  }
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function wibDateKey(ms) {
  const d = new Date(ms + 7 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

function createLightningDataFetcher(opts = {}) {
  const centers = Array.isArray(opts.centers) && opts.centers.length ? opts.centers : LIGHTNING_CENTERS;
  const pollIntervalMs = Number(opts.pollIntervalMs) > 0 ? Number(opts.pollIntervalMs) : LIGHTNING_POLL_INTERVAL_MS;
  const viewerTtlMs = Number(opts.viewerTtlMs) > 0 ? Number(opts.viewerTtlMs) : LIGHTNING_VIEWER_TTL_MS;
  const bufferTtlMs = Number(opts.bufferTtlMs) > 0 ? Number(opts.bufferTtlMs) : LIGHTNING_BUFFER_TTL_MS;
  const apiBase = opts.apiBase || LIGHTNING_API_BASE;
  const fetchFn = opts.fetchImpl || globalThis.fetch;
  const loadCredsFn = typeof opts.loadCredentials === 'function' ? opts.loadCredentials : loadLightningCredentials;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();

  let credsLoaded = false;
  let credsRetryAt = 0;
  let creds = null;
  let lastViewerAt = 0;
  let lastPollAt = 0;
  let lastSuccessAt = 0;
  let lastPollStale = false;
  let inflightPoll = null;
  let pollTimer = null;
  let quotaDay = wibDateKey(nowFn());
  let queriesToday = 0;
  const buffer = new Map();

  function syncQuotaDay(now) {
    const day = wibDateKey(now);
    if (day !== quotaDay) {
      quotaDay = day;
      queriesToday = 0;
    }
  }

  function ensureCredentials(now) {
    if (credsLoaded && creds) return creds;
    if (credsLoaded && !creds && now < credsRetryAt) return null;
    creds = loadCredsFn();
    credsLoaded = true;
    credsRetryAt = creds ? 0 : now + 60 * 1000;
    return creds;
  }

  function pruneBuffer(now) {
    const cutoff = now - bufferTtlMs;
    for (const [id, item] of buffer.entries()) {
      if (!item || item.t < cutoff) buffer.delete(id);
    }
  }

  function parseStrikeItem(item, center, now) {
    if (!item || typeof item !== 'object') return null;
    const loc = item.loc || {};
    const lat = Number(loc.lat);
    const lon = Number(loc.long != null ? loc.long : loc.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const ob = item.ob || {};
    let t = NaN;
    if (ob.dateTimeISO) t = Date.parse(ob.dateTimeISO);
    if (!Number.isFinite(t) && Number.isFinite(Number(ob.timestamp))) t = Number(ob.timestamp) * 1000;
    if (!Number.isFinite(t) && Number.isFinite(Number(ob.age))) t = now - Number(ob.age) * 1000;
    if (!Number.isFinite(t)) t = now;
    const id = item.id ? String(item.id) : `${t}_${lat.toFixed(4)}_${lon.toFixed(4)}`;
    const pulse = ob.pulse && typeof ob.pulse === 'object' ? ob.pulse : {};
    const type = typeof pulse.type === 'string' ? pulse.type : '';
    const peakamp = Number.isFinite(Number(pulse.peakamp)) ? Number(pulse.peakamp) : null;
    const entry = { id, t, lat, lon, type, peakamp, center: center.name };
    const rel = item.relativeTo;
    if (rel && typeof rel === 'object') {
      const km = Number(rel.distanceKM);
      const dir = typeof rel.bearingENG === 'string' ? rel.bearingENG : (typeof rel.bearing === 'string' ? rel.bearing : '');
      if (Number.isFinite(km) || dir) {
        entry.relativeTo = {
          km: Number.isFinite(km) ? Math.round(km * 10) / 10 : null,
          dir: dir || null,
        };
      }
    }
    return entry;
  }

  async function runPollRound() {
    if (inflightPoll) return inflightPoll;
    inflightPoll = (async () => {
      const startedAt = nowFn();
      const activeCreds = ensureCredentials(startedAt);
      if (!activeCreds) return;
      let okCount = 0;
      let primaryCenterOk = false;
      for (let i = 0; i < centers.length; i++) {
        const c = centers[i];
        const reqNow = nowFn();
        syncQuotaDay(reqNow);
        queriesToday += 1;
        const radius = Number(c.radiusKm) > 0 ? Number(c.radiusKm) : 100;
        const url = `${apiBase}?client_id=${encodeURIComponent(activeCreds.client_id)}&client_secret=${encodeURIComponent(activeCreds.client_secret)}&p=${encodeURIComponent(c.lat + ',' + c.lon)}&radius=${encodeURIComponent(radius + 'km')}&limit=1000`;
        try {
          const up = await fetchTextWithTimeout(fetchFn, url, 10000);
          if (!up.ok) continue;
          const json = JSON.parse(up.text);
          const errCode = json && json.error && json.error.code ? String(json.error.code) : '';
          if (json && json.success === false && errCode !== 'warn_no_data') continue;
          const rows = Array.isArray(json && json.response) ? json.response : [];
          const ingestNow = nowFn();
          for (const row of rows) {
            const parsed = parseStrikeItem(row, c, ingestNow);
            if (!parsed) continue;
            if (!buffer.has(parsed.id)) {
              buffer.set(parsed.id, parsed);
            }
          }
          okCount += 1;
          if (i === 0) primaryCenterOk = true;
        } catch {
          // ignore individual center error; handled by okCount/stale flag
        }
      }
      const doneAt = nowFn();
      pruneBuffer(doneAt);
      lastPollAt = doneAt;
      if (okCount > 0 && primaryCenterOk) {
        lastSuccessAt = doneAt;
        lastPollStale = false;
      } else {
        lastPollStale = true;
      }
    })().finally(() => {
      inflightPoll = null;
    });
    return inflightPoll;
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function ensurePoller() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      const now = nowFn();
      if (!lastViewerAt || (now - lastViewerAt) >= viewerTtlMs) {
        stopPolling();
        return;
      }
      runPollRound().catch(() => {});
    }, pollIntervalMs);
    if (typeof pollTimer.unref === 'function') pollTimer.unref();
  }

  function buildPayload(now, noKey) {
    syncQuotaDay(now);
    pruneBuffer(now);
    const strikes = Array.from(buffer.values()).sort((a, b) => b.t - a.t);
    let m10 = 0;
    let m30 = 0;
    let m60 = 0;
    for (const s of strikes) {
      const age = now - s.t;
      if (age > bufferTtlMs) continue;
      m60 += 1;
      if (age <= 30 * 60 * 1000) m30 += 1;
      if (age <= 10 * 60 * 1000) m10 += 1;
    }
    const payload = {
      at: lastSuccessAt ? new Date(lastSuccessAt).toISOString() : (lastPollAt ? new Date(lastPollAt).toISOString() : null),
      source: 'xweather',
      centers: centers.map(c => c.name),
      strikes,
      counts: { m10, m30, m60 },
      queriesToday,
      quotaHint: queriesToday,
      stale: noKey ? false : Boolean(lastPollStale),
      noKey: Boolean(noKey),
    };
    return Buffer.from(JSON.stringify(payload), 'utf8');
  }

  async function get() {
    const now = nowFn();
    lastViewerAt = now;
    syncQuotaDay(now);
    const activeCreds = ensureCredentials(now);
    if (!activeCreds) {
      stopPolling();
      return { ok: true, status: 200, body: buildPayload(nowFn(), true), cache: 'no-key' };
    }
    ensurePoller();
    if (!lastPollAt) {
      await runPollRound();
    } else if ((now - lastPollAt) >= pollIntervalMs && !inflightPoll) {
      runPollRound().catch(() => {});
    }
    const cacheState = lastPollStale ? 'stale' : 'live';
    return { ok: true, status: 200, body: buildPayload(nowFn(), false), cache: cacheState };
  }

  return { get, stop: stopPolling };
}

// Jaga Area (owner 2026-12-03): the user pastes a map link (or raw
// coordinates) and Damar extracts the watched point's coordinates from the
// link itself: short links are followed to their final URL, coordinates are
// read from the URL patterns Google Maps / OpenStreetMap / generic map
// links use, and when the URL carries none, the page metadata is parsed.
function extractCoordsFromText(text) {
  if (!text) return null;
  const t = String(text);
  const valid = (lat, lon) => {
    const la = Number(lat);
    const lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
    if (la < -90 || la > 90 || lo < -180 || lo > 180) return null;
    if (la === 0 && lo === 0) return null;
    return { lat: la, lon: lo };
  };
  let m;
  m = t.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/);
  if (m) { const c = valid(m[1], m[2]); if (c) return c; }
  m = t.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  if (m) { const c = valid(m[1], m[2]); if (c) return c; }
  m = t.match(/#map=\d+(?:\.\d+)?\/(-?\d{1,2}\.\d+)\/(-?\d{1,3}\.\d+)/);
  if (m) { const c = valid(m[1], m[2]); if (c) return c; }
  m = t.match(/[?&](?:q|query|ll|center|destination|origin)=(-?\d{1,2}\.\d+)(?:%2C|,)(-?\d{1,3}\.\d+)/i);
  if (m) { const c = valid(m[1], m[2]); if (c) return c; }
  const mlat = t.match(/[?&]mlat=(-?\d{1,2}\.\d+)/);
  const mlon = t.match(/[?&]mlon=(-?\d{1,3}\.\d+)/);
  if (mlat && mlon) { const c = valid(mlat[1], mlon[1]); if (c) return c; }
  const plat = t.match(/[?&](?:lat|latitude)=(-?\d{1,2}\.\d+)/);
  const plon = t.match(/[?&](?:lon|lng|longitude)=(-?\d{1,3}\.\d+)/);
  if (plat && plon) { const c = valid(plat[1], plon[1]); if (c) return c; }
  m = t.match(/"lat":\s*(-?\d{1,2}\.\d+)\s*,\s*"lng":\s*(-?\d{1,3}\.\d+)/);
  if (m) { const c = valid(m[1], m[2]); if (c) return c; }
  m = t.match(/"latitude":\s*(-?\d{1,2}\.\d+)\s*,\s*"longitude":\s*(-?\d{1,3}\.\d+)/);
  if (m) { const c = valid(m[1], m[2]); if (c) return c; }
  const glat = t.match(/place:location:latitude" content="(-?\d{1,2}\.\d+)"/);
  const glon = t.match(/place:location:longitude" content="(-?\d{1,3}\.\d+)"/);
  if (glat && glon) { const c = valid(glat[1], glon[1]); if (c) return c; }
  return null;
}

function watchNameFromUrl(urlStr) {
  const m = String(urlStr || '').match(/\/place\/([^/@?]+)/);
  if (!m) return null;
  try {
    const name = decodeURIComponent(m[1].replace(/\+/g, ' ')).trim();
    return name || null;
  } catch { return m[1].replace(/\+/g, ' '); }
}

function watchNameFromHtml(html) {
  if (!html) return null;
  let m = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]{1,120})"/i) || html.match(/<meta[^>]+content="([^"]{1,120})"[^>]+property="og:title"/i);
  if (!m) m = html.match(/<title>([^<]{1,120})<\/title>/i);
  if (!m) return null;
  const name = m[1].replace(/&amp;/g, '&').replace(/\s+-\s+Google (Maps|Map).*$/i, '').replace(/\s+·\s+Google.*$/i, '').trim();
  if (!name || /^google maps$/i.test(name) || /openstreetmap/i.test(name)) return null;
  if (/^sorry/i.test(name) || /unusual traffic|captcha|not found|^404/i.test(name)) return null;
  return name;
}

async function resolveWatchLink(rawInput) {
  const input = String(rawInput || '').trim();
  if (!input) return { ok: false, error: 'EMPTY', message: 'Tempel tautan peta atau koordinat dulu' };
  const urlMatch = input.match(/https?:\/\/[^\s<>"']+/i);
  if (!urlMatch) {
    const cm = input.match(/(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/);
    if (cm) {
      const la = Number(cm[1]);
      const lo = Number(cm[2]);
      if (la >= -90 && la <= 90 && lo >= -180 && lo <= 180 && !(la === 0 && lo === 0)) {
        return { ok: true, lat: la, lon: lo, name: null, finalUrl: '' };
      }
    }
    return { ok: false, error: 'NO_COORDS', message: 'Koordinat tidak ditemukan di teks itu' };
  }
  const urlStr = urlMatch[0].replace(/[).,;]+$/, '');
  const direct = extractCoordsFromText(urlStr);
  const directName = watchNameFromUrl(urlStr);
  if (direct && directName) {
    return { ok: true, lat: direct.lat, lon: direct.lon, name: directName, finalUrl: urlStr };
  }
  let finalUrl = urlStr;
  let html = '';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch {} }, 12000);
    const up = await fetch(urlStr, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
      },
    });
    clearTimeout(timer);
    finalUrl = up.url || urlStr;
    const type = String(up.headers.get('content-type') || '');
    if (/text\/html|application\/xhtml/.test(type)) {
      const text = await up.text();
      html = text.slice(0, 1200000);
    }
  } catch {
    if (direct) return { ok: true, lat: direct.lat, lon: direct.lon, name: directName, finalUrl: urlStr };
    return { ok: false, error: 'FETCH_FAIL', message: 'Tautan tidak bisa dibuka dari sini' };
  }
  const coords = extractCoordsFromText(finalUrl) || extractCoordsFromText(html) || direct;
  if (!coords) return { ok: false, error: 'NO_COORDS', message: 'Koordinat tidak ditemukan di tautan itu' };
  const name = watchNameFromUrl(finalUrl) || watchNameFromHtml(html) || directName;
  return { ok: true, lat: coords.lat, lon: coords.lon, name, finalUrl };
}

// ---------------------------------------------------------------------------
// Threat Intelligence Aggregator (WS1 — Cybersec Live Feeds)
// ---------------------------------------------------------------------------
const HOME_IP_API_URL = 'http://ip-api.com/json/?fields=status,city,regionName,lat,lon';
const HOME_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const THREAT_USER_AGENT = 'Damar-Cybersec-ThreatIntel/1.0 (+https://damar.local)';
const THREAT_CACHE_TTL_MS = 15 * 60 * 1000;
const THREAT_FEED_TIMEOUT_MS = 8000;
const THREAT_GEO_BATCH_SIZE = 100;
const THREAT_GEO_MAX_BATCHES = 4;
const THREAT_MAX_POINTS = 400;
const THREAT_MAX_LATEST = 40;
const THREAT_MAX_COUNTRIES = 20;
const THREAT_MAX_SERIES = 96;
const THREAT_GEO_URL = 'http://ip-api.com/batch?fields=status,country,countryCode,city,lat,lon,query';
const RADAR_VAULT_ID = 'cybersec-radar';
const RADAR_L3_URL = 'https://api.cloudflare.com/client/v4/radar/attacks/layer3/top/attacks?limit=20&dateRange=1d';
const RADAR_L7_URL = 'https://api.cloudflare.com/client/v4/radar/attacks/layer7/top/attacks?limit=20&dateRange=1d';

// Static country centroids (1 decimal place, >= 100 countries) for Cloudflare Radar
// inter-country attack flow arcs (ADDENDUM 3).
const COUNTRY_CENTROIDS = Object.freeze({
  US: [39.8, -98.6], CA: [56.1, -106.3], MX: [23.6, -102.6], BR: [-14.2, -51.9],
  AR: [-38.4, -63.6], CL: [-35.7, -71.5], CO: [4.6, -74.3], PE: [-9.2, -75.0],
  VE: [6.4, -66.6], EC: [-1.8, -78.2], UY: [-32.5, -55.8], PY: [-23.4, -58.4],
  BO: [-16.3, -63.6], CR: [9.7, -83.8], PA: [8.5, -80.8], DO: [18.7, -70.2],
  GT: [15.8, -90.2], PR: [18.2, -66.6],
  GB: [55.4, -3.4], IE: [53.1, -7.7], FR: [46.2, 2.2], DE: [51.2, 10.5],
  NL: [52.1, 5.3], BE: [50.5, 4.5], LU: [49.8, 6.1], CH: [46.8, 8.2],
  AT: [47.5, 14.6], ES: [40.5, -3.7], PT: [39.4, -8.2], IT: [41.9, 12.6],
  PL: [51.9, 19.1], CZ: [49.8, 15.5], SK: [48.7, 19.7], HU: [47.2, 19.5],
  RO: [45.9, 25.0], BG: [42.7, 25.5], GR: [39.1, 21.8], SE: [60.1, 18.6],
  NO: [60.5, 8.5], FI: [61.9, 25.7], DK: [56.3, 9.5], IS: [65.0, -19.0],
  EE: [58.6, 25.0], LV: [56.9, 24.6], LT: [55.2, 23.9], UA: [48.4, 31.2],
  BY: [53.7, 27.9], MD: [47.4, 28.4], RU: [61.5, 105.3], RS: [44.0, 21.0],
  HR: [45.1, 15.2], SI: [46.2, 14.9], BA: [43.9, 17.7], AL: [41.2, 20.2],
  MK: [41.6, 21.7], CY: [35.1, 33.4], MT: [35.9, 14.4],
  TR: [39.0, 35.2], IL: [31.0, 34.9], SA: [23.9, 45.1], AE: [23.4, 53.8],
  QA: [25.4, 51.2], KW: [29.3, 47.5], OM: [21.5, 55.9], BH: [26.0, 50.6],
  JO: [30.6, 36.2], LB: [33.9, 35.9], IQ: [33.2, 43.7], IR: [32.4, 53.7],
  AZ: [40.1, 47.6], GE: [42.3, 43.4], AM: [40.1, 45.0],
  KZ: [48.0, 66.9], UZ: [41.4, 64.6], PK: [30.4, 69.3], IN: [20.6, 78.9],
  BD: [23.7, 90.4], LK: [7.9, 80.8], NP: [28.4, 84.1],
  CN: [35.9, 104.2], HK: [22.3, 114.2], TW: [23.7, 121.0], JP: [36.2, 138.3],
  KR: [35.9, 127.8], MN: [46.9, 103.8],
  ID: [-2.5, 118.0], SG: [1.4, 103.8], MY: [4.2, 102.0], TH: [15.9, 101.0],
  VN: [14.1, 108.3], PH: [12.9, 121.8], MM: [21.9, 96.0], KH: [12.6, 105.0],
  LA: [19.9, 102.5], BN: [4.5, 114.7],
  AU: [-25.3, 133.8], NZ: [-40.9, 174.9],
  ZA: [-30.6, 22.9], EG: [26.8, 30.8], MA: [31.8, -7.1], DZ: [28.0, 1.7],
  TN: [33.9, 9.5], NG: [9.1, 8.7], KE: [-0.0, 37.9], GH: [7.9, -1.0],
  ET: [9.1, 40.5], TZ: [-6.4, 34.9], AO: [-11.2, 17.9], CM: [7.4, 12.4],
  SN: [14.5, -14.5], CI: [7.5, -5.5], UG: [1.4, 32.3],
  // 14 tambahan sentroid negara untuk penempatan level-negara (grup APT, IODA)
  KP: [40.0, 127.0], AF: [33.94, 67.71], TJ: [38.86, 71.28], TD: [15.45, 18.73],
  NE: [17.6, 8.1], ML: [17.57, -4.0], MW: [-13.25, 34.3], BW: [-22.3, 24.68],
  SS: [7.3, 30.25], GQ: [1.65, 10.27], MP: [15.2, 145.75], PF: [-17.7, -149.4],
  NF: [-29.03, 167.95], GL: [71.7, -42.6],
});

function loadVaultKey(keyId) {
  try {
    const ksDir = process.env.DAMAR_KEY_STORE
      || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DAMAR', 'provider-keys');
    let python = process.env.DAMAR_PYTHON && path.isAbsolute(process.env.DAMAR_PYTHON) ? process.env.DAMAR_PYTHON : null;
    if (!python) {
      for (const dir of String(process.env.PATH || '').split(';')) {
        if (!dir || /WindowsApps/i.test(dir)) continue;
        const exe = path.join(dir, 'python.exe');
        if (fs.existsSync(exe)) { python = exe; break; }
      }
    }
    const ks = require('../core-host/key-store.cjs').createKeyStore({ dir: ksDir, python });
    const val = ks.load(keyId);
    return typeof val === 'string' && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

function parseCloudflareRadarPairs(parsed, layer) {
  const out = { ok: false, pairs: [], skippedNoCentroid: 0, error: null };
  if (!parsed || typeof parsed !== 'object') {
    out.error = 'INVALID_JSON';
    return out;
  }
  if (parsed.success === false) {
    const firstErr = Array.isArray(parsed.errors) && parsed.errors[0]
      ? (parsed.errors[0].message || parsed.errors[0].code || 'API_ERROR')
      : 'API_ERROR';
    out.error = String(firstErr).slice(0, 100);
    return out;
  }
  const result = parsed.result;
  let rows = null;
  if (Array.isArray(result)) rows = result;
  else if (result && typeof result === 'object') {
    if (Array.isArray(result.top_0)) rows = result.top_0;
    else if (Array.isArray(result.main)) rows = result.main;
    else if (Array.isArray(result.attacks)) rows = result.attacks;
    else {
      for (const v of Object.values(result)) {
        if (Array.isArray(v)) { rows = v; break; }
      }
    }
  }
  if (!Array.isArray(rows)) {
    out.error = 'EMPTY_RESULT';
    return out;
  }
  out.ok = true;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const originCc = String(row.originCountryAlpha2 || row.originCountry || row.origin || '').trim().toUpperCase();
    const targetCc = String(row.targetCountryAlpha2 || row.targetCountry || row.target || '').trim().toUpperCase();
    if (!originCc || !targetCc) continue;
    const oCoord = COUNTRY_CENTROIDS[originCc];
    const tCoord = COUNTRY_CENTROIDS[targetCc];
    if (!oCoord || !tCoord) {
      out.skippedNoCentroid += 1;
      continue;
    }
    const val = Number(row.value);
    const valuePct = Number.isFinite(val) && val >= 0 ? Math.round(val * 100) / 100 : 0;
    out.pairs.push({
      originCc,
      originName: String(row.originCountryName || originCc).trim() || originCc,
      targetCc,
      targetName: String(row.targetCountryName || targetCc).trim() || targetCc,
      valuePct,
      layer,
      originLat: oCoord[0],
      originLon: oCoord[1],
      targetLat: tCoord[0],
      targetLon: tCoord[1],
    });
  }
  return out;
}

const BLOCKLIST_DE_CATEGORIES = ['ssh', 'ftp', 'mail', 'apache', 'imap', 'sip', 'bots', 'all'];

const THREAT_INTEL_FEEDS = Object.freeze([
  { id: 'dshield', label: 'DShield/ISC Top Attackers', url: 'https://isc.sans.edu/api/topips?json', kind: 'dshield' },
  {
    id: 'blocklist_de',
    label: 'blocklist.de (48j per layanan)',
    kind: 'blocklist_de',
    lists: BLOCKLIST_DE_CATEGORIES.map(cat => ({
      category: cat,
      url: `https://lists.blocklist.de/lists/${cat}.txt`,
    })),
  },
  { id: 'cins_army', label: 'CINS Army List', url: 'https://cinsscore.com/list/ci-badguys.txt', kind: 'iplist', category: 'scanner' },
  { id: 'emerging_threats', label: 'Emerging Threats Compromised', url: 'https://rules.emergingthreats.net/blockrules/compromised-ips.txt', kind: 'iplist', category: 'compromised' },
  { id: 'ipsum_l3', label: 'IPsum Level 3', url: 'https://raw.githubusercontent.com/stamparm/ipsum/master/levels/3.txt', kind: 'iplist', category: 'aggregated' },
  { id: 'feodo_c2', label: 'Feodo Tracker C2', url: 'https://feodotracker.abuse.ch/downloads/ipblocklist_recommended.txt', kind: 'iplist', category: 'c2' },
  { id: 'spamhaus_drop', label: 'Spamhaus DROP', url: 'https://www.spamhaus.org/drop/drop.txt', kind: 'drop' },
]);

function normalizeIpv4(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]), c = Number(m[3]), d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  if (a === 0 || a === 127) return null;
  return `${a}.${b}.${c}.${d}`;
}

function parseIpLines(text) {
  if (typeof text !== 'string' || !text) return [];
  const seen = new Set();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const token = line.split(/[\s,;]+/)[0];
    const ip = normalizeIpv4(token);
    if (ip) seen.add(ip);
  }
  return Array.from(seen);
}

function parseDshieldJson(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  let parsed;
  try { parsed = JSON.parse(text); } catch { return []; }
  const rows = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' ? Object.values(parsed) : []);
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r || typeof r !== 'object') continue;
    const ip = normalizeIpv4(String(r.source || r.ip || ''));
    if (!ip || seen.has(ip)) continue;
    seen.add(ip);
    const rankNum = Number(r.rank);
    const reportsNum = Number(r.reports ?? r.count ?? 0);
    const targetsNum = Number(r.targets ?? r.attacks ?? 0);
    out.push({
      rank: Number.isFinite(rankNum) && rankNum > 0 ? rankNum : (out.length + 1),
      ip,
      reports: Number.isFinite(reportsNum) && reportsNum >= 0 ? reportsNum : 0,
      targets: Number.isFinite(targetsNum) && targetsNum >= 0 ? targetsNum : 0,
    });
  }
  out.sort((a, b) => a.rank - b.rank);
  return out;
}

function parseSpamhausDrop(text) {
  if (typeof text !== 'string' || !text) return [];
  const seen = new Set();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const cidr = line.split(';')[0].trim();
    const m = cidr.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[2]), c = Number(m[3]), d = Number(m[4]), pfx = Number(m[5]);
    if (a > 255 || b > 255 || c > 255 || d > 255 || pfx > 32) continue;
    seen.add(`${a}.${b}.${c}.${d}/${pfx}`);
  }
  return Array.from(seen);
}

// Severity classification rules for merged threat-intel indicators:
// - critical: botnet C2 (Feodo Tracker 'c2')
// - high (suspicious): DShield top-25 rank OR active brute-force/bot categories ('ssh', 'bots')
// - medium (monitoring): 'compromised', 'scanner', other specific attack services
//   ('ftp', 'mail', 'apache', 'imap', 'sip'), or DShield rank > 25
// - low: 'aggregated' reputation only (IPsum L3 / blocklist.de all.txt without service attribution)
function classifyThreatSeverity(entry) {
  const cats = Array.isArray(entry?.categories) ? entry.categories : [];
  if (cats.includes('c2')) return 'critical';
  const rank = Number(entry?.dshieldRank);
  if ((Number.isFinite(rank) && rank > 0 && rank <= 25) || cats.includes('ssh') || cats.includes('bots')) {
    return 'high';
  }
  if (
    cats.includes('compromised') ||
    cats.includes('scanner') ||
    cats.includes('ftp') ||
    cats.includes('mail') ||
    cats.includes('apache') ||
    cats.includes('imap') ||
    cats.includes('sip') ||
    (Number.isFinite(rank) && rank > 0)
  ) {
    return 'medium';
  }
  return 'low';
}

function deterministicIpHash(ip) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < ip.length; i++) {
    h ^= ip.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function aggregateThreatFeeds(feedResults) {
  const ipMap = new Map();
  const byFeed = {};
  const byCategory = {
    ssh: 0,
    ftp: 0,
    mail: 0,
    apache: 0,
    imap: 0,
    sip: 0,
    bots: 0,
    scanner: 0,
    compromised: 0,
    c2: 0,
    aggregated: 0,
  };
  let dropCidrs = 0;

  function ensureEntry(ip) {
    let e = ipMap.get(ip);
    if (!e) {
      e = { ip, catSet: new Set(), feedSet: new Set(), dshieldRank: null, dshieldReports: null, dshieldTargets: null };
      ipMap.set(ip, e);
    }
    return e;
  }

  for (const fr of feedResults) {
    if (!fr) continue;
    byFeed[fr.id] = fr.ok ? (fr.count || 0) : 0;
    if (!fr.ok) continue;

    if (fr.id === 'spamhaus_drop') {
      dropCidrs = Array.isArray(fr.cidrs) ? fr.cidrs.length : (fr.count || 0);
      continue;
    }

    if (fr.id === 'dshield' && Array.isArray(fr.records)) {
      for (const r of fr.records) {
        const e = ensureEntry(r.ip);
        e.feedSet.add('dshield');
        e.catSet.add('scanner');
        if (e.dshieldRank == null || r.rank < e.dshieldRank) e.dshieldRank = r.rank;
        e.dshieldReports = Math.max(e.dshieldReports || 0, r.reports || 0);
        e.dshieldTargets = Math.max(e.dshieldTargets || 0, r.targets || 0);
      }
      continue;
    }

    if (fr.id === 'blocklist_de' && fr.byList && typeof fr.byList === 'object') {
      const specificCats = ['ssh', 'ftp', 'mail', 'apache', 'imap', 'sip', 'bots'];
      for (const cat of specificCats) {
        const ips = Array.isArray(fr.byList[cat]) ? fr.byList[cat] : [];
        for (const ip of ips) {
          const e = ensureEntry(ip);
          e.feedSet.add('blocklist_de');
          e.catSet.add(cat);
        }
      }
      const allIps = Array.isArray(fr.byList.all) ? fr.byList.all : [];
      for (const ip of allIps) {
        const e = ensureEntry(ip);
        e.feedSet.add('blocklist_de');
        if (e.catSet.size === 0) e.catSet.add('aggregated');
      }
      continue;
    }

    if (Array.isArray(fr.ips)) {
      const cat = fr.category || 'aggregated';
      for (const ip of fr.ips) {
        const e = ensureEntry(ip);
        e.feedSet.add(fr.id);
        e.catSet.add(cat);
      }
    }
  }

  const entries = [];
  for (const e of ipMap.values()) {
    const categories = Array.from(e.catSet);
    const feeds = Array.from(e.feedSet);
    const item = {
      ip: e.ip,
      categories,
      feeds,
      severity: classifyThreatSeverity({ categories, dshieldRank: e.dshieldRank }),
    };
    if (e.dshieldRank != null) item.dshieldRank = e.dshieldRank;
    if (e.dshieldReports != null) item.dshieldReports = e.dshieldReports;
    if (e.dshieldTargets != null) item.dshieldTargets = e.dshieldTargets;
    for (const c of categories) {
      if (Object.prototype.hasOwnProperty.call(byCategory, c)) byCategory[c] += 1;
    }
    entries.push(item);
  }

  // Priority ordering: dshield by rank, then c2, then deterministic hash of IP.
  entries.sort((a, b) => {
    const aDs = a.dshieldRank != null ? 0 : 1;
    const bDs = b.dshieldRank != null ? 0 : 1;
    if (aDs !== bDs) return aDs - bDs;
    if (aDs === 0 && a.dshieldRank !== b.dshieldRank) return a.dshieldRank - b.dshieldRank;
    const aC2 = a.categories.includes('c2') ? 0 : 1;
    const bC2 = b.categories.includes('c2') ? 0 : 1;
    if (aC2 !== bC2) return aC2 - bC2;
    const aBl = a.feeds.includes('blocklist_de') ? 0 : 1;
    const bBl = b.feeds.includes('blocklist_de') ? 0 : 1;
    if (aBl !== bBl) return aBl - bBl;
    return deterministicIpHash(a.ip) - deterministicIpHash(b.ip);
  });

  return {
    entries,
    totals: {
      uniqueIps: entries.length,
      byCategory,
      byFeed,
      dropCidrs,
    },
  };
}

function validHomeLatLon(lat, lon) {
  return typeof lat === 'number' && Number.isFinite(lat) && lat >= -90 && lat <= 90
    && typeof lon === 'number' && Number.isFinite(lon) && lon >= -180 && lon <= 180;
}

function defaultHomeConfigPath(env = process.env) {
  const base = (env && env.LOCALAPPDATA) || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'DAMAR', 'cybersec-home.json');
}

async function resolveCybersecHome(opts = {}) {
  const env = opts.env !== undefined ? opts.env : process.env;
  const configFile = opts.configFile !== undefined ? opts.configFile : defaultHomeConfigPath(env);
  const cacheFile = opts.cacheFile !== undefined ? opts.cacheFile : path.join(__dirname, 'gev-home-cache.json');
  const cacheTtlMs = Number(opts.cacheTtlMs) > 0 ? Number(opts.cacheTtlMs) : HOME_CACHE_TTL_MS;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : THREAT_FEED_TIMEOUT_MS;
  const fetchFn = opts.fetchImpl || globalThis.fetch;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();

  // a. User config file: %LOCALAPPDATA%\DAMAR\cybersec-home.json (strip UTF-8 BOM if present)
  if (configFile) {
    try {
      const raw = fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && validHomeLatLon(parsed.lat, parsed.lon)) {
        const label = (typeof parsed.label === 'string' && parsed.label.trim()) ? parsed.label.trim().slice(0, 80) : 'Home';
        return { lat: parsed.lat, lon: parsed.lon, label, source: 'pengaturan' };
      }
    } catch {}
  }

  // b. Environment variables DAMAR_HOME_LAT + DAMAR_HOME_LON (default label "Home")
  if (env && env.DAMAR_HOME_LAT !== undefined && env.DAMAR_HOME_LON !== undefined) {
    const rawLat = String(env.DAMAR_HOME_LAT).trim();
    const rawLon = String(env.DAMAR_HOME_LON).trim();
    if (rawLat !== '' && rawLon !== '') {
      const lat = Number(rawLat);
      const lon = Number(rawLon);
      if (validHomeLatLon(lat, lon)) {
        return { lat, lon, label: 'Home', source: 'pengaturan' };
      }
    }
  }

  // c. Public IP geolocation via ip-api.com, cached at gev-home-cache.json with 7-day TTL
  const now = nowFn();
  if (cacheFile) {
    try {
      const raw = fs.readFileSync(cacheFile, 'utf8');
      const cached = JSON.parse(raw);
      const cachedAt = Number(cached?.cachedAt);
      if (
        cached && typeof cached === 'object' && !Array.isArray(cached)
        && Number.isFinite(cachedAt) && (now - cachedAt) >= 0 && (now - cachedAt) < cacheTtlMs
        && validHomeLatLon(cached.lat, cached.lon)
      ) {
        const label = (typeof cached.label === 'string' && cached.label.trim()) ? cached.label.trim().slice(0, 80) : 'Home';
        return { lat: cached.lat, lon: cached.lon, label, source: 'ip' };
      }
    } catch {}
  }

  if (typeof fetchFn === 'function') {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
    try {
      const res = await fetchFn(HOME_IP_API_URL, {
        headers: { 'User-Agent': THREAT_USER_AGENT, 'Accept': 'application/json' },
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (res && res.ok) {
        const parsed = typeof res.json === 'function' ? await res.json() : JSON.parse(await res.text());
        const lat = Number(parsed?.lat);
        const lon = Number(parsed?.lon);
        if (parsed && parsed.status === 'success' && validHomeLatLon(lat, lon)) {
          const city = typeof parsed.city === 'string' ? parsed.city.trim() : '';
          const region = typeof parsed.regionName === 'string' ? parsed.regionName.trim() : '';
          const label = (city || region || 'Home').slice(0, 80);
          if (cacheFile) {
            try {
              fs.writeFileSync(cacheFile, JSON.stringify({ lat, lon, label, cachedAt: now }), 'utf8');
            } catch {}
          }
          return { lat, lon, label, source: 'ip' };
        }
      }
    } catch {
      // Fall through to null
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // d. All failed -> null
  return null;
}

function createThreatIntelFetcher(opts = {}) {
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : THREAT_CACHE_TTL_MS;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : THREAT_FEED_TIMEOUT_MS;
  const fetchFn = opts.fetchImpl || globalThis.fetch;
  const geoFile = opts.geoFile !== undefined ? opts.geoFile : path.join(__dirname, 'gev-threat-geo.json');
  const seriesFile = opts.seriesFile !== undefined ? opts.seriesFile : path.join(__dirname, 'gev-threat-series.json');
  const homeConfigFile = opts.homeConfigFile !== undefined ? opts.homeConfigFile : undefined;
  const homeCacheFile = opts.homeCacheFile !== undefined ? opts.homeCacheFile : undefined;
  const homeEnv = opts.env !== undefined ? opts.env : undefined;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const disableGeo = Boolean(opts.disableGeo);
  const loadRadarToken = typeof opts.loadRadarToken === 'function'
    ? opts.loadRadarToken
    : () => loadVaultKey(RADAR_VAULT_ID);

  let geoCache = {};
  let seenCache = {};
  let series = [];
  let cachedBuf = null;
  let cachedAt = 0;
  let inflight = null;

  function loadPersisted() {
    if (geoFile) {
      try {
        const raw = fs.readFileSync(geoFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (parsed.__seen && typeof parsed.__seen === 'object' && !Array.isArray(parsed.__seen)) {
            seenCache = parsed.__seen;
          }
          geoCache = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (k === '__seen') continue;
            geoCache[k] = v;
          }
        }
      } catch {}
    }
    if (seriesFile) {
      try {
        const raw = fs.readFileSync(seriesFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) series = parsed.slice(-THREAT_MAX_SERIES);
      } catch {}
    }
  }

  function saveGeoCache() {
    if (!geoFile) return;
    try {
      const keys = Object.keys(geoCache);
      if (keys.length > 5000) {
        const trimmed = {};
        for (const k of keys.slice(-4000)) trimmed[k] = geoCache[k];
        geoCache = trimmed;
      }
      const seenKeys = Object.keys(seenCache);
      if (seenKeys.length > 5000) {
        seenKeys.sort((a, b) => {
          const ta = Date.parse(seenCache[a]?.lastSeenAt || '') || 0;
          const tb = Date.parse(seenCache[b]?.lastSeenAt || '') || 0;
          return ta - tb;
        });
        const trimmedSeen = {};
        for (const k of seenKeys.slice(-4000)) trimmedSeen[k] = seenCache[k];
        seenCache = trimmedSeen;
      }
      fs.writeFileSync(geoFile, JSON.stringify({ ...geoCache, __seen: seenCache }), 'utf8');
    } catch {}
  }

  function saveSeries() {
    if (!seriesFile) return;
    try {
      fs.writeFileSync(seriesFile, JSON.stringify(series.slice(-THREAT_MAX_SERIES)), 'utf8');
    } catch {}
  }

  loadPersisted();

  async function fetchFeedText(url, accept = 'text/plain, application/json, */*') {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
    try {
      const res = await fetchFn(url, {
        headers: { 'User-Agent': THREAT_USER_AGENT, 'Accept': accept },
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!res || !res.ok) {
        return { ok: false, status: res ? res.status : 0, text: '', error: `HTTP_${res ? res.status : 0}` };
      }
      const text = await res.text();
      return { ok: true, status: res.status, text };
    } catch (err) {
      return { ok: false, status: 0, text: '', error: err?.name === 'AbortError' ? 'TIMEOUT' : String(err?.message || 'FETCH_ERROR').slice(0, 80) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchOneFeed(def) {
    const fetchedAt = new Date(nowFn()).toISOString();
    if (def.kind === 'dshield') {
      const r = await fetchFeedText(def.url, 'application/json, */*');
      if (!r.ok) return { id: def.id, label: def.label, ok: false, count: 0, fetchedAt, error: r.error };
      const records = parseDshieldJson(r.text);
      return { id: def.id, label: def.label, ok: true, count: records.length, fetchedAt, records };
    }
    if (def.kind === 'blocklist_de') {
      const results = await Promise.all(def.lists.map(async l => {
        const r = await fetchFeedText(l.url, 'text/plain, */*');
        return { category: l.category, ok: r.ok, ips: r.ok ? parseIpLines(r.text) : [], error: r.error };
      }));
      const byList = {};
      const uniq = new Set();
      let okLists = 0;
      const errors = [];
      for (const item of results) {
        if (item.ok) {
          okLists += 1;
          byList[item.category] = item.ips;
          for (const ip of item.ips) uniq.add(ip);
        } else {
          byList[item.category] = [];
          errors.push(`${item.category}:${item.error}`);
        }
      }
      if (okLists === 0) {
        return { id: def.id, label: def.label, ok: false, count: 0, fetchedAt, error: errors[0] || 'ALL_LISTS_FAILED' };
      }
      const out = { id: def.id, label: def.label, ok: true, count: uniq.size, fetchedAt, byList };
      if (errors.length) out.error = `Sebagian daftar gagal (${errors.length}/${def.lists.length})`;
      return out;
    }
    if (def.kind === 'drop') {
      const r = await fetchFeedText(def.url, 'text/plain, */*');
      if (!r.ok) return { id: def.id, label: def.label, ok: false, count: 0, fetchedAt, error: r.error };
      const cidrs = parseSpamhausDrop(r.text);
      return { id: def.id, label: def.label, ok: true, count: cidrs.length, fetchedAt, cidrs };
    }
    const r = await fetchFeedText(def.url, 'text/plain, */*');
    if (!r.ok) return { id: def.id, label: def.label, ok: false, count: 0, fetchedAt, error: r.error };
    const ips = parseIpLines(r.text);
    return { id: def.id, label: def.label, ok: true, count: ips.length, fetchedAt, category: def.category, ips };
  }

  async function geolocateSample(sampleIps) {
    if (disableGeo || !sampleIps.length) return;
    const missing = [];
    for (const ip of sampleIps) {
      if (!Object.prototype.hasOwnProperty.call(geoCache, ip)) missing.push(ip);
    }
    if (!missing.length) return;
    let updated = false;
    const maxIps = THREAT_GEO_BATCH_SIZE * THREAT_GEO_MAX_BATCHES;
    const toQuery = missing.slice(0, maxIps);
    for (let i = 0; i < toQuery.length; i += THREAT_GEO_BATCH_SIZE) {
      const batch = toQuery.slice(i, i + THREAT_GEO_BATCH_SIZE);
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
      try {
        const res = await fetchFn(THREAT_GEO_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': THREAT_USER_AGENT },
          body: JSON.stringify(batch),
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (!res || !res.ok) continue;
        const rows = await res.json();
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          if (!row || typeof row.query !== 'string') continue;
          if (row.status === 'success' && Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lon))) {
            geoCache[row.query] = {
              lat: Number(row.lat),
              lon: Number(row.lon),
              country: String(row.countryCode || '').toUpperCase() || null,
              countryName: String(row.country || '') || null,
              city: String(row.city || '') || null,
            };
          } else {
            geoCache[row.query] = null;
          }
          updated = true;
        }
      } catch {
        // Skip failed geo batch; IPs without geo still count in totals.
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    if (updated) saveGeoCache();
  }

  async function fetchRadarFlows() {
    const fetchedAt = new Date(nowFn()).toISOString();
    const token = loadRadarToken();
    if (!token) {
      return {
        ok: false,
        source: 'cloudflare-radar',
        window: '1d',
        fetchedAt,
        reason: 'token belum dipasang',
        pairs: [],
        skippedNoCentroid: 0,
      };
    }

    async function fetchLayer(url, layer) {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
      try {
        const res = await fetchFn(url, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'User-Agent': THREAT_USER_AGENT,
            'Accept': 'application/json',
          },
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (!res || !res.ok) {
          return { ok: false, pairs: [], skippedNoCentroid: 0, error: `HTTP_${res ? res.status : 0}` };
        }
        const text = await res.text();
        let parsed;
        try { parsed = JSON.parse(text); } catch {
          return { ok: false, pairs: [], skippedNoCentroid: 0, error: 'INVALID_JSON' };
        }
        return parseCloudflareRadarPairs(parsed, layer);
      } catch (err) {
        return {
          ok: false,
          pairs: [],
          skippedNoCentroid: 0,
          error: err?.name === 'AbortError' ? 'TIMEOUT' : String(err?.message || 'FETCH_ERROR').slice(0, 80),
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    const [l3, l7] = await Promise.all([
      fetchLayer(RADAR_L3_URL, 'L3'),
      fetchLayer(RADAR_L7_URL, 'L7'),
    ]);

    if (!l3.ok && !l7.ok) {
      return {
        ok: false,
        source: 'cloudflare-radar',
        window: '1d',
        fetchedAt,
        error: l7.error || l3.error || 'RADAR_API_FAILED',
        pairs: [],
        skippedNoCentroid: 0,
      };
    }

    const pairs = [...(l3.ok ? l3.pairs : []), ...(l7.ok ? l7.pairs : [])]
      .sort((a, b) => b.valuePct - a.valuePct);
    const skippedNoCentroid = (l3.ok ? l3.skippedNoCentroid : 0) + (l7.ok ? l7.skippedNoCentroid : 0);
    const out = {
      ok: true,
      source: 'cloudflare-radar',
      window: '1d',
      fetchedAt,
      pairs,
      skippedNoCentroid,
    };
    if (!l3.ok || !l7.ok) {
      out.partialError = !l3.ok ? `L3:${l3.error}` : `L7:${l7.error}`;
    }
    return out;
  }

  async function refresh() {
    const [feedResults, flows, home] = await Promise.all([
      Promise.all(THREAT_INTEL_FEEDS.map(fetchOneFeed)),
      fetchRadarFlows(),
      resolveCybersecHome({
        configFile: homeConfigFile,
        cacheFile: homeCacheFile,
        env: homeEnv,
        fetchImpl: fetchFn,
        now: nowFn,
        timeoutMs,
      }),
    ]);
    const okFeeds = feedResults.filter(f => f.ok).length;
    const generatedAt = new Date(nowFn()).toISOString();
    const { entries, totals } = aggregateThreatFeeds(feedResults);

    const prioritySample = entries.slice(0, THREAT_MAX_POINTS);
    const trackedIps = new Set();
    for (const e of prioritySample) trackedIps.add(e.ip);
    for (const e of entries.slice(0, THREAT_MAX_LATEST)) trackedIps.add(e.ip);
    let seenDirty = false;
    for (const ip of trackedIps) {
      const prev = seenCache[ip];
      if (prev && prev.firstSeenAt) {
        if (prev.lastSeenAt !== generatedAt) {
          seenCache[ip] = { firstSeenAt: prev.firstSeenAt, lastSeenAt: generatedAt };
          seenDirty = true;
        }
      } else {
        seenCache[ip] = { firstSeenAt: generatedAt, lastSeenAt: generatedAt };
        seenDirty = true;
      }
    }

    await geolocateSample(prioritySample.map(e => e.ip));
    if (seenDirty) saveGeoCache();

    const points = [];
    const countryCounts = new Map();
    for (const e of prioritySample) {
      const g = geoCache[e.ip];
      if (!g || !Number.isFinite(g.lat) || !Number.isFinite(g.lon)) continue;
      const seen = seenCache[e.ip] || { firstSeenAt: generatedAt, lastSeenAt: generatedAt };
      const pt = {
        ip: e.ip,
        lat: g.lat,
        lon: g.lon,
        country: g.country || '',
        countryName: g.countryName || g.country || '',
        city: g.city || '',
        severity: e.severity,
        categories: e.categories,
        feeds: e.feeds,
        firstSeenAt: seen.firstSeenAt,
        lastSeenAt: seen.lastSeenAt,
      };
      if (e.dshieldReports != null) pt.reports = e.dshieldReports;
      if (e.dshieldTargets != null) pt.targets = e.dshieldTargets;
      points.push(pt);
      if (g.country) {
        const prev = countryCounts.get(g.country);
        if (prev) prev.count += 1;
        else countryCounts.set(g.country, { code: g.country, name: g.countryName || g.country, count: 1 });
      }
    }

    const countries = Array.from(countryCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, THREAT_MAX_COUNTRIES);

    const latest = entries.slice(0, THREAT_MAX_LATEST).map(e => {
      const g = geoCache[e.ip];
      const seen = seenCache[e.ip] || { firstSeenAt: generatedAt, lastSeenAt: generatedAt };
      const item = {
        ip: e.ip,
        severity: e.severity,
        categories: e.categories,
        feeds: e.feeds,
        firstSeenAt: seen.firstSeenAt,
        lastSeenAt: seen.lastSeenAt,
      };
      if (e.dshieldReports != null) item.reports = e.dshieldReports;
      if (e.dshieldTargets != null) item.targets = e.dshieldTargets;
      if (g && Number.isFinite(g.lat) && Number.isFinite(g.lon)) {
        item.lat = g.lat;
        item.lon = g.lon;
        if (g.country) item.country = g.country;
        if (g.countryName) item.countryName = g.countryName;
        if (g.city) item.city = g.city;
      }
      return item;
    });

    if (okFeeds > 0) {
      series.push({
        at: generatedAt,
        uniqueIps: totals.uniqueIps,
        byCategory: { ...totals.byCategory },
      });
      if (series.length > THREAT_MAX_SERIES) series = series.slice(-THREAT_MAX_SERIES);
      saveSeries();
    }

    const payload = {
      ok: okFeeds > 0,
      generatedAt,
      home,
      feeds: feedResults.map(f => {
        const meta = { id: f.id, label: f.label, ok: f.ok, count: f.count, fetchedAt: f.fetchedAt };
        if (f.error) meta.error = f.error;
        return meta;
      }),
      totals,
      countries,
      points,
      latest,
      flows,
      series: series.slice(-THREAT_MAX_SERIES),
    };
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    cachedBuf = buf;
    cachedAt = nowFn();
    return { ok: payload.ok, status: 200, body: buf, cache: 'miss', payload };
  }

  async function get() {
    const now = nowFn();
    if (cachedBuf && (now - cachedAt) < ttlMs) {
      return { ok: true, status: 200, body: cachedBuf, cache: 'hit' };
    }
    if (!inflight) {
      inflight = refresh().finally(() => { inflight = null; });
    }
    return inflight;
  }

  return { get, refresh };
}

const BANDUNG_CCTV_API_URL = 'https://pelindung.bandung.go.id:8443/api/cek';
const BANDUNG_PACK_REFRESH_MS = 24 * 60 * 60 * 1000;
const BANDUNG_PACK_FIRST_DELAY_MS = 60 * 1000;

function mapBandungRow(row) {
  const lat = Number.parseFloat(row && row.lat);
  const lon = Number.parseFloat(row && row.lng);
  if (!row || !row.id || !row.cctv_name || !row.stream_cctv || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (!/\.m3u8($|\?)/i.test(String(row.stream_cctv))) return null;
  return {
    id: 'id-bdg-' + row.id,
    name: String(row.cctv_name).trim(),
    city: 'Bandung',
    cityId: 'bandung',
    provider: 'Diskominfo Kota Bandung (Pelindung)',
    lat,
    lon,
    feedType: 'hls',
    url: String(row.stream_cctv),
    sourceUrl: 'https://pelindung.bandung.go.id/',
    sourceKind: 'configured',
    credit: 'Pemerintah Kota Bandung, Diskominfo (Pelindung)',
  };
}

function createBandungPackRefresher(deps = {}) {
  const packFile = deps.packFile;
  const apiUrl = deps.apiUrl || BANDUNG_CCTV_API_URL;
  const fetchImpl = deps.fetchImpl || fetch;
  const log = deps.log || (() => {});
  let running = false;
  let timer = null;
  let interval = null;

  async function refreshNow() {
    if (running) return { skipped: 'IN_PROGRESS' };
    running = true;
    try {
      let pack;
      try { pack = JSON.parse(fs.readFileSync(packFile, 'utf8')); } catch { return { skipped: 'PACK_UNREADABLE' }; }
      if (!Array.isArray(pack)) return { skipped: 'PACK_NOT_ARRAY' };
      const current = pack.filter(c => c && typeof c.id === 'string' && c.id.startsWith('id-bdg-'));
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const to = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, 20000) : null;
      let rows;
      try {
        const up = await fetchImpl(apiUrl, { headers: { 'User-Agent': TRAFIK_USER_AGENT, 'Accept': 'application/json' }, signal: ctrl ? ctrl.signal : undefined });
        if (!up || !up.ok) return { skipped: 'API_NOT_OK' };
        rows = await up.json();
      } finally { if (to) clearTimeout(to); }
      if (!Array.isArray(rows)) return { skipped: 'API_NOT_ARRAY' };
      const fresh = rows.map(mapBandungRow).filter(Boolean);
      // Lantai kewarasan: daftar resmi tidak mungkin menyusut di bawah
      // setengahnya dalam semalam; bila itu terjadi, sumbernya yang
      // ganjil, pack lama dipertahankan.
      if (fresh.length < 100 || fresh.length < Math.floor(current.length * 0.5)) return { skipped: 'API_SUSPICIOUS_COUNT', live: fresh.length, current: current.length };
      const before = JSON.stringify(current);
      const after = JSON.stringify(fresh);
      if (before === after) return { changed: false, count: fresh.length };
      const rest = pack.filter(c => !(c && typeof c.id === 'string' && c.id.startsWith('id-bdg-')));
      const merged = [...fresh, ...rest];
      const tmp = packFile + '.tmp-refresh';
      fs.writeFileSync(tmp, JSON.stringify(merged, null, 1) + '\n');
      fs.renameSync(tmp, packFile);
      log('[matadewa] pack CCTV Bandung diperbarui: ' + current.length + ' -> ' + fresh.length + ' kamera');
      return { changed: true, count: fresh.length, total: merged.length };
    } catch (err) {
      return { skipped: 'ERROR', error: String(err && err.message || err).slice(0, 120) };
    } finally { running = false; }
  }

  function start() {
    if (timer || interval) return;
    timer = setTimeout(() => { refreshNow().catch(() => {}); }, BANDUNG_PACK_FIRST_DELAY_MS);
    if (timer.unref) timer.unref();
    interval = setInterval(() => { refreshNow().catch(() => {}); }, BANDUNG_PACK_REFRESH_MS);
    if (interval.unref) interval.unref();
  }

  return { refreshNow, start };
}

// ---------------------------------------------------------------------------
// Polling Berkala & Penanda Status Jujur untuk 4 Dataset Snapshot
// Seed hasil prep hanya titik awal (disajikan jujur sebagai basi/stale);
// polling berkala ke endpoint publik resmi yang memperbaruinya.
// ---------------------------------------------------------------------------
const IDN_BBOX = Object.freeze({ south: -11.5, north: 6.5, west: 94.5, east: 141.5 });
const OPENSKY_IDN_BBOX_URL = 'https://opensky-network.org/api/states/all?lamin=-11.5&lomin=94.5&lamax=6.5&lomax=141.5&extended=1';
const ADSBLOL_MIL_URL = 'https://api.adsb.lol/v2/mil';
// Owner 2026-12-15: OpenSky anonymous quota (400 credits/day, bbox IDN = 4/call)
// was burned by 30s polling -> HTTP 429 retry-after ~15h, seed shown stale.
// Live primary is now adsb.fi open data (no key, 1 req/s public limit, cite
// adsb.fi): 13 points x 250nm cover Indonesia, one cycle/min. OpenSky stays
// as rich snapshot source but is polled at most every 15 min and its
// Retry-After is honoured in full (never capped).
const ADSBFI_IDN_POINTS = [[5.5,95.3],[3.6,98.7],[-2.9,104.7],[-6.2,106.8],[-7.2,112.7],[-8.7,115.2],[0,109.3],[-1.3,116.8],[-5.1,119.4],[1.5,124.8],[-3.7,128.2],[-2.5,140.7],[-10.2,123.6]];
const OPENWATERS_AIS_TILES = [[-11,94.5,-1,104.5],[-11,104.5,-1,114.5],[-11,114.5,-1,124.5],[-11,124.5,-1,134.5],[-11,134.5,-1,141.5],[-1,94.5,7,104.5],[-1,104.5,7,114.5],[-1,114.5,7,124.5],[-1,124.5,7,134.5],[-1,134.5,7,141.5]];
function acToOpenSkyState(a, nowSec) {
  if (!a || typeof a.lat !== 'number' || typeof a.lon !== 'number' || !a.hex) return null;
  const seenPos = Number(a.seen_pos) || 0;
  const ground = a.alt_baro === 'ground';
  const altM = ground ? 0 : (Number.isFinite(Number(a.alt_baro)) ? Number(a.alt_baro) * 0.3048 : null);
  const catMap = { A1: 2, A2: 3, A3: 4, A4: 5, A5: 6, A6: 7, A7: 8 };
  return [String(a.hex).toLowerCase(), String(a.flight || '').trim(),
    String(a.hex).toLowerCase().startsWith('8a') ? 'Indonesia' : '',
    Math.round(nowSec - seenPos), Math.round(nowSec - (Number(a.seen) || 0)),
    a.lon, a.lat, altM, ground,
    Number.isFinite(Number(a.gs)) ? Number(a.gs) * 0.514444 : null,
    Number.isFinite(Number(a.track)) ? Number(a.track) : null,
    Number.isFinite(Number(a.baro_rate)) ? Number(a.baro_rate) * 0.00508 : null,
    null,
    Number.isFinite(Number(a.alt_geom)) ? Number(a.alt_geom) * 0.3048 : altM,
    a.squawk ? String(a.squawk) : null, false, 0, catMap[a.category] || 0];
}
const FIRMS_OPEN_24H_SOURCES = Object.freeze([
  {
    source: 'VIIRS_NOAA20_NRT',
    instrument: 'VIIRS',
    url: 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_SouthEast_Asia_24h.csv',
  },
  {
    source: 'VIIRS_NOAA21_NRT',
    instrument: 'VIIRS',
    url: 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-21-viirs-c2/csv/J2_VIIRS_C2_SouthEast_Asia_24h.csv',
  },
  {
    source: 'MODIS_NRT',
    instrument: 'MODIS',
    url: 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/modis-c6.1/csv/MODIS_C6_1_SouthEast_Asia_24h.csv',
  },
]);
const USGS_ALL_DAY_URL = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson';
const BMKG_TERKINI_URL = 'https://www.bmkg.go.id/publik/gempa/m5'; // BMKG moved open-data JSON 2026-12, same Infogempa shape
const BMKG_DIRASAKAN_URL = 'https://www.bmkg.go.id/publik/gempa/dirasakan';

function fetchHttpsIpv4Text(url, timeoutMs = 20000, headers = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };
    try {
      const req = https.get(
        url,
        {
          family: 4,
          autoSelectFamily: false,
          agent: false,
          timeout: timeoutMs,
          headers: {
            'User-Agent': TRAFIK_USER_AGENT,
            Accept: 'application/json, text/csv, text/plain, */*',
            ...headers,
          },
        },
        res => {
          const status = res.statusCode || 0;
          const chunks = [];
          let total = 0;
          res.on('data', c => {
            total += c.length;
            if (total <= 32 * 1024 * 1024) chunks.push(c);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            done(resolve, {
              ok: status >= 200 && status < 300,
              status,
              headers: res.headers || {},
              text,
            });
          });
          res.on('error', err => done(reject, err));
        },
      );
      req.on('timeout', () => {
        try { req.destroy(); } catch {}
        done(reject, new Error('TIMEOUT'));
      });
      req.on('error', err => done(reject, err));
    } catch (err) {
      done(reject, err);
    }
  });
}

async function fetchResilientText(fetchImpl, url, timeoutMs = 15000, extraHeaders = null) {
  if (fetchImpl && fetchImpl !== globalThis.fetch) {
    const res = await fetchImpl(url);
    const status = res ? (res.status || 0) : 0;
    const ok = Boolean(res && res.ok);
    const text = res && typeof res.text === 'function' ? await res.text() : '';
    const hdrs = {};
    if (res && res.headers) {
      if (typeof res.headers.forEach === 'function') {
        res.headers.forEach((v, k) => { hdrs[String(k).toLowerCase()] = v; });
      } else if (typeof res.headers === 'object') {
        for (const [k, v] of Object.entries(res.headers)) hdrs[String(k).toLowerCase()] = v;
      }
    }
    return { ok, status, headers: hdrs, text };
  }
  try {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const to = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': (extraHeaders && extraHeaders['User-Agent']) || TRAFIK_USER_AGENT, Accept: 'application/json, text/csv, text/plain, */*' },
        signal: ctrl ? ctrl.signal : undefined,
      });
      const hdrs = {};
      if (res && res.headers && typeof res.headers.forEach === 'function') {
        res.headers.forEach((v, k) => { hdrs[String(k).toLowerCase()] = v; });
      }
      const text = await res.text();
      return { ok: Boolean(res && res.ok), status: res ? res.status : 0, headers: hdrs, text };
    } finally {
      if (to) clearTimeout(to);
    }
  } catch {
    return fetchHttpsIpv4Text(url, timeoutMs);
  }
}

function readJsonFileSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function adaptiveOpenSkyTtlMs(remainingHeader) {
  const rem = Number(remainingHeader);
  if (!Number.isFinite(rem)) return 15000;
  if (rem > 2400) return 15000;
  if (rem > 1200) return 30000;
  if (rem > 400) return 90000;
  return 300000;
}

function createFlightsFeedPoller(opts = {}) {
  const seedFile = opts.seedFile || path.join(__dirname, 'gev-flights-idn-seed.json');
  const openSkyUrl = opts.openSkyUrl || OPENSKY_IDN_BBOX_URL;
  const milUrl = opts.milUrl || ADSBLOL_MIL_URL;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const pollIntervalMs = Number(opts.pollIntervalMs) > 0 ? Number(opts.pollIntervalMs) : 30000;

  let seedObj = null;
  let seedLoaded = false;
  function getSeed() {
    if (!seedLoaded) {
      seedLoaded = true;
      seedObj = readJsonFileSafe(seedFile);
    }
    return seedObj;
  }

  let liveBuf = null;
  let liveCount = 0;
  let liveObservedAtMs = null;
  let liveFetchedAtMs = 0;
  let liveTtlMs = 15000;
  let cooldownUntilMs = 0;
  let lastError = null;
  let inflight = null;

  let fiStates = [];
  let fiFetchedAtMs = 0;
  let fiInflight = null;
  let nextOpenSkyAtMs = 0;
  const adsbfiPoints = Array.isArray(opts.adsbfiPoints) ? opts.adsbfiPoints : ADSBFI_IDN_POINTS;
  const sleepMs = ms => new Promise(r => setTimeout(r, ms));
  async function pollAdsbfiOnce() {
    if (fiInflight) return fiInflight;
    fiInflight = (async () => {
      const byHex = new Map();
      let okPoints = 0;
      for (const [la, lo] of adsbfiPoints) {
        try {
          const up = await fetchResilientText(fetchImpl,
            `https://opendata.adsb.fi/api/v3/lat/${la}/lon/${lo}/dist/250`, 12000,
            { 'User-Agent': 'Damar-MataDewa/1.0 (personal; wisestechnology.com)' });
          if (up.ok) {
            const parsed = JSON.parse(up.text);
            const nowSec = nowFn() / 1000;
            for (const a of (parsed.ac || [])) {
              const st = acToOpenSkyState(a, nowSec);
              if (st) byHex.set(st[0], st);
            }
            okPoints += 1;
          } else if (up.status === 429) {
            lastError = 'ADSBFI_HTTP_429';
            break;
          }
        } catch { /* titik gagal, lanjut titik lain */ }
        await sleepMs(1100); // batas publik adsb.fi: 1 req/dtk
      }
      if (okPoints > 0) {
        fiStates = [...byHex.values()];
        fiFetchedAtMs = nowFn();
        rebuildLiveBuf();
        return true;
      }
      return false;
    })().finally(() => { fiInflight = null; });
    return fiInflight;
  }
  function rebuildLiveBuf() {
    const byHex = new Map();
    if (openSkyStates.length && (nowFn() - openSkyFetchedAtMs) < 20 * 60000) {
      for (const s of openSkyStates) if (s && s[0]) byHex.set(String(s[0]).toLowerCase(), s);
    }
    for (const s of fiStates) byHex.set(s[0], s); // adsb.fi lebih segar menang
    if (!byHex.size) return;
    const states = [...byHex.values()];
    liveCount = states.length;
    liveObservedAtMs = Math.max(fiFetchedAtMs || 0, openSkyObservedAtMs || 0) || nowFn();
    liveFetchedAtMs = Math.max(fiFetchedAtMs || 0, openSkyFetchedAtMs || 0);
    liveBuf = Buffer.from(JSON.stringify({ time: Math.round(liveObservedAtMs / 1000), states }), 'utf8');
  }
  let openSkyStates = [];
  let openSkyFetchedAtMs = 0;
  let openSkyObservedAtMs = 0;
  let milLiveBuf = null;
  let milLiveCount = 0;
  let milFetchedAtMs = 0;
  let milCooldownUntilMs = 0;
  let milInflight = null;
  let timer = null;

  async function pollFlightsOnce() {
    const now = nowFn();
    if (now < cooldownUntilMs || now < nextOpenSkyAtMs) return false;
    nextOpenSkyAtMs = now + 15 * 60000; // kuota anonim OpenSky: maks 4x/jam bbox IDN
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const up = await fetchResilientText(fetchImpl, openSkyUrl, 12000);
        if (up.status === 429 || up.status >= 500) {
          const retrySec = Number(up.headers['x-rate-limit-retry-after-seconds']);
          const cdMs = up.status === 429
            ? Math.max(60000, Number.isFinite(retrySec) && retrySec > 0 ? retrySec * 1000 : 900000)
            : 15000;
          cooldownUntilMs = nowFn() + cdMs;
          lastError = `HTTP_${up.status}`;
          return false;
        }
        if (!up.ok) {
          lastError = `HTTP_${up.status}`;
          return false;
        }
        const parsed = JSON.parse(up.text);
        if (!parsed || !Array.isArray(parsed.states)) {
          lastError = 'MALFORMED_OPENSKY';
          return false;
        }
        liveTtlMs = adaptiveOpenSkyTtlMs(up.headers['x-rate-limit-remaining']);
        const obsSec = Number(parsed.time);
        openSkyObservedAtMs = Number.isFinite(obsSec) && obsSec > 0 ? obsSec * 1000 : nowFn();
        openSkyFetchedAtMs = nowFn();
        openSkyStates = parsed.states;
        rebuildLiveBuf();
        cooldownUntilMs = 0;
        lastError = null;
        return true;
      } catch (err) {
        lastError = String(err?.message || 'FETCH_ERROR').slice(0, 80);
        return false;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  async function pollMilitaryOnce() {
    const now = nowFn();
    if (now < milCooldownUntilMs) return false;
    if (milInflight) return milInflight;
    milInflight = (async () => {
      try {
        const up = await fetchResilientText(fetchImpl, milUrl, 12000);
        if (up.status === 429 || up.status >= 500) {
          milCooldownUntilMs = nowFn() + (up.status === 429 ? 30000 : 15000);
          return false;
        }
        if (!up.ok) return false;
        const parsed = JSON.parse(up.text);
        if (!parsed || !Array.isArray(parsed.ac)) return false;
        milLiveCount = parsed.ac.length;
        milFetchedAtMs = nowFn();
        milLiveBuf = Buffer.from(up.text, 'utf8');
        milCooldownUntilMs = 0;
        return true;
      } catch {
        return false;
      } finally {
        milInflight = null;
      }
    })();
    return milInflight;
  }

  async function getFlights() {
    const now = nowFn();
    if (liveBuf && (now - liveFetchedAtMs) < 90000) {
      return {
        status: 200,
        body: liveBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'adsb.fi + OpenSky Network',
          'x-flight-source': 'adsb.fi + OpenSky Network',
          'x-opensky-cache': 'HIT',
          'x-feed-cache': 'HIT',
        },
      };
    }
    const okFi = await pollAdsbfiOnce();
    if (!liveBuf) await pollFlightsOnce();
    else pollFlightsOnce().catch(() => {});
    const ok = okFi || Boolean(liveBuf);
    const after = nowFn();
    if (ok && liveBuf) {
      return {
        status: 200,
        body: liveBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'adsb.fi + OpenSky Network',
          'x-flight-source': 'adsb.fi + OpenSky Network',
          'x-opensky-cache': 'MISS',
          'x-feed-cache': 'MISS',
        },
      };
    }
    if (liveBuf) {
      const staleSec = Math.max(1, Math.round((after - liveFetchedAtMs) / 1000));
      return {
        status: 200,
        body: liveBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'adsb.fi + OpenSky Network',
          'x-flight-source': 'adsb.fi + OpenSky Network',
          'x-opensky-cache': 'STALE',
          'x-opensky-stale': '1',
          'x-opensky-stale-seconds': String(staleSec),
          'x-feed-cache': 'STALE',
        },
      };
    }
    const seed = getSeed();
    if (seed && Array.isArray(seed.states)) {
      const seedPayload = {
        time: seed.time,
        states: seed.states,
        ...(seed.typeByIcao ? { typeByIcao: seed.typeByIcao } : {}),
        ...(seed.estimatedByIcao ? { estimatedByIcao: seed.estimatedByIcao } : {}),
      };
      return {
        status: 200,
        body: Buffer.from(JSON.stringify(seedPayload), 'utf8'),
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'adsb.fi + OpenSky Network',
          'x-flight-source': 'adsb.fi + OpenSky Network',
          'x-opensky-cache': 'STALE',
          'x-opensky-stale': '1',
          'x-feed-cache': 'STALE',
        },
      };
    }
    return {
      status: 503,
      body: Buffer.from(JSON.stringify({ error: 'Flights feed unavailable' }), 'utf8'),
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    };
  }

  async function getMilitary() {
    const now = nowFn();
    if (milLiveBuf && (now - milFetchedAtMs) < 15000) {
      return {
        status: 200,
        body: milLiveBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'adsb.lol',
          'x-feed-cache': 'HIT',
          'x-feed-age-ms': String(Math.max(0, now - milFetchedAtMs)),
        },
      };
    }
    const ok = await pollMilitaryOnce();
    const after = nowFn();
    if (ok && milLiveBuf) {
      return {
        status: 200,
        body: milLiveBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'adsb.lol',
          'x-feed-cache': 'MISS',
        },
      };
    }
    if (milLiveBuf) {
      return {
        status: 200,
        body: milLiveBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'adsb.lol',
          'x-feed-cache': 'STALE',
          'x-feed-age-ms': String(Math.max(120001, after - milFetchedAtMs)),
        },
      };
    }
    const seed = getSeed();
    const milSeed = seed && seed.militaryReadsbSeed;
    if (milSeed && Array.isArray(milSeed.ac)) {
      const seedEpochMs = Number(milSeed.now) > 0 ? Number(milSeed.now) * 1000 : (Number(seed.time) * 1000 || (after - 3600000));
      return {
        status: 200,
        body: Buffer.from(JSON.stringify(milSeed), 'utf8'),
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'adsb.lol',
          'x-feed-cache': 'STALE',
          'x-feed-age-ms': String(Math.max(120001, after - seedEpochMs)),
        },
      };
    }
    return {
      status: 503,
      body: Buffer.from(JSON.stringify({ error: 'Military feed unavailable' }), 'utf8'),
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    };
  }

  function getStatus() {
    const now = nowFn();
    const seed = getSeed();
    if (liveBuf) {
      const ageMs = Math.max(0, now - (liveObservedAtMs || liveFetchedAtMs));
      const isFresh = (now - liveFetchedAtMs) <= 180000 && ageMs <= 180000;
      return {
        id: 'flights',
        label: 'Penerbangan Langsung',
        state: isFresh ? 'fresh' : 'stale',
        mode: 'live',
        count: liveCount,
        militaryCount: milLiveBuf ? milLiveCount : (seed?.militaryReadsbSeed?.ac?.length || 0),
        observedAtMs: liveObservedAtMs,
        fetchedAtMs: liveFetchedAtMs,
        ttlMs: liveTtlMs,
        cadenceLabel: '60 dtk adsb.fi + OpenSky 15 mnt',
        endpointLabel: 'adsb.fi 13 titik IDN + OpenSky BBox IDN',
        detail: isFresh ? (openSkyStates.length ? null : 'adsb.fi live; OpenSky menunggu kuota') : (lastError ? `cache (${lastError})` : null),
      };
    }
    if (seed && Array.isArray(seed.states)) {
      return {
        id: 'flights',
        label: 'Penerbangan Langsung',
        state: 'stale',
        mode: 'seed',
        count: seed.states.length,
        militaryCount: seed?.militaryReadsbSeed?.ac?.length || 0,
        observedAtMs: Number(seed.time) > 0 ? Number(seed.time) * 1000 : null,
        fetchedAtMs: null,
        ttlMs: liveTtlMs,
        cadenceLabel: '15–30 dtk',
        endpointLabel: 'adsb.fi 13 titik IDN + OpenSky BBox IDN',
        detail: lastError || 'menunggu hasil polling live',
      };
    }
    return {
      id: 'flights',
      label: 'Penerbangan Langsung',
      state: 'dead',
      mode: 'unavailable',
      count: 0,
      militaryCount: 0,
      observedAtMs: null,
      fetchedAtMs: null,
      ttlMs: liveTtlMs,
      cadenceLabel: '15–30 dtk',
      endpointLabel: 'adsb.fi 13 titik IDN + OpenSky BBox IDN',
      detail: lastError || 'tidak tersedia',
    };
  }

  function start() {
    if (timer) return;
    pollAdsbfiOnce().catch(() => {});
    pollFlightsOnce().catch(() => {});
    pollMilitaryOnce().catch(() => {});
    timer = setInterval(() => {
      pollAdsbfiOnce().catch(() => {});
      pollFlightsOnce().catch(() => {});
      pollMilitaryOnce().catch(() => {});
    }, Math.max(pollIntervalMs, 60000));
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { getFlights, getMilitary, getStatus, start, stop, pollAdsbfiOnce, pollFlightsOnce };
}

function createVesselsFeedPoller(opts = {}) {
  const seedFile = opts.seedFile || path.join(__dirname, 'gev-vessels-idn-seed.json');
  const loadKeyFn = typeof opts.loadKey === 'function' ? opts.loadKey : () => loadVaultKey('matadewa-aisstream');
  const fetchUpstreamFn = typeof opts.fetchUpstream === 'function' ? opts.fetchUpstream : null;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const pollIntervalMs = Number(opts.pollIntervalMs) > 0 ? Number(opts.pollIntervalMs) : 20000;

  let seedObj = null;
  let seedLoaded = false;
  function getSeed() {
    if (!seedLoaded) {
      seedLoaded = true;
      seedObj = readJsonFileSafe(seedFile);
    }
    return seedObj;
  }

  let lastState = {
    state: 'stale',
    mode: 'seed',
    count: 0,
    observedAtMs: null,
    fetchedAtMs: null,
    detail: 'menunggu Open Waters AIS',
  };
  let timer = null;
  // Owner 2026-12-15: AISStream tanpa kunci dan pendaftarannya ditutup.
  // Sumber live sah tanpa kunci: Open Waters AIS (ais.openwaters.io),
  // GET /v1/vessels?bbox= GeoJSON, anonim maks 100 derajat persegi dan
  // 20 kueri area/menit. Indonesia dipecah 10 ubin, satu siklus/menit.
  let owRows = null;
  let owFetchedAtMs = 0;
  let owNewestMs = null;
  let owInflight = null;
  const owTiles = Array.isArray(opts.openWatersTiles) ? opts.openWatersTiles : OPENWATERS_AIS_TILES;
  const owFetch = typeof opts.openWatersFetch === 'function' ? opts.openWatersFetch
    : url => fetchResilientText(opts.fetchImpl || globalThis.fetch, url, 20000,
        { 'User-Agent': 'Damar-MataDewa/1.0 (personal; wisestechnology.com)' });
  async function pollOpenWatersOnce() {
    if (owInflight) return owInflight;
    owInflight = (async () => {
      const byMmsi = new Map();
      let okTiles = 0;
      for (const [s, w, n, e] of owTiles) {
        try {
          const up = await owFetch(
            `https://ais.openwaters.io/v1/vessels?bbox=${s},${w},${n},${e}&max_age=6h&max_age_moving=30m`);
          if (up.ok) {
            const parsed = JSON.parse(up.text);
            for (const f of (parsed.features || [])) {
              const pr = f.properties || {};
              const coords = f.geometry && f.geometry.coordinates;
              if (!pr.mmsi || !Array.isArray(coords)) continue;
              const seenMs = pr.seen ? Date.parse(pr.seen) : NaN;
              byMmsi.set(String(pr.mmsi), {
                mmsi: String(pr.mmsi),
                lat: coords[1], lon: coords[0],
                name: pr.name || `MMSI ${pr.mmsi}`,
                imo: pr.imo ? String(pr.imo) : '',
                type: pr.type != null ? String(pr.type) : '',
                destination: pr.destination || '',
                length: pr.length || 0, beam: pr.beam || 0,
                speed: Number.isFinite(Number(pr.sog)) ? Number(pr.sog) : 0,
                course: Number.isFinite(Number(pr.cog)) ? Number(pr.cog) : 0,
                heading: Number.isFinite(Number(pr.heading)) ? Number(pr.heading) : 0,
                last_position_epoch: Number.isFinite(seenMs) ? Math.round(seenMs / 1000) : Math.round(nowFn() / 1000),
                last_position_UTC: pr.seen || '',
                source: 'Open Waters AIS',
              });
            }
            okTiles += 1;
          } else if (up.status === 429) break;
        } catch { /* ubin gagal, lanjut */ }
        await new Promise(r => setTimeout(r, 350));
      }
      if (okTiles > 0 && byMmsi.size) {
        owRows = [...byMmsi.values()];
        owFetchedAtMs = nowFn();
        owNewestMs = Math.max(...owRows.map(r => r.last_position_epoch * 1000));
        lastState = { state: 'fresh', mode: 'live', count: owRows.length,
          observedAtMs: owNewestMs, fetchedAtMs: owFetchedAtMs, detail: null };
        return true;
      }
      return false;
    })().finally(() => { owInflight = null; });
    return owInflight;
  }

  async function queryUpstream(targetPort, queryStr = '') {
    if (fetchUpstreamFn) return fetchUpstreamFn(queryStr);
    if (!targetPort) return null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const to = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, 8000) : null;
    try {
      const res = await fetch(`http://127.0.0.1:${targetPort}/api/vessels${queryStr}`, {
        headers: { Accept: 'application/json' },
        signal: ctrl ? ctrl.signal : undefined,
      });
      const body = await res.text();
      return { status: res.status, body };
    } catch {
      return null;
    } finally {
      if (to) clearTimeout(to);
    }
  }

  async function getVessels({ targetPort = null, queryStr = '' } = {}) {
    const now = nowFn();
    const hasKey = Boolean(loadKeyFn() || process.env.AISSTREAM_API_KEY);
    if (!owRows || (now - owFetchedAtMs) > 90000) await pollOpenWatersOnce();
    if (owRows && owRows.length) {
      const fresh = (nowFn() - owFetchedAtMs) <= 180000;
      return {
        status: 200,
        body: Buffer.from(JSON.stringify({
          rows: owRows, source: 'Open Waters AIS', status: fresh ? 'live' : 'stale',
          stale: !fresh, refreshing: false, error: null,
          newestPositionAt: owNewestMs, lastMessageAt: owFetchedAtMs,
          silentForMs: Math.max(0, nowFn() - (owNewestMs || owFetchedAtMs)),
          reconnectAttempt: 0, nextAttemptAt: null, staleAfterMs: 180000,
        }), 'utf8'),
        headers: { 'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store', 'x-feed-source': 'Open Waters AIS',
          'x-feed-cache': fresh ? 'HIT' : 'STALE' },
      };
    }
    const up = await queryUpstream(targetPort, queryStr);
    if (up && up.status === 200 && up.body) {
      try {
        const parsed = JSON.parse(up.body);
        if (parsed && Array.isArray(parsed.rows) && parsed.rows.length > 0) {
          const isLive = parsed.status === 'live' && !parsed.refreshing;
          const obsMs = typeof parsed.newestPositionAt === 'number'
            ? parsed.newestPositionAt
            : (parsed.newestPositionAt ? Date.parse(parsed.newestPositionAt) : now);
          lastState = {
            state: isLive ? 'fresh' : 'stale',
            mode: 'live',
            count: parsed.rows.length,
            observedAtMs: Number.isFinite(obsMs) ? obsMs : now,
            fetchedAtMs: now,
            detail: isLive ? null : (parsed.status || 'menyambung ulang'),
          };
          return {
            status: 200,
            body: Buffer.from(up.body, 'utf8'),
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
              'x-feed-source': 'AISStream',
              'x-feed-cache': isLive ? 'HIT' : 'STALE',
            },
          };
        }
      } catch {}
    }

    const seed = getSeed();
    if (seed && Array.isArray(seed.rows)) {
      const newestMs = Number(seed.newestPositionAt) || 1796652376000;
      const silentForMs = Math.max(120000, now - newestMs);
      const honestPayload = {
        rows: seed.rows,
        source: 'AISStream',
        status: 'stale',
        stale: true,
        refreshing: true,
        error: hasKey ? null : 'Kunci AISStream belum dipasang — menampilkan posisi awal (usang)',
        newestPositionAt: newestMs,
        lastMessageAt: null,
        silentForMs,
        reconnectAttempt: 0,
        nextAttemptAt: null,
        staleAfterMs: 120000,
      };
      lastState = {
        state: 'stale',
        mode: 'seed',
        count: seed.rows.length,
        observedAtMs: newestMs,
        fetchedAtMs: now,
        detail: hasKey ? 'menunggu pesan WebSocket AISStream' : 'tanpa kunci AISStream (seed usang)',
      };
      return {
        status: 200,
        body: Buffer.from(JSON.stringify(honestPayload), 'utf8'),
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'AISStream',
          'x-feed-cache': 'STALE',
        },
      };
    }

    lastState = {
      state: 'dead',
      mode: 'unavailable',
      count: 0,
      observedAtMs: null,
      fetchedAtMs: now,
      detail: hasKey ? 'upstream AISStream mati' : 'kunci AISStream belum terpasang',
    };
    return {
      status: 503,
      body: Buffer.from(JSON.stringify({ rows: [], status: hasKey ? 'down' : 'missing-key', error: 'AIS unavailable' }), 'utf8'),
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    };
  }

  function getStatus() {
    const seed = getSeed();
    if (!lastState.fetchedAtMs && seed && Array.isArray(seed.rows)) {
      const hasKey = Boolean(loadKeyFn() || process.env.AISSTREAM_API_KEY);
      return {
        id: 'ais-live-vessels',
        label: 'Kapal AIS Langsung',
        state: 'stale',
        mode: 'seed',
        count: seed.rows.length,
        observedAtMs: Number(seed.newestPositionAt) || null,
        fetchedAtMs: null,
        cadenceLabel: '60 dtk (10 ubin Indonesia)',
        endpointLabel: 'Open Waters AIS (ais.openwaters.io)',
        detail: hasKey ? 'menunggu stream live' : 'tanpa kunci AISStream (seed usang)',
      };
    }
    return {
      id: 'ais-live-vessels',
      label: 'Kapal AIS Langsung',
      state: lastState.state,
      mode: lastState.mode,
      count: lastState.count,
      observedAtMs: lastState.observedAtMs,
      fetchedAtMs: lastState.fetchedAtMs,
      cadenceLabel: '60 dtk (10 ubin Indonesia)',
      endpointLabel: 'Open Waters AIS (ais.openwaters.io)',
      detail: lastState.detail,
    };
  }

  function start(getTargetPort) {
    if (timer) return;
    const tick = () => { pollOpenWatersOnce().catch(() => {}); };
    tick();
    timer = setInterval(tick, Math.max(pollIntervalMs, 60000));
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { getVessels, getStatus, start, stop, pollOpenWatersOnce };
}

function parseFirmsCsvBridge(text, defaultInstrument = '') {
  if (typeof text !== 'string') return null;
  const trimmed = text.trimStart();
  if (!trimmed || trimmed[0] === '<') return null;
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().toLowerCase().split(',').map(s => s.trim());
  const reqCols = ['latitude', 'longitude', 'acq_date', 'acq_time', 'confidence', 'frp'];
  if (!reqCols.every(c => header.includes(c))) return null;
  const col = new Map(header.map((n, i) => [n, i]));
  const iLat = col.get('latitude');
  const iLon = col.get('longitude');
  const iFrp = col.get('frp');
  const iConf = col.get('confidence');
  const iBright = col.has('bright_ti4') ? col.get('bright_ti4') : col.get('brightness');
  const iBright2 = col.has('bright_ti5') ? col.get('bright_ti5') : col.get('bright_t31');
  const iDn = col.get('daynight');
  const iDate = col.get('acq_date');
  const iTime = col.get('acq_time');
  const iSat = col.get('satellite');
  const iInst = col.get('instrument');

  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(',');
    if (parts.length < header.length) continue;
    const rawLat = parts[iLat]?.trim();
    const rawLon = parts[iLon]?.trim();
    if (!rawLat || !rawLon) continue;
    const lat = Number(rawLat);
    const lon = Number(rawLon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const numOrZero = idx => {
      if (idx === undefined || parts[idx] === undefined) return 0;
      const v = Number(parts[idx]);
      return Number.isFinite(v) ? v : 0;
    };
    const strOrEmpty = idx => (idx === undefined || parts[idx] === undefined ? '' : parts[idx].trim());
    out.push({
      lat,
      lon,
      frp: numOrZero(iFrp),
      confidence: strOrEmpty(iConf),
      brightness: numOrZero(iBright),
      brightnessTi5: numOrZero(iBright2),
      daynight: strOrEmpty(iDn),
      acqDate: strOrEmpty(iDate),
      acqTime: strOrEmpty(iTime),
      satellite: strOrEmpty(iSat),
      instrument: strOrEmpty(iInst) || defaultInstrument,
    });
  }
  return out;
}

function firmsAcqEpochMs(acqDate, acqTime) {
  if (typeof acqDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(acqDate)) return NaN;
  const t = String(acqTime ?? '').trim();
  if (!/^\d{1,4}$/.test(t)) return NaN;
  const hhmm = t.padStart(4, '0');
  const yr = Number(acqDate.slice(0, 4));
  const mo = Number(acqDate.slice(5, 7));
  const dy = Number(acqDate.slice(8, 10));
  const hh = Number(hhmm.slice(0, 2));
  const mm = Number(hhmm.slice(2, 4));
  if (mo < 1 || mo > 12 || dy < 1 || dy > 31 || hh > 23 || mm > 59) return NaN;
  return Date.UTC(yr, mo - 1, dy, hh, mm);
}

const FIRMS_AREA_IDN_BBOX = '94.5,-11.5,141.5,6.5';
const FIRMS_AREA_KEYED_SOURCES = [
  { source: 'VIIRS_NOAA20_NRT', instrument: 'VIIRS' },
  { source: 'VIIRS_NOAA21_NRT', instrument: 'VIIRS' },
  { source: 'MODIS_NRT', instrument: 'MODIS' },
];

function createFirmsFeedPoller(opts = {}) {
  const seedFile = opts.seedFile || path.join(__dirname, 'gev-fires-idn-seed.json');
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : 30 * 60 * 1000;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const getApiKey = typeof opts.getApiKey === 'function' ? opts.getApiKey : () => null;
  const fetchTextFn = typeof opts.fetchText === 'function'
    ? opts.fetchText
    : url => fetchResilientText(opts.fetchImpl || globalThis.fetch, url, 25000);

  let seedObj = null;
  let seedLoaded = false;
  function getSeed() {
    if (!seedLoaded) {
      seedLoaded = true;
      seedObj = readJsonFileSafe(seedFile);
    }
    return seedObj;
  }

  let mem = null;
  let inflight = null;
  let lastError = null;
  let timer = null;

  async function pullCsvSet(defs, viaAreaKey) {
    const startedAt = nowFn();
    const sources = [];
    const fires = [];
    let newestAcqMs = 0;
    for (const def of defs) {
      try {
        const up = await fetchTextFn(def.url);
        if (!up || !up.ok) throw new Error(`HTTP_${up ? up.status : 0}`);
        const parsed = parseFirmsCsvBridge(up.text, def.instrument);
        if (!parsed) throw new Error('NON_CSV');
        for (const rec of parsed) {
          fires.push(rec);
          const ms = firmsAcqEpochMs(rec.acqDate, rec.acqTime);
          if (Number.isFinite(ms) && ms > newestAcqMs) newestAcqMs = ms;
        }
        sources.push({ source: def.source, count: parsed.length, ok: true });
      } catch (err) {
        sources.push({ source: def.source, count: 0, ok: false });
        lastError = String(err?.message || 'FIRMS_CSV_ERR').slice(0, 80);
      }
    }
    if (!sources.some(s => s.ok)) return false;
    const doneAt = nowFn();
    const observedAtMs = newestAcqMs > 0 ? newestAcqMs : startedAt;
    const rawBuf = Buffer.from(JSON.stringify({
      fetchedAt: doneAt,
      at: observedAtMs,
      stale: false,
      ttlMs,
      sources,
      count: fires.length,
      fires,
    }), 'utf8');
    mem = {
      fetchedAt: doneAt,
      observedAtMs,
      sources,
      fires,
      rawBuf,
      viaAreaKey: Boolean(viaAreaKey),
    };
    lastError = null;
    return true;
  }

  async function refreshFirms() {
    if (inflight) return inflight;
    inflight = (async () => {
      const apiKey = String(getApiKey() || '').trim();
      if (apiKey) {
        const areaDefs = FIRMS_AREA_KEYED_SOURCES.map(d => ({
          source: d.source,
          instrument: d.instrument,
          url: `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(apiKey)}/${d.source}/${FIRMS_AREA_IDN_BBOX}/2`,
        }));
        const okKeyed = await pullCsvSet(areaDefs, true);
        if (okKeyed) return true;
      }
      return pullCsvSet(FIRMS_OPEN_24H_SOURCES, false);
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function getFirms({ forceRefresh = false } = {}) {
    const now = nowFn();
    if (!forceRefresh && mem && mem.rawBuf && (now - mem.fetchedAt) < ttlMs) {
      return {
        status: 200,
        body: mem.rawBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'NASA FIRMS',
          'x-feed-cache': 'HIT',
        },
      };
    }

    const ok = await refreshFirms();
    if (ok && mem && mem.rawBuf) {
      return {
        status: 200,
        body: mem.rawBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'NASA FIRMS',
          'x-feed-cache': 'MISS',
        },
      };
    }

    if (mem) {
      const body = Buffer.from(JSON.stringify({
        fetchedAt: mem.fetchedAt,
        at: mem.observedAtMs,
        stale: true,
        ttlMs,
        sources: mem.sources,
        count: mem.fires.length,
        fires: mem.fires,
      }), 'utf8');
      return {
        status: 200,
        body,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'NASA FIRMS',
          'x-feed-cache': 'STALE',
        },
      };
    }

    // Offline cold start -> honest stale seed with original observation `at`
    const seed = getSeed();
    if (seed && Array.isArray(seed.fires)) {
      const seedBody = Buffer.from(JSON.stringify({
        fetchedAt: seed.fetchedAt || 1796651214000,
        at: seed.at || 1796651214000,
        stale: true,
        ttlMs,
        sources: seed.sources || [],
        count: seed.fires.length,
        fires: seed.fires,
      }), 'utf8');
      return {
        status: 200,
        body: seedBody,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'NASA FIRMS',
          'x-feed-cache': 'STALE',
        },
      };
    }

    return {
      status: 502,
      body: Buffer.from(JSON.stringify({ error: 'firms fetch failed and no cache available' }), 'utf8'),
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    };
  }

  function getStatus() {
    const now = nowFn();
    const seed = getSeed();
    if (mem) {
      const isStale = (now - mem.fetchedAt) > ttlMs * 1.5;
      return {
        id: 'local-firms',
        label: 'Kebakaran Aktif FIRMS',
        state: isStale ? 'stale' : 'fresh',
        mode: 'live',
        count: mem.fires.length,
        observedAtMs: mem.observedAtMs,
        fetchedAtMs: mem.fetchedAt,
        cadenceLabel: '30 mnt (klien 10 mnt)',
        endpointLabel: mem.viaAreaKey ? 'NASA FIRMS Area BBox IDN' : 'NASA FIRMS ESDIS 24j SEA',
        detail: isStale ? 'cache FIRMS, menunggu polling berikut' : null,
      };
    }
    if (seed && Array.isArray(seed.fires)) {
      return {
        id: 'local-firms',
        label: 'Kebakaran Aktif FIRMS',
        state: 'stale',
        mode: 'seed',
        count: seed.fires.length,
        observedAtMs: Number(seed.at) || Number(seed.fetchedAt) || null,
        fetchedAtMs: null,
        cadenceLabel: '30 mnt (klien 10 mnt)',
        endpointLabel: 'NASA FIRMS Area BBox IDN + ESDIS 24j',
        detail: lastError || 'menunggu hasil polling live',
      };
    }
    return {
      id: 'local-firms',
      label: 'Kebakaran Aktif FIRMS',
      state: 'dead',
      mode: 'unavailable',
      count: 0,
      observedAtMs: null,
      fetchedAtMs: null,
      cadenceLabel: '30 mnt (klien 10 mnt)',
      endpointLabel: 'NASA FIRMS Area BBox IDN + ESDIS 24j',
      detail: lastError || 'tidak tersedia',
    };
  }

  function start() {
    if (timer) return;
    const tick = () => {
      getFirms().catch(() => {});
    };
    tick();
    timer = setInterval(tick, ttlMs);
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { getFirms, getStatus, start, stop };
}

function parseBmkgGeoFeatures(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  let json;
  try { json = JSON.parse(text); } catch { return []; }
  const raw = json?.Infogempa?.gempa;
  const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const out = [];
  for (const g of list) {
    const coordStr = String(g?.Coordinates || '').trim();
    const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(coordStr);
    if (!m) continue;
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    const mag = Number(String(g?.Magnitude ?? '').replace(',', '.'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(mag) || mag < 2.5) continue;
    const depthMatch = /(\d+(?:\.\d+)?)/.exec(String(g?.Kedalaman || ''));
    const depthKm = depthMatch ? Number(depthMatch[1]) : 10;
    const timeMs = g?.DateTime ? Date.parse(g.DateTime) : NaN;
    if (!Number.isFinite(timeMs)) continue;
    const placeRaw = String(g?.Wilayah || 'Wilayah Indonesia').trim();
    const id = `bmkg-${timeMs}-${Math.round(lat * 100)}-${Math.round(lon * 100)}`;
    out.push({
      type: 'Feature',
      id,
      properties: {
        mag,
        place: placeRaw,
        time: timeMs,
      },
      geometry: {
        type: 'Point',
        coordinates: [lon, lat, Number.isFinite(depthKm) ? depthKm : 10],
      },
    });
  }
  return out;
}

function createQuakesFeedPoller(opts = {}) {
  const seedFile = opts.seedFile || path.join(__dirname, 'gev-quakes-idn-seed.geojson');
  const usgsTtlMs = Number(opts.usgsTtlMs) > 0 ? Number(opts.usgsTtlMs) : 60 * 1000;
  const bmkgTtlMs = Number(opts.bmkgTtlMs) > 0 ? Number(opts.bmkgTtlMs) : 120 * 1000;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const fetchTextFn = typeof opts.fetchText === 'function'
    ? opts.fetchText
    : url => fetchResilientText(opts.fetchImpl || globalThis.fetch, url, 15000);

  let seedObj = null;
  let seedLoaded = false;
  function getSeed() {
    if (!seedLoaded) {
      seedLoaded = true;
      seedObj = readJsonFileSafe(seedFile);
    }
    return seedObj;
  }

  let usgsFeatures = null;
  let usgsFetchedAt = 0;
  let bmkgFeatures = [];
  let bmkgFetchedAt = 0;
  let mergedBuf = null;
  let mergedCount = 0;
  let newestQuakeAtMs = null;
  let lastError = null;
  let inflight = null;
  let timer = null;

  function buildMergedCollection(staleFlag) {
    const base = Array.isArray(usgsFeatures) ? usgsFeatures : [];
    const seenIds = new Set();
    const combined = [];
    for (const f of base) {
      const coords = f?.geometry?.coordinates;
      const mag = f?.properties?.mag;
      if (!Array.isArray(coords) || coords.length < 2 || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) continue;
      if (mag == null || !Number.isFinite(Number(mag))) continue;
      const id = f.id != null && f.id !== '' ? String(f.id) : `usgs-${f.properties?.time}-${coords[0]}-${coords[1]}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      combined.push(f);
    }

    // Cross-dedup BMKG against USGS: delta-t <= 60s AND distance <= 50km
    for (const bf of bmkgFeatures) {
      if (!bf || seenIds.has(bf.id)) continue;
      const [bLon, bLat] = bf.geometry.coordinates;
      const bTime = bf.properties.time;
      let isDup = false;
      for (const uf of combined) {
        const [uLon, uLat] = uf.geometry.coordinates;
        const uTime = Number(uf?.properties?.time);
        if (Number.isFinite(uTime) && Math.abs(bTime - uTime) <= 60000) {
          if (haversineKm(bLat, bLon, uLat, uLon) <= 50) {
            isDup = true;
            break;
          }
        }
      }
      if (!isDup) {
        seenIds.add(bf.id);
        combined.push(bf);
      }
    }

    let newest = null;
    for (const f of combined) {
      const t = Number(f?.properties?.time);
      if (Number.isFinite(t) && (newest === null || t > newest)) newest = t;
    }
    newestQuakeAtMs = newest;
    mergedCount = combined.length;
    const geo = {
      type: 'FeatureCollection',
      metadata: {
        generated: usgsFetchedAt || bmkgFetchedAt || nowFn(),
        stale: Boolean(staleFlag),
        title: 'USGS + BMKG 24h Earthquakes',
        status: 200,
        count: combined.length,
      },
      features: combined,
    };
    mergedBuf = Buffer.from(JSON.stringify(geo), 'utf8');
    return mergedBuf;
  }

  async function refresh({ force = false } = {}) {
    if (inflight) return inflight;
    inflight = (async () => {
      const now = nowFn();
      let anyOk = false;
      if (force || !usgsFeatures || (now - usgsFetchedAt) >= usgsTtlMs) {
        try {
          const up = await fetchTextFn(USGS_ALL_DAY_URL);
          if (!up || !up.ok) throw new Error(`USGS_HTTP_${up ? up.status : 0}`);
          const parsed = JSON.parse(up.text);
          if (!parsed || !Array.isArray(parsed.features)) throw new Error('USGS_MALFORMED');
          usgsFeatures = parsed.features;
          usgsFetchedAt = nowFn();
          anyOk = true;
          lastError = null;
        } catch (err) {
          lastError = String(err?.message || 'USGS_ERR').slice(0, 80);
        }
      } else {
        anyOk = true;
      }

      if (force || !bmkgFetchedAt || (now - bmkgFetchedAt) >= bmkgTtlMs) {
        try {
          const [r1, r2] = await Promise.allSettled([
            fetchTextFn(BMKG_TERKINI_URL),
            fetchTextFn(BMKG_DIRASAKAN_URL),
          ]);
          const nextBmkg = [];
          const seenBmkg = new Set();
          for (const r of [r1, r2]) {
            if (r.status === 'fulfilled' && r.value && r.value.ok) {
              for (const f of parseBmkgGeoFeatures(r.value.text)) {
                const key = `${f.properties.time}:${f.geometry.coordinates[0].toFixed(2)}:${f.geometry.coordinates[1].toFixed(2)}`;
                if (!seenBmkg.has(key)) {
                  seenBmkg.add(key);
                  nextBmkg.push(f);
                }
              }
            }
          }
          if (nextBmkg.length > 0 || (r1.status === 'fulfilled' && r1.value?.ok)) {
            bmkgFeatures = nextBmkg;
            bmkgFetchedAt = nowFn();
            anyOk = true;
          }
        } catch {
          // BMKG enrichment is best-effort alongside USGS
        }
      }

      if (usgsFeatures || bmkgFeatures.length > 0) {
        const isStale = !anyOk;
        buildMergedCollection(isStale);
        return anyOk;
      }
      return false;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function getQuakes({ forceRefresh = false } = {}) {
    const now = nowFn();
    if (!forceRefresh && mergedBuf && usgsFetchedAt && (now - usgsFetchedAt) < usgsTtlMs) {
      return {
        status: 200,
        body: mergedBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'USGS',
          'x-feed-cache': 'HIT',
        },
      };
    }

    const ok = await refresh({ force: forceRefresh });
    if (ok && mergedBuf) {
      return {
        status: 200,
        body: mergedBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'USGS',
          'x-feed-cache': 'MISS',
        },
      };
    }

    if (mergedBuf) {
      buildMergedCollection(true);
      return {
        status: 200,
        body: mergedBuf,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'USGS',
          'x-feed-cache': 'STALE',
        },
      };
    }

    const seed = getSeed();
    if (seed && Array.isArray(seed.features)) {
      const seedGeo = {
        type: 'FeatureCollection',
        metadata: {
          ...(seed.metadata || {}),
          stale: true,
          feedMode: 'snapshot-seed',
        },
        features: seed.features,
      };
      return {
        status: 200,
        body: Buffer.from(JSON.stringify(seedGeo), 'utf8'),
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-feed-source': 'USGS',
          'x-feed-cache': 'STALE',
        },
      };
    }

    return {
      status: 503,
      body: Buffer.from(JSON.stringify({ error: 'Earthquake feed unavailable' }), 'utf8'),
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    };
  }

  function getStatus() {
    const now = nowFn();
    const seed = getSeed();
    if (mergedBuf) {
      const latestFetch = Math.max(usgsFetchedAt, bmkgFetchedAt);
      const isFresh = latestFetch > 0 && (now - latestFetch) <= usgsTtlMs * 2.5;
      return {
        id: 'earthquakes',
        label: 'Gempa Bumi (24 jam)',
        state: isFresh ? 'fresh' : 'stale',
        mode: 'live',
        count: mergedCount,
        observedAtMs: newestQuakeAtMs || latestFetch,
        fetchedAtMs: latestFetch,
        cadenceLabel: 'USGS 60 dtk / BMKG 120 dtk',
        endpointLabel: 'USGS GeoJSON 24j + BMKG TEWS',
        detail: lastError ? `sebagian cache (${lastError})` : null,
      };
    }
    if (seed && Array.isArray(seed.features)) {
      const t0 = Number(seed.features[0]?.properties?.time) || Number(seed.metadata?.generated) || null;
      return {
        id: 'earthquakes',
        label: 'Gempa Bumi (24 jam)',
        state: 'stale',
        mode: 'seed',
        count: seed.features.length,
        observedAtMs: t0,
        fetchedAtMs: null,
        cadenceLabel: 'USGS 60 dtk / BMKG 120 dtk',
        endpointLabel: 'USGS GeoJSON 24j + BMKG TEWS',
        detail: lastError || 'menunggu hasil polling live',
      };
    }
    return {
      id: 'earthquakes',
      label: 'Gempa Bumi (24 jam)',
      state: 'dead',
      mode: 'unavailable',
      count: 0,
      observedAtMs: null,
      fetchedAtMs: null,
      cadenceLabel: 'USGS 60 dtk / BMKG 120 dtk',
      endpointLabel: 'USGS GeoJSON 24j + BMKG TEWS',
      detail: lastError || 'tidak tersedia',
    };
  }

  function start() {
    if (timer) return;
    refresh().catch(() => {});
    timer = setInterval(() => { refresh().catch(() => {}); }, usgsTtlMs);
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { getQuakes, getStatus, start, stop };
}

function createGodsEyeBridge(opts = {}) {
  let child = null;
  let childUrl = null;
  let proxy = null;
  let proxyTargetPort = null;
  const riverData = createRiverDataFetcher();
  const railData = createRailDataFetcher();
  const busData = createBusDataFetcher();
  const bandungPack = createBandungPackRefresher({ packFile: path.join(__dirname, 'gev-id-cameras.json'), log: (...a) => console.log(...a) });
  const lightningData = createLightningDataFetcher();
  const threatIntelData = createThreatIntelFetcher();
  let cachedFirmsVaultKey;
  function loadFirmsVaultKey() {
    if (cachedFirmsVaultKey !== undefined) return cachedFirmsVaultKey;
    try {
      const ksDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DAMAR', 'provider-keys');
      let python = process.env.DAMAR_PYTHON && path.isAbsolute(process.env.DAMAR_PYTHON) ? process.env.DAMAR_PYTHON : null;
      if (!python) {
        for (const dir of String(process.env.PATH || '').split(';')) {
          if (!dir || /WindowsApps/i.test(dir)) continue;
          const exe = path.join(dir, 'python.exe');
          if (fs.existsSync(exe)) { python = exe; break; }
        }
      }
      const ks = require('../core-host/key-store.cjs').createKeyStore({ dir: ksDir, python });
      cachedFirmsVaultKey = ks.load('matadewa-fires') || null;
    } catch {
      cachedFirmsVaultKey = null;
    }
    return cachedFirmsVaultKey;
  }

  const flightsFeed = createFlightsFeedPoller();
  const vesselsFeed = createVesselsFeedPoller();
  const firmsFeed = createFirmsFeedPoller({ getApiKey: loadFirmsVaultKey });
  const quakesFeed = createQuakesFeedPoller();

  function ensureProxy(targetPort) {
    if (targetPort != null) proxyTargetPort = targetPort;
    if (proxy) return;
    proxy = http.createServer((req, res) => {
      const reqPath = String(req.url || '').split('?')[0];
      if (req.method === 'GET' && reqPath === '/cybersec') {
        try {
          const htmlBuf = fs.readFileSync(path.join(__dirname, 'cybersec.html'));
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'content-length': htmlBuf.length,
            'cache-control': 'no-cache',
          });
          res.end(htmlBuf);
        } catch {
          const msg = Buffer.from('Cybersec dashboard belum tersedia.', 'utf8');
          res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'content-length': msg.length });
          res.end(msg);
        }
        return;
      }
      if (req.method === 'GET' && reqPath === '/damar-data/threat-intel.json') {
        threatIntelData.get()
          .then(result => {
            res.writeHead(result.status, {
              'content-type': 'application/json; charset=utf-8',
              'content-length': result.body.length,
              'cache-control': 'no-cache',
              'x-damar-cache': result.cache,
            });
            res.end(result.body);
          })
          .catch(() => {
            const errBuf = Buffer.from(JSON.stringify({ ok: false, error: 'THREAT_INTEL_UNAVAILABLE' }), 'utf8');
            try {
              res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'content-length': errBuf.length, 'cache-control': 'no-cache' });
              res.end(errBuf);
            } catch {}
          });
        return;
      }
      if (req.method === 'GET' && reqPath === '/assets/id-damar.js') {
        const catalog = loadIdCatalog();
        if (catalog) {
          const branded = Buffer.from(applyBrand(catalog.toString('utf8')), 'utf8');
          res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'content-length': branded.length, 'cache-control': 'no-cache' });
          res.end(branded);
          return;
        }
      }
      // DJKA station platform cameras (owner data 2026-12-03): trafik.live
      // relays the public DJKA Kemenhub streams but rejects hotlinking (403
      // without Referer https://trafik.live/kereta), and the app server
      // fetches camera media with no Referer. The pack therefore points those
      // cameras at this relay: /damar-relay/djka/<slug>/<file> fetches the
      // matching trafik.live path with the required Referer. Playlist
      // segment lines are relative, so they resolve back through the relay
      // and inherit the same treatment.
      const relayMatch = req.method === 'GET' && reqPath.match(/^\/damar-relay\/djka\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)$/);
      if (relayMatch) {
        const upstreamUrl = 'https://trafik.live/api/djka/' + relayMatch[1] + '/' + relayMatch[2];
        fetch(upstreamUrl, { headers: { 'Referer': 'https://trafik.live/kereta', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } })
          .then(async up => {
            const buf = Buffer.from(await up.arrayBuffer());
            res.writeHead(up.status, { 'content-type': up.headers.get('content-type') || 'application/octet-stream', 'content-length': buf.length, 'cache-control': 'no-cache' });
            res.end(buf);
          })
          .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      // Katalog CCTV: pastikan seluruh 2.522 kamera pack lokal tersaji utuh
      // tanpa pemotongan oleh batas 8.000 upstream, sambil menjaga semua
      // kamera live pack global upstream tetap utuh.
      if (req.method === 'GET' && reqPath === '/api/cctv/sources' && proxyTargetPort) {
        const upReq = http.get({
          host: '127.0.0.1',
          port: proxyTargetPort,
          path: req.url,
          headers: { host: `127.0.0.1:${proxyTargetPort}`, 'accept-encoding': 'identity' },
        }, upRes => {
          const chunks = [];
          upRes.on('data', c => chunks.push(c));
          upRes.on('end', () => {
            try {
              if ((upRes.statusCode || 502) !== 200) {
                const raw = Buffer.concat(chunks);
                res.writeHead(upRes.statusCode || 502, { 'content-type': 'application/json; charset=utf-8', 'content-length': raw.length });
                res.end(raw);
                return;
              }
              const rawJson = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const enriched = enrichCctvSourcesPayload(rawJson);
              const body = Buffer.from(JSON.stringify(enriched), 'utf8');
              res.writeHead(200, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': body.length,
                'cache-control': 'no-store',
                'x-damar-cctv': 'idn-untrimmed',
              });
              res.end(body);
            } catch {
              try { res.writeHead(502); res.end(); } catch {}
            }
          });
          upRes.on('error', () => { try { res.writeHead(502); res.end(); } catch {} });
        });
        upReq.on('error', () => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      // Bendungan Indonesia: app meminta ekstrak dams bawaan upstream
      // (706 fitur, nol Indonesia). Bridge menyajikan berkas yang sama
      // ditambah fitur bendungan Indonesia dari OpenStreetMap
      // (gev-dams-idn.geojsonl di samping bridge); upstream tidak diubah.
      if (req.method === 'GET' && /^\/assets\/dams-[^/]+\.geojsonl$/.test(reqPath)) {
        const additions = loadDamsIdn();
        if (additions && proxyTargetPort) {
          fetch('http://127.0.0.1:' + proxyTargetPort + reqPath)
            .then(async up => {
              if (!up.ok) throw new Error('DAMS_UPSTREAM_' + up.status);
              const base = Buffer.from(await up.arrayBuffer());
              const sep = base.length && base[base.length - 1] !== 10 ? Buffer.from('\n') : Buffer.alloc(0);
              const body = Buffer.concat([base, sep, additions]);
              res.writeHead(200, { 'content-type': up.headers.get('content-type') || 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-cache', 'x-damar-dams': 'idn-enriched' });
              res.end(body);
            })
            .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
          return;
        }
      }
      // Pusat Data Indonesia & regional: gabungkan berkas bawaan upstream
      // dengan gev-datacenters-idn.geojsonl bersih tanpa mengubah upstream.
      if (req.method === 'GET' && /^\/assets\/datacenters-[^/]+\.geojsonl$/.test(reqPath)) {
        const additions = loadDatacentersIdn();
        if (additions && proxyTargetPort) {
          fetch('http://127.0.0.1:' + proxyTargetPort + reqPath)
            .then(async up => {
              if (!up.ok) throw new Error('DATACENTERS_UPSTREAM_' + up.status);
              const base = Buffer.from(await up.arrayBuffer());
              const sep = base.length && base[base.length - 1] !== 10 ? Buffer.from('\n') : Buffer.alloc(0);
              const body = Buffer.concat([base, sep, additions]);
              res.writeHead(200, { 'content-type': up.headers.get('content-type') || 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-cache', 'x-damar-datacenters': 'idn-enriched' });
              res.end(body);
            })
            .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
          return;
        }
      }
      // Kabel laut: suntikkan fakta pemilik/panjang/RFS/landing-points ke kabel
      // yang sudah ada di paket cable-geo upstream (deterministik, dedup ketat).
      if (req.method === 'GET' && /^\/assets\/cable-geo-[^/]+\.json$/.test(reqPath) && proxyTargetPort) {
        fetch('http://127.0.0.1:' + proxyTargetPort + reqPath)
          .then(async up => {
            if (!up.ok) throw new Error('CABLE_UPSTREAM_' + up.status);
            const text = await up.text();
            const enriched = enrichCableGeoJson(text);
            const body = Buffer.from(enriched, 'utf8');
            res.writeHead(200, { 'content-type': up.headers.get('content-type') || 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-cache', 'x-damar-cable-facts': 'enriched' });
            res.end(body);
          })
          .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      // 4 Feed Snapshot Polling Berkala dengan Penanda Status Jujur
      if (req.method === 'GET' && reqPath === '/api/flights') {
        flightsFeed.getFlights()
          .then(result => {
            res.writeHead(result.status, { ...result.headers, 'content-length': result.body.length });
            res.end(result.body);
          })
          .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      if (req.method === 'GET' && reqPath === '/api/military') {
        flightsFeed.getMilitary()
          .then(result => {
            res.writeHead(result.status, { ...result.headers, 'content-length': result.body.length });
            res.end(result.body);
          })
          .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      if (req.method === 'GET' && reqPath === '/api/vessels') {
        const qIdx = String(req.url || '').indexOf('?');
        const queryStr = qIdx >= 0 ? String(req.url).slice(qIdx) : '';
        vesselsFeed.getVessels({ targetPort: proxyTargetPort, queryStr })
          .then(result => {
            res.writeHead(result.status, { ...result.headers, 'content-length': result.body.length });
            res.end(result.body);
          })
          .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      if (req.method === 'GET' && reqPath === '/api/firms') {
        firmsFeed.getFirms()
          .then(result => {
            res.writeHead(result.status, { ...result.headers, 'content-length': result.body.length });
            res.end(result.body);
          })
          .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      if (req.method === 'GET' && reqPath === '/damar-data/earthquakes.geojson') {
        quakesFeed.getQuakes()
          .then(result => {
            res.writeHead(result.status, { ...result.headers, 'content-length': result.body.length });
            res.end(result.body);
          })
          .catch(() => { try { res.writeHead(502); res.end(); } catch {} });
        return;
      }
      const layerMatch = req.method === 'GET' ? /^\/damar-data\/layers\/([a-z]+)\.geojson$/.exec(reqPath) : null;
      if (layerMatch && GEV_LAYER_FILES[layerMatch[1]]) {
        const buf = loadGevLayer(layerMatch[1]);
        if (buf) {
          res.writeHead(200, { 'content-type': 'application/geo+json; charset=utf-8', 'content-length': buf.length, 'cache-control': 'no-cache', 'x-damar-layer': 'snapshot-static' });
          res.end(buf);
          return;
        }
        const nf = Buffer.from(JSON.stringify({ ok: false, error: 'LAYER_NOT_FOUND' }), 'utf8');
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'content-length': nf.length });
        res.end(nf);
        return;
      }
      if (req.method === 'GET' && reqPath === '/damar-data/feed-status.json') {
        // Guard (owner crash 2026-12-15): one feed's getStatus must never
        // throw into the Electron main process and kill Damar with a dialog.
        const safeStatus = (id, label, fn) => {
          try { return fn(); } catch (err) {
            return { id, label, state: 'dead', mode: 'unavailable', count: 0,
              observedAtMs: null, fetchedAtMs: null, cadenceLabel: '-',
              endpointLabel: '-', detail: 'status feed error: ' + String(err?.message || err).slice(0, 120) };
          }
        };
        let gevFeeds = [];
        try { gevFeeds = loadGevStaticFeeds(); } catch {}
        const statusPayload = {
          at: new Date().toISOString(),
          feeds: [
            safeStatus('flights', 'Penerbangan Langsung', () => flightsFeed.getStatus()),
            safeStatus('ais-live-vessels', 'Kapal AIS Langsung', () => vesselsFeed.getStatus()),
            safeStatus('local-firms', 'Kebakaran Aktif FIRMS', () => firmsFeed.getStatus()),
            safeStatus('earthquakes', 'Gempa Bumi 24 jam', () => quakesFeed.getStatus()),
            ...gevFeeds,
          ],
        };
        const buf = Buffer.from(JSON.stringify(statusPayload), 'utf8');
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': buf.length,
          'cache-control': 'no-store',
        });
        res.end(buf);
        return;
      }
      if (req.method === 'GET' && reqPath === '/damar-data/river-live.json') {
        riverData.get()
          .then(result => {
            res.writeHead(result.status, {
              'content-type': 'application/json; charset=utf-8',
              'content-length': result.body.length,
              'cache-control': 'no-cache',
              'x-damar-cache': result.cache,
            });
            res.end(result.body);
          })
          .catch(() => {
            const errBuf = Buffer.from(JSON.stringify({ ok: false, error: 'RIVER_DATA_UNAVAILABLE' }), 'utf8');
            try {
              res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'content-length': errBuf.length, 'cache-control': 'no-cache' });
              res.end(errBuf);
            } catch {}
          });
        return;
      }
      if (req.method === 'GET' && reqPath === '/damar-data/rail.json') {
        railData.get()
          .then(result => {
            res.writeHead(result.status, {
              'content-type': 'application/json; charset=utf-8',
              'content-length': result.body.length,
              'cache-control': 'no-cache',
              'x-damar-cache': result.cache,
            });
            res.end(result.body);
          })
          .catch(() => {
            const errBuf = Buffer.from(JSON.stringify({ ok: false, error: 'RAIL_DATA_UNAVAILABLE' }), 'utf8');
            try {
              res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'content-length': errBuf.length, 'cache-control': 'no-cache' });
              res.end(errBuf);
            } catch {}
          });
        return;
      }
      if (req.method === 'GET' && reqPath === '/damar-data/bus.json') {
        busData.get()
          .then(result => {
            res.writeHead(result.status, {
              'content-type': 'application/json; charset=utf-8',
              'content-length': result.body.length,
              'cache-control': 'no-cache',
              'x-damar-cache': result.cache,
            });
            res.end(result.body);
          })
          .catch(() => {
            const errBuf = Buffer.from(JSON.stringify({ ok: false, error: 'BUS_DATA_UNAVAILABLE' }), 'utf8');
            try {
              res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'content-length': errBuf.length, 'cache-control': 'no-cache' });
              res.end(errBuf);
            } catch {}
          });
        return;
      }
      if (req.method === 'GET' && reqPath === '/damar-data/lightning.json') {
        lightningData.get()
          .then(result => {
            res.writeHead(result.status, {
              'content-type': 'application/json; charset=utf-8',
              'content-length': result.body.length,
              'cache-control': 'no-cache',
              'x-damar-cache': result.cache,
            });
            res.end(result.body);
          })
          .catch(() => {
            const fallbackBuf = Buffer.from(JSON.stringify({
              at: null,
              source: 'xweather',
              centers: LIGHTNING_CENTERS.map(c => c.name),
              strikes: [],
              counts: { m10: 0, m30: 0, m60: 0 },
              queriesToday: 0,
              quotaHint: 0,
              stale: true,
              noKey: false,
            }), 'utf8');
            try {
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': fallbackBuf.length, 'cache-control': 'no-cache', 'x-damar-cache': 'stale' });
              res.end(fallbackBuf);
            } catch {}
          });
        return;
      }
      if (req.method === 'POST' && reqPath === '/damar-data/jaga-resolve') {
        const chunks = [];
        let size = 0;
        req.on('data', c => { size += c.length; if (size <= 16384) chunks.push(c); });
        req.on('end', () => {
          let input = '';
          try { input = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).input || ''); } catch {}
          const sendJson = obj => {
            const buf = Buffer.from(JSON.stringify(obj), 'utf8');
            try {
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length, 'cache-control': 'no-cache' });
              res.end(buf);
            } catch {}
          };
          resolveWatchLink(input)
            .then(result => sendJson(result))
            .catch(() => sendJson({ ok: false, error: 'RESOLVE_FAIL', message: 'Gagal membaca tautan' }));
        });
        return;
      }
      if (req.method === 'GET' && reqPath === '/logo.svg') {
        const icon = loadDamarIcon();
        if (icon) {
          res.writeHead(200, { 'content-type': 'image/png', 'content-length': icon.length, 'cache-control': 'no-cache' });
          res.end(icon);
          return;
        }
      }
      if (!proxyTargetPort) {
        const msg = Buffer.from('Upstream Mata Dewa belum berjalan.', 'utf8');
        res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'content-length': msg.length });
        res.end(msg);
        return;
      }
      const activePort = proxyTargetPort;
      const upstream = http.request({
        host: '127.0.0.1', port: activePort, path: req.url, method: req.method,
        headers: { ...req.headers, host: `127.0.0.1:${activePort}`, 'accept-encoding': 'identity' },
      }, up => {
        const headers = rewriteFramingHeaders(up.headers);
        const type = String(up.headers['content-type'] || '');
        const declared = Number(up.headers['content-length'] || 0);
        if (REWRITABLE_TYPE.test(type) && declared <= REWRITE_MAX_BYTES) {
          const chunks = [];
          up.on('data', c => chunks.push(c));
          up.on('end', () => {
            const body = Buffer.concat(chunks);
            let text = applyDamarPatches(rewriteBodyText(body.toString('utf8')), reqPath);
            if (/text\/html/.test(type)) {
              text = text.split('<title>God\'s Eye View</title>').join('<title>Mata Dewa View</title>');
              const inject = DAMAR_LOCALE_SEED + DAMAR_SKIN_CSS + DAMAR_ICON_SCRIPT + DAMAR_LAYOUT_SCRIPT + DAMAR_UNIFY_SCRIPT + DAMAR_FEED_STATUS_SCRIPT + DAMAR_FLOOD_SCRIPT + DAMAR_RAIL_SCRIPT + DAMAR_BUS_SCRIPT + DAMAR_LIGHTNING_SCRIPT + DAMAR_WATCH_SCRIPT + DAMAR_GEVLAYERS_SCRIPT + DAMAR_DOCK_SCRIPT;
              if (text.includes('</body>')) text = text.replace('</body>', inject + '</body>');
              else text += inject;
            }
            const outBody = Buffer.from(text, 'utf8');
            delete headers.etag;
            headers['content-length'] = outBody.length;
            res.writeHead(up.statusCode || 502, headers);
            res.end(outBody);
          });
          up.on('error', () => { try { res.writeHead(502); res.end(); } catch {} });
        } else {
          res.writeHead(up.statusCode || 502, headers);
          up.pipe(res);
        }
      });
      upstream.on('error', () => { try { res.writeHead(502); res.end(); } catch {} });
      req.pipe(upstream);
    });
    proxy.on('upgrade', (req, socket, head) => {
      if (!proxyTargetPort) { try { socket.destroy(); } catch {} return; }
      const activePort = proxyTargetPort;
      const upstream = net.connect(activePort, '127.0.0.1', () => {
        const lines = [`${req.method} ${req.url} HTTP/1.1`];
        for (const [k, v] of Object.entries(req.headers)) {
          lines.push(`${k}: ${k.toLowerCase() === 'host' ? `127.0.0.1:${activePort}` : v}`);
        }
        upstream.write(lines.join('\r\n') + '\r\n\r\n');
        if (head && head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => { try { socket.destroy(); } catch {} });
      socket.on('error', () => { try { upstream.destroy(); } catch {} });
    });
    proxy.on('error', () => { proxy = null; proxyTargetPort = null; });
    proxy.listen(PROXY_PORT, '127.0.0.1');
    // Tests create scratch bridges against a mock upstream; real feed
    // polling there would hit the public internet and hold the test process
    // open on keep-alive sockets. Production keeps polling by default.
    if (opts.pollFeeds !== false) {
      bandungPack.start();
      flightsFeed.start();
      vesselsFeed.start(() => proxyTargetPort);
      firmsFeed.start();
      quakesFeed.start();
    }
  }

  async function detectRunning() {
    if (childUrl && await probeUrl(childUrl, 800)) return childUrl;
    for (const u of CANDIDATE_URLS) {
      if (await probeUrl(u, 800)) return u;
    }
    return null;
  }

  async function status() {
    const repoDir = findRepoDir();
    const repoFound = Boolean(repoDir);
    const depsInstalled = repoFound && fs.existsSync(path.join(repoDir, 'node_modules', 'vite'));
    const builtDist = repoFound && fs.existsSync(path.join(repoDir, 'dist', 'index.html'));
    const runningUrl = await detectRunning();
    let url = null;
    if (runningUrl) {
      ensureProxy(Number(new URL(runningUrl).port));
      url = PROXY_URL;
    }
    return {
      repoFound,
      repoDir,
      depsInstalled,
      builtDist,
      running: Boolean(runningUrl),
      url,
      reason: runningUrl ? null : !repoFound ? 'REPO_NOT_FOUND' : !depsInstalled ? 'DEPENDENCIES_NOT_INSTALLED' : 'SERVICE_STOPPED',
    };
  }

  async function start() {
    const cur = await status();
    if (cur.running) return { ok: true, ...cur };
    if (!cur.repoFound) return { ok: false, ...cur };
    if (!cur.depsInstalled) return { ok: false, ...cur };

    const port = cur.builtDist ? 4173 : 5173;
    const viteBin = path.join(cur.repoDir, 'node_modules', 'vite', 'bin', 'vite.js');
    const args = cur.builtDist
      ? [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort']
      : [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
    const targetUrl = `http://127.0.0.1:${port}`;
    try {
      const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1', RADIO_PRIORITY_COUNTRIES: 'ID', CCTV_MAX_SOURCES: '8000', CCTV_QUEBEC_ENABLED: '0', CCTV_WORLD_CAMERAS_ENABLED: '0' };
      const idCctvFile = path.join(__dirname, 'gev-id-cameras.json');
      if (fs.existsSync(idCctvFile)) {
        childEnv.CCTV_SOURCES_FILE = idCctvFile;
        childEnv.CCTV_FORCE_AUSTIN = '1';
      }
      // Wire Mata Dewa panel keys from the Core DPAPI vault into the server
      // env. The vault stays the only store; the plaintext lives only in this
      // process and the child env, never on disk or in logs. A missing or
      // undecryptable blob simply leaves the keyed layer off.
      try {
        const ksDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DAMAR', 'provider-keys');
        let python = process.env.DAMAR_PYTHON && path.isAbsolute(process.env.DAMAR_PYTHON) ? process.env.DAMAR_PYTHON : null;
        if (!python) {
          for (const dir of String(process.env.PATH || '').split(';')) {
            if (!dir || /WindowsApps/i.test(dir)) continue;
            const exe = path.join(dir, 'python.exe');
            if (fs.existsSync(exe)) { python = exe; break; }
          }
        }
        const ks = require('../core-host/key-store.cjs').createKeyStore({ dir: ksDir, python });
        const firmsKey = ks.load('matadewa-fires');
        if (firmsKey) childEnv.FIRMS_MAP_KEY = firmsKey;
        const tomtomKey = ks.load('matadewa-traffic');
        if (tomtomKey) childEnv.TOMTOM_API_KEY = tomtomKey;
        const openaqKey = ks.load('matadewa-openaq');
        if (openaqKey) childEnv.OPENAQ_API_KEY = openaqKey;
        const aisKey = ks.load('matadewa-aisstream');
        if (aisKey) {
          childEnv.AISSTREAM_API_KEY = aisKey;
          if (!childEnv.AISSTREAM_BOUNDING_BOXES) {
            childEnv.AISSTREAM_BOUNDING_BOXES = JSON.stringify([[[-11.5, 94.5], [6.5, 141.5]]]);
          }
        }
      } catch { /* vault unavailable: keyed layers stay off */ }
      child = spawn(process.execPath, args, {
        cwd: cur.repoDir,
        stdio: 'ignore',
        windowsHide: true,
        env: childEnv,
      });
      childUrl = targetUrl;
      child.once('exit', () => { child = null; childUrl = null; });
    } catch (err) {
      return { ok: false, running: false, url: null, reason: err?.message || 'SPAWN_FAILED' };
    }
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (await probeUrl(targetUrl, 600)) return { ...(await status()), ok: true };
      await new Promise(r => setTimeout(r, 300));
    }
    return { ...(await status()), ok: false };
  }

  function stop() {
    try { lightningData.stop(); } catch {}
    try { flightsFeed.stop(); } catch {}
    try { vesselsFeed.stop(); } catch {}
    try { firmsFeed.stop(); } catch {}
    try { quakesFeed.stop(); } catch {}
    if (child) {
      try { child.kill(); } catch {}
      child = null; childUrl = null;
    }
    if (proxy) {
      // close() alone waits for keep-alive sockets (feed-status fetches) and
      // keeps the host process alive; drop them so stop() really stops.
      try { if (proxy.closeAllConnections) proxy.closeAllConnections(); } catch {}
      try { proxy.close(); } catch {}
      proxy = null; proxyTargetPort = null;
    }
  }

  if (opts.autoListen !== false) ensureProxy(null);

  return { status, start, stop };
}

module.exports = {
  createGodsEyeBridge,
  findRepoDir,
  createRiverDataFetcher,
  createRailDataFetcher,
  createBusDataFetcher,
  loadDamsIdn,
  loadDatacentersIdn,
  loadGevLayer,
  loadGevStaticFeeds,
  loadCableFacts,
  enrichCableGeoJson,
  GEV_LAYER_FILES,
  GEV_FEED_LABELS,
  enrichCctvSourcesPayload,
  applyDamarPatches,
  createFlightsFeedPoller,
  createVesselsFeedPoller,
  createFirmsFeedPoller,
  createQuakesFeedPoller,
  parseFirmsCsvBridge,
  parseBmkgGeoFeatures,
  createBandungPackRefresher,
  mapBandungRow,
  createLightningDataFetcher,
  LIGHTNING_CENTERS,
  decodeRailPayload,
  decodePolyline,
  HOME_IP_API_URL,
  HOME_CACHE_TTL_MS,
  resolveCybersecHome,
  THREAT_INTEL_FEEDS,
  COUNTRY_CENTROIDS,
  parseIpLines,
  parseDshieldJson,
  parseSpamhausDrop,
  parseCloudflareRadarPairs,
  classifyThreatSeverity,
  aggregateThreatFeeds,
  createThreatIntelFetcher,
};
