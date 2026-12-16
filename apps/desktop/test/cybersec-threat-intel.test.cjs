'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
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
} = require('../src/presence/gods-eye-bridge.cjs');

test('threat-intel: 7 public feeds and home IP cache constants defined', () => {
  assert.equal(THREAT_INTEL_FEEDS.length, 7);
  assert.equal(HOME_IP_API_URL, 'http://ip-api.com/json/?fields=status,city,regionName,lat,lon');
  assert.equal(HOME_CACHE_TTL_MS, 7 * 24 * 60 * 60 * 1000);
});

test('threat-intel: parseIpLines parses plain, commented, and IPsum tab-delimited lines', () => {
  const fixture = [
    '# comment line',
    '; semicolon comment',
    '',
    '198.51.100.10',
    '203.0.113.42\t5',
    '198.51.100.10',
    '127.0.0.1',
    '999.1.1.1',
    'not-an-ip',
    '45.148.10.92 3',
  ].join('\n');
  assert.deepEqual(parseIpLines(fixture), ['198.51.100.10', '203.0.113.42', '45.148.10.92']);
});

test('threat-intel: parseDshieldJson normalizes leading-zero IPs and sorts by rank', () => {
  const fixture = JSON.stringify([
    { rank: 5, source: '045.148.010.092', reports: 1200, targets: 400 },
    { rank: 1, source: '198.51.100.10', reports: 9500, targets: 2100 },
    { rank: 2, source: 'invalid-ip', reports: 10, targets: 1 },
  ]);
  const parsed = parseDshieldJson(fixture);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { rank: 1, ip: '198.51.100.10', reports: 9500, targets: 2100 });
  assert.deepEqual(parsed[1], { rank: 5, ip: '45.148.10.92', reports: 1200, targets: 400 });
  assert.deepEqual(parseDshieldJson('{broken'), []);
});

test('threat-intel: parseSpamhausDrop extracts valid CIDRs and skips comments', () => {
  const fixture = [
    '; Spamhaus DROP List',
    '1.10.16.0/20 ; SBL256894',
    '5.188.10.0/23 ; SBL412345',
    '1.10.16.0/20 ; duplicate',
    '300.1.2.0/24 ; invalid octet',
    '1.2.3.4/99 ; invalid prefix',
  ].join('\n');
  assert.deepEqual(parseSpamhausDrop(fixture), ['1.10.16.0/20', '5.188.10.0/23']);
});

test('threat-intel: classifyThreatSeverity follows documented priority rules', () => {
  assert.equal(classifyThreatSeverity({ categories: ['c2', 'ssh'] }), 'critical');
  assert.equal(classifyThreatSeverity({ categories: ['scanner'], dshieldRank: 10 }), 'high');
  assert.equal(classifyThreatSeverity({ categories: ['ssh'] }), 'high');
  assert.equal(classifyThreatSeverity({ categories: ['bots'] }), 'high');
  assert.equal(classifyThreatSeverity({ categories: ['compromised'] }), 'medium');
  assert.equal(classifyThreatSeverity({ categories: ['scanner'] }), 'medium');
  assert.equal(classifyThreatSeverity({ categories: ['scanner'], dshieldRank: 40 }), 'medium');
  assert.equal(classifyThreatSeverity({ categories: ['aggregated'] }), 'low');
});

