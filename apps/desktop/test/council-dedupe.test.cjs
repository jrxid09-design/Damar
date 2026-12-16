'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createPandawaTeam } = require('../src/core-host/pandawa-team.cjs');
const councilMod = require('../src/core-host/council-engine.cjs');
const { createCouncilEngine } = councilMod;
const { createActivityJournal } = require('../src/core-host/activity-journal.cjs');
const { appendDurable, readJsonl } = require('../src/core-host/r9-routes.cjs');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeRegistry() {
  return {
    active: () => ({ id: 'local-test', model: 'test-model', executable: true, kind: 'offline' }),
    target: () => ({ id: 'local-test', model: 'test-model', executable: true, kind: 'offline', baseUrl: 'http://127.0.0.1:9999' }),
    targets: () => [{ id: 'local-test', model: 'test-model', executable: true, kind: 'offline', baseUrl: 'http://127.0.0.1:9999' }],
  };
}

async function waitForDiscussionSettled(team, discussionId, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const d = team.get(discussionId);
    if (d.state !== 'RUNNING') return d;
    await new Promise(r => setTimeout(r, 20));
  }
  return team.get(discussionId);
}

test('COUNCIL2-T1: Case signature stability — same class and subject with completely different free text/count/timestamp yield identical signature', () => {
  assert.equal(typeof councilMod.computeCaseSignature, 'function', 'computeCaseSignature must be exported');
  assert.equal(typeof councilMod.extractCaseSignatureFields, 'function', 'extractCaseSignatureFields must be exported');

  // 1. Werkudara critical findings on the same actor with wildly different reprimand texts and timestamps
  const wkA = councilMod.computeCaseSignature({
    source: 'werkudara',
    domain: 'Pengawasan Werkudara',
    actor: 'damar',
    severity: 'KRITIS',
    title: 'Vonis Kritis Werkudara (damar)',
    trigger: 'Empat siklus giliran berulang tanpa kemajuan pada CSV pertama.',
    at: 1796000001000,
  });
  const wkB = councilMod.computeCaseSignature({
    source: 'werkudara',
    domain: 'Pengawasan Werkudara',
    actor: 'DAMAR',
    severity: 'KRITIS',
    title: 'Judul berbeda sama sekali — teguran baru pukul 19:00',
    trigger: 'Pembacaan ulang dokumen tanpa eksekusi probe sama sekali.',
    at: 1796999999999,
  });
  assert.match(wkA, /^csig_[0-9a-f]{16}$/);
  assert.equal(wkA, wkB, 'same class & subject must produce identical signature despite different free text and timestamps');

  // Different subject (puntadewa vs damar) must produce a different signature
  const wkPuntadewa = councilMod.computeCaseSignature({
    source: 'werkudara',
    domain: 'Pengawasan Werkudara',
    actor: 'puntadewa',
    trigger: 'Empat siklus giliran berulang tanpa kemajuan pada CSV pertama.',
    at: 1796000001000,
  });
  assert.notEqual(wkA, wkPuntadewa, 'different subject/actor must produce distinct case signature');

  // 2. Repeated turn failures: 2x (TINGGI, 502) vs 4x (KRITIS, NO_UPSTREAM_AVAILABLE; POLICY_DENIED) must match
  const dir = mkTmp('damar-csig-radar-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });
  let cyberState = null;
  const engine = createCouncilEngine({
    activityJournal: journal,
    cyberProvider: () => cyberState,
    proposalsFile: path.join(dir, 'council-proposals.jsonl'),
    projectsFile: path.join(dir, 'council-projects.jsonl'),
    stateFile: path.join(dir, 'council-state.json'),
    appendDurable,
    readJsonl,
  });

  const baseNow = Date.now();
  journal.record({ t: baseNow - 60000, source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'turn-a1', status: 'FAILED', detail: 'PROVIDER_HTTP_502' });
  journal.record({ t: baseNow - 50000, source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'turn-a2', status: 'FAILED', detail: 'PROVIDER_HTTP_502' });
  const casesWave1 = engine.collectCases(baseNow - 40000);
  const turnCase1 = casesWave1.find(c => c.source === 'turn_failures');
  assert.ok(turnCase1 && turnCase1.caseSignature);

  journal.record({ t: baseNow - 20000, source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'turn-a3', status: 'FAILED', detail: 'NO_UPSTREAM_AVAILABLE' });
  journal.record({ t: baseNow - 10000, source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'turn-a4', status: 'FAILED', detail: 'POLICY_DENIED' });
  const casesWave2 = engine.collectCases(baseNow);
  const turnCase2 = casesWave2.find(c => c.source === 'turn_failures');
  assert.ok(turnCase2 && turnCase2.caseSignature);
  assert.notEqual(turnCase1.id, turnCase2.id, 'occurrence event IDs differ per wave');
  assert.equal(turnCase1.caseSignature, turnCase2.caseSignature, '2x TINGGI and 4x KRITIS turn failures share one stable caseSignature');

  // 3. Cyber alerts & patrols: different free-text messages/runIds on same patrol domain yield identical signature
  cyberState = {
    openIncidents: 0,
    alerts: [{ id: 'al-1', title: 'Koneksi keluar ganjil ke 198.51.100.10', summary: 'Soket PID 101', severity: 'high', at: baseNow - 5000 }],
    patroli: [{ runId: 'pat-1', kind: 'jaringan', state: 'FAILED', error: 'Timeout port scan 1', updatedAt: baseNow - 5000 }],
  };
  const cy1 = engine.collectCases(baseNow);
  cyberState = {
    openIncidents: 0,
    alerts: [{ id: 'al-999', title: 'Anomali trafik berbeda ke 203.0.113.77', summary: 'Proses lain pukul 21:00', severity: 'critical', at: baseNow }],
    patroli: [{ runId: 'pat-999', kind: 'jaringan', state: 'FAILED', error: 'DNS resolver unreachable', updatedAt: baseNow }],
  };
  const cy2 = engine.collectCases(baseNow + 1000);
  assert.equal(
    cy1.find(c => c.domain === 'Cyber Defense').caseSignature,
    cy2.find(c => c.domain === 'Cyber Defense').caseSignature
  );
  assert.equal(
    cy1.find(c => c.domain === 'Patroli Cybersec').caseSignature,
    cy2.find(c => c.domain === 'Patroli Cybersec').caseSignature
  );
});

test('COUNCIL2-T2 & T3: Behavioral verification — two occurrences at different times reopen the same discussion with full history and update a single PENDING_OWNER proposal', async () => {
  const dir = mkTmp('damar-council-reopen-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });

  let phase = 1;
  const capturedPrompts = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    capturedPrompts.push({ phase, messages: body.messages });
    const sys = body.messages[0]?.content || '';
    const isMod = sys.includes('DAMAR (lead)');
    const content = body.messages.some(m=>m.content.includes('Nilai keadaan substantif')) ? 'PUTUSAN: KONVERGEN' : isMod
      ? (phase === 1
        ? 'Keputusan: Pasang batas pengulangan baca CSV.\nDasar utama: Bukti kemunculan pertama terkonfirmasi.\nSisa perbedaan: tidak ada.'
        : 'Keputusan: Pasang circuit breaker baca berkas dan probe tunggal.\nDasar utama: Kasus muncul kembali pada kejadian kedua dengan bukti baru.\nSisa perbedaan: tidak ada.')
      : (phase === 1
        ? 'Setuju. Pada kejadian pertama kita batasi pengulangan baca CSV.'
        : 'Setuju. Mengingat keputusan sebelumnya belum menghentikan kemunculan kedua, kita perkuat dengan circuit breaker.');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 30, completion_tokens: 25 },
      }),
    };
  };

  let engine;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    // Two occurrences, each with one opening and one rebuttal. Both spend the same lifetime budget.
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 4, tokenBudget: 50000, callTimeoutSec: 30 } }) },
    file: path.join(dir, 'discussions.jsonl'),
    appendDurable,
    readJsonl,
    activityJournal: journal,
    onDiscussionComplete: (disc, syn) => engine.createProposalFromDiscussion(disc, syn),
    fetchImpl,
    roleOf: m => ({ label: m === 'damar' ? 'DAMAR (lead)' : m, mandate: 'role' }),
  });

  engine = createCouncilEngine({
    activityJournal: journal,
    team,
    proposalsFile: path.join(dir, 'council-proposals.jsonl'),
    projectsFile: path.join(dir, 'council-projects.jsonl'),
    stateFile: path.join(dir, 'council-state.json'),
    appendDurable,
    readJsonl,
    defaultRoot: dir,
  });

  // --- Occurrence 1 at t1 ---
  const t1 = Date.now() - 120000;
  journal.record({
    t: t1,
    source: 'werkudara',
    actor: 'damar',
    kind: 'teguran',
    summary: 'teg-occ-1',
    status: 'kritis',
    detail: 'Kejadian Pertama: Damar mengulang GLOB pada tiga CSV empat kali berturut-turut.',
  });

  const tick1 = engine.tickAutonomous();
  assert.equal(tick1.started, true);
  assert.equal(tick1.reopened, false);
  const discAfter1 = await waitForDiscussionSettled(team, tick1.discussionId);
  assert.equal(discAfter1.state, 'COMPLETED');
  assert.equal(discAfter1.occurrenceCount, 1);
  assert.equal(discAfter1.events.find(e=>e.type==='final').reason, 'CONSENSUS', 'first case must resolve before hitting the lifetime ceiling');

  const pendingAfter1 = engine.pendingProposals();
  assert.equal(pendingAfter1.length, 1);
  const prop1 = pendingAfter1[0];
  assert.equal(prop1.status, 'PENDING_OWNER');
  assert.equal(prop1.occurrenceCount, 1);
  assert.match(prop1.synthesis, /Bukti kemunculan pertama/);

  // No new event yet -> tickAutonomous does nothing
  assert.equal(engine.tickAutonomous().started, false);

  // --- Occurrence 2 at t2 (same class & subject, completely different text & time) ---
  phase = 2;
  const t2 = Date.now();
  journal.record({
    t: t2,
    source: 'werkudara',
    actor: 'damar',
    kind: 'teguran',
    summary: 'teg-occ-2',
    status: 'kritis',
    detail: 'Kejadian Kedua Berbeda: Eksekusi berhenti tanpa artefak sesudah membaca log.',
  });

  const tick2 = engine.tickAutonomous();
  assert.equal(tick2.started, true);
  assert.equal(tick2.reopened, true, 'second occurrence must reopen existing discussion instead of creating a new one');
  assert.equal(tick2.discussionId, tick1.discussionId, 'discussionId must be identical to the first discussion');

  const discAfter2 = await waitForDiscussionSettled(team, tick2.discussionId);
  assert.equal(discAfter2.state, 'COMPLETED');
  assert.equal(discAfter2.occurrenceCount, 2);
  assert.equal(discAfter2.events.filter(e=>e.type==='round').length, 4);
  assert.throws(()=>team.reopenCase(tick1.discussionId), /DISCUSSION_CEILING_REACHED/);
  assert.equal(Array.isArray(discAfter2.occurrences) && discAfter2.occurrences.length, 2);
  assert.match(discAfter2.occurrences[0].evidence, /Kejadian Pertama/);
  assert.match(discAfter2.occurrences[1].evidence, /Kejadian Kedua Berbeda/);

  // Total discussions in team MUST be 1 (never 2)
  assert.equal(team.list().length, 1);

  // Verify Phase 2 deliberation received FULL history from Phase 1 + new occurrence evidence
  const phase2Prompts = capturedPrompts.filter(p => p.phase === 2);
  assert.ok(phase2Prompts.length >= 2, 'members and moderator must deliberate in phase 2');
  const firstPhase2UserMsg = phase2Prompts[0].messages[1]?.content || '';
  assert.match(firstPhase2UserMsg, /Pada kejadian pertama kita batasi pengulangan baca CSV/, 'reopened deliberation must carry prior member messages');
  assert.match(firstPhase2UserMsg, /Bukti kemunculan pertama terkonfirmasi/, 'reopened deliberation must carry prior moderator synthesis');
  assert.match(firstPhase2UserMsg, /Kejadian Kedua Berbeda/, 'reopened deliberation must carry the new occurrence evidence');

  // Verify Proposal: STILL maximum 1 PENDING_OWNER proposal, same proposalId, refreshed synthesis, updatedAt increased, 2 occurrences recorded
  const pendingAfter2 = engine.pendingProposals();
  assert.equal(pendingAfter2.length, 1, 'must never accumulate a second PENDING_OWNER proposal for the same case');
  const prop2 = pendingAfter2[0];
  assert.equal(prop2.proposalId, prop1.proposalId, 'existing PENDING_OWNER proposal must be updated in place');
  assert.equal(prop2.occurrenceCount, 2);
  assert.equal(prop2.occurrences.length, 2);
  assert.match(prop2.synthesis, /kejadian kedua dengan bukti baru/);
  assert.ok(prop2.updatedAt > prop1.updatedAt, 'updatedAt must advance when proposal is refreshed');
});

