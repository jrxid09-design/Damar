'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createPandawaTeam } = require('../src/core-host/pandawa-team.cjs');
const { createCouncilEngine, createDiscussionToolExecutor } = require('../src/core-host/council-engine.cjs');
const { createActivityJournal } = require('../src/core-host/activity-journal.cjs');
const { appendDurable, readJsonl } = require('../src/core-host/r9-routes.cjs');
const { project } = require('../src/presence/projection.cjs');
const hostPolicy = require('../src/presence/host-policy.cjs');
const { createCorePresence } = require('../src/presence/core-presence.cjs');
const mappers = require('../src/presence/renderer/modules/module-mappers.js');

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

test('ENGINE-1: Pandawa discussion executes research tools (bounded to 6 rounds), records activityJournal & tool_step, blocks gateExplicit', async () => {
  const dir = mkTmp('damar-council-tools-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });
  const ctxMap = new Map();
  let toolExecCalls = 0;

  const fakeReadTool = {
    name: 'workspace_read',
    description: 'Read a file in workspace',
    readOnly: true,
    meta: { readOnly: true },
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async execute(args, exec) {
      toolExecCalls++;
      assert.ok(ctxMap.has(exec.exec.sessionId), 'discussion context must be registered during tool execution');
      return JSON.stringify({ ok: true, path: args.path, content: 'README content: Damar Council' });
    },
  };
  const fakeDangerTool = {
    name: 'computer_use_click',
    description: 'Desktop click',
    parameters: { type: 'object', properties: {} },
    async execute() { throw Error('SHOULD_NEVER_RUN'); },
  };

  const executor = createDiscussionToolExecutor({
    getTools: () => [fakeReadTool, fakeDangerTool],
    settings: { autonomy: () => 'mandat' },
    registerContext: (k, c) => ctxMap.set(k, c),
    unregisterContext: k => ctxMap.delete(k),
    defaultRoot: dir,
  });

  // Only research/read tools are offered; computer_use_* is never offered
  const offeredNames = executor.list().map(t => t.function.name);
  assert.deepEqual(offeredNames, ['workspace_read']);

  // Direct execution of gateExplicit tool is refused
  const blocked = await executor.execute({
    discussionId: 'disc_test', member: 'nakula', root: dir, toolName: 'computer_use_click', args: {},
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'GATE_EXPLICIT_REQUIRES_OWNER');

  const blockedCred = await executor.execute({
    discussionId: 'disc_test', member: 'nakula', root: dir, toolName: 'workspace_read', args: { path: '.ssh/credentials.json' },
  });
  assert.equal(blockedCred.ok, false);
  assert.equal(blockedCred.error, 'GATE_EXPLICIT_REQUIRES_OWNER');

  // Discussion loop: first call returns a tool_call, second call returns final answer
  let fetchCalls = 0;
  const fetchImpl = async (_url, init) => {
    fetchCalls++;
    const body = JSON.parse(init.body);
    const hasToolRole = body.messages.some(m => m.role === 'tool');
    if (body.tools && body.tools.length && !hasToolRole) {
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: '',
              tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'workspace_read', arguments: JSON.stringify({ path: 'README.md' }) } }],
            },
          }],
          usage: { prompt_tokens: 50, completion_tokens: 20 },
        }),
      };
    }
    const isMod = body.messages[0]?.content?.includes('DAMAR (lead)');
    return {
      ok: true, status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: isMod
              ? 'Keputusan: Lanjutkan riset workspace.\nDasar utama: README.md terbaca nyata.\nSisa perbedaan: tidak ada.'
              : 'Setuju. Berdasarkan README.md yang saya baca, arsitektur siap.',
          },
        }],
        usage: { prompt_tokens: 60, completion_tokens: 30 },
      }),
    };
  };

  let completedPayload = null;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 5, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: path.join(dir, 'discussions.jsonl'),
    appendDurable,
    readJsonl,
    activityJournal: journal,
    toolExecutor: executor,
    onDiscussionComplete: (disc, syn) => { completedPayload = { disc, syn }; },
    fetchImpl,
    roleOf: m => ({ label: m === 'damar' ? 'DAMAR (lead)' : m, mandate: 'role' }),
  });

  const cliSession = crypto.createHash('sha256').update('test-session').digest('hex');
  const started = team.start({ cliSession, root: dir, mode: 'debate', topic: 'Audit README', members: ['nakula'] });
  for (let i = 0; i < 60; i++) {
    if (team.get(started.discussionId).state !== 'RUNNING') break;
    await new Promise(r => setTimeout(r, 25));
  }
  const finalDisc = team.get(started.discussionId);
  assert.equal(finalDisc.state, 'COMPLETED');
  assert.ok(toolExecCalls >= 1, 'member should have executed workspace_read');
  assert.ok(finalDisc.events.some(e => e.type === 'tool_step' && e.member === 'nakula' && e.tool === 'workspace_read' && e.ok === true));
  assert.ok(journal.recent(100).some(r => r.source === 'pandawa' && r.kind === 'tool_step' && r.tool === 'workspace_read'));
  assert.ok(completedPayload && completedPayload.syn.includes('Keputusan:'));

  // Verify 6-round cap: model keeps requesting tool calls forever -> capped at 6 rounds
  let loopCalls = 0;
  const infiniteToolFetch = async (_url, init) => {
    loopCalls++;
    const body = JSON.parse(init.body);
    if (body.tools && body.tools.length) {
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{ message: { content: '', tool_calls: [{ id: 'tc_' + loopCalls, type: 'function', function: { name: 'workspace_read', arguments: '{"path":"a.txt"}' } }] } }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
      };
    }
    return {
      ok: true, status: 200,
      json: async () => ({ choices: [{ message: { content: 'Setuju. Sintesis pasca batas 6 putaran tool.' } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }),
    };
  };
  const teamCap = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 2, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: path.join(dir, 'discussions-cap.jsonl'),
    appendDurable,
    readJsonl,
    toolExecutor: executor,
    fetchImpl: infiniteToolFetch,
    roleOf: m => ({ label: m, mandate: 'role' }),
  });
  const s2 = teamCap.start({ cliSession, root: dir, mode: 'debate', topic: 'Uji batas 6 ronde tool', members: ['sadewa'] });
  for (let i = 0; i < 60; i++) {
    if (teamCap.get(s2.discussionId).state !== 'RUNNING') break;
    await new Promise(r => setTimeout(r, 25));
  }
  const d2 = teamCap.get(s2.discussionId);
  assert.equal(d2.state, 'COMPLETED');
  const toolSteps = d2.events.filter(e => e.type === 'tool_step' && e.member === 'sadewa');
  assert.equal(toolSteps.length, 6, 'tool loop must stop at exactly 6 tool rounds per member message');
});

