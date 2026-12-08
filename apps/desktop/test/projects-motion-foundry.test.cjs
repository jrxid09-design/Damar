'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mappers = require('../src/presence/renderer/modules/module-mappers.js');
const foundry3dPath = path.resolve(__dirname, '../src/presence/renderer/modules/damar_project_3d.html');

function maxPoseDeltaAcrossTime(sampleFn, mode, times, pickValues) {
  const samples = times.map((t) => pickValues(sampleFn(mode, t, 0)));
  let maxDelta = 0;
  for (let i = 1; i < samples.length; i++) {
    for (let k = 0; k < samples[i].length; k++) {
      maxDelta = Math.max(maxDelta, Math.abs(samples[i][k] - samples[0][k]));
    }
  }
  return maxDelta;
}

test('deriveFoundryMotion: missing, disconnected, or idle Core truth keeps all characters calm idle and disconnected workers off/dimmed', () => {
  assert.equal(typeof mappers.deriveFoundryMotion, 'function');

  // 1. Completely missing data -> honest idle / off
  const missing = mappers.deriveFoundryMotion(null);
  assert.equal(missing.damar.mode, 'idle');
  assert.equal(missing.damar.seated, true);
  assert.equal(missing.damar.loops, false);
  for (const id of ['puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa']) {
    assert.equal(missing.pandawa[id].mode, 'idle', `Expected ${id} to default to idle when state is missing`);
    assert.equal(missing.pandawa[id].loops, false);
  }
  for (const wid of ['claudecode', 'codex', 'antigravity', 'opencode', 'hermes']) {
    assert.equal(missing.workers[wid].mode, 'off', `Expected ${wid} to default to off when state is missing`);
    assert.equal(missing.workers[wid].dimmed, true);
    assert.equal(missing.workers[wid].loops, false);
  }

  // 2. Connected Core with zero active turns, zero discussions, no cyber patrol loop, 1 idle worker + 4 off workers
  const idleTruth = {
    status: 'CONNECTED',
    presence: { state: 'READY', activity: { activeTurns: 0 }, pendingPermissions: 0, asOf: '2026-12-07T04:00:00.000Z' },
    cyber: { modePatroli: 'atas-permintaan' },
    projectsLive: {
      source: 'core',
      execMode: 'build',
      projects: [],
      pendingProposals: [],
      discussions: [],
      werkudaraActivity: [],
      mcpWorkers: {
        available: true,
        endpoint: 'http://127.0.0.1:29623/mcp',
        sessions: [{ sessionId: 'sess_claude_idle', harness: 'claude-code', clientName: 'claude-code', state: 'idle' }],
        delegations: [],
        notifications: [],
      },
    },
  };
  const mapped = mappers.mapProjects(idleTruth, Date.parse('2026-12-07T04:00:02.000Z'));
  const motion = mappers.deriveFoundryMotion(mapped);

  assert.equal(motion.damar.mode, 'idle');
  assert.equal(motion.damar.seated, true);
  assert.equal(motion.damar.loops, false);

  for (const id of ['puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa']) {
    assert.equal(motion.pandawa[id].mode, 'idle', `Expected ${id} to stay idle when not patrolling, discussing, or running a task`);
    assert.equal(motion.pandawa[id].loops, false);
  }

  assert.equal(motion.workers.claudecode.mode, 'idle');
  assert.equal(motion.workers.claudecode.dimmed, false);
  assert.equal(motion.workers.claudecode.loops, false);
  assert.equal(motion.workers.codex.mode, 'off');
  assert.equal(motion.workers.codex.dimmed, true);
});

