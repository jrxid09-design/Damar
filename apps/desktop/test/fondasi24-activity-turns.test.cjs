'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createAgentTurns } = require('../src/core-host/agent-turns.cjs');
const { project } = require('../src/presence/projection.cjs');

test('Fondasi24 WS3: giliran chat yang berjalan menaikkan activeTurns dan memancarkan event langkah tool ke proyeksi activity', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws3-activity-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  let releaseTurn = null;
  const turnGate = new Promise((resolve) => { releaseTurn = resolve; });
  let sawRunningSnapshot = null;

  const aiRuntime = {
    stream: async function* () {
      yield { toolCalls: [{ name: 'workspace_read' }] };
      yield { toolCalls: [{ name: 'damarSkills__agents_status' }] };
      await turnGate;
      yield { delta: 'Selesai memeriksa berkas dan status agen.' };
    },
  };

  const turns = createAgentTurns({
    directory: tmp,
    aiRuntime,
    authorize: () => {},
    activeProvider: () => ({ id: 'test-live', model: 'test-model', executable: true }),
    isProtectedRoot: () => false,
  });

  const cliSession = 'a'.repeat(64);
  const client = 'b'.repeat(32);
  const started = turns.start({
    cliSession,
    client,
    text: 'Tolong cek status agen dan baca berkas README',
    cwd: tmp,
    owner: true,
  });
  assert.ok(started.turnId.startsWith('turn-'));

  // Tunggu sebentar agar stream masuk dan memancarkan toolCalls sambil giliran masih RUNNING
  await new Promise((r) => setTimeout(r, 80));

  const countsWhileRunning = turns.counts();
  const actWhileRunning = turns.activity(0, 'owner');
  sawRunningSnapshot = { counts: countsWhileRunning, activity: actWhileRunning };

  assert.equal(sawRunningSnapshot.counts.running, 1, 'counts().running harus 1 saat giliran chat berjalan');
  assert.equal(sawRunningSnapshot.activity.activeTurns, 1, 'activity().activeTurns harus 1 saat giliran chat berjalan');
  const kinds = sawRunningSnapshot.activity.events.map((e) => e.kind);
  assert.ok(kinds.includes('turn_start'), 'Harus ada event turn_start');
  assert.ok(kinds.includes('read'), 'tool_call workspace_read / agents_status harus menghasilkan event langkah read');
  const stepEvents = sawRunningSnapshot.activity.events.filter((e) => ['read', 'edit', 'run', 'shell'].includes(e.kind));
  assert.ok(stepEvents.length >= 1, 'Minimal satu event langkah tool harus muncul selama giliran berjalan');

  // Verifikasi proyeksi Presence menangkap activeTurns >= 1
  const projected = project({
    reachable: true,
    asOf: new Date().toISOString(),
    lifecycle: { state: { state: 'READY' }, outstanding: { activeTurns: 0, pendingPermissions: 0, activePandawaRuns: 0, queuedPandawaRuns: 0 } },
    sessions: [],
    runs: [],
    activityActiveTurns: sawRunningSnapshot.activity.activeTurns,
    activityPendingPermissions: sawRunningSnapshot.activity.pendingPermissions,
  });
  assert.equal(projected.presence.activity.activeTurns, 1, 'Proyeksi Presence harus menampilkan activeTurns=1');

  // Lepaskan giliran hingga selesai
  releaseTurn();
  for (let i = 0; i < 40 && turns.counts().running > 0; i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(turns.counts().running, 0, 'Setelah selesai, activeTurns kembali ke 0');
  const actAfter = turns.activity(0, 'owner');
  assert.equal(actAfter.activeTurns, 0);
  assert.ok(actAfter.events.some((e) => e.kind === 'final' && e.status === 'COMPLETED'));
});