test('COUNCIL2-T2b: Reopening works even when the latest discussion of that signature previously ended FAILED or OUTCOME_UNKNOWN', async () => {
  const dir = mkTmp('damar-council-reopen-failed-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });

  let shouldFailModel = true;
  const fetchImpl = async () => {
    if (shouldFailModel) return { ok: false, status: 502, json: async () => ({ error: 'bad_gateway' }) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'Setuju. Keputusan: Pulihkan upstream.\nDasar utama: Upstream kembali sehat.\nSisa perbedaan: tidak ada.' } }],
        usage: { prompt_tokens: 20, completion_tokens: 20 },
      }),
    };
  };

  let engine;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 2, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: path.join(dir, 'discussions.jsonl'),
    appendDurable,
    readJsonl,
    activityJournal: journal,
    onDiscussionComplete: (disc, syn) => engine.createProposalFromDiscussion(disc, syn),
    fetchImpl,
    roleOf: m => ({ label: m, mandate: 'role' }),
  });

  engine = createCouncilEngine({
    activityJournal: journal,
    team,
    proposalsFile: path.join(dir, 'council-proposals.jsonl'),
    projectsFile: path.join(dir, 'council-projects.jsonl'),
    stateFile: path.join(dir, 'council-state.json'),
    appendDurable,
    readJsonl,
  });

  const now = Date.now();
  journal.record({ t: now - 30000, source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'tf-1', status: 'FAILED', detail: 'HTTP_502' });
  journal.record({ t: now - 20000, source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'tf-2', status: 'FAILED', detail: 'HTTP_502' });

  const first = engine.tickAutonomous();
  assert.equal(first.started, true);
  const failedDisc = await waitForDiscussionSettled(team, first.discussionId);
  assert.equal(failedDisc.state, 'FAILED');

  // Now provider recovers and a 3rd turn failure arrives -> must reopen the FAILED discussion and complete it!
  shouldFailModel = false;
  journal.record({ t: now - 5000, source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'tf-3', status: 'FAILED', detail: 'TIMEOUT' });

  const second = engine.tickAutonomous();
  assert.equal(second.started, true);
  assert.equal(second.reopened, true);
  assert.equal(second.discussionId, first.discussionId);
  const recoveredDisc = await waitForDiscussionSettled(team, second.discussionId);
  assert.equal(recoveredDisc.state, 'COMPLETED');
  assert.equal(recoveredDisc.occurrenceCount, 2);
  assert.equal(team.list().length, 1);
  assert.equal(engine.pendingProposals().length, 1);
});