test('deriveFoundryMotion: running Council discussion drives speaker speaking motion, peers active responding/channeling, and Damar leading toward speaker', () => {
  const now = Date.parse('2026-12-07T04:10:00.000Z');
  const truth = {
    status: 'CONNECTED',
    presence: { state: 'READY', activity: { activeTurns: 0 }, pendingPermissions: 0, asOf: '2026-12-07T04:09:58.000Z' },
    cyber: { modePatroli: 'berkala' },
    projectsLive: {
      source: 'core',
      execMode: 'build',
      projects: [],
      pendingProposals: [],
      discussions: [
        {
          discussionId: 'disc_live_01',
          topic: 'Sinkronisasi Arsitektur Foundry',
          state: 'RUNNING',
          round: 2,
          maxRounds: 3,
          events: [
            { type: 'message', member: 'puntadewa', summary: 'Pastikan kontrak state jujur.', round: 2, t: '2026-12-07T04:09:50.000Z' },
            { type: 'message', member: 'janaka', summary: 'Rig 27-bone siap menerima state diskusi.', round: 2, t: '2026-12-07T04:09:56.000Z' },
          ],
        },
      ],
      werkudaraActivity: [],
      mcpWorkers: { available: true, sessions: [], delegations: [], notifications: [] },
    },
  };

  const mapped = mappers.mapProjects(truth, now);
  const motion = mappers.deriveFoundryMotion(mapped);

  // Janaka is latest speaker -> council_speaking facing Damar
  assert.equal(motion.speakingActorId, 'janaka');
  assert.equal(motion.pandawa.janaka.mode, 'council_speaking');
  assert.equal(motion.pandawa.janaka.station, 'council_ring');
  assert.equal(motion.pandawa.janaka.facingTarget, 'damar');
  assert.equal(motion.pandawa.janaka.loops, true);

  // When Chair Damar speaks (chair_challenge / chair_return), latestSpeaker is 'damar', Damar speaks & gestures toward the addressed member/center, and all 5 Pandawa listen actively
  const chairTruth = {
    ...truth,
    projectsLive: {
      ...truth.projectsLive,
      discussions: [
        {
          discussionId: 'disc_live_02',
          topic: 'Tantangan Ketua Damar',
          state: 'RUNNING',
          round: 2,
          maxRounds: 3,
          events: [
            { type: 'message', member: 'janaka', summary: 'Klaim awal arsitektur.', round: 1, t: '2026-12-07T04:09:50.000Z' },
            { type: 'chair_challenge', member: 'damar', text: 'Janaka, buktikan klaimmu dengan berkas nyata.', round: 2, t: '2026-12-07T04:09:58.000Z' },
          ],
        },
      ],
    },
  };
  const chairMapped = mappers.mapProjects(chairTruth, now);
  const chairMotion = mappers.deriveFoundryMotion(chairMapped);
  assert.equal(chairMapped.pandawaStates.damar.speaking, true, 'Damar chair_challenge must mark Damar as speaking');
  assert.equal(chairMotion.speakingActorId, 'damar');
  assert.equal(chairMotion.damar.mode, 'lead_discussion');
  assert.equal(chairMotion.damar.speaking, true);
  assert.equal(chairMotion.pandawa.janaka.mode, 'council_listening');
  assert.equal(chairMotion.pandawa.janaka.attentionTarget, 'damar');

  // Autonomous out-of-order interjection (COUNCIL3) makes the interjecting member the active speaker, facing the interrupted targetMember (or Damar)
  const interjTruth = {
    ...truth,
    projectsLive: {
      ...truth.projectsLive,
      discussions: [
        {
          discussionId: 'disc_live_03',
          topic: 'Selaan Otonom Sadewa',
          state: 'RUNNING',
          round: 2,
          maxRounds: 3,
          events: [
            { type: 'message', member: 'nakula', text: 'Distribusi latensi normal.', round: 2, t: '2026-12-07T04:09:52.000Z' },
            { type: 'interjection', turnKind: 'interjection', member: 'sadewa', targetMember: 'nakula', text: 'Selaan: berkas log menunjukkan outlier 99p!', round: 2, t: '2026-12-07T04:09:59.000Z' },
          ],
        },
      ],
    },
  };
  const interjMapped = mappers.mapProjects(interjTruth, now);
  const interjMotion = mappers.deriveFoundryMotion(interjMapped);
  assert.equal(interjMotion.speakingActorId, 'sadewa');
  assert.equal(interjMotion.pandawa.sadewa.mode, 'council_speaking');
  assert.equal(interjMotion.damar.facingTarget, 'pandawa:sadewa');

  // Other Pandawa members (including Werkudara during discussion!) -> council_listening at council_ring channeling energy
  for (const peerId of ['puntadewa', 'werkudara', 'nakula', 'sadewa']) {
    assert.equal(motion.pandawa[peerId].mode, 'council_listening', `Expected ${peerId} to actively participate in Council discussion`);
    assert.equal(motion.pandawa[peerId].station, 'council_ring');
    assert.equal(motion.pandawa[peerId].facingTarget, 'forge');
    assert.equal(motion.pandawa[peerId].channelEnergy, true);
    assert.equal(motion.pandawa[peerId].loops, true);
  }

  // Damar -> lead_discussion standing on Sovereign Dais facing Janaka (the current speaker)
  assert.equal(motion.damar.mode, 'lead_discussion');
  assert.equal(motion.damar.seated, false);
  assert.equal(motion.damar.station, 'throne_dais');
  assert.equal(motion.damar.addressedActorId, 'janaka');
  assert.equal(motion.damar.facingTarget, 'pandawa:janaka');
  assert.equal(motion.damar.channelEnergy, true);
  assert.equal(motion.damar.loops, true);
});

