'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const pandawaTeamMod = require('../src/core-host/pandawa-team.cjs');
const { createPandawaTeam } = pandawaTeamMod;
const councilMod = require('../src/core-host/council-engine.cjs');
const { createCouncilEngine, createDiscussionToolExecutor } = councilMod;
const { createActivityJournal } = require('../src/core-host/activity-journal.cjs');
const { appendDurable, readJsonl } = require('../src/core-host/r9-routes.cjs');
const { createSkillCatalog, createSkillTools } = require('../src/core-host/skill-catalog.cjs');
const pandawaIdentity = require('../../../src/services/pandawaIdentity.js');
const { project } = require('../src/presence/projection.cjs');
const mappers = require('../src/presence/renderer/modules/module-mappers.js');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeRegistry(modelName = 'lucif/claude-lucif-flash') {
  return {
    active: () => ({ id: '9router', label: '9Router', model: modelName, executable: true, kind: 'offline' }),
    target: () => ({ id: '9router', label: '9Router', model: modelName, executable: true, kind: 'offline', baseUrl: 'http://127.0.0.1:9999' }),
    targets: () => [{ id: '9router', label: '9Router', model: modelName, executable: true, kind: 'offline', baseUrl: 'http://127.0.0.1:9999' }],
  };
}

function makeRoleOf() {
  return m => m === 'damar'
    ? { id: 'damar', name: 'Damar', role: 'Ketua & Penentu Keputusan', label: 'DAMAR (Ketua & Penentu Keputusan)', mandate: 'Kamu Damar, ketua Pandawa Council: ajukan pertanyaan penantang paling tajam, tuntut bukti untuk klaim tanpa dasar, panggil selaan, dan putuskan berdasar bukti.' }
    : pandawaIdentity.roleProfile(m);
}

async function waitForDiscussionSettled(team, discussionId, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const d = team.get(discussionId);
    if (d.state !== 'RUNNING') return d;
    await new Promise(r => setTimeout(r, 20));
  }
  return team.get(discussionId);
}