test('COUNCIL2-T4: Idempotent backlog consolidation — groups legacy PENDING_OWNER proposals into canonical + MERGED, preserves all records, links legacy discussions without altering content, and surfaces all canonical pending proposals', async () => {
  const dir = mkTmp('damar-council-consolidate-');
  const proposalsFile = path.join(dir, 'council-proposals.jsonl');
  const projectsFile = path.join(dir, 'council-projects.jsonl');
  const discussionsFile = path.join(dir, 'discussions.jsonl');
  const stateFile = path.join(dir, 'council-state.json');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });

  const autoSid = councilMod.AUTONOMOUS_SESSION_ID;
  const ownerSid = crypto.createHash('sha256').update('owner-manual-cli').digest('hex');

  // Seed legacy discussions without caseSignature (3 classes + 1 manual Owner discussion)
  const seedLegacyDisc = (id, t, { caseId = null, autonomous = true, cliSession = autoSid, topic, msgText, status = 'COMPLETED' }) => {
    appendDurable(discussionsFile, { t, discussionId: id, type: 'started', cliSession, mode: 'debate', topic, members: ['puntadewa', 'werkudara'], maxRounds: 3, root: null, ...(caseId ? { caseId } : {}), ...(autonomous ? { autonomous: true } : {}) });
    appendDurable(discussionsFile, { t: t + 10, discussionId: id, type: 'message', member: 'puntadewa', round: 1, turn: 1, text: msgText, model: 'test-model' });
    appendDurable(discussionsFile, { t: t + 20, discussionId: id, type: 'synthesis', text: 'Keputusan: ' + msgText, model: 'test-model' });
    appendDurable(discussionsFile, { t: t + 30, discussionId: id, type: 'final', status, reason: 'CONSENSUS', tokens: 50 });
  };

  const baseT = 1796400000000;
  // Class A (older): puntadewa critical teguran (2 discussions, 2 proposals) — intentionally earliest so 45 newer proposals come after it!
  seedLegacyDisc('disc_aaaa000000000000000000000001', baseT + 100, {
    caseId: 'case_wk_1111111111111111',
    topic: '[CASE Pengawasan Werkudara] Vonis Kritis Werkudara (puntadewa) — Debat terlalu panjang tanpa batas waktu',
    msgText: 'Pesan asli diskusi puntadewa 1 tidak boleh berubah',
  });
  seedLegacyDisc('disc_aaaa000000000000000000000002', baseT + 200, {
    caseId: 'case_wk_2222222222222222',
    topic: '[CASE Pengawasan Werkudara] Vonis Kritis Werkudara (puntadewa) — Arbitrase belum mengunci tenggat rollback',
    msgText: 'Pesan asli diskusi puntadewa 2 terakhir',
  });

  appendDurable(proposalsFile, {
    proposalId: 'prop_aaaa0000000000000001',
    discussionId: 'disc_aaaa000000000000000000000001',
    caseId: 'case_wk_1111111111111111',
    autonomous: true,
    title: '[CASE Pengawasan Werkudara] Vonis Kritis Werkudara (puntadewa) — Debat terlalu panjang tanpa batas waktu',
    domain: 'Kasus Otonom Core',
    trigger: 'Debat terlalu panjang tanpa batas waktu',
    mission: 'Misi puntadewa 1',
    synthesis: 'Keputusan: Misi puntadewa 1',
    literature: ['[puntadewa] workspace_read (a.md) -> ok'],
    status: 'PENDING_OWNER',
    createdAt: baseT + 130,
    updatedAt: baseT + 130,
  });
  appendDurable(proposalsFile, {
    proposalId: 'prop_aaaa0000000000000002',
    discussionId: 'disc_aaaa000000000000000000000002',
    caseId: 'case_wk_2222222222222222',
    autonomous: true,
    title: '[CASE Pengawasan Werkudara] Vonis Kritis Werkudara (puntadewa) — Arbitrase belum mengunci tenggat rollback',
    domain: 'Kasus Otonom Core',
    trigger: 'Arbitrase belum mengunci tenggat rollback',
    mission: 'Misi puntadewa 2 terbaru',
    synthesis: 'Keputusan: Misi puntadewa 2 terbaru',
    literature: ['[werkudara] workspace_read (b.md) -> ok'],
    status: 'PENDING_OWNER',
    createdAt: baseT + 230,
    updatedAt: baseT + 230,
  });

  // Class B: 42 repeated turn-failure proposals (2x, 3x, 4x) created AFTER Class A (total > 40 proposals!)
  for (let i = 1; i <= 42; i++) {
    const did = 'disc_bbbb' + String(i).padStart(28, '0');
    const cid = 'case_turns_' + String(i).padStart(16, '0');
    const pid = 'prop_bbbb' + String(i).padStart(16, '0');
    const mult = (i % 3) + 2;
    const topic = `[CASE Stabilitas Giliran] Kegagalan Giliran Berulang (${mult}x) — Terjadi ${mult} kegagalan giliran dalam 2 jam terakhir. Pola galat: ERR_${i}.`;
    seedLegacyDisc(did, baseT + 1000 + i * 100, { caseId: cid, topic, msgText: `Pesan turn failure ke-${i}` });
    appendDurable(proposalsFile, {
      proposalId: pid,
      discussionId: did,
      caseId: cid,
      autonomous: true,
      title: topic,
      domain: 'Kasus Otonom Core',
      trigger: topic,
      mission: `Misi turn failure ke-${i}`,
      synthesis: `Keputusan: Misi turn failure ke-${i}`,
      status: 'PENDING_OWNER',
      createdAt: baseT + 1030 + i * 100,
      updatedAt: baseT + 1030 + i * 100,
    });
  }

  // Manual Owner discussion + proposal (must NOT be merged!)
  seedLegacyDisc('disc_cccc000000000000000000000001', baseT + 9000, {
    caseId: null,
    autonomous: false,
    cliSession: ownerSid,
    topic: 'Rancangan Arsitektur Modul Baru Owner',
    msgText: 'Usulan arsitektur manual Owner',
  });
  appendDurable(proposalsFile, {
    proposalId: 'prop_cccc0000000000000001',
    discussionId: 'disc_cccc000000000000000000000001',
    caseId: null,
    autonomous: false,
    title: 'Rancangan Arsitektur Modul Baru Owner',
    domain: 'Pandawa Council',
    trigger: 'Rancangan Arsitektur Modul Baru Owner',
    mission: 'Bangun modul baru Owner',
    synthesis: 'Keputusan: Bangun modul baru Owner',
    status: 'PENDING_OWNER',
    createdAt: baseT + 9030,
    updatedAt: baseT + 9030,
  });

  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: 'Setuju. Keputusan: Lanjutkan konsolidasi.\nDasar utama: Bukti baru masuk ke diskusi lama.\nSisa perbedaan: tidak ada.' } }],
      usage: { prompt_tokens: 20, completion_tokens: 20 },
    }),
  });

  let engine;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 2, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: discussionsFile,
    appendDurable,
    readJsonl,
    activityJournal: journal,
    onDiscussionComplete: (disc, syn) => engine?.createProposalFromDiscussion(disc, syn),
    fetchImpl,
    roleOf: m => ({ label: m, mandate: 'role' }),
  });

  engine = createCouncilEngine({
    activityJournal: journal,
    team,
    proposalsFile,
    projectsFile,
    stateFile,
    appendDurable,
    readJsonl,
  });

  // 1. Out of 45 PENDING_OWNER proposals (2 puntadewa + 42 turn_failures + 1 manual), exactly 3 remain PENDING_OWNER!
  const pending = engine.pendingProposals();
  assert.equal(pending.length, 3, '2 autonomous canonical proposals + 1 manual Owner proposal must remain PENDING_OWNER');

  const canonPuntadewa = pending.find(p => p.proposalId === 'prop_aaaa0000000000000002');
  const canonTurns = pending.find(p => p.proposalId === 'prop_bbbb0000000000000042');
  const manualProp = pending.find(p => p.proposalId === 'prop_cccc0000000000000001');
  assert.ok(canonPuntadewa, 'latest puntadewa proposal is canonical');
  assert.ok(canonTurns, 'latest turn_failures proposal is canonical');
  assert.ok(manualProp, 'manual Owner proposal is untouched');

  assert.equal(canonPuntadewa.occurrenceCount, 2);
  assert.equal(canonPuntadewa.occurrences.length, 2);
  assert.deepEqual(canonPuntadewa.mergedFrom, ['prop_aaaa0000000000000001']);
  assert.equal(canonTurns.occurrenceCount, 42);
  assert.equal(canonTurns.occurrences.length, 42);
  assert.equal(canonTurns.mergedFrom.length, 41);

  // Even though canonPuntadewa had createdAt older than 42 MERGED turn_failures proposals, listProposals() MUST include all 3 PENDING_OWNER proposals!
  const listed = engine.listProposals('owner');
  assert.equal(listed.filter(p => p.status === 'PENDING_OWNER').length, 3, 'older canonical PENDING_OWNER proposals must never be pushed out by MERGED rows');

  // Verify absorbed proposals are MERGED with mergedInto pointer, and ZERO proposals were deleted or auto-approved/rejected!
  const allRowsOnDisk = readJsonl(proposalsFile);
  const byId = new Map();
  for (const r of allRowsOnDisk) byId.set(r.proposalId, { ...(byId.get(r.proposalId) || {}), ...r });
  assert.equal(byId.size, 45, 'zero proposals deleted from storage');
  const mergedRows = [...byId.values()].filter(p => p.status === 'MERGED');
  assert.equal(mergedRows.length, 42, '1 puntadewa + 41 turn_failures absorbed as MERGED');
  assert.equal(byId.get('prop_aaaa0000000000000001').mergedInto, 'prop_aaaa0000000000000002');
  assert.equal(byId.get('prop_bbbb0000000000000001').mergedInto, 'prop_bbbb0000000000000042');
  assert.equal([...byId.values()].filter(p => p.status === 'APPROVED' || p.status === 'REJECTED').length, 0, 'no decision made on behalf of Owner');

  // Verify legacy discussion messages were NOT altered, while signature linkage points to the LAST discussion of each case
  const d1 = team.get('disc_aaaa000000000000000000000001');
  const d2 = team.get('disc_aaaa000000000000000000000002');
  assert.equal(d1.events.find(e => e.type === 'message').text, 'Pesan asli diskusi puntadewa 1 tidak boleh berubah');
  assert.equal(d2.events.find(e => e.type === 'message').text, 'Pesan asli diskusi puntadewa 2 terakhir');
  assert.equal(d1.caseSignature, canonPuntadewa.caseSignature);
  assert.equal(d2.caseSignature, canonPuntadewa.caseSignature);

  // 2. Idempotency check: calling consolidateBacklog() again and booting a second engine writes ZERO bytes!
  const propBytesAfterFirst = fs.statSync(proposalsFile).size;
  const discBytesAfterFirst = fs.statSync(discussionsFile).size;

  const secondPass = engine.consolidateBacklog();
  assert.equal(secondPass.mergedProposals, 0);
  assert.equal(fs.statSync(proposalsFile).size, propBytesAfterFirst, 'second consolidateBacklog() must write zero bytes to proposalsFile');
  assert.equal(fs.statSync(discussionsFile).size, discBytesAfterFirst, 'second consolidateBacklog() must write zero bytes to discussionsFile');

  const teamReloaded = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 2, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: discussionsFile,
    appendDurable,
    readJsonl,
    fetchImpl,
    roleOf: m => ({ label: m, mandate: 'role' }),
  });
  createCouncilEngine({
    activityJournal: journal,
    team: teamReloaded,
    proposalsFile,
    projectsFile,
    stateFile,
    appendDurable,
    readJsonl,
  });
  assert.equal(fs.statSync(proposalsFile).size, propBytesAfterFirst, 'rebooting Core must be idempotent and write zero bytes');
  assert.equal(fs.statSync(discussionsFile).size, discBytesAfterFirst, 'rebooting Core must not append duplicate signature_linked events');

  // 3. A new occurrence of puntadewa's case now reopens disc_aaaa...0002 (the LAST legacy discussion of that case!)
  journal.record({
    t: Date.now(),
    source: 'werkudara',
    actor: 'puntadewa',
    kind: 'teguran',
    summary: 'teg-punta-new',
    status: 'kritis',
    detail: 'Kemunculan baru pasca-konsolidasi pada puntadewa.',
  });
  const tickNew = engine.tickAutonomous();
  assert.equal(tickNew.started, true);
  assert.equal(tickNew.reopened, true);
  assert.equal(tickNew.discussionId, 'disc_aaaa000000000000000000000002', 'must reopen the LAST legacy discussion of puntadewa case');
  await waitForDiscussionSettled(team, tickNew.discussionId);
  assert.equal(engine.pendingProposals().length, 3, 'still 3 pending proposals total');
  assert.equal(engine.pendingProposals().find(p => p.proposalId === 'prop_aaaa0000000000000002').occurrenceCount, 3);
});