test('deriveFoundryMotion: active worker delegation drives Damar toward worker dock and worker working motion; memberRun drives Pandawa work at post', () => {
  const now = Date.parse('2026-12-07T04:15:00.000Z');
  const truth = {
    status: 'CONNECTED',
    presence: { state: 'READY', activity: { activeTurns: 1 }, pendingPermissions: 0, asOf: '2026-12-07T04:14:59.000Z' },
    missionsLive: {
      active: [{ worker: 'nakula', phase: 'RUNNING', task: 'Riset skema memori' }],
    },
    projectsLive: {
      source: 'core',
      execMode: 'build',
      projects: [],
      pendingProposals: [],
      discussions: [],
      werkudaraActivity: [],
      mcpWorkers: {
        available: true,
        sessions: [
          { sessionId: 'sess_agy_1', harness: 'antigravity', clientName: 'agy', state: 'running' },
          { sessionId: 'sess_codex_1', harness: 'codex', clientName: 'codex-cli', state: 'idle' },
        ],
        delegations: [
          { id: 'del_99', sessionId: 'sess_agy_1', harness: 'antigravity', state: 'running', task: 'Implement Foundry motion rig' },
        ],
        notifications: [],
      },
    },
  };

  const mapped = mappers.mapProjects(truth, now);
  const motion = mappers.deriveFoundryMotion(mapped);

  // Damar faces & gestures at Antigravity dock while delegation is active
  assert.equal(motion.damar.mode, 'delegate_worker');
  assert.equal(motion.damar.seated, false);
  assert.equal(motion.damar.station, 'worker_dock');
  assert.equal(motion.damar.targetWorkerId, 'antigravity');
  assert.equal(motion.damar.facingTarget, 'worker:antigravity');
  assert.equal(motion.damar.loops, true);

  // Antigravity dock works; Codex is connected-idle; Hermes is off/dimmed
  assert.equal(motion.workers.antigravity.mode, 'working');
  assert.equal(motion.workers.antigravity.loops, true);
  assert.equal(motion.workers.antigravity.dimmed, false);
  assert.equal(motion.workers.codex.mode, 'idle');
  assert.equal(motion.workers.codex.loops, false);
  assert.equal(motion.workers.codex.dimmed, false);
  assert.equal(motion.workers.hermes.mode, 'off');
  assert.equal(motion.workers.hermes.dimmed, true);

  // Nakula has an active Core memberRun (no Council discussion) -> works at his alcove post; Janaka stays idle
  assert.equal(motion.pandawa.nakula.mode, 'work_station');
  assert.equal(motion.pandawa.nakula.station, 'alcove');
  assert.equal(motion.pandawa.nakula.loops, true);
  assert.equal(motion.pandawa.janaka.mode, 'idle');
  assert.equal(motion.pandawa.janaka.loops, false);

  // Turn processing without worker delegation -> Damar processes turn on Sovereign Dais facing Forge
  const turnOnlyTruth = {
    ...truth,
    projectsLive: {
      ...truth.projectsLive,
      mcpWorkers: { available: true, sessions: [], delegations: [], notifications: [] },
    },
  };
  const turnMotion = mappers.deriveFoundryMotion(mappers.mapProjects(turnOnlyTruth, now));
  assert.equal(turnMotion.damar.mode, 'process_turn');
  assert.equal(turnMotion.damar.seated, false);
  assert.equal(turnMotion.damar.station, 'throne_dais');
  assert.equal(turnMotion.damar.facingTarget, 'forge');
  assert.equal(turnMotion.damar.loops, true);
});