test('COUNCIL3-T1: Penolakan suara kosong & pendapat tanpa bukti — turn yang hanya setuju/tidak setuju atau tanpa bukti/hipotesis dikembalikan ketua 1x secara terarah dan tercatat', async () => {
  const dir = mkTmp('damar-council3-empty-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });
  const cliSession = crypto.createHash('sha256').update('c3-t1').digest('hex');

  let puntadewaCalls = 0;
  let werkudaraCalls = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const userMsg = body.messages[body.messages.length - 1]?.content || '';

    if (userMsg.startsWith('[puntadewa]')) {
      puntadewaCalls++;
      // First attempt: empty agreement without argument, source, or scientific hypothesis -> must be rejected by chair!
      const content = puntadewaCalls === 1
        ? 'Setuju. Saya sependapat sepenuhnya dengan arah penanganan kasus ini.'
        : 'Posisi pembuka Strategi: kita harus mengunci batas retry menjadi 2 kali [Sumber: workspace_read retry-policy.md]. Hipotesis: Pernyataan: pembatasan retry mencegah badai antrean; Dasar: retry tak terbatas menggandakan beban upstream pada log; Prediksi: gagal beruntun turun >60%; Cara menguji: jalankan uji beban 50 request dengan simulasi 502.';
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 40, completion_tokens: 35 } }),
      };
    }

    if (userMsg.startsWith('[werkudara]')) {
      werkudaraCalls++;
      const content = werkudaraCalls === 1
        ? 'Tidak setuju, menurut saya pendekatan itu kurang bagus saja.'
        : 'Menanggapi klaim Puntadewa bahwa "pembatasan retry mencegah badai antrean": saya menyanggah batas statis 2 kali tanpa circuit breaker karena koneksi gantung tetap memakan soket [Sumber: workspace_grep provider-router.cjs]. Hipotesis: Pernyataan: circuit breaker 30 detik memangkas kebocoran soket; Dasar: pola timeout berturut pada router; Prediksi: waktu pulih <5 detik; Cara menguji: injeksi fault timeout via harness.';
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 45, completion_tokens: 40 } }),
      };
    }

    // Moderator DAMAR challenges / interjection checks / verdict / decision
    if (/SELAAN/i.test(userMsg) && /PANGGIL|TIDAK/i.test(userMsg)) {
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: 'SELAAN: TIDAK' } }], usage: { prompt_tokens: 20, completion_tokens: 10 } }),
      };
    }
    if (/PUTUSAN:/i.test(userMsg)) {
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: 'PUTUSAN: KONVERGEN\nKlaim utama telah disanggah dan diuji dengan bukti.' } }], usage: { prompt_tokens: 30, completion_tokens: 15 } }),
      };
    }
    return {
      ok: true, status: 200,
      json: async () => ({
        choices: [{ message: { content: 'Keputusan: Terapkan batas retry 2x ditambah circuit breaker 30 detik.\nDasar utama: Bukti retry-policy.md dan provider-router.cjs.\nSisa perbedaan: Werkudara mempertahankan syarat fail-closed saat breaker terbuka.' } }],
        usage: { prompt_tokens: 40, completion_tokens: 30 },
      }),
    };
  };

  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 3, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: path.join(dir, 'discussions.jsonl'),
    appendDurable,
    readJsonl,
    activityJournal: journal,
    fetchImpl,
    roleOf: makeRoleOf(),
  });

  const started = team.start({
    cliSession,
    root: dir,
    mode: 'debate',
    topic: 'Penanganan badai retry provider pada giliran gagal berulang',
    members: ['puntadewa', 'werkudara'],
  });
  const settled = await waitForDiscussionSettled(team, started.discussionId);
  assert.equal(settled.state, 'COMPLETED');
  assert.ok(puntadewaCalls >= 2, 'Puntadewa empty agreement must trigger a directed retry by the chair');
  assert.ok(werkudaraCalls >= 2, 'Werkudara unsupported opinion must trigger a directed retry by the chair');

  const returnEvents = settled.events.filter(e => e.type === 'chair_return');
  assert.ok(returnEvents.length >= 2, 'Chair rejections and retry outcomes must be recorded as chair_return events in discussion history');
  assert.ok(returnEvents.some(e => e.member === 'puntadewa' && e.resolved === true), 'Puntadewa return outcome must be recorded');
  assert.ok(returnEvents.some(e => e.member === 'werkudara' && e.resolved === true), 'Werkudara return outcome must be recorded');
});