test('COUNCIL2-T5: Owner manual discussions are excluded from autonomous dedup and stand as independent new discussions', async () => {
  const dir = mkTmp('damar-council-manual-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: 'Setuju. Keputusan: Eksekusi rencana manual Owner.\nDasar utama: Perintah langsung Owner.\nSisa perbedaan: tidak ada.' } }],
      usage: { prompt_tokens: 15, completion_tokens: 15 },
    }),
  });

  let engine;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 2, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: path.join(dir, 'discussions.jsonl'),
    appendDurable,
    readJsonl,
    activityJournal: journal,
    onDiscussionComplete: (disc, syn) => engine.createProposalFromDiscussion(disc, syn),
    fetchImpl,
    roleOf: m => ({ label: m, mandate: 'role' }),
  });

  engine = createCouncilEngine({
    activityJournal: journal,
    team,
    proposalsFile: path.join(dir, 'council-proposals.jsonl'),
    projectsFile: path.join(dir, 'council-projects.jsonl'),
    stateFile: path.join(dir, 'council-state.json'),
    appendDurable,
    readJsonl,
  });

  const ownerSession = crypto.createHash('sha256').update('owner-cli-1').digest('hex');
  const m1 = team.start({ cliSession: ownerSession, mode: 'debate', topic: 'Evaluasi Arsitektur Pembayaran', members: ['puntadewa', 'janaka'] });
  await waitForDiscussionSettled(team, m1.discussionId);

  // Owner opens a second manual discussion with the exact same topic -> MUST create a distinct new discussion
  const m2 = team.start({ cliSession: ownerSession, mode: 'debate', topic: 'Evaluasi Arsitektur Pembayaran', members: ['puntadewa', 'janaka'] });
  await waitForDiscussionSettled(team, m2.discussionId);

  assert.notEqual(m1.discussionId, m2.discussionId, 'Owner manual discussions must stand as separate new discussions');
  assert.equal(team.list(ownerSession).length, 2);
  assert.equal(engine.pendingProposals().length, 2, 'manual Owner discussions are excluded from autonomous case dedup');

  // Owner manually invoking startFromCase with autonomous: false also opens a fresh discussion if requested by Owner
  journal.record({ source: 'werkudara', actor: 'janaka', kind: 'teguran', summary: 'teg-jan-1', status: 'kritis', detail: 'Teguran kritis janaka 1' });
  const autoRes = engine.tickAutonomous();
  await waitForDiscussionSettled(team, autoRes.discussionId);

  const cases = engine.collectCases();
  const manualFromCase = engine.startFromCase(cases[0].id, { autonomous: false, cliSession: ownerSession });
  await waitForDiscussionSettled(team, manualFromCase.discussion.discussionId);
  assert.notEqual(manualFromCase.discussion.discussionId, autoRes.discussionId, 'manual Owner case discussion stands independently when autonomous=false');
});

