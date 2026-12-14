'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mappers = require('../src/presence/renderer/modules/module-mappers.js');
const rendererFiles = require('../src/presence/renderer-files.cjs');

function assertHtmlInlineScriptsValid(filePath) {
  const html = fs.readFileSync(filePath, 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 1, 'expected inline script in ' + path.basename(filePath));
  for (const m of scripts) {
    assert.doesNotThrow(() => new Function(m[1]), 'invalid inline script syntax in ' + path.basename(filePath));
  }
  return html;
}

test('Wave B #7 Voice: maps real TTS/STT waveform, mode (local/provider/auto), and CASA fallback alert', () => {
  const now = 1764850000000;
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 2000).toISOString() },
    voiceEnabled: true,
    extras: {
      settings: {
        voice: { mode: 'auto', preset: 'supertonic-M3', pitchSemitones: 0, style: 'normal', providerId: 'openai', providerTtsVoice: 'alloy' },
      },
    },
    voiceEvents: [
      { kind: 'tts', engine: 'supertonic', preset: 'supertonic-M3', fallbackUsed: false, peakAmp: 0.72, durationMs: 1200, waveform: [0.1, 0.5, 0.7, 0.2], at: now - 8000 },
      { kind: 'tts', engine: 'speechSynthesis', preset: 'supertonic-M3', fallbackUsed: true, fallbackReason: 'CORE_TTS_FAILED', peakAmp: null, durationMs: null, waveform: [], at: now - 1000 },
    ],
  };

  const m = mappers.mapVoice(truth, now);
  assert.equal(m.config.mode, 'auto');
  assert.equal(m.config.preset, 'supertonic-M3');
  assert.equal(m.micOptIn, true);
  assert.equal(m.activeFallback, true, 'CASA fallback must be surfaced explicitly');
  assert.equal(m.fallbackCount, 1);
  assert.equal(m.ttsCount, 2);
  assert.equal(m.activeWaveform.length, 0, 'no fake waveform when latest event has no real audio samples');

  const card = mappers.cardSummaryVoice(truth, now);
  assert.equal(card.tone, 'alert');
  assert.match(card.trend, /CASA/);

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/voice.html').status, 200);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/voice.html'));
});

test('Wave B #8 Missions: maps real mission timeline, ReAct stream, and Horvitz initiative ledger with non-actions', () => {
  const now = 1764850000000;
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 2000).toISOString() },
    missionsLive: {
      asOf: new Date(now - 2000).toISOString(),
      active: [{ id: 'run-1', worker: 'arjuna', name: 'Pandawa Arjuna', model: 'gpt-4o', phase: 'RUNNING', createdAt: now - 15000 }],
      recent: [{ id: 'run-0', worker: 'bima', name: 'Pandawa Bima', state: 'COMPLETED', updatedAt: now - 60000 }],
      discussions: [{ id: 'disc-1', round: 2, of: 3, state: 'RUNNING' }],
      alerts: [{ at: new Date(now - 30000).toISOString(), severity: 'medium', location: 'Jakarta', message: 'Cuaca ekstrem' }],
      counts: { running: 1, queued: 0, activeTurns: 1, activeDiscussions: 1 },
      pendingApprovals: 0,
    },
    cyber: {
      patroli: [{ kind: 'sistem', state: 'COMPLETED', error: null, updatedAt: now - 45000 }],
    },
    approvalHistory: [
      { permissionId: 'p1', tool: 'workspace_shell', detail: 'del foo', decision: 'deny', at: now - 90000, answeredAt: now - 85000 },
    ],
    activityEvents: [
      { seq: 1, turnId: 't1', kind: 'turn_start', at: now - 10000 },
      { seq: 2, turnId: 't1', kind: 'run', tool: 'workspace_grep', at: now - 8000 },
    ],
  };

  const m = mappers.mapMissions(truth, now);
  assert.equal(m.active.length, 1);
  assert.equal(m.recent.length, 1);
  assert.equal(m.reactStream.length, 2);
  assert.equal(m.nonActionCount, 2, 'clean patrol + owner-denied action both appear as honest non-actions');
  assert.ok(m.ledger.some(l => l.kind === 'non-action' && l.source === 'Authority Gate'));
  assert.ok(m.ledger.some(l => l.kind === 'autonomous' && l.source === 'Mata Dewa Proaktif'));

  const card = mappers.cardSummaryMissions(truth, now);
  assert.equal(card.primary, '1 berjalan');
  assert.equal(card.tone, 'ok');

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/missions.html').status, 200);
  const missionsHtml = assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/missions.html'));
  assert.ok(!/https?:\/\//i.test(missionsHtml), 'Pandawa Council stage must not contain any external CDN URLs');
  assert.ok(missionsHtml.includes('PANDAWA COUNCIL'), 'Pandawa Council title must be preserved');
  assert.ok(missionsHtml.includes('PORTRAIT_DATA') && missionsHtml.includes('shader-canvas'), 'Owner Chiaroscuro ASCII Cinema stage must be preserved');
  assert.ok(!missionsHtml.includes('AUTONOMOUS_CASES') && !missionsHtml.includes('INITIAL_HISTORY'), 'Demo prototype scripts must not remain in LIVE missions.html');
});