test('threat-intel: aggregateThreatFeeds merges IPs across feeds and handles down feeds', () => {
  const res = aggregateThreatFeeds([
    {
      id: 'dshield',
      ok: true,
      count: 2,
      records: [
        { rank: 1, ip: '198.51.100.10', reports: 5000, targets: 800 },
        { rank: 30, ip: '203.0.113.50', reports: 400, targets: 120 },
      ],
    },
    {
      id: 'blocklist_de',
      ok: true,
      count: 2,
      byList: {
        ssh: ['198.51.100.10'],
        bots: ['198.51.100.20'],
        all: ['198.51.100.10', '198.51.100.20', '198.51.100.99'],
      },
    },
    { id: 'cins_army', ok: false, count: 0, error: 'TIMEOUT' },
    { id: 'feodo_c2', ok: true, count: 1, category: 'c2', ips: ['192.0.2.77'] },
    { id: 'ipsum_l3', ok: true, count: 1, category: 'aggregated', ips: ['198.51.100.99'] },
    { id: 'spamhaus_drop', ok: true, count: 2, cidrs: ['1.10.16.0/20', '5.188.10.0/23'] },
  ]);

  assert.equal(res.totals.uniqueIps, 5);
  assert.equal(res.totals.dropCidrs, 2);
  assert.equal(res.totals.byFeed.cins_army, 0);
  assert.equal(res.totals.byCategory.c2, 1);
  assert.equal(res.totals.byCategory.ssh, 1);
  assert.equal(res.totals.byCategory.bots, 1);

  // Priority order: dshield rank 1, dshield rank 30, c2, then blocklist_de
  assert.equal(res.entries[0].ip, '198.51.100.10');
  assert.equal(res.entries[0].severity, 'high');
  assert.ok(res.entries[0].categories.includes('ssh'));
  assert.ok(res.entries[0].categories.includes('scanner'));
  assert.equal(res.entries[0].dshieldReports, 5000);

  const c2Entry = res.entries.find(e => e.ip === '192.0.2.77');
  assert.equal(c2Entry.severity, 'critical');

  const aggOnly = res.entries.find(e => e.ip === '198.51.100.99');
  assert.equal(aggOnly.severity, 'low');
});