test('COUNCIL2-T6: In-flight occurrence absorption, HTTP /api/r9/pandawa/proposals projection, and MERGED proposal decision guard', async () => {
  const dir = mkTmp('damar-council-inflight-');
  const projectDir = mkTmp('damar-council-proj-');
  const proposalsFile = path.join(dir, 'council-proposals.jsonl');
  const projectsFile = path.join(dir, 'council-projects.jsonl');
  const discussionsFile = path.join(dir, 'discussions.jsonl');
  const stateFile = path.join(dir, 'council-state.json');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });

  // Seed 2 duplicate proposals so one becomes MERGED and one becomes canonical PENDING_OWNER
  appendDurable(proposalsFile, {
    proposalId: 'prop_1111111111111111',
    discussionId: 'disc_11111111111111111111111111111111',
    caseId: 'case_wk_aaaaaaaaaaaaaaaa',
    autonomous: true,
    title: '[CASE Pengawasan Werkudara] Vonis Kritis Werkudara (nakula) — Kejadian lama',
    domain: 'Kasus Otonom Core',
    trigger: 'Kejadian lama',
    mission: 'Misi lama',
    synthesis: 'Keputusan: Misi lama',
    status: 'PENDING_OWNER',
    createdAt: 1796500000100,
    updatedAt: 1796500000100,
  });
  appendDurable(proposalsFile, {
    proposalId: 'prop_2222222222222222',
    discussionId: 'disc_22222222222222222222222222222222',
    caseId: 'case_wk_bbbbbbbbbbbbbbbb',
    autonomous: true,
    title: '[CASE Pengawasan Werkudara] Vonis Kritis Werkudara (nakula) — Kejadian terbaru',
    domain: 'Kasus Otonom Core',
    trigger: 'Kejadian terbaru',
    mission: 'Misi terbaru',
    synthesis: 'Keputusan: Misi terbaru',
    status: 'PENDING_OWNER',
    createdAt: 1796500000500,
    updatedAt: 1796500000500,
  });

  let releaseFirstReply;
  const firstReplyGate = new Promise(resolve => { releaseFirstReply = resolve; });
  let callIdx = 0;
  const fetchImpl = async () => {
    callIdx++;
    if (callIdx === 1) await firstReplyGate;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'Setuju. Keputusan: Satukan metrik Nakula.\nDasar utama: Dua kemunculan tercatat.\nSisa perbedaan: tidak ada.' } }],
        usage: { prompt_tokens: 15, completion_tokens: 15 },
      }),
    };
  };

  let engine;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 2, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: discussionsFile,
    appendDurable,
    readJsonl,
    activityJournal: journal,
    onDiscussionComplete: (disc, syn) => engine?.createProposalFromDiscussion(disc, syn),
    fetchImpl,
    roleOf: m => ({ label: m, mandate: 'role' }),
  });

  engine = createCouncilEngine({
    activityJournal: journal,
    team,
    proposalsFile,
    projectsFile,
    stateFile,
    appendDurable,
    readJsonl,
  });

  // Guard: deciding an absorbed MERGED proposal must fail 409 PROPOSAL_MERGED pointing to canonical
  assert.throws(
    () => engine.decideProposal('prop_1111111111111111', { decision: 'approve', projectKind: 'new', targetDir: projectDir }),
    err => err.message === 'PROPOSAL_MERGED' && err.status === 409 && err.mergedInto === 'prop_2222222222222222'
  );

  // HTTP GET /api/r9/pandawa/proposals returns canonical pending for both owner and requester (redacted)
  let httpOut = null;
  await engine.handle(
    { method: 'GET' },
    {},
    new URL('http://127.0.0.1:29623/api/r9/pandawa/proposals'),
    { who: 'requester', json: (code, body) => { httpOut = { code, body }; }, body: async () => ({}) }
  );
  assert.equal(httpOut.code, 200);
  assert.equal(httpOut.body.data.pending.length, 1);
  assert.equal(httpOut.body.data.pending[0].proposalId, 'prop_2222222222222222');
  assert.equal(httpOut.body.data.pending[0].occurrenceCount, 2);
  assert.equal(httpOut.body.data.pending[0].occurrences, undefined, 'requester view must stay redacted');

  // In-flight test: start autonomous discussion for sadewa, then inject 2nd occurrence while still RUNNING
  journal.record({ t: Date.now() - 2000, source: 'werkudara', actor: 'sadewa', kind: 'teguran', summary: 'teg-sad-1', status: 'kritis', detail: 'Inflight kejadian 1' });
  const c1 = engine.collectCases().find(c => c.actor === 'sadewa');
  const start1 = engine.startFromCase(c1.id, { autonomous: true });
  assert.equal(start1.reopened, false);
  assert.equal(team.get(start1.discussion.discussionId).state, 'RUNNING');

  journal.record({ t: Date.now(), source: 'werkudara', actor: 'sadewa', kind: 'teguran', summary: 'teg-sad-2', status: 'kritis', detail: 'Inflight kejadian 2 saat masih berjalan' });
  const c2 = engine.collectCases().find(c => c.actor === 'sadewa' && !c.discussed);
  const start2 = engine.startFromCase(c2.id, { autonomous: true });
  assert.equal(start2.reopened, true);
  assert.equal(start2.discussion.discussionId, start1.discussion.discussionId);

  releaseFirstReply();
  const settled = await waitForDiscussionSettled(team, start1.discussion.discussionId);
  assert.equal(settled.state, 'COMPLETED');
  assert.equal(settled.occurrenceCount, 2);
  assert.equal(team.list().length, 1);
});