test('Pandawa Council: maps real discussions, concurrent SELAAN INSTING, real cases, and honest empty states', () => {
  const now = 1764850000000;

  // 1. Pandawa speaker alias normalization
  assert.equal(mappers.resolveCouncilAgent('yudistira'), 'puntadewa');
  assert.equal(mappers.resolveCouncilAgent('bima'), 'werkudara');
  assert.equal(mappers.resolveCouncilAgent('arjuna'), 'janaka');
  assert.equal(mappers.resolveCouncilAgent('nakula'), 'nakula');
  assert.equal(mappers.resolveCouncilAgent('sadewa'), 'sadewa');
  assert.equal(mappers.resolveCouncilAgent('damar'), 'damar');

  // 2. Real discussions + concurrent Pandawa runs + Cybersec/Mata Dewa/Authority cases
  const liveTruth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 1000).toISOString() },
    missionsLive: {
      asOf: new Date(now - 1000).toISOString(),
      active: [
        { id: 'r1', worker: 'arjuna', name: 'Pandawa Arjuna', model: 'claude-sonnet', phase: 'RUNNING', createdAt: now - 5000 },
        { id: 'r2', worker: 'sadewa', name: 'Pandawa Sadewa', model: 'gpt-4o', phase: 'RUNNING', createdAt: now - 2000 },
      ],
      recent: [
        { id: 'r0', worker: 'bima', name: 'Pandawa Bima', state: 'COMPLETED', updatedAt: now - 30000 },
      ],
      discussions: [
        { id: 'disc-42', round: 2, of: 4, state: 'RUNNING', speaker: 'nakula', topic: 'Audit Latensi', literature: ['Paper A'], hypotheses: ['H01'] },
      ],
      alerts: [
        { at: new Date(now - 15000).toISOString(), severity: 'high', location: 'Bandung', message: 'Anomali cuaca terdeteksi' },
      ],
      counts: { running: 2, queued: 0, activeTurns: 1, activeDiscussions: 1 },
      pendingApprovals: 0,
    },
    cyber: {
      patroli: [{ runId: 'pat-1', kind: 'jaringan', state: 'COMPLETED', error: null, updatedAt: now - 25000 }],
      alerts: [{ id: 'cyb-1', title: 'Port mencurigakan', severity: 'warn', at: now - 12000 }],
    },
    approvalHistory: [
      { permissionId: 'perm-9', tool: 'shell_exec', detail: 'rm -rf tmp', decision: 'deny', at: now - 40000, answeredAt: now - 38000 },
    ],
    activityEvents: [
      { seq: 10, kind: 'discussion', discussionId: 'disc-42', round: 2, of: 4, state: 'RUNNING', at: now - 4000 },
    ],
  };

  const m = mappers.mapMissions(liveTruth, now);
  assert.equal(m.council.stage, 'research');
  assert.ok(m.council.stream.length >= 4, 'stream combines real discussions, active runs, and activity events');
  assert.ok(m.council.stream.some(b => b.speaker === 'nakula' && b.source === 'Diskusi Pandawa'));
  assert.ok(m.council.stream.some(b => b.speaker === 'sadewa' && b.interruptedBy === 'janaka' && b.shot === 'CLASH'), 'concurrent Pandawa runs trigger honest CLASH');
  assert.ok(m.council.cases.some(c => c.domain === 'Cyber Defense'));
  assert.ok(m.council.cases.some(c => c.domain === 'Patroli Cybersec'));
  assert.ok(m.council.cases.some(c => c.domain === 'Mata Dewa'));
  assert.ok(m.council.cases.some(c => c.domain === 'Authority Gate'));
  assert.deepEqual(m.council.dossier.literature, ['Paper A']);
  assert.deepEqual(m.council.dossier.hypotheses, ['H01']);
  assert.equal(m.council.brief, null, 'brief remains honestly null when Core provides no proposal');
  assert.equal(m.council.project, null, 'project remains honestly null when Core provides no proposal');
  assert.ok(m.council.history.length >= 2);

  // 3. Honest empty state when Core is connected with zero discussions/runs/cases
  const emptyTruth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 500).toISOString() },
    missionsLive: { asOf: new Date(now - 500).toISOString(), active: [], recent: [], discussions: [], alerts: [], counts: { running: 0, queued: 0, activeTurns: 0, activeDiscussions: 0 }, pendingApprovals: 0 },
    cyber: { patroli: [], alerts: [] },
    approvalHistory: [],
    activityEvents: [],
  };
  const emptyMapped = mappers.mapMissions(emptyTruth, now);
  assert.equal(emptyMapped.council.empty, true);
  assert.equal(emptyMapped.council.stage, 'idle');
  assert.equal(emptyMapped.council.stream.length, 0);
  assert.equal(emptyMapped.council.cases.length, 0);
  assert.equal(emptyMapped.council.history.length, 0);
  assert.equal(emptyMapped.council.brief, null);
  assert.equal(emptyMapped.council.project, null);
});