test('ENGINE-3 & ENGINE-4: Real Core Case Radar, autonomous discussion trigger, proposal ACC with folder rules, and durable Projects', async () => {
  const dir = mkTmp('damar-council-engine-');
  const projectDir = mkTmp('damar-project-target-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });
  let cyberState = null;

  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({
      choices: [{ message: { content: 'Setuju. Keputusan: Perbaiki stabilitas turn.\nDasar utama: 3 kegagalan turn tercatat.\nSisa perbedaan: tidak ada.' } }],
      usage: { prompt_tokens: 20, completion_tokens: 20 },
    }),
  });

  let engine;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 3, tokenBudget: 50000, callTimeoutSec: 30 } }) },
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
    cyberProvider: () => cyberState,
    team,
    proposalsFile: path.join(dir, 'council-proposals.jsonl'),
    projectsFile: path.join(dir, 'council-projects.jsonl'),
    stateFile: path.join(dir, 'council-state.json'),
    appendDurable,
    readJsonl,
    defaultRoot: dir,
  });

  // Honest empty state: zero real signals -> zero cases
  assert.deepEqual(engine.collectCases(), []);
  assert.equal(engine.tickAutonomous().started, false);

  // Inject 3 real signals: Werkudara critical verdict, active Cybersec incident, repeated turn failures
  journal.record({ source: 'werkudara', actor: 'damar', kind: 'teguran', summary: 'teg-1', status: 'kritis', detail: 'Damar berulang mengabaikan galat build.' });
  journal.record({ source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'turn-1', status: 'FAILED', detail: 'PROVIDER_HTTP_502' });
  journal.record({ source: 'turn', actor: 'damar', kind: 'turn_end', turnId: 'turn-2', status: 'FAILED', detail: 'PROVIDER_HTTP_502' });
  cyberState = { openIncidents: 1, alerts: [{ id: 'cy-1', title: 'Anomali Koneksi Keluar', severity: 'critical', summary: 'Port tidak dikenal aktif' }], patroli: [] };

  const cases = engine.collectCases();
  assert.equal(cases.length, 3);
  assert.ok(cases.some(c => c.source === 'werkudara'));
  assert.ok(cases.some(c => c.source === 'cybersec'));
  assert.ok(cases.some(c => c.source === 'turn_failures'));

  // Autonomous discussion trigger starts without Owner input
  const tick = engine.tickAutonomous();
  assert.equal(tick.started, true);
  for (let i = 0; i < 60; i++) {
    if (team.get(tick.discussionId).state !== 'RUNNING') break;
    await new Promise(r => setTimeout(r, 25));
  }
  assert.equal(team.get(tick.discussionId).state, 'COMPLETED');

  // Proposal automatically created and awaiting Owner ACC
  const pending = engine.pendingProposals();
  assert.equal(pending.length, 1);
  const prop = pending[0];
  assert.equal(prop.status, 'PENDING_OWNER');

  // Approving a new project without folder path MUST fail
  assert.throws(() => engine.decideProposal(prop.proposalId, { decision: 'approve', projectKind: 'new', targetDir: '' }), /TARGET_FOLDER_REQUIRED/);

  // Approving a new project with a real folder succeeds and persists
  const approved = engine.decideProposal(prop.proposalId, { decision: 'approve', projectKind: 'new', targetDir: projectDir, note: 'Lanjutkan' });
  assert.equal(approved.proposal.status, 'APPROVED');
  assert.equal(approved.project.targetDir, path.resolve(projectDir));
  assert.equal(approved.project.projectKind, 'new');
  assert.ok(approved.project.mission);
  assert.ok(Array.isArray(approved.project.strategy));
  assert.ok(Array.isArray(approved.project.dataRequirements));

  // Improvement project inherits existing project's targetDir as-is
  const prop2 = engine.createProposalFromDiscussion({ discussionId: 'disc_improve_1', topic: 'Perbaikan modul X', events: [{ type: 'message', member: 'janaka', text: 'Optimalkan query' }] }, 'Keputusan: Optimalkan query.');
  const imp = engine.decideProposal(prop2.proposalId, { decision: 'approve', projectKind: 'improvement', existingProjectId: approved.project.projectId });
  assert.equal(imp.project.targetDir, approved.project.targetDir);
  assert.equal(imp.project.projectKind, 'improvement');
  assert.equal(engine.listProjects().length, 2);

  // Reload from disk preserves proposals and projects
  const reloaded = createCouncilEngine({
    activityJournal: journal,
    proposalsFile: path.join(dir, 'council-proposals.jsonl'),
    projectsFile: path.join(dir, 'council-projects.jsonl'),
    stateFile: path.join(dir, 'council-state.json'),
    appendDurable,
    readJsonl,
  });
  assert.equal(reloaded.listProjects().length, 2);
});