test('COUNCIL2-T7: Cross-session durability — profile-scoped discussions survive fresh Core session rotation and backfill legacy session discussions without losing transcripts or spawning duplicate discussions', async () => {
  const root = mkTmp('damar-council-cross-session-');
  const profileDir = path.join(root, 'profile');
  const sessionsDir = path.join(root, 'sessions');
  const sess1 = path.join(sessionsDir, 'core-20261207-100000');
  const sess2 = path.join(sessionsDir, 'core-20261207-120000');
  const sess3 = path.join(sessionsDir, 'core-20261207-140000');
  for (const d of [profileDir, sess1, sess2, sess3]) fs.mkdirSync(d, { recursive: true });

  const autoSid = councilMod.AUTONOMOUS_SESSION_ID;
  // Seed legacy per-session discussions across sess1 and sess2 (simulating session rotation where sess2 missed sess1's ledger!)
  const discPuntadewa = 'disc_1111000000000000000000000001';
  const discWerkudara = 'disc_2222000000000000000000000002';
  appendDurable(path.join(sess1, 'discussions.jsonl'), {
    t: 1796600001000,
    discussionId: discPuntadewa,
    type: 'started',
    cliSession: autoSid,
    mode: 'debate',
    topic: '[CASE Pengawasan Werkudara] Vonis Kritis Werkudara (puntadewa) — Kejadian sesi 1',
    members: ['puntadewa', 'werkudara'],
    maxRounds: 2,
    caseId: 'case_wk_sess1punta',
    autonomous: true,
  });
  appendDurable(path.join(sess1, 'discussions.jsonl'), {
    t: 1796600001010,
    discussionId: discPuntadewa,
    type: 'message',
    member: 'puntadewa',
    round: 1,
    turn: 1,
    text: 'Transkrip asli sesi 1 puntadewa yang wajib tetap utuh lintas sesi [Sumber: council-engine.cjs#L100].',
    model: 'test-model',
  });
  appendDurable(path.join(sess1, 'discussions.jsonl'), {
    t: 1796600001020,
    discussionId: discPuntadewa,
    type: 'synthesis',
    text: 'Keputusan: Kunci batas waktu arbitrase sesi 1.\nDasar utama: Bukti sesi 1.\nSisa perbedaan: tidak ada.',
    model: 'test-model',
  });
  appendDurable(path.join(sess1, 'discussions.jsonl'), {
    t: 1796600001030,
    discussionId: discPuntadewa,
    type: 'final',
    status: 'COMPLETED',
    reason: 'CONSENSUS',
    tokens: 40,
  });

  // sess2 had a separate discussion (without sess1's file copied!)
  appendDurable(path.join(sess2, 'discussions.jsonl'), {
    t: 1796610002000,
    discussionId: discWerkudara,
    type: 'started',
    cliSession: autoSid,
    mode: 'debate',
    topic: '[CASE Pengawasan Werkudara] Vonis Kritis Werkudara (werkudara) — Kejadian sesi 2',
    members: ['puntadewa', 'werkudara'],
    maxRounds: 2,
    caseId: 'case_wk_sess2wk',
    autonomous: true,
  });
  appendDurable(path.join(sess2, 'discussions.jsonl'), {
    t: 1796610002010,
    discussionId: discWerkudara,
    type: 'message',
    member: 'werkudara',
    round: 1,
    turn: 1,
    text: 'Transkrip asli sesi 2 werkudara [Sumber: pandawa-team.cjs#L200].',
    model: 'test-model',
  });
  appendDurable(path.join(sess2, 'discussions.jsonl'), {
    t: 1796610002020,
    discussionId: discWerkudara,
    type: 'synthesis',
    text: 'Keputusan: Perkuat patroli sesi 2.\nDasar utama: Bukti sesi 2.\nSisa perbedaan: tidak ada.',
    model: 'test-model',
  });
  appendDurable(path.join(sess2, 'discussions.jsonl'), {
    t: 1796610002030,
    discussionId: discWerkudara,
    type: 'final',
    status: 'COMPLETED',
    reason: 'CONSENSUS',
    tokens: 45,
  });

  const profileDiscussionsFile = path.join(profileDir, 'discussions.jsonl');
  const proposalsFile = path.join(profileDir, 'council-proposals.jsonl');
  const projectsFile = path.join(profileDir, 'council-projects.jsonl');
  const stateFile = path.join(profileDir, 'council-state.json');
  const journal = createActivityJournal({ file: path.join(profileDir, 'activity.jsonl'), appendDurable, readJsonl });

  const capturedPrompts = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    capturedPrompts.push(body.messages);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: 'Menanggapi klaim lawan sebelumnya dengan bukti [Sumber: council-engine.cjs#L120]. PUTUSAN: KONVERGEN\nKeputusan: Perbarui strategi lintas sesi.\nDasar utama: Riwayat sesi 1 terbaca penuh.\nSisa perbedaan: tidak ada.',
          },
        }],
        usage: { prompt_tokens: 25, completion_tokens: 25 },
      }),
    };
  };

  // Boot Core in brand-new sess3 using profile-scoped file + legacyFiles discovery across sessionsDir!
  const legacySessionFiles = fs.readdirSync(sessionsDir)
    .sort()
    .map(name => path.join(sessionsDir, name, 'discussions.jsonl'));

  let engine;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 2, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: profileDiscussionsFile,
    legacyFiles: [...legacySessionFiles, path.join(sess3, 'discussions.jsonl')],
    appendDurable,
    readJsonl,
    activityJournal: journal,
    onDiscussionComplete: (disc, syn) => engine?.createProposalFromDiscussion(disc, syn),
    fetchImpl,
    roleOf: m => ({ label: m === 'damar' ? 'DAMAR (Ketua & Penentu Keputusan)' : m, mandate: 'role' }),
  });

  engine = createCouncilEngine({
    activityJournal: journal,
    team,
    proposalsFile,
    projectsFile,
    stateFile,
    appendDurable,
    readJsonl,
  });

  // Both legacy sessions' discussions MUST be recovered in profileDiscussionsFile with exact original transcripts!
  assert.equal(team.listAll().length, 2, 'discussions from both prior sessions must be consolidated into profile store');
  assert.equal(
    team.get(discPuntadewa).events.find(e => e.type === 'message').text,
    'Transkrip asli sesi 1 puntadewa yang wajib tetap utuh lintas sesi [Sumber: council-engine.cjs#L100].'
  );

  // Trigger a new occurrence for puntadewa in sess3 -> MUST reopen discPuntadewa from sess1 (NOT create a 3rd discussion!)
  journal.record({
    t: Date.now(),
    source: 'werkudara',
    actor: 'puntadewa',
    kind: 'teguran',
    summary: 'teg-punta-sess3',
    status: 'kritis',
    detail: 'Kemunculan baru di sesi 3 sesudah rotasi sesi Core.',
  });

  const tick = engine.tickAutonomous();
  assert.equal(tick.started, true);
  assert.equal(tick.reopened, true, 'must reopen legacy session 1 discussion across session rotation');
  assert.equal(tick.discussionId, discPuntadewa);

  const settled = await waitForDiscussionSettled(team, tick.discussionId);
  assert.equal(settled.state, 'COMPLETED');
  assert.equal(settled.occurrenceCount, 2);
  assert.equal(team.listAll().length, 2, 'zero new duplicate discussions created');
  assert.ok(
    capturedPrompts.some(msgs => String(msgs[1]?.content || '').includes('Transkrip asli sesi 1 puntadewa')),
    'reopened deliberation in session 3 must receive session 1 transcript history'
  );

  // Idempotency: booting another new session sess4 with the same legacyFiles does NOT duplicate imported rows
  const sizeBeforeReboot = fs.statSync(profileDiscussionsFile).size;
  createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 2, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: profileDiscussionsFile,
    legacyFiles: legacySessionFiles,
    appendDurable,
    readJsonl,
    fetchImpl,
  });
  assert.equal(fs.statSync(profileDiscussionsFile).size, sizeBeforeReboot, 'legacy backfill must be 100% idempotent on subsequent boots');
});