test('Werkudara patrol & createWerkudaraAlertTracker: walks patrol route in cyber patrol mode, adopts brief alert stance on new teguran/telaah, then returns to prior state', () => {
  assert.equal(typeof mappers.createWerkudaraAlertTracker, 'function');
  const tracker = mappers.createWerkudaraAlertTracker({ alertDurationMs: 3200, freshBootWindowMs: 8000 });

  const t0 = Date.parse('2026-12-07T04:20:00.000Z');
  const oldRow = {
    t: t0 - 120_000,
    source: 'werkudara',
    rawActor: 'werkudara',
    actor: 'Werkudara',
    kind: 'review',
    status: 'OK',
    msg: '12 baris dinilai, 0 teguran',
    ttyLine: '[11:18:00] werkudara/werkudara review [OK] :: 12 baris dinilai',
  };

  // Initial load with historical row >8s old does NOT fabricate an alert; cyber modePatroli='berkala' puts Werkudara on patrol
  const baseTruth = {
    status: 'CONNECTED',
    presence: { state: 'READY', activity: { activeTurns: 0 }, pendingPermissions: 0, asOf: new Date(t0).toISOString() },
    cyber: { modePatroli: 'berkala' },
    projectsLive: {
      source: 'core',
      execMode: 'build',
      projects: [],
      pendingProposals: [],
      discussions: [],
      werkudaraActivity: [oldRow],
      mcpWorkers: { available: true, sessions: [], delegations: [], notifications: [] },
    },
  };

  const mapped0 = mappers.mapProjects(baseTruth, t0);
  const obs0 = tracker.observe(mapped0.werkudaraLogsChrono, t0);
  assert.equal(obs0.alertActive, false);

  const motion0 = mappers.deriveFoundryMotion(mapped0, obs0);
  assert.equal(motion0.pandawa.werkudara.mode, 'patrol');
  assert.equal(motion0.pandawa.werkudara.station, 'patrol_route');
  assert.equal(motion0.pandawa.werkudara.loops, true);

  // Non-Werkudara journal row (e.g., MCP log) must NOT trigger Werkudara alert stance
  const t1 = t0 + 4000;
  const mcpRow = {
    t: t1,
    source: 'mcp',
    rawActor: 'codex',
    kind: 'delegation',
    status: 'OK',
    summary: 'Selesai baca berkas',
  };
  const mapped1 = mappers.mapProjects({
    ...baseTruth,
    projectsLive: { ...baseTruth.projectsLive, werkudaraActivity: [oldRow, mcpRow] },
  }, t1);
  const obs1 = tracker.observe(mapped1.werkudaraLogsChrono, t1);
  assert.equal(obs1.alertActive, false);

  // Genuine new Werkudara teguran row arrives -> triggers brief alert_stance!
  const t2 = t0 + 8000;
  const teguranRow = {
    t: t2,
    source: 'werkudara',
    actor: 'janaka',
    kind: 'teguran',
    status: 'teguran',
    summary: 'teg-1',
    detail: 'Fokuskan perubahan pada lapisan gerak tanpa mengubah kontrak jembatan.',
  };
  const mapped2 = mappers.mapProjects({
    ...baseTruth,
    projectsLive: { ...baseTruth.projectsLive, werkudaraActivity: [oldRow, mcpRow, teguranRow] },
  }, t2);
  const obs2 = tracker.observe(mapped2.werkudaraLogsChrono, t2);
  assert.equal(obs2.alertActive, true);

  const motionAlert = mappers.deriveFoundryMotion(mapped2, obs2);
  assert.equal(motionAlert.pandawa.werkudara.mode, 'alert_stance');
  assert.equal(motionAlert.pandawa.werkudara.baseMode, 'patrol');
  assert.equal(motionAlert.pandawa.werkudara.alertActive, true);
  assert.equal(motionAlert.pandawa.werkudara.loops, true);

  // After alert window elapses (no new rows), Werkudara automatically resumes his underlying patrol state!
  const t3 = t2 + 3500;
  const obs3 = tracker.observe(mapped2.werkudaraLogsChrono, t3);
  assert.equal(obs3.alertActive, false);
  const motionResumed = mappers.deriveFoundryMotion(mapped2, obs3);
  assert.equal(motionResumed.pandawa.werkudara.mode, 'patrol');
  assert.equal(motionResumed.pandawa.werkudara.alertActive, false);
});