test('Wave B #9 Automation: maps real daily brief schedules, next run time, and deliberate non-actions', () => {
  const now = new Date('2026-12-04T06:00:00').getTime();
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 2000).toISOString() },
    otomasi: {
      available: true,
      status: { enabled: true, time: '07:00', lastSent: '2026-12-03', running: true },
      briefs: [
        { at: now - 86400000, outcome: 'COMPLETED', recipients: 1, chars: 620 },
        { at: now - 172800000, outcome: 'SKIPPED_NO_CHANGES', recipients: 0, chars: 0 },
      ],
      generatedAt: now - 3000,
    },
    cyber: { modePatroli: 'atas-permintaan', jadwalPatroli: { sistemMenit: 30, jaringanMenit: 30 }, werkudara: { lastRunAt: null } },
  };

  const m = mappers.mapAutomation(truth, now);
  assert.equal(m.available, true);
  assert.equal(m.activeSchedules, 1);
  assert.equal(m.schedules.length, 2);
  const daily = m.schedules.find(s => s.id === 'daily-brief');
  assert.equal(daily.active, true);
  assert.ok(daily.nextRunAt > now, 'nextRunAt must be scheduled for 07:00 today');
  assert.equal(m.nonActionCount, 2, 'skipped brief + on-demand patrol non-action');

  const card = mappers.cardSummaryAutomation(truth, now);
  assert.equal(card.primary, '1 aktif');
  assert.equal(card.tone, 'ok');

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/automation.html').status, 200);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/automation.html'));
});