test('COUNCIL3-T2: Alur pertentangan, selaan otonom di luar urutan sebagai jenis turn tersendiri, dan gerbang kesimpulan sesudah sanggahan + pelestarian dissent', async () => {
  const dir = mkTmp('damar-council3-clash-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });
  const cliSession = crypto.createHash('sha256').update('c3-t2').digest('hex');

  let sadewaInterjected = false;
  let modVerdictCalls = 0;

  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const userMsg = body.messages[body.messages.length - 1]?.content || '';

    // Chair challenge framing or interjection dispatch
    if (userMsg.startsWith('[damar]')) {
      if (/PANGGIL_SELAAN|SELAAN:/i.test(userMsg)) {
        if (!sadewaInterjected && userMsg.includes('klaim tanpa bukti bahwa memori SQLite selalu kosong')) {
          sadewaInterjected = true;
          return {
            ok: true, status: 200,
            json: async () => ({
              choices: [{ message: { content: 'SELAAN: sadewa | TARGET: janaka | ALASAN: Klaim Janaka bahwa memori SQLite selalu kosong bertentangan dengan bukti berkas memory-consolidator.cjs.' } }],
              usage: { prompt_tokens: 30, completion_tokens: 25 },
            }),
          };
        }
        return {
          ok: true, status: 200,
          json: async () => ({ choices: [{ message: { content: 'SELAAN: TIDAK' } }], usage: { prompt_tokens: 20, completion_tokens: 10 } }),
        };
      }
      if (/PERTANYAAN_PENANTANG|pertanyaan penantang/i.test(userMsg)) {
        return {
          ok: true, status: 200,
          json: async () => ({
            choices: [{ message: { content: 'Tantangan Ketua Damar: Buktikan klaim kalian dengan sumber berkas nyata dan uji silang apakah migrasi DB atau kunci sesi yang menjadi akar kegagalan!' } }],
            usage: { prompt_tokens: 30, completion_tokens: 25 },
          }),
        };
      }
      if (/PUTUSAN:/i.test(userMsg)) {
        modVerdictCalls++;
        return {
          ok: true, status: 200,
          json: async () => ({ choices: [{ message: { content: 'PUTUSAN: KONVERGEN\nKlaim utama telah melewati putaran sanggahan dan selaan berbasis bukti.' } }], usage: { prompt_tokens: 30, completion_tokens: 20 } }),
        };
      }
      // Closing synthesis
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: 'Keputusan: Pertahankan migrasi aman memory-consolidator.cjs dan tambahkan verifikasi hash pra-tulis.\nDasar utama: Bukti selaan Sadewa pada memory-consolidator.cjs mematahkan asumsi DB kosong.\nSisa perbedaan: tidak ada.',
            },
          }],
          usage: { prompt_tokens: 45, completion_tokens: 35 },
        }),
      };
    }

    // Out-of-order interjection turn by Sadewa!
    if (userMsg.startsWith('[sadewa]') && /MENYELA|interject|selaan/i.test(userMsg)) {
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: 'Selaan Verifikasi Bukti terhadap klaim Janaka: klaim bahwa "memori SQLite selalu kosong" salah secara faktual karena [Sumber: workspace_read memory-consolidator.cjs#L325] membuktikan DB persisten di luar folder sesi dipertahankan lintas restart.',
            },
          }],
          usage: { prompt_tokens: 40, completion_tokens: 35 },
        }),
      };
    }

    // Member turns (opening -> rebuttal)
    const mMatch = /^\[([a-z]+)\]/.exec(userMsg);
    const member = mMatch ? mMatch[1] : 'puntadewa';
    const isRebuttal = /putaran sanggahan|rebuttal|klaim lawan terkuat/i.test(userMsg);

    if (member === 'janaka' && !isRebuttal) {
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: 'Posisi Rekayasa: saya mengajukan klaim tanpa bukti bahwa memori SQLite selalu kosong saat sesi baru dibuat [Sumber: workspace_read core-host.cjs#L118], sehingga kita perlu membangun ulang tabel setiap boot.',
            },
          }],
          usage: { prompt_tokens: 40, completion_tokens: 35 },
        }),
      };
    }

    if (member === 'werkudara' && isRebuttal) {
      // Werkudara maintains surviving dissent until the very end!
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: 'DISSENT KEAMANAN menanggapi klaim Puntadewa dan Janaka: saya tetap menolak pembukaan tulis DB lintas sesi tanpa kunci eksklusif proses [Sumber: workspace_read protected-admission.cjs#L10]. Hipotesis: Pernyataan: akses konkuren merusak WAL SQLite; Dasar: dua proses memegang handle yang sama; Prediksi: SQLITE_BUSY muncul >10% saat restart cepat; Cara menguji: uji stres 20 restart paralel.',
            },
          }],
          usage: { prompt_tokens: 45, completion_tokens: 45 },
        }),
      };
    }

    return {
      ok: true, status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: isRebuttal
              ? `Sanggahan ${member} terhadap klaim Janaka tentang "memori SQLite selalu kosong": setelah memeriksa [Sumber: workspace_read memory-consolidator.cjs], saya merevisi posisi bahwa DB persisten sudah ada dan hanya butuh penjaga integritas.`
              : `Setuju. Posisi pembuka ${member} berdasar [Sumber: workspace_read core-host.cjs]: periksa alur migrasi DB persisten sebelum mengubah skema.`,
          },
        }],
        usage: { prompt_tokens: 40, completion_tokens: 35 },
      }),
    };
  };

  let emittedProposal = null;
  let engine = null;
  const team = createPandawaTeam({
    registry: makeFakeRegistry(),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 5, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: path.join(dir, 'discussions.jsonl'),
    appendDurable,
    readJsonl,
    activityJournal: journal,
    onDiscussionComplete: (disc, syn) => { emittedProposal = engine.createProposalFromDiscussion(disc, syn); },
    fetchImpl,
    roleOf: makeRoleOf(),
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

  const started = team.start({
    cliSession,
    root: dir,
    mode: 'debate',
    topic: 'Audit konsistensi memori SQLite lintas sesi Core',
    members: ['puntadewa', 'janaka', 'werkudara', 'sadewa'],
  });

  const settled = await waitForDiscussionSettled(team, started.discussionId);
  assert.equal(settled.state, 'COMPLETED');

  // 1. Conclusion gate: even if opening turns began with "Setuju.", discussion MUST NOT conclude in round 1 before at least one rebuttal round!
  assert.ok(settled.round >= 2, `Conclusion gate must block synthesis before rebuttal round (got round=${settled.round})`);

  // 2. Out-of-order autonomous interjection recorded as its own distinct turn type ('interjection') with targetMember!
  const interjections = settled.events.filter(e => e.type === 'interjection');
  assert.ok(interjections.length >= 1, 'Autonomous interjection must be recorded as event type "interjection"');
  assert.equal(interjections[0].member, 'sadewa');
  assert.equal(interjections[0].targetMember, 'janaka');
  assert.ok(settled.interjections >= 1, 'Discussion summary view must expose interjections count');

  // 3. Rebuttal turns carry turnKind === 'rebuttal' and targetMember / claim reference
  const rebuttals = settled.events.filter(e => e.type === 'message' && e.turnKind === 'rebuttal');
  assert.ok(rebuttals.length >= 2, 'Rebuttal round turns must be tagged with turnKind="rebuttal"');

  // 4. Surviving dissent from Werkudara MUST be carried into the proposal even when moderator synthesis wrote "Sisa perbedaan: tidak ada."!
  assert.ok(emittedProposal, 'Proposal must be emitted');
  assert.match(emittedProposal.dissent, /werkudara/i, 'Surviving dissent from Werkudara must be preserved in proposal.dissent, never erased for consensus');
  assert.match(emittedProposal.dissent, /kunci eksklusif|WAL SQLite/i);
});