test('ENGINE-2 & ENGINE-5: Presence council-command error honesty, host-policy, Notch /api/ui/notifications surface, and UI wiring', async () => {
  assert.ok(hostPolicy.CHANNELS.invoke.includes('damar-council-action'));
  assert.ok(hostPolicy.CHANNELS.invoke.includes('damar-pick-folder'));

  // Projection emits council_proposal on existing /api/ui/notifications surface
  const proj = project({
    reachable: true,
    lifecycle: { state: { state: 'READY' }, outstanding: {} },
    councilProposals: { pending: [{ proposalId: 'prop_12345678', title: 'Audit Keamanan Jaringan', status: 'PENDING_OWNER', createdAt: Date.now() }] },
    councilCases: { cases: [{ id: 'case_cy_1', source: 'cybersec', domain: 'Cyber Defense', severity: 'KRITIS', title: 'Insiden Aktif', trigger: 'Port anomali', at: Date.now() }] },
    councilProjects: { projects: [{ projectId: 'proj_1', title: 'Hardening Core', projectKind: 'new', targetDir: 'C:\\Temp', mission: 'Perkuat port', status: 'ACTIVE', approvedAt: Date.now() }] },
  }, { notificationPrivacy: 'redacted' });

  const councilNotif = proj.notifications.find(n => n.source_ref?.entity_type === 'council_proposal');
  assert.ok(councilNotif, 'pending proposal must appear in /api/ui/notifications');
  assert.equal(councilNotif.urgency, 'HIGH');
  assert.ok(councilNotif.summary.includes('Audit Keamanan Jaringan'));
  assert.equal(proj.missionsLive.cases.length, 1);
  assert.equal(proj.missionsLive.projectProposal.id, 'prop_12345678');
  assert.equal(proj.missionsLive.approvedProjects.length, 1);

  // Privacy hidden suppresses notifications
  const hiddenProj = project({
    reachable: true,
    lifecycle: { state: { state: 'READY' }, outstanding: {} },
    councilProposals: { pending: [{ proposalId: 'prop_12345678', title: 'Rahasia', status: 'PENDING_OWNER' }] },
  }, { notificationPrivacy: 'hidden' });
  assert.equal(hiddenProj.notifications.length, 0);

  // mapMissions consumes projected cases + projectProposal + approvedProjects
  const mapped = mappers.mapMissions({ status: 'CONNECTED', missionsLive: proj.missionsLive, presence: proj.presence }, Date.now());
  assert.equal(mapped.council.cases[0].id, 'case_cy_1');
  assert.equal(mapped.council.project.id, 'prop_12345678');
  assert.equal(mapped.council.approvedProjects.length, 1);

  // core-presence startCouncilDiscussion returns honest error when another discussion is running
  const sesDir = mkTmp('damar-pres-ses-');
  const endpoint = 'http://127.0.0.1:29699';
  fs.writeFileSync(path.join(sesDir, 'session.json'), JSON.stringify({ address: endpoint }));
  fs.writeFileSync(path.join(sesDir, 'credentials.json'), JSON.stringify({ owner: 'own_tok', requester: 'req_tok' }));
  const fakeSid = crypto.createHash('sha256').update('pres').digest('hex');
  const cp = createCorePresence({
    sessionDirectory: sesDir,
    endpoint,
    transport: async (url) => {
      if (url.endsWith('/api/r9/sessions')) return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: { sessionId: fakeSid, sessions: [] } }) };
      if (url.endsWith('/api/r9/pandawa/discussions')) return { ok: false, status: 409, text: async () => JSON.stringify({ success: false, error: 'DISCUSSION_ALREADY_RUNNING' }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: {} }) };
    },
  });
  const res = await cp.startCouncilDiscussion({ topic: 'Topik uji' });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'DISCUSSION_ALREADY_RUNNING');
  assert.match(res.message, /Diskusi lain sedang berjalan/i);

  // Verify static wiring in idle_present.html, missions.html, damar-island.js, control.js
  const idleHtml = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  assert.ok(idleHtml.includes("'council-command'"));
  assert.ok(idleHtml.includes('damar-presence-notifications'));

  const islandJs = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/damar-island.js'), 'utf8');
  assert.ok(islandJs.includes('damar-presence-notifications'));
  assert.ok(islandJs.includes('council_proposal'));

  const missionsHtml = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/modules/missions.html'), 'utf8');
  assert.ok(missionsHtml.includes('council-pick-folder'));
  assert.ok(missionsHtml.includes('btn-pick-folder'));
  assert.ok(!missionsHtml.includes('placeholder="Masukkan path'), 'must never ask Owner to type folder path manually');

  const controlJs = fs.readFileSync(path.join(__dirname, '../src/control/control.js'), 'utf8');
  assert.ok(controlJs.includes("councilProjects: '/api/r9/pandawa/projects'"));
  assert.ok(controlJs.includes("e.type === 'tool_step'"));
});