test('Wave B #10 Finance: renders honest 5-stage empty state with zero fabricated financial numbers', () => {
  const now = 1764850000000;
  const truth = { status: 'CONNECTED', presence: { asOf: new Date(now - 1000).toISOString() }, extras: {} };
  const m = mappers.mapFinance(truth, now);
  assert.equal(m.hasSource, false);
  assert.equal(m.stages.length, 5);
  assert.ok(m.stages.every(s => s.available === false));

  const card = mappers.cardSummaryFinance(truth, now);
  assert.equal(card.primary, 'Belum terhubung');
  assert.equal(card.tone, 'muted');

  // Core-local ledger connected (GET /api/r9/finance shape), still empty:
  // the card must say Terhubung, never Belum terhubung.
  const liveTruth = { status: 'CONNECTED', presence: { asOf: new Date(now - 1000).toISOString() },
    extras: { finance: { available: true, connected: true, terhubung: true, source: 'core-local-ledger', entryCount: 0, totals: {}, entries: [] } } };
  const live = mappers.mapFinance(liveTruth, now);
  assert.equal(live.hasSource, true);
  assert.equal(live.entryCount, 0);
  const liveCard = mappers.cardSummaryFinance(liveTruth, now);
  assert.equal(liveCard.primary, 'Terhubung');
  assert.equal(liveCard.trend, '0 entri ledger lokal');
  assert.equal(liveCard.tone, 'ok');

  const html = assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/finance.html'));
  assert.ok(!html.includes('SIMULASI'), 'Finance must not show SIMULASI');
  assert.equal(rendererFiles.resolve('damar-presence://app/modules/finance.html').status, 200);
});

test('Wave B #11 Code: maps real git workspace branch, changed files, and commits', () => {
  const now = 1764850000000;
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 2000).toISOString() },
    extras: {
      codeWorkspaces: [
        {
          cwd: 'C:\\Workspace\\Damar', sessions: 3, open: 1, isRepo: true, branch: 'main',
          changedCount: 2,
          changedFiles: [{ code: 'M', file: 'apps/desktop/src/presence/main.cjs' }, { code: '??', file: 'notes.md' }],
          commits: [{ hash: 'a1b2c3d', at: now - 3600000, author: 'Owner', subject: 'feat: rebuild presence cards' }],
          sampledAt: now - 2000,
        },
      ],
    },
    activityEvents: [{ kind: 'edit', file: 'idle_present.html', added: 10, removed: 2, at: now - 5000 }],
  };

  const m = mappers.mapCode(truth, now);
  assert.equal(m.workspaces.length, 1);
  assert.equal(m.totalRepos, 1);
  assert.equal(m.totalChanged, 2);
  assert.equal(m.latestCommit.hash, 'a1b2c3d');
  assert.equal(m.fileEdits.length, 1);

  const card = mappers.cardSummaryCode(truth, now);
  assert.equal(card.primary, 'main');
  assert.equal(card.trend, '2 berkas berubah');
  assert.equal(card.tone, 'warn');

  assert.equal(rendererFiles.resolve('damar-presence://app/modules/code.html').status, 200);
  assertHtmlInlineScriptsValid(path.resolve(__dirname, '../src/presence/renderer/modules/code.html'));
});

test('Wave B #12 Mata Dewa: upgrades card face with real layer count & freshness while leaving Mata Dewa stage untouched', () => {
  const now = 1764850000000;
  const truth = {
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 5000).toISOString() },
    matadewa: {
      consent: true,
      fetchedAt: now - 15000,
      earthquakes: { items: [] },
      weather: { items: [] },
      satellites: { count: 120 },
      flights: { count: 45 },
      disasters: null, cyclones: null, airQuality: null, launches: null, imagery: null, alerts: null,
    },
  };

  const freshCard = mappers.cardSummaryMataDewa(truth, now);
  assert.equal(freshCard.primary, '4/10 lapisan');
  assert.equal(freshCard.tone, 'ok');
  assert.match(freshCard.trend, /Segar/);

  const staleCard = mappers.cardSummaryMataDewa(truth, now + 300000);
  assert.equal(staleCard.tone, 'warn');
  assert.match(staleCard.trend, /Stale/);

  // Verify Mata Dewa stage is NOT overridden in REBUILT_MODULES and godsEyeFrame stays intact
  const idleHtml = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  assert.ok(idleHtml.includes('id="godsEyeFrame"'), 'Mata Dewa stage iframe must remain untouched');
  assert.ok(!idleHtml.includes("matadewa: ['/modules/"), 'Mata Dewa stage must NOT be routed to a new module page');
});