test('lerpAngleShortest & cyclic pose samplers: smooth shortest-arc angle lerp, non-freezing active cycles at arbitrary durations, calm idle, still OFF workers', () => {
  assert.equal(typeof mappers.lerpAngleShortest, 'function');
  assert.equal(typeof mappers.sampleHeroMotionPose, 'function');
  assert.equal(typeof mappers.sampleWorkerMotionPose, 'function');

  // Shortest arc across +/- PI boundary (e.g. +3.05 rad to -3.05 rad is +0.183 rad across PI, NEVER -6.10 rad spin!)
  const nextAng = mappers.lerpAngleShortest(3.05, -3.05, 0.25);
  assert.ok(nextAng > 3.05 && nextAng < 3.15, `Expected shortest arc step past +3.05 toward PI, got ${nextAng}`);

  // Every active hero mode continues cycling at t = 60s..62s (never decays to a frozen statue!)
  const lateWindow = [60.0, 60.22, 60.47, 60.81, 61.15];
  const heroChannels = (p) => [
    p.upperArmL[0], p.upperArmR[0], p.foreArmL[0], p.foreArmR[0],
    p.handL[0], p.handR[0], p.spine[0], p.head[1],
  ];
  for (const activeMode of ['lead_discussion', 'process_turn', 'delegate_worker', 'council_speaking', 'council_listening', 'work_station', 'alert_stance']) {
    const delta = maxPoseDeltaAcrossTime(mappers.sampleHeroMotionPose, activeMode, lateWindow, heroChannels);
    assert.ok(delta > 0.08, `Active hero mode "${activeMode}" must keep moving continuously at t=60s (got max delta ${delta})`);
  }

  // Idle hero arms stay relaxed near sides (never raised into working/speaking poses)
  const idlePose = mappers.sampleHeroMotionPose('idle', 12.4, 0);
  assert.ok(Math.abs(idlePose.upperArmR[0]) < 0.15, `Idle right upper arm pitch must stay relaxed, got ${idlePose.upperArmR[0]}`);
  assert.ok(Math.abs(idlePose.upperArmL[0]) < 0.15, `Idle left upper arm pitch must stay relaxed, got ${idlePose.upperArmL[0]}`);

  // Worker OFF is completely still & dimmed; IDLE has subtle hover without typing; WORKING types continuously even at t=60s
  const offWorkerDelta = maxPoseDeltaAcrossTime(
    mappers.sampleWorkerMotionPose,
    'off',
    lateWindow,
    (w) => [w.droidY, w.droidRotX, w.droidRotY, w.armL[0], w.armR[0], w.foreArmL[0], w.foreArmR[0]]
  );
  assert.equal(offWorkerDelta, 0, 'OFF worker must remain completely still (honest powered-down state)');
  assert.ok(mappers.sampleWorkerMotionPose('off', 60, 0).emissiveScale <= 0.12, 'OFF worker must be dimmed');

  const idleWorkerArmDelta = maxPoseDeltaAcrossTime(
    mappers.sampleWorkerMotionPose,
    'idle',
    lateWindow,
    (w) => [w.armL[0], w.armR[0], w.foreArmL[0], w.foreArmR[0]]
  );
  const workingWorkerArmDelta = maxPoseDeltaAcrossTime(
    mappers.sampleWorkerMotionPose,
    'working',
    lateWindow,
    (w) => [w.armL[0], w.armR[0], w.foreArmL[0], w.foreArmR[0]]
  );
  assert.equal(idleWorkerArmDelta, 0, 'Connected-idle worker must not perform fake typing arm motion');
  assert.ok(workingWorkerArmDelta > 0.25, `Working worker must continuously animate typing/terminal operation (got ${workingWorkerArmDelta})`);
});

test('Foundry 3D HTML: wires deriveFoundryMotion & Werkudara alert tracker without inventing choreography timers or breaking PROJECTS2 screen captures', () => {
  const f3dHtml = fs.readFileSync(foundry3dPath, 'utf8');
  const scripts = [...f3dHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new Function(scripts[0][1]), 'Foundry 3D inline script must parse cleanly');

  // Motion layer wired to mapper helpers + shortest-arc angle lerp preserved
  assert.ok(f3dHtml.includes('deriveFoundryMotion'), 'Foundry 3D must drive character motion via deriveFoundryMotion');
  assert.ok(f3dHtml.includes('createWerkudaraAlertTracker'), 'Foundry 3D must track Werkudara teguran/telaah alerts via createWerkudaraAlertTracker');
  assert.ok(f3dHtml.includes('sampleHeroMotionPose'), 'Foundry 3D must use cyclic sampleHeroMotionPose for active/idle hero states');
  assert.ok(f3dHtml.includes('sampleWorkerMotionPose'), 'Foundry 3D must use sampleWorkerMotionPose for worker dock states');
  assert.ok(f3dHtml.includes('lerpAngle'), 'Foundry 3D must preserve smooth shortest-arc angle interpolation');

  // Verify simRunning pause gate freezes character/worker kinematics cleanly when user clicks JEDA
  assert.ok(/if\s*\(\s*!state\.simRunning\s*\)/.test(f3dHtml), 'Foundry 3D animate loop must respect state.simRunning pause gate for kinematics');

  // Zero autonomous fake-activity choreography timers
  assert.ok(!f3dHtml.includes('runAutonomousChoreography'), 'Foundry 3D must not contain autonomous fake choreography timers');

  // PROJECTS2 screen-capture loop & fallback intact
  assert.ok(f3dHtml.includes('startFoundryCaptureLoop'), 'PROJECTS2 capture loop must remain intact');
  assert.ok(f3dHtml.includes('drawCapturedFrameToMonitor'), 'PROJECTS2 captured frame renderer must remain intact');
});