test('threat-intel: createThreatIntelFetcher caches, geolocates, persists, and tolerates single feed failure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ti-'));
  const geoFile = path.join(tmpDir, 'gev-threat-geo.json');
  const seriesFile = path.join(tmpDir, 'gev-threat-series.json');

  let geoCalls = 0;
  let dshieldCalls = 0;
  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('ip-api.com/batch')) {
      geoCalls += 1;
      const ips = JSON.parse(init.body);
      const rows = ips.map((ip, idx) => ({
        status: 'success',
        country: idx % 2 === 0 ? 'Germany' : 'United States',
        countryCode: idx % 2 === 0 ? 'DE' : 'US',
        city: idx % 2 === 0 ? 'Frankfurt' : 'Ashburn',
        lat: idx % 2 === 0 ? 50.11 : 39.04,
        lon: idx % 2 === 0 ? 8.68 : -77.48,
        query: ip,
      }));
      return { ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) };
    }
    if (u.includes('isc.sans.edu')) {
      dshieldCalls += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ rank: 1, source: '045.148.010.092', reports: 4321, targets: 650 }]),
      };
    }
    if (u.includes('lists.blocklist.de/lists/ssh.txt')) {
      return { ok: true, status: 200, text: async () => '45.148.10.92\n198.51.100.11\n' };
    }
    if (u.includes('lists.blocklist.de/lists/')) {
      return { ok: true, status: 200, text: async () => '' };
    }
    if (u.includes('cinsscore.com')) {
      // Simulate one feed down
      return { ok: false, status: 500, text: async () => 'error' };
    }
    if (u.includes('emergingthreats.net')) {
      return { ok: true, status: 200, text: async () => '203.0.113.21\n' };
    }
    if (u.includes('ipsum')) {
      return { ok: true, status: 200, text: async () => '# header\n203.0.113.22\t4\n' };
    }
    if (u.includes('feodotracker')) {
      return { ok: true, status: 200, text: async () => '# Feodo\n192.0.2.88\n' };
    }
    if (u.includes('spamhaus.org')) {
      return { ok: true, status: 200, text: async () => '; DROP\n1.10.16.0/20 ; SBL1\n' };
    }
    return { ok: false, status: 404, text: async () => '' };
  };

  let fakeNow = 1796360000000;
  const homeConfigFile = path.join(tmpDir, 'cybersec-home.json');
  const homeCacheFile = path.join(tmpDir, 'gev-home-cache.json');
  const fetcher = createThreatIntelFetcher({
    fetchImpl: mockFetch,
    geoFile,
    seriesFile,
    homeConfigFile,
    homeCacheFile,
    env: {},
    ttlMs: 15 * 60 * 1000,
    now: () => fakeNow,
    loadRadarToken: () => null,
  });

  const r1 = await fetcher.get();
  assert.equal(r1.ok, true);
  assert.equal(r1.cache, 'miss');
  const data = JSON.parse(r1.body.toString('utf8'));
  assert.equal(data.ok, true);
  assert.equal(data.feeds.length, 7);
  assert.equal(data.feeds.find(f => f.id === 'cins_army').ok, false);
  assert.equal(data.feeds.find(f => f.id === 'feodo_c2').ok, true);
  assert.equal(data.totals.uniqueIps, 5);
  assert.equal(data.totals.dropCidrs, 1);
  assert.equal(data.points.length, 5);
  assert.ok(data.countries.length >= 1);
  assert.equal(data.series.length, 1);
  assert.equal(geoCalls, 1);
  assert.equal(dshieldCalls, 1);

  // F1: points & latest carry DShield reports/targets and firstSeenAt/lastSeenAt
  const dsPt = data.points.find(p => p.ip === '45.148.10.92');
  assert.equal(dsPt.reports, 4321);
  assert.equal(dsPt.targets, 650);
  assert.equal(dsPt.firstSeenAt, data.generatedAt);
  assert.equal(dsPt.lastSeenAt, data.generatedAt);

  // F1: flows gracefully reports missing token without failing threat-intel
  assert.equal(data.flows.ok, false);
  assert.equal(data.flows.reason, 'token belum dipasang');
  assert.deepEqual(data.flows.pairs, []);

  // Persisted geo + series files written
  assert.ok(fs.existsSync(geoFile));
  assert.ok(fs.existsSync(seriesFile));

  // Second call within TTL hits cache without refetching
  const r2 = await fetcher.get();
  assert.equal(r2.cache, 'hit');
  assert.equal(dshieldCalls, 1);
  assert.equal(geoCalls, 1);

  // After TTL expires, feeds refetch but geo cache prevents redundant ip-api call
  const t1Iso = data.generatedAt;
  fakeNow += 16 * 60 * 1000;
  const r3 = await fetcher.get();
  assert.equal(r3.cache, 'miss');
  assert.equal(dshieldCalls, 2);
  assert.equal(geoCalls, 1);
  const data3 = JSON.parse(r3.body.toString('utf8'));
  assert.equal(data3.series.length, 2);
  const dsPt3 = data3.points.find(p => p.ip === '45.148.10.92');
  assert.equal(dsPt3.firstSeenAt, t1Iso, 'firstSeenAt must stay at initial observation time');
  assert.equal(dsPt3.lastSeenAt, data3.generatedAt, 'lastSeenAt must advance to latest cycle');

  // Bridge restart simulation: new fetcher instance loads persisted firstSeenAt from geoFile
  fakeNow += 16 * 60 * 1000;
  const restarted = createThreatIntelFetcher({
    fetchImpl: mockFetch,
    geoFile,
    seriesFile,
    homeConfigFile,
    homeCacheFile,
    env: {},
    ttlMs: 15 * 60 * 1000,
    now: () => fakeNow,
    loadRadarToken: () => null,
  });
  const r4 = await restarted.get();
  const data4 = JSON.parse(r4.body.toString('utf8'));
  const dsPt4 = data4.points.find(p => p.ip === '45.148.10.92');
  assert.equal(dsPt4.firstSeenAt, t1Iso, 'firstSeenAt must persist across bridge restarts');
  assert.equal(dsPt4.lastSeenAt, data4.generatedAt);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('threat-intel F1: COUNTRY_CENTROIDS has >= 80 countries and parseCloudflareRadarPairs parses & counts skippedNoCentroid', () => {
  assert.ok(Object.keys(COUNTRY_CENTROIDS).length >= 80, 'must have at least 80 country centroids');
  const fixture = {
    success: true,
    result: {
      top_0: [
        { originCountryAlpha2: 'US', originCountryName: 'United States', targetCountryAlpha2: 'ID', targetCountryName: 'Indonesia', value: '14.256' },
        { originCountryAlpha2: 'CN', originCountryName: 'China', targetCountryAlpha2: 'DE', targetCountryName: 'Germany', value: '9.5' },
        { originCountryAlpha2: 'ZZ', originCountryName: 'Unknownland', targetCountryAlpha2: 'US', targetCountryName: 'United States', value: '3.1' },
      ],
    },
  };
  const parsed = parseCloudflareRadarPairs(fixture, 'L3');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.pairs.length, 2);
  assert.equal(parsed.skippedNoCentroid, 1);
  assert.equal(parsed.pairs[0].originCc, 'US');
  assert.equal(parsed.pairs[0].targetCc, 'ID');
  assert.equal(parsed.pairs[0].valuePct, 14.26);
  assert.equal(parsed.pairs[0].layer, 'L3');
  assert.equal(parsed.pairs[0].originLat, COUNTRY_CENTROIDS.US[0]);
  assert.equal(parsed.pairs[0].targetLon, COUNTRY_CENTROIDS.ID[1]);

  const errRes = parseCloudflareRadarPairs({ success: false, errors: [{ message: 'Invalid token' }] }, 'L7');
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error, 'Invalid token');
});