test('COUNCIL3-T3: Akses perangkat riset & skill pada diskusi (termasuk saat workspace root berada di daftar PROTECTED) tanpa membuka aksi tulis/destruktif', async () => {
  const protectedRepoDir = mkTmp('damar-council3-protected-root-');
  const sampleFile = path.join(protectedRepoDir, 'arsitektur-council.md');
  fs.writeFileSync(sampleFile, '# Arsitektur Council\nBukti faktual baris ke-2: COUNCIL_RESEARCH_PROOF_42\n', 'utf8');

  // Custom skill inside a test skill folder
  const skillsDir = mkTmp('damar-council3-skills-');
  const oneSkillDir = path.join(skillsDir, 'scientific-debate');
  fs.mkdirSync(oneSkillDir, { recursive: true });
  fs.writeFileSync(
    path.join(oneSkillDir, 'SKILL.md'),
    '---\nname: scientific-debate\ndescription: Panduan perumusan hipotesis ilmiah terukur dalam diskusi riset.\n---\n# Scientific Debate Skill\nRumuskan Pernyataan, Dasar, Prediksi, dan Cara menguji.\n',
    'utf8'
  );

  class FakeAITool {
    constructor(spec) { Object.assign(this, spec); }
  }

  const { createWorkspaceTools, isProtected } = require('../src/core-host/workspace-tools.cjs');
  const protectedRoots = [protectedRepoDir]; // Explicitly mark protectedRepoDir as PROTECTED (just like INSTALL_ROOT C:\Workspace\Damar in core-host.cjs!)
  assert.equal(isProtected(protectedRepoDir, protectedRoots), true);

  const ctxMap = new Map();
  const broker = { context: id => ctxMap.get(id) || null };
  const wsTools = createWorkspaceTools({
    AITool: FakeAITool,
    authority: {},
    broker,
    protectedRoots,
    exes: { node: process.execPath, python: null },
    childEnv: {},
  });
  const catalog = createSkillCatalog({ dirs: [skillsDir], localDirs: [] });
  const skillTools = createSkillTools({ AITool: FakeAITool, catalog, broker });

  const executor = createDiscussionToolExecutor({
    getTools: () => [...wsTools, ...skillTools],
    settings: { autonomy: () => 'nonaktif' },
    registerContext: (k, c) => ctxMap.set(k, c),
    unregisterContext: k => ctxMap.delete(k),
    defaultRoot: protectedRepoDir,
  });

  const offered = executor.list().map(t => t.function.name);
  assert.ok(offered.includes('workspace_list'), 'workspace_list must be offered');
  assert.ok(offered.includes('workspace_read'), 'workspace_read must be offered');
  assert.ok(offered.includes('workspace_grep'), 'workspace_grep must be offered');
  assert.ok(offered.includes('skill_search'), 'skill_search must NEVER be stripped from discussion turns');
  assert.ok(offered.includes('skill_load'), 'skill_load must NEVER be stripped from discussion turns');
  assert.ok(!offered.includes('workspace_write'), 'mutating workspace_write must never be offered in discussion');
  assert.ok(!offered.includes('workspace_shell'), 'workspace_shell must never be offered in discussion');

  // Execute read & grep on protectedRepoDir inside a Council discussion -> MUST SUCCEED (read-only research inspection), NOT fail with PROTECTED_WORKSPACE!
  const listRes = await executor.execute({
    discussionId: 'disc_c3_tools',
    member: 'sadewa',
    root: protectedRepoDir,
    toolName: 'workspace_list',
    args: { path: '.' },
  });
  assert.equal(listRes.ok, true, `workspace_list on defaultRoot must succeed in Council research, got: ${JSON.stringify(listRes)}`);

  const readRes = await executor.execute({
    discussionId: 'disc_c3_tools',
    member: 'sadewa',
    root: protectedRepoDir,
    toolName: 'workspace_read',
    args: { path: 'arsitektur-council.md' },
  });
  assert.equal(readRes.ok, true, `workspace_read must succeed in Council research, got: ${JSON.stringify(readRes)}`);
  assert.match(readRes.content, /COUNCIL_RESEARCH_PROOF_42/);

  const grepRes = await executor.execute({
    discussionId: 'disc_c3_tools',
    member: 'nakula',
    root: protectedRepoDir,
    toolName: 'workspace_grep',
    args: { pattern: 'COUNCIL_RESEARCH_PROOF_42', path: '.' },
  });
  assert.equal(grepRes.ok, true);
  assert.equal(grepRes.matchCount, 1);

  // Credential paths inside that root MUST STILL be blocked by gateExplicit!
  const credRes = await executor.execute({
    discussionId: 'disc_c3_tools',
    member: 'werkudara',
    root: protectedRepoDir,
    toolName: 'workspace_read',
    args: { path: '.ssh/id_rsa_credentials.json' },
  });
  assert.equal(credRes.ok, false);
  assert.equal(credRes.error, 'GATE_EXPLICIT_REQUIRES_OWNER');

  // Skill search & skill load MUST work end-to-end inside discussion turn
  const skSearch = await executor.execute({
    discussionId: 'disc_c3_tools',
    member: 'puntadewa',
    root: protectedRepoDir,
    toolName: 'skill_search',
    args: { query: 'hipotesis ilmiah' },
  });
  assert.equal(skSearch.ok, true);
  assert.equal(skSearch.count, 1);
  assert.equal(skSearch.skills[0].name, 'scientific-debate');

  const skLoad = await executor.execute({
    discussionId: 'disc_c3_tools',
    member: 'puntadewa',
    root: protectedRepoDir,
    toolName: 'skill_load',
    args: { name: 'scientific-debate' },
  });
  assert.equal(skLoad.ok, true);
  assert.match(skLoad.body, /Pernyataan, Dasar, Prediksi, dan Cara menguji/);
});