test('threat-intel F1: Cloudflare Radar flows fetches L3/L7 with Bearer token and never serves stale pairs on failure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-radar-'));
  const geoFile = path.join(tmpDir, 'gev-threat-geo.json');
  const seriesFile = path.join(tmpDir, 'gev-threat-series.json');

  let failRadar = false;
  let sawAuthHeader = null;
  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('api.cloudflare.com/client/v4/radar/attacks/layer3')) {
      sawAuthHeader = init?.headers?.Authorization || null;
      if (failRadar) return { ok: false, status: 503, text: async () => 'unavailable' };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          success: true,
          result: {
            top_0: [
              { originCountryAlpha2: 'US', originCountryName: 'United States', targetCountryAlpha2: 'DE', targetCountryName: 'Germany', value: '18.4' },
              { originCountryAlpha2: 'XX', originCountryName: 'Nowhere', targetCountryAlpha2: 'DE', targetCountryName: 'Germany', value: '2.0' },
            ],
          },
        }),
      };
    }
    if (u.includes('api.cloudflare.com/client/v4/radar/attacks/layer7')) {
      if (failRadar) return { ok: false, status: 503, text: async () => 'unavailable' };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          success: true,
          result: {
            top_0: [
              { originCountryAlpha2: 'SG', originCountryName: 'Singapore', targetCountryAlpha2: 'ID', targetCountryName: 'Indonesia', value: '11.2' },
            ],
          },
        }),
      };
    }
    if (u.includes('isc.sans.edu')) return { ok: true, status: 200, text: async () => '[]' };
    if (u.includes('spamhaus.org')) return { ok: true, status: 200, text: async () => '' };
    return { ok: true, status: 200, text: async () => '' };
  };

  let fakeNow = 1796365000000;
  const fetcher = createThreatIntelFetcher({
    fetchImpl: mockFetch,
    geoFile,
    seriesFile,
    homeConfigFile: path.join(tmpDir, 'cybersec-home.json'),
    homeCacheFile: path.join(tmpDir, 'gev-home-cache.json'),
    env: {},
    ttlMs: 1000,
    now: () => fakeNow,
    disableGeo: true,
    loadRadarToken: () => 'test-secret-token-xyz',
  });

  const r1 = await fetcher.get();
  const bodyStr1 = r1.body.toString('utf8');
  assert.ok(!bodyStr1.includes('test-secret-token-xyz'), 'token must NEVER appear in response JSON');
  assert.equal(sawAuthHeader, 'Bearer test-secret-token-xyz');
  const d1 = JSON.parse(bodyStr1);
  assert.equal(d1.flows.ok, true);
  assert.equal(d1.flows.source, 'cloudflare-radar');
  assert.equal(d1.flows.window, '1d');
  assert.equal(d1.flows.pairs.length, 2);
  assert.equal(d1.flows.skippedNoCentroid, 1);
  assert.equal(d1.flows.pairs[0].layer, 'L3');
  assert.equal(d1.flows.pairs[1].layer, 'L7');

  // Next cycle: Radar API fails -> ok=false, pairs=[], never serve stale pairs
  failRadar = true;
  fakeNow += 5000;
  const r2 = await fetcher.get();
  const d2 = JSON.parse(r2.body.toString('utf8'));
  assert.equal(d2.flows.ok, false);
  assert.equal(d2.flows.error, 'HTTP_503');
  assert.deepEqual(d2.flows.pairs, []);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('cybersec integration: cybersec.html and idle_present.html wiring and script syntax', () => {
  const cyberHtml = fs.readFileSync(path.resolve(__dirname, '../src/presence/cybersec.html'), 'utf8');
  assert.ok(cyberHtml.includes('<option value="LIVE" selected>'), 'LIVE must be default option');
  assert.ok(cyberHtml.includes('/damar-data/threat-intel.json'), 'must fetch threat-intel endpoint');
  assert.ok(cyberHtml.includes('damar-cyber-request'), 'must request Core data via postMessage');
  assert.ok(cyberHtml.includes('damar-cyber-data'), 'must accept Core data via postMessage');
  assert.ok(!cyberHtml.includes('berstatus Not Connected hingga dihubungkan'), 'old Not Connected simulation notice must be removed');
  assert.ok(cyberHtml.includes('ResizeObserver'), 'F2: must observe stage/canvas resize via ResizeObserver');
  assert.ok(cyberHtml.includes('Segoe UI Variable Display'), 'F2: must align typography with Idle Presence');
  assert.ok(cyberHtml.includes('Sumber Cloudflare Radar agregat 24 jam'), 'F3: honest Cloudflare Radar source must stay in panel');
  assert.equal(cyberHtml.includes('Aliran serangan antarnegara, agregat 24 jam, Cloudflare Radar ('), false, 'oval legend must only contain line names');
  assert.ok(cyberHtml.includes('Serangan jaringan'), 'legend must explain network-layer attacks in plain language');
  assert.ok(cyberHtml.includes('Serangan aplikasi web'), 'legend must explain application-layer attacks in plain language');
  assert.ok(!cyberHtml.includes('></span>L3</span>') && !cyberHtml.includes('></span>L7</span>'), 'legend must not show unexplained L3/L7 labels');
  assert.ok(cyberHtml.includes('globePointCard'), 'F3: must include clickable point detail card');
  assert.ok(cyberHtml.includes('reconcileLivePointBirths'), 'F3: must track consecutive snapshots for birth animation');
  assert.ok(cyberHtml.includes('Lokasi home belum ditentukan, atur di Control atau berkas cybersec-home.json'), 'must display honest null-home notice in radar panel');
  const cyberScripts = [...cyberHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(cyberScripts.length >= 1);
  for (const m of cyberScripts) {
    assert.doesNotThrow(() => new Function(m[1]), 'cybersec.html inline script must be syntactically valid');
  }

  const idleHtml = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  assert.ok(idleHtml.includes('http://127.0.0.1:5199/cybersec'), 'idle_present must embed /cybersec iframe');
  assert.ok(idleHtml.includes('damar-cyber-request'), 'idle_present must listen for damar-cyber-request');
  assert.ok(idleHtml.includes('damar-cyber-data'), 'idle_present must send damar-cyber-data');
});

test('cybersec-home: resolver priority (config > env > ip cache > ip fetch) without network', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-home-prio-'));
  const configFile = path.join(tmpDir, 'cybersec-home.json');
  const cacheFile = path.join(tmpDir, 'gev-home-cache.json');
  let fakeNow = 1796400000000;
  let ipApiCalls = 0;

  const mockFetch = async (url) => {
    if (String(url) === HOME_IP_API_URL) {
      ipApiCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          city: 'Pelabuhan Awan',
          regionName: 'Wilayah Timur',
          lat: 12.34,
          lon: 56.78,
        }),
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  };

  // Seed all three sources with distinct neutral fictional cities
  fs.writeFileSync(configFile, JSON.stringify({ lat: 10.5, lon: 20.25, label: 'Kota Senja' }), 'utf8');
  fs.writeFileSync(cacheFile, JSON.stringify({ lat: 30.1, lon: 40.2, label: 'Lembah Utara', cachedAt: fakeNow - 1000 }), 'utf8');
  const envBoth = { DAMAR_HOME_LAT: '-15.5', DAMAR_HOME_LON: '115.25' };

  // 1) Config file beats env and IP cache
  const fromConfig = await resolveCybersecHome({
    configFile,
    cacheFile,
    env: envBoth,
    fetchImpl: mockFetch,
    now: () => fakeNow,
  });
  assert.deepEqual(fromConfig, { lat: 10.5, lon: 20.25, label: 'Kota Senja', source: 'pengaturan' });
  assert.equal(ipApiCalls, 0);

  // 2) Removing config file: env beats IP cache (default label "Home")
  fs.unlinkSync(configFile);
  const fromEnv = await resolveCybersecHome({
    configFile,
    cacheFile,
    env: envBoth,
    fetchImpl: mockFetch,
    now: () => fakeNow,
  });
  assert.deepEqual(fromEnv, { lat: -15.5, lon: 115.25, label: 'Home', source: 'pengaturan' });
  assert.equal(ipApiCalls, 0);

  // 3) No config, no env: unexpired IP cache wins without network call
  const fromCache = await resolveCybersecHome({
    configFile,
    cacheFile,
    env: {},
    fetchImpl: mockFetch,
    now: () => fakeNow,
  });
  assert.deepEqual(fromCache, { lat: 30.1, lon: 40.2, label: 'Lembah Utara', source: 'ip' });
  assert.equal(ipApiCalls, 0);

  // 4) Expired IP cache (> 7 days): fetches ip-api.com and refreshes cache
  fakeNow += HOME_CACHE_TTL_MS + 5000;
  const fromIpFetch = await resolveCybersecHome({
    configFile,
    cacheFile,
    env: {},
    fetchImpl: mockFetch,
    now: () => fakeNow,
  });
  assert.deepEqual(fromIpFetch, { lat: 12.34, lon: 56.78, label: 'Pelabuhan Awan', source: 'ip' });
  assert.equal(ipApiCalls, 1);

  // Subsequent call within 7-day TTL hits refreshed cache
  const fromRefreshedCache = await resolveCybersecHome({
    configFile,
    cacheFile,
    env: {},
    fetchImpl: mockFetch,
    now: () => fakeNow + 60 * 1000,
  });
  assert.deepEqual(fromRefreshedCache, { lat: 12.34, lon: 56.78, label: 'Pelabuhan Awan', source: 'ip' });
  assert.equal(ipApiCalls, 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('cybersec-home: returns null when all sources fail and threat-intel JSON emits home: null', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-home-null-'));
  const configFile = path.join(tmpDir, 'cybersec-home.json');
  const cacheFile = path.join(tmpDir, 'gev-home-cache.json');
  const geoFile = path.join(tmpDir, 'gev-threat-geo.json');
  const seriesFile = path.join(tmpDir, 'gev-threat-series.json');

  // Invalid config (out-of-range lat) should be ignored
  fs.writeFileSync(configFile, JSON.stringify({ lat: 999, lon: 10, label: 'Invalid' }), 'utf8');

  const failingFetch = async (url) => {
    const u = String(url);
    if (u === HOME_IP_API_URL) {
      return { ok: false, status: 503, json: async () => ({ status: 'fail' }), text: async () => '' };
    }
    if (u.includes('isc.sans.edu')) return { ok: true, status: 200, text: async () => '[]' };
    return { ok: true, status: 200, text: async () => '' };
  };

  const resolved = await resolveCybersecHome({
    configFile,
    cacheFile,
    env: { DAMAR_HOME_LAT: 'not-a-number', DAMAR_HOME_LON: '' },
    fetchImpl: failingFetch,
    now: () => 1796400000000,
  });
  assert.equal(resolved, null);

  const fetcher = createThreatIntelFetcher({
    fetchImpl: failingFetch,
    geoFile,
    seriesFile,
    homeConfigFile: configFile,
    homeCacheFile: cacheFile,
    env: {},
    disableGeo: true,
    loadRadarToken: () => null,
    now: () => 1796400000000,
  });
  const res = await fetcher.get();
  const payload = JSON.parse(res.body.toString('utf8'));
  assert.equal(payload.home, null);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, 'homeNode'), false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('cybersec-home: no hardcoded home location in bridge or cybersec.html (generic Indonesian gazetteer allowed)', () => {
  const bridgeSrc = fs.readFileSync(path.resolve(__dirname, '../src/presence/gods-eye-bridge.cjs'), 'utf8');
  const cyberHtml = fs.readFileSync(path.resolve(__dirname, '../src/presence/cybersec.html'), 'utf8');
  // Owner home must come from cybersec-home.json config, never from code.
  // A generic city gazetteer for Mata Dewa search (many Indonesian cities,
  // owner-ordered Indonesia shortcuts) is product data, not a home literal.
  const forbidden = [
    new RegExp('\\b' + 'bgr' + '\\b', 'i'),
    /homeNode\s*[:=]/,
    /home\s*[:=]\s*\{[^}]*\b(lat|latitude)\b[^}]*-?\d+\.\d+/i,
    /homeLat\s*[:=]\s*-?\d/,
    /homeLon\s*[:=]\s*-?\d/,
  ];
  for (const [name, content] of [['gods-eye-bridge.cjs', bridgeSrc], ['cybersec.html', cyberHtml]]) {
    for (const rx of forbidden) {
      assert.equal(rx.test(content), false, `${name} must not match ${rx}`);
    }
  }
  assert.equal(new RegExp('bo' + 'gor', 'i').test(cyberHtml), false, 'cybersec.html must not hardcode a home city');
});

test('cybersec-dock: every mode and dock app has distinct real function, defense offense forensics wired', () => {
  const cyberHtml = fs.readFileSync(path.join(__dirname, '..', 'src', 'presence', 'cybersec.html'), 'utf8');
  const catMatch = cyberHtml.match(/const APP_CATALOG\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(catMatch, 'APP_CATALOG must exist in cybersec.html');
  assert.equal(/badge\s*:\s*[1-9]/.test(catMatch[1]), false, 'APP_CATALOG must not contain non-zero literal badge numbers');
  for (const title of [
    'Global Network: aliran serangan antarnegara',
    'Local Network: host dan segmen Damar',
    'Active Connections: koneksi host saat ini',
    'Asset Topology: aset dan layanan yang mendengarkan',
    'Threat Intel: indikator reputasi buruk',
    'Incidents: insiden lokal saja',
    'Patrol Coverage: cakupan dan jadwal patroli',
    'Traffic Flow: agregat koneksi host',
  ]) assert.ok(cyberHtml.includes(title), `mode detail missing: ${title}`);
  assert.equal(cyberHtml.includes('if (state.globeMode === "global") setGlobeMode("threat")'), false, 'Global Network must stay distinct in LIVE');
  assert.ok(cyberHtml.includes('state.globeMode === "global"'), 'globe flows must be global-mode only');
  assert.ok(cyberHtml.includes('(state.globeMode === "global" || state.globeMode === "threat") && Array.isArray(state.live.intel?.points)'), 'dense threat points must return in global and threat globe');
  for (const label of [
    'Terminal Cybersec terotorisasi',
    'Packet Lab memeriksa flow koneksi',
    'Pemindaian kerentanan aktif',
    'Simulasi serangan terkendali lab',
    'Intelijen ancaman global',
    'Tangkap dan awetkan bukti',
    'Investigasi lawan dan infrastruktur',
    'Honeypot jaringan owner',
    'Sandbox Lab memvalidasi temuan',
    'Response adalah defense dan respon aktif sah',
    'Jurnal bukti defense',
    'Asset Discovery adalah inventaris',
    'Network Topology menunjukkan relasi',
    'Kebijakan: defense di host/jaringan owner',
    'Laporan menggabungkan postur',
    'DAMAR AI dan Werkudara menganalisis fakta',
  ]) assert.ok(cyberHtml.includes(label), `dock module missing: ${label}`);
  for (const action of [
    'firewall-block', 'firewall-unblock', 'disconnect-connection', 'quarantine-file',
    'patrol-set', 'vuln-scan', 'attack-simulation', 'sandbox-validate',
    'forensic-capture', 'investigate-indicator', 'honeypot-start', 'takedown-package',
  ]) assert.ok(cyberHtml.includes(action), `cyber action missing in panel: ${action}`);
  for (const placeholder of ['Belum terintegrasi', 'Katalog Bukti Forensik', 'Tandai Contained (catatan lokal)', 'Simulation Contract v2.0', 'Jeda (N/A)', 'Henti (N/A)']) {
    assert.equal(cyberHtml.includes(placeholder), false, `placeholder must be gone: ${placeholder}`);
  }
  assert.ok(cyberHtml.includes('tanpa NIK atau data pribadi tertutup'), 'privacy boundary must be explicit');
  assert.ok(cyberHtml.indexOf('id="globeModeBar"') < cyberHtml.indexOf('id="modeDetailPanel"'), 'mode detail panel must sit below mode buttons, not overlay globe');
  assert.equal(cyberHtml.includes('.mode-detail-panel {\n      position: absolute'), false, 'mode detail panel must not overlay globe or mode buttons');
  assert.ok(cyberHtml.includes('modeDetailToggle') && cyberHtml.includes('modeDetailClose'), 'mode detail panel must collapse and close');
  assert.ok(cyberHtml.includes('window.DAMAR_CYBERSEC'), 'panel API must be exposed for live verification');
  assert.ok(cyberHtml.includes('id="btnTheme"'), 'Theme button must replace Ctrl+K button');
  assert.equal(cyberHtml.includes('>Ctrl+K</button>'), false, 'Ctrl+K button must be gone');
  assert.ok(cyberHtml.includes('(e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k"'), 'Ctrl+K shortcut must still work');
  for (const theme of ['Damar Emas','Hacker','Merah Serangan','Biru Intelijen','Ungu Forensik','Putih Operasi','Warna aksen custom']) {
    assert.ok(cyberHtml.includes(theme), `theme missing: ${theme}`);
  }
  assert.ok(cyberHtml.includes('damar_cybersec_theme') && cyberHtml.includes('damar_cybersec_accent'), 'theme choice must persist');
  assert.ok(cyberHtml.includes('Tidak ada hack back'), 'hack-back boundary must be explicit');
  assert.ok(cyberHtml.includes('getActiveIncidents().forEach(inc => cmds.push('), 'Command Palette must list active incidents');
});

test('cybersec-home: resolveCybersecHome tolerates UTF-8 BOM in cybersec-home.json', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-home-bom-'));
  const configFile = path.join(tmpDir, 'cybersec-home.json');
  const cacheFile = path.join(tmpDir, 'gev-home-cache.json');
  let ipApiCalls = 0;

  const mockFetch = async () => {
    ipApiCalls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', city: 'Fallback City', lat: 1.0, lon: 2.0 }),
    };
  };

  // Write UTF-8 BOM (\uFEFF) prefixed JSON (as produced by Notepad / Windows PowerShell Set-Content -Encoding UTF8)
  const payload = JSON.stringify({ lat: -7.25, lon: 112.75, label: 'Pelabuhan Timur' });
  fs.writeFileSync(configFile, '\uFEFF' + payload, 'utf8');

  const resolved = await resolveCybersecHome({
    configFile,
    cacheFile,
    env: { DAMAR_HOME_LAT: '10', DAMAR_HOME_LON: '20' },
    fetchImpl: mockFetch,
    now: () => 1796400000000,
  });

  assert.deepEqual(resolved, {
    lat: -7.25,
    lon: 112.75,
    label: 'Pelabuhan Timur',
    source: 'pengaturan',
  });
  assert.equal(ipApiCalls, 0, 'must not fall through to IP geolocation when BOM-prefixed config is valid');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