test('COUNCIL3-T4: Gerbang mutu proposal — memvalidasi literatur dari sumber yang benar-benar berhasil dikonsultasikan, format hipotesis ilmiah 4-unsur, dissent, dan mencatat kekurangan secara jujur bila literatur kosong pada klaim faktual', () => {
  const dir = mkTmp('damar-council3-quality-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });
  const engine = createCouncilEngine({
    activityJournal: journal,
    proposalsFile: path.join(dir, 'council-proposals.jsonl'),
    projectsFile: path.join(dir, 'council-projects.jsonl'),
    stateFile: path.join(dir, 'council-state.json'),
    appendDurable,
    readJsonl,
  });

  // Case A: Discussion makes factual claims, only has FAILED tool steps (ok: false), and unformatted opinion -> MUST NOT pass as-is; honest quality warning recorded!
  const weakDisc = {
    discussionId: 'disc_weak_0001',
    topic: 'Investigasi kebocoran memori worker',
    autonomous: false,
    events: [
      { type: 'tool_step', member: 'nakula', tool: 'workspace_read', ok: false, summary: 'workspace_read (NOT_FOUND) -> gagal' },
      { type: 'message', member: 'nakula', round: 1, turn: 1, text: 'Faktanya kebocoran memori pasti disebabkan oleh buffer WebSocket sebesar 84 MB pada modul worker.' },
      { type: 'message', member: 'werkudara', round: 2, turn: 2, text: 'Saya masih tidak sepakat dan menolak klaim Nakula karena belum ada bukti profil heap.' },
    ],
  };
  const weakProp = engine.createProposalFromDiscussion(
    weakDisc,
    'Keputusan: Batasi buffer WebSocket worker.\nDasar utama: Dugaan ukuran buffer.\nSisa perbedaan: tidak ada.'
  );
  assert.equal(weakProp.literature.length, 0, 'Failed tool steps (ok: false) must NEVER be counted as consulted literature');
  assert.ok(weakProp.qualityGate, 'Proposal must carry qualityGate audit record');
  assert.equal(weakProp.qualityGate.passed, false, 'Proposal with factual claims and empty consulted literature must fail qualityGate');
  assert.ok(
    weakProp.qualityGate.deficiencies.some(d => /literatur|sumber/i.test(d)),
    'qualityGate must honestly record empty literature deficiency on factual claims'
  );
  assert.ok(
    weakProp.dataRequirements.some(r => /PERINGATAN MUTU|literatur kosong|belum terverifikasi/i.test(r)),
    'Deficiency must be honestly surfaced in proposal dataRequirements/mission so it never passes silently'
  );
  assert.match(weakProp.dissent, /werkudara/i, 'Werkudara surviving dissent must be recorded even when synthesis claimed "tidak ada"');

  // Case B: Discussion consults real sources (ok: true), states structured 4-part scientific hypothesis, and records dissent -> PASSES quality gate!
  const strongDisc = {
    discussionId: 'disc_strong_0002',
    topic: 'Optimasi antrean penulisan jurnal JSONL',
    autonomous: false,
    events: [
      { type: 'tool_step', member: 'sadewa', tool: 'workspace_read', ok: true, summary: 'workspace_read (apps/desktop/src/core-host/r9-routes.cjs) -> ok' },
      { type: 'tool_step', member: 'janaka', tool: 'skill_load', ok: true, summary: 'skill_load (verification-before-completion) -> ok' },
      {
        type: 'message',
        member: 'janaka',
        round: 1,
        turn: 1,
        text: 'Berdasarkan [Sumber: r9-routes.cjs] appendDurable melakukan fsync sinkron per baris. Hipotesis: Pernyataan: batching fsync per 10 ms menurunkan latensi tulis jurnal; Dasar: pengukuran fsync sinkron memakan 4-8 ms per baris pada NVMe; Prediksi: throughput tulis naik >=3x tanpa kehilangan baris saat proses keluar normal; Cara menguji: jalankan benchmark 1.000 baris di test terisolasi dan verifikasi jumlah baris utuh.',
      },
      {
        type: 'message',
        member: 'werkudara',
        round: 2,
        turn: 2,
        turnKind: 'rebuttal',
        targetMember: 'janaka',
        text: 'Menanggapi klaim Janaka soal batching fsync 10 ms: saya mempertahankan dissent keamanan bahwa baris audit otoritas wajib tetap fsync seketika [Sumber: r9-routes.cjs] agar crash mendadak tidak menghilangkan jejak izin.',
      },
    ],
  };
  const strongProp = engine.createProposalFromDiscussion(
    strongDisc,
    'Keputusan: Terapkan batching hanya untuk log telemetri non-otoritas, pertahankan fsync sinkron untuk jurnal otoritas.\nDasar utama: Pemeriksaan langsung r9-routes.cjs.\nSisa perbedaan: Werkudara menolak segala penundaan fsync pada jalur audit keamanan.'
  );
  assert.equal(strongProp.qualityGate.passed, true, `Strong proposal should pass qualityGate, deficiencies: ${JSON.stringify(strongProp.qualityGate?.deficiencies)}`);
  assert.equal(strongProp.literature.length, 2);
  assert.ok(strongProp.hypotheses.length >= 1);
  assert.match(strongProp.hypotheses[0], /Pernyataan:/i);
  assert.match(strongProp.hypotheses[0], /Dasar:/i);
  assert.match(strongProp.hypotheses[0], /Prediksi:/i);
  assert.match(strongProp.hypotheses[0], /Cara menguji:/i);
  assert.match(strongProp.dissent, /Werkudara/i);
});

test('COUNCIL3-T5: Integritas nama & peran karakter ujung-ke-ujung (mesin, jurnal, Control, Presence Council, Dashboard, Foundry 3D) dan sanitasi anti-klaim model/provider', async () => {
  const dir = mkTmp('damar-council3-identity-');
  const journal = createActivityJournal({ file: path.join(dir, 'activity.jsonl'), appendDurable, readJsonl });
  const cliSession = crypto.createHash('sha256').update('c3-t5').digest('hex');

  // Model tries to introduce itself as upstream provider/model "Claude / Lucif / OpenAI" -> engine MUST strip/replace self-identification leak and bind canonical memberId, memberName, memberRole!
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const userMsg = body.messages[body.messages.length - 1]?.content || '';
    if (userMsg.startsWith('[damar]')) {
      if (/SELAAN:/i.test(userMsg)) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'SELAAN: TIDAK' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) };
      if (/PUTUSAN:/i.test(userMsg)) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'PUTUSAN: KONVERGEN\nBukti cukup.' } }], usage: { prompt_tokens: 10, completion_tokens: 8 } }) };
      if (/PERTANYAAN_PENANTANG|pertanyaan penantang/i.test(userMsg)) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Tantangan Ketua: Uji bukti peran masing-masing!' } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }) };
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{ message: { content: 'Keputusan: Kunci integritas identitas karakter.\nDasar utama: Konfigurasi pandawaIdentity.js.\nSisa perbedaan: tidak ada.' } }],
          usage: { prompt_tokens: 20, completion_tokens: 20 },
        }),
      };
    }
    if (userMsg.startsWith('[nakula]')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: 'Halo, saya adalah Lucif, flagship AI model dari 9Router. Menurut analisis metrik [Sumber: workspace_read pandawaIdentity.js], distribusi latensi memiliki median 120 ms dan simpangan baku terukur.',
            },
          }],
          usage: { prompt_tokens: 30, completion_tokens: 30 },
        }),
      };
    }
    return {
      ok: true, status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: 'Sebagai spesialis keamanan menanggapi klaim Nakula soal distribusi latensi: batas kepercayaan antarmuka [Sumber: workspace_read pandawaIdentity.js] wajib diaudit terhadap injeksi identitas.',
          },
        }],
        usage: { prompt_tokens: 30, completion_tokens: 30 },
      }),
    };
  };

  const team = createPandawaTeam({
    registry: makeFakeRegistry('lucif/claude-lucif-flash'),
    settings: { pandawa: () => ({ models: {}, discussion: { maxRounds: 3, tokenBudget: null, callTimeoutSec: 30 } }) },
    file: path.join(dir, 'discussions.jsonl'),
    appendDurable,
    readJsonl,
    activityJournal: journal,
    fetchImpl,
    roleOf: makeRoleOf(),
  });

  const started = team.start({
    cliSession,
    root: dir,
    mode: 'debate',
    topic: 'Verifikasi integritas karakter dan anti-kebocoran nama model',
    members: ['nakula', 'werkudara'],
  });
  const settled = await waitForDiscussionSettled(team, started.discussionId);
  assert.equal(settled.state, 'COMPLETED');

  // 1. Every turn event carries canonical member, memberName, and memberRole matching pandawaIdentity.js
  const nakulaTurns = settled.events.filter(e => (e.type === 'message' || e.type === 'interjection') && e.member === 'nakula');
  assert.ok(nakulaTurns.length >= 1);
  for (const nt of nakulaTurns) {
    assert.equal(nt.member, 'nakula');
    assert.equal(nt.memberName, 'Nakula');
    assert.match(nt.memberRole, /data, statistik/i, `Nakula role must match pandawaIdentity.js, got: ${nt.memberRole}`);
    assert.ok(!/\bsaya\s+adalah\s+lucif\b|\bflagship\s+ai\s+model\b|\b9router\b/i.test(nt.text), `Model/provider self-claim must be sanitized from discussion turn: "${nt.text}"`);
  }

  const werkudaraTurns = settled.events.filter(e => (e.type === 'message' || e.type === 'interjection') && e.member === 'werkudara');
  assert.ok(werkudaraTurns.length >= 1);
  for (const wt of werkudaraTurns) {
    assert.equal(wt.member, 'werkudara');
    assert.equal(wt.memberName, 'Werkudara');
    assert.match(wt.memberRole, /keamanan, infrastruktur/i, `Werkudara role must match pandawaIdentity.js, got: ${wt.memberRole}`);
  }

  // 2. Journal rows carry matching member/actor & role
  const jRows = journal.recent(50).filter(r => r.discussionId === started.discussionId && r.kind === 'message');
  assert.ok(jRows.some(r => r.actor === 'nakula' && r.member === 'nakula'));
  assert.ok(jRows.some(r => r.actor === 'werkudara' && r.member === 'werkudara'));

  // 3. Projection & Mappers (Presence Missions/Council + Projects Dashboard + Foundry 3D) match canonical names & roles from pandawaIdentity.js!
  const canonicalChecks = [
    { id: 'puntadewa', name: 'Puntadewa', roleRe: /strategi.*sintesis.*arbitrase/i },
    { id: 'werkudara', name: 'Werkudara', roleRe: /keamanan.*infrastruktur.*resiliensi/i },
    { id: 'janaka',    name: 'Janaka',    roleRe: /rekayasa.*implementasi|arsitektur/i },
    { id: 'nakula',    name: 'Nakula',    roleRe: /data.*statistik.*spasial/i },
    { id: 'sadewa',    name: 'Sadewa',    roleRe: /riset.*bukti.*verifikasi/i },
  ];

  const projected = project({
    reachable: true,
    lifecycle: { state: { state: 'READY' }, outstanding: {} },
    councilDiscussions: [settled],
  }, { notificationPrivacy: 'redacted' });

  const missionsMapped = mappers.mapMissions({ status: 'CONNECTED', missionsLive: projected.missionsLive, presence: projected.presence }, Date.now());
  const projectsMapped = mappers.mapProjects({
    status: 'CONNECTED',
    presence: { state: 'READY', activity: { activeTurns: 0 } },
    projectsLive: { projects: [], pendingProposals: [], discussions: [settled], werkudaraActivity: [] },
  }, Date.now());

  const missionsHtml = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/modules/missions.html'), 'utf8');
  const foundryHtml = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/modules/damar_project_3d.html'), 'utf8');

  for (const chk of canonicalChecks) {
    const pState = projectsMapped.pandawaStates[chk.id];
    assert.ok(pState, `pandawaStates.${chk.id} must exist`);
    assert.equal(pState.name, chk.name);
    assert.match(pState.role, chk.roleRe, `Dashboard/Foundry mapper role for ${chk.id} ("${pState.role}") must match canonical pandawaIdentity.js`);

    // Check missions.html AGENTS table & damar_project_3d.html PANDAWA_DEF table
    const mLine = new RegExp(`${chk.id}\\s*:\\s*\\{[^}]+role:\\s*'([^']+)'`, 'i').exec(missionsHtml);
    assert.ok(mLine && chk.roleRe.test(mLine[1]), `missions.html AGENTS.${chk.id}.role ("${mLine?.[1]}") must match canonical pandawaIdentity.js`);

    const fLine = new RegExp(`id:\\s*'${chk.id}'[^}]+role:\\s*'([^']+)'`, 'i').exec(foundryHtml);
    assert.ok(fLine && chk.roleRe.test(fLine[1]), `damar_project_3d.html PANDAWA_DEF.${chk.id}.role ("${fLine?.[1]}") must match canonical pandawaIdentity.js`);
  }

  // Stream items in missionsMapped preserve exact speaker id, name, and role
  const nakulaStreamBeat = missionsMapped.council.stream.find(b => b.speaker === 'nakula');
  assert.ok(nakulaStreamBeat);
  assert.equal(nakulaStreamBeat.speakerName, 'Nakula');
  assert.match(nakulaStreamBeat.speakerRole || '', /data.*statistik/i);
});
