'use strict';
// Pandawa Council Engine (Core-owned):
//  1. Governed research/read tool executor for Pandawa members during discussions
//     (same authority model as Damar turns: gateMode + gateExplicit; irreversible/destructive actions refused).
//  2. Autonomous Case Radar built strictly from real Core signals (zero simulated data):
//     - Werkudara critical review verdicts in the unified activity journal
//     - Active Cybersec incidents / patrol findings
//     - Repeated agent turn failures
//  3. Autonomous discussion starter for Damar (respects max 2 running discussions and tokenBudget/maxRounds).
//  4. Durable Brief/Proposal -> Owner ACC (approve/reject/revise) -> Approved Project store
//     (folder destination required: native folder picker for new projects, existing project path as-is for improvements).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gateExplicit, gateMode } = require('./agent-turns.cjs');

const RESEARCH_TOOL_ALLOW = new Set([
  'workspace_list',
  'workspace_read',
  'workspace_grep',
  'skill_search',
  'skill_load',
]);
const RESEARCH_PLUGIN_RE = /(?:^|[._-])(?:search|web|fetch|browse|read|list|get|status|check|inspect|query|find|lookup|docs|wiki|arxiv|paper|news|info|stats|health|summary|recall|overview|view|show|describe|exists)(?:$|[._-])/i;
const MUTATING_TOOL_RE = /(?:write|edit|patch|delete|remove|erase|purge|wipe|drop|create|update|save|append|shell|exec|run|send|post|push|publish|pay|transfer|trade|swap|kill|stop|restart|install|uninstall|computer_use_)/i;

const clean = (s, n = 400) => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim().slice(0, n);
const hashId = (prefix, seed) => prefix + '_' + crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 16);
const AUTONOMOUS_SESSION_ID = crypto.createHash('sha256').update('damar-council-autonomous-session-v1').digest('hex');

function isResearchTool(t) {
  if (!t || typeof t.name !== 'string' || typeof t.execute !== 'function') return false;
  if (RESEARCH_TOOL_ALLOW.has(t.name)) return true;
  if (gateExplicit({ tool: t.name })) return false;
  if (MUTATING_TOOL_RE.test(t.name)) return false;
  if (t.readOnly === true || t.meta?.readOnly === true) return true;
  if (RESEARCH_PLUGIN_RE.test(t.name) && t.meta?.sideEffects !== true) return true;
  return false;
}

function toOpenAiToolSchema(t) {
  return {
    type: 'function',
    function: {
      name: t.name,
      description: clean(t.description || `Tool ${t.name}`, 320),
      parameters: (t.parameters && typeof t.parameters === 'object') ? t.parameters : { type: 'object', properties: {} },
    },
  };
}

function createDiscussionToolExecutor({
  getTools = () => [],
  settings = null,
  registerContext = () => {},
  unregisterContext = () => {},
  defaultRoot = null,
} = {}) {
  const resolveTools = () => {
    try {
      const all = Array.isArray(getTools()) ? getTools() : [];
      const seen = new Set();
      const out = [];
      for (const t of all) {
        if (!isResearchTool(t) || seen.has(t.name)) continue;
        seen.add(t.name);
        out.push(t);
        if (out.length >= 24) break;
      }
      return out;
    } catch { return []; }
  };

  return {
    list() {
      return resolveTools().map(toOpenAiToolSchema);
    },
    async execute({ discussionId, cliSession, member, root, toolName, args = {}, signal }) {
      const mode = gateMode(settings?.autonomy?.() || 'mandat');
      const card = { tool: toolName, run: clean(JSON.stringify(args || {}), 300) };
      // Irreversible / destructive / credential / outbound / payment / computer_use actions are strictly blocked in discussion context.
      if (gateExplicit(card)) {
        return { ok: false, error: 'GATE_EXPLICIT_REQUIRES_OWNER', summary: `${toolName}: ditolak (aksi butuh persetujuan eksplisit Owner)` };
      }
      const allowed = resolveTools();
      const tool = allowed.find(t => t.name === toolName);
      if (!tool) {
        return { ok: false, error: 'TOOL_NOT_ALLOWED_IN_DISCUSSION', summary: `${toolName}: tidak tersedia di kelas riset/baca Council` };
      }
      if (mode === 'read-only' && !(tool.readOnly === true || tool.meta?.readOnly === true || RESEARCH_TOOL_ALLOW.has(tool.name))) {
        return { ok: false, error: 'READ_ONLY_PROFILE', summary: `${toolName}: ditolak oleh profil read-only` };
      }
      const effRoot = (typeof root === 'string' && root && fs.existsSync(root))
        ? root
        : (typeof defaultRoot === 'string' && defaultRoot && fs.existsSync(defaultRoot) ? defaultRoot : process.cwd());
      const ctxKey = `council:${discussionId}:${member}:${crypto.randomUUID().slice(0, 8)}`;
      const ctx = {
        root: effRoot,
        cliSession: cliSession || AUTONOMOUS_SESSION_ID,
        turnId: discussionId,
        signal: signal || new AbortController().signal,
        sessionEndsAt: Date.now() + 300000,
        emit: () => {},
        requestPermission: async permCard => {
          const m = gateMode(settings?.autonomy?.() || 'mandat');
          if (m === 'read-only') return 'deny';
          if (gateExplicit(permCard)) return 'deny';
          if (m === 'mandat' || m === 'nonaktif') return 'once';
          return 'deny';
        },
      };
      registerContext(ctxKey, ctx);
      try {
        const raw = await tool.execute(args || {}, {
          signal: ctx.signal,
          exec: { sessionId: ctxKey, role: 'user' },
          ingress: { sessionId: ctxKey },
        });
        let parsed = null;
        if (typeof raw === 'string') {
          try { parsed = JSON.parse(raw); } catch { parsed = { ok: true, output: raw.slice(0, 4000) }; }
        } else if (raw && typeof raw === 'object') {
          parsed = raw;
        } else {
          parsed = { ok: true, output: String(raw ?? '') };
        }
        const ok = parsed?.ok !== false && !parsed?.error;
        const detail = parsed?.error
          ? String(parsed.error)
          : (typeof args?.path === 'string' ? args.path : (typeof args?.query === 'string' ? args.query : (typeof args?.pattern === 'string' ? args.pattern : (typeof args?.name === 'string' ? args.name : 'selesai'))));
        return {
          ...parsed,
          ok,
          summary: clean(`${toolName} (${detail}) -> ${ok ? 'ok' : 'gagal'}`, 220),
        };
      } catch (err) {
        const msg = clean(err?.message || 'TOOL_ERROR', 160);
        return { ok: false, error: msg, summary: clean(`${toolName}: ${msg}`, 220) };
      } finally {
        unregisterContext(ctxKey);
      }
    },
  };
}

function parseSynthesisSections(synthesisText) {
  const txt = String(synthesisText || '').trim();
  const pick = (label) => {
    const re = new RegExp(`(?:^|\\n)\\s*${label}\\s*:\\s*([\\s\\S]*?)(?=\\n\\s*(?:Keputusan|Dasar utama|Sisa perbedaan)\\s*:|$)`, 'i');
    const m = re.exec(txt);
    return m ? m[1].trim() : '';
  };
  return {
    decision: pick('Keputusan') || txt.slice(0, 600),
    basis: pick('Dasar utama') || '',
    dissent: pick('Sisa perbedaan') || '',
  };
}

function createCouncilEngine({
  activityJournal = null,
  cyberProvider = () => null,
  team = null,
  settings = null,
  proposalsFile,
  projectsFile,
  stateFile = null,
  appendDurable,
  readJsonl,
  isProtectedRoot = () => false,
  defaultRoot = null,
} = {}) {
  if (!proposalsFile || !projectsFile || typeof appendDurable !== 'function' || typeof readJsonl !== 'function') {
    throw Error('COUNCIL_ENGINE_DEPS_REQUIRED');
  }

  const proposals = new Map();
  const projects = new Map();
  let handledCases = new Set();

  const applyProposalRow = row => {
    if (!row || typeof row !== 'object' || !row.proposalId) return;
    const prev = proposals.get(row.proposalId) || {};
    proposals.set(row.proposalId, { ...prev, ...row });
  };
  const applyProjectRow = row => {
    if (!row || typeof row !== 'object' || !row.projectId) return;
    const prev = projects.get(row.projectId) || {};
    projects.set(row.projectId, { ...prev, ...row });
  };

  for (const row of readJsonl(proposalsFile)) applyProposalRow(row);
  for (const row of readJsonl(projectsFile)) applyProjectRow(row);
  if (stateFile) {
    try {
      const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (Array.isArray(st?.handledCases)) handledCases = new Set(st.handledCases.filter(x => typeof x === 'string').slice(-300));
    } catch {}
  }
  const saveState = () => {
    if (!stateFile) return;
    try { fs.writeFileSync(stateFile, JSON.stringify({ handledCases: [...handledCases].slice(-300) })); } catch {}
  };

  function writeProposal(row) {
    const r = { updatedAt: Date.now(), ...row };
    appendDurable(proposalsFile, r);
    applyProposalRow(r);
    return proposals.get(r.proposalId);
  }
  function writeProject(row) {
    const r = { updatedAt: Date.now(), ...row };
    appendDurable(projectsFile, r);
    applyProjectRow(r);
    return projects.get(r.projectId);
  }

  // Real Core case detection (strictly zero simulated data).
  function collectCases(now = Date.now()) {
    const cases = [];
    const seen = new Set();
    const pushCase = c => {
      if (!c || !c.id || seen.has(c.id)) return;
      seen.add(c.id);
      cases.push({ ...c, discussed: handledCases.has(c.id) });
    };

    const journalRows = activityJournal ? activityJournal.recent(300) : [];

    // 1. Werkudara critical review verdicts in unified activity journal
    for (const r of journalRows) {
      if (!r || r.source !== 'werkudara') continue;
      const isCritTeguran = r.kind === 'teguran' && String(r.status || '').toLowerCase() === 'kritis';
      const isCritVerdict = r.kind === 'verdict' && /kritis|critical|fail|gagal/i.test(String(r.verdict || ''));
      if (!isCritTeguran && !isCritVerdict) continue;
      const detail = clean(r.detail || r.verdict || 'Vonis kritis Werkudara', 300);
      const id = hashId('case_wk', `${r.summary || r.turnId || r.t}:${detail.slice(0, 80)}`);
      pushCase({
        id,
        source: 'werkudara',
        domain: 'Pengawasan Werkudara',
        severity: 'KRITIS',
        title: clean(`Vonis Kritis Werkudara (${r.actor || 'agen'})`, 120),
        trigger: detail,
        actor: r.actor || 'werkudara',
        at: typeof r.t === 'number' ? r.t : now,
      });
    }

    // 2. Active Cybersec incidents / alerts / failed patrols
    let cyber = null;
    try { cyber = typeof cyberProvider === 'function' ? cyberProvider() : null; } catch {}
    if (cyber && typeof cyber === 'object') {
      const alerts = Array.isArray(cyber.alerts) ? cyber.alerts : [];
      for (const a of alerts) {
        if (!a || typeof a !== 'object') continue;
        const title = clean(a.title || a.summary || 'Insiden Keamanan Cybersec', 120);
        const detail = clean(a.summary || a.detail || a.title || 'Insiden keamanan aktif terdeteksi Damar Cyber.', 300);
        const id = hashId('case_cy', `${a.id || title}:${detail.slice(0, 80)}`);
        pushCase({
          id,
          source: 'cybersec',
          domain: 'Cyber Defense',
          severity: clean(String(a.severity || 'TINGGI').toUpperCase(), 20),
          title,
          trigger: detail,
          actor: 'werkudara',
          at: typeof a.at === 'number' ? a.at : (Date.parse(a.at || a.updatedAt || '') || now),
        });
      }
      if (Number(cyber.openIncidents || 0) > 0 && alerts.length === 0) {
        const count = Number(cyber.openIncidents);
        pushCase({
          id: hashId('case_cy_open', `open-${count}`),
          source: 'cybersec',
          domain: 'Cyber Defense',
          severity: 'KRITIS',
          title: `${count} Insiden Aktif Damar Cyber`,
          trigger: `Damar Cyber melaporkan ${count} insiden keamanan aktif yang belum ditutup.`,
          actor: 'werkudara',
          at: now,
        });
      }
      const patroli = Array.isArray(cyber.patroli) ? cyber.patroli : [];
      for (const p of patroli) {
        if (!p || (!p.error && p.state !== 'FAILED')) continue;
        const detail = clean(p.error || p.outputPreview || 'Patroli keamanan gagal.', 300);
        const id = hashId('case_patrol', `${p.runId || p.kind || ''}:${detail.slice(0, 80)}`);
        pushCase({
          id,
          source: 'cybersec',
          domain: 'Patroli Cybersec',
          severity: 'TINGGI',
          title: clean(`Temuan Patroli Cybersec (${p.kind || 'sistem'})`, 120),
          trigger: detail,
          actor: 'werkudara',
          at: typeof p.updatedAt === 'number' ? p.updatedAt : (typeof p.createdAt === 'number' ? p.createdAt : now),
        });
      }
    }

    // 3. Repeated agent turn failures (>= 2 FAILED turns within 2 hours)
    const windowStart = now - 2 * 60 * 60 * 1000;
    const failedTurns = journalRows.filter(r => r && r.source === 'turn' && r.kind === 'turn_end' && r.status === 'FAILED' && (typeof r.t === 'number' ? r.t >= windowStart : true));
    if (failedTurns.length >= 2) {
      const latest = failedTurns[failedTurns.length - 1];
      const reasons = [...new Set(failedTurns.map(r => clean(r.detail || 'UNKNOWN', 80)).filter(Boolean))].slice(-3);
      const id = hashId('case_turns', `${failedTurns.length}:${latest.turnId || latest.t}`);
      pushCase({
        id,
        source: 'turn_failures',
        domain: 'Stabilitas Giliran',
        severity: failedTurns.length >= 3 ? 'KRITIS' : 'TINGGI',
        title: `Kegagalan Giliran Berulang (${failedTurns.length}x)`,
        trigger: `Terjadi ${failedTurns.length} kegagalan giliran dalam 2 jam terakhir. Pola galat: ${reasons.join('; ') || 'tidak diketahui'}.`,
        actor: 'damar',
        count: failedTurns.length,
        at: typeof latest.t === 'number' ? latest.t : now,
      });
    }

    cases.sort((a, b) => (b.at || 0) - (a.at || 0));
    return cases.slice(0, 24);
  }

  function startFromCase(caseId, { autonomous = true, cliSession = null, root = null } = {}) {
    if (!team) throw Object.assign(Error('PANDAWA_TEAM_UNAVAILABLE'), { status: 503 });
    const all = collectCases();
    const picked = all.find(c => c.id === caseId);
    if (!picked) throw Object.assign(Error('CASE_NOT_FOUND'), { status: 404 });
    const topic = clean(`[CASE ${picked.domain}] ${picked.title} — ${picked.trigger}`, 4000);
    const sid = cliSession || AUTONOMOUS_SESSION_ID;
    const started = team.start({
      cliSession: sid,
      root: root || defaultRoot || null,
      mode: 'debate',
      topic,
      caseId: picked.id,
      autonomous: Boolean(autonomous),
    });
    handledCases.add(picked.id);
    saveState();
    try {
      activityJournal?.record?.({
        source: 'pandawa',
        actor: 'damar',
        kind: 'autonomous_case_started',
        discussionId: started.discussionId,
        detail: `${picked.id}: ${picked.title}`,
      });
    } catch {}
    return { case: picked, discussion: started };
  }

  function tickAutonomous() {
    if (!team) return { started: false, reason: 'TEAM_UNAVAILABLE' };
    const counts = team.counts?.() || { running: 0 };
    if (counts.running >= 2) return { started: false, reason: 'MAX_DISCUSSIONS_REACHED' };
    const activeAuto = (team.list?.(AUTONOMOUS_SESSION_ID, 'owner') || []).some(d => d.state === 'RUNNING');
    if (activeAuto) return { started: false, reason: 'AUTONOMOUS_ALREADY_RUNNING' };
    const pending = collectCases().filter(c => !c.discussed && (c.severity === 'KRITIS' || c.source === 'cybersec' || c.source === 'turn_failures'));
    if (!pending.length) return { started: false, reason: 'NO_NEW_CASE' };
    try {
      const res = startFromCase(pending[0].id, { autonomous: true });
      return { started: true, caseId: pending[0].id, discussionId: res.discussion.discussionId };
    } catch (err) {
      return { started: false, reason: clean(err?.message || 'START_FAILED', 80) };
    }
  }

  function createProposalFromDiscussion(discussion, synthesisText) {
    if (!discussion || !discussion.discussionId) return null;
    // Avoid duplicate proposal for same discussion + synthesis length
    const existing = [...proposals.values()].find(p => p.discussionId === discussion.discussionId && p.status === 'PENDING_OWNER');
    if (existing) return existing;

    const events = Array.isArray(discussion.events) ? discussion.events : [];
    const sec = parseSynthesisSections(synthesisText);
    const literature = [];
    const hypotheses = [];
    const packages = [];
    const dataRequirements = [];

    for (const e of events) {
      if (e.type === 'tool_step' && e.summary) {
        const line = `[${e.member || 'pandawa'}] ${e.summary}`;
        if (!literature.includes(line)) literature.push(line);
      } else if (e.type === 'message' && e.member && e.text) {
        const snippet = clean(e.text, 240);
        if (hypotheses.length < 8) hypotheses.push(`${e.member}: ${snippet}`);
        if (!packages.some(p => p.agent === e.member)) {
          packages.push({
            agent: e.member,
            label: `Kontribusi ${e.member.charAt(0).toUpperCase() + e.member.slice(1)}`,
            detail: snippet,
          });
        }
      }
    }
    if (sec.basis) dataRequirements.push(`Dasar bukti utama: ${clean(sec.basis, 280)}`);
    if (literature.length) dataRequirements.push(`Sumber riset & berkas terverifikasi: ${literature.length} langkah tool.`);
    if (!dataRequirements.length) dataRequirements.push('Konfirmasi data & lingkup berkas pada folder tujuan project.');

    const proposalId = 'prop_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const created = writeProposal({
      proposalId,
      discussionId: discussion.discussionId,
      caseId: discussion.caseId || null,
      autonomous: discussion.autonomous === true,
      title: clean(discussion.topic || 'Pengajuan Pandawa Council', 160),
      domain: discussion.caseId ? 'Kasus Otonom Core' : 'Pandawa Council',
      trigger: clean(discussion.topic || '', 360),
      mission: clean(sec.decision || synthesisText || discussion.topic, 800),
      basis: clean(sec.basis, 600),
      dissent: clean(sec.dissent, 400),
      synthesis: clean(synthesisText, 2400),
      literature: literature.slice(0, 12),
      hypotheses: hypotheses.slice(0, 8),
      packages: packages.slice(0, 5),
      dataRequirements,
      suggestedRoot: typeof discussion.root === 'string' && discussion.root ? discussion.root : null,
      status: 'PENDING_OWNER',
      createdAt: Date.now(),
    });
    try {
      activityJournal?.record?.({
        source: 'pandawa',
        actor: 'damar',
        kind: 'proposal_created',
        discussionId: discussion.discussionId,
        detail: `${proposalId}: ${created.title}`,
      });
    } catch {}
    return created;
  }

  function decideProposal(proposalId, { decision, note = '', projectKind = 'new', targetDir = null, existingProjectId = null } = {}) {
    const prop = proposals.get(proposalId);
    if (!prop) throw Object.assign(Error('PROPOSAL_NOT_FOUND'), { status: 404 });
    if (!['approve', 'reject', 'revise'].includes(decision)) throw Object.assign(Error('DECISION_INVALID'), { status: 400 });
    const cleanNote = clean(note, 1000);

    if (decision === 'reject') {
      const updated = writeProposal({ proposalId, status: 'REJECTED', ownerNote: cleanNote || null, decidedAt: Date.now() });
      try { activityJournal?.record?.({ source: 'pandawa', actor: 'owner', kind: 'proposal_rejected', discussionId: prop.discussionId, detail: cleanNote || prop.title }); } catch {}
      return { proposal: updated, project: null };
    }

    if (decision === 'revise') {
      const updated = writeProposal({ proposalId, status: 'REVISION_REQUESTED', ownerNote: cleanNote || null, decidedAt: Date.now() });
      try { activityJournal?.record?.({ source: 'pandawa', actor: 'owner', kind: 'proposal_revise', discussionId: prop.discussionId, detail: cleanNote || prop.title }); } catch {}
      let extended = null;
      if (team && prop.discussionId) {
        try {
          extended = team.extend(prop.discussionId);
          if (cleanNote) team.interject(prop.discussionId, `Catatan revisi Owner: ${cleanNote}`);
        } catch {}
      }
      return { proposal: updated, project: null, extended };
    }

    // decision === 'approve'
    const kind = projectKind === 'improvement' ? 'improvement' : 'new';
    let resolvedDir = null;
    if (kind === 'improvement') {
      if (existingProjectId) {
        const baseProj = projects.get(existingProjectId);
        if (!baseProj) throw Object.assign(Error('EXISTING_PROJECT_NOT_FOUND'), { status: 404 });
        resolvedDir = baseProj.targetDir;
      } else if (typeof targetDir === 'string' && targetDir.trim()) {
        resolvedDir = targetDir.trim();
      } else if (prop.suggestedRoot) {
        resolvedDir = prop.suggestedRoot;
      }
    } else {
      resolvedDir = typeof targetDir === 'string' ? targetDir.trim() : '';
    }

    if (!resolvedDir || !path.isAbsolute(resolvedDir)) {
      throw Object.assign(Error('TARGET_FOLDER_REQUIRED'), { status: 400 });
    }
    let st;
    try { st = fs.statSync(resolvedDir); } catch { throw Object.assign(Error('TARGET_FOLDER_NOT_FOUND'), { status: 400 }); }
    if (!st.isDirectory()) throw Object.assign(Error('TARGET_FOLDER_NOT_DIRECTORY'), { status: 400 });
    if (isProtectedRoot(resolvedDir)) throw Object.assign(Error('TARGET_FOLDER_PROTECTED'), { status: 403 });

    const projectId = 'proj_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const project = writeProject({
      projectId,
      proposalId,
      discussionId: prop.discussionId,
      caseId: prop.caseId || null,
      title: prop.title,
      domain: prop.domain || 'Pandawa Council',
      projectKind: kind,
      existingProjectId: kind === 'improvement' ? (existingProjectId || null) : null,
      targetDir: path.resolve(resolvedDir),
      mission: prop.mission,
      strategy: Array.isArray(prop.packages) ? prop.packages : [],
      dataRequirements: Array.isArray(prop.dataRequirements) ? prop.dataRequirements : [],
      literature: Array.isArray(prop.literature) ? prop.literature : [],
      hypotheses: Array.isArray(prop.hypotheses) ? prop.hypotheses : [],
      ownerNote: cleanNote || null,
      status: 'ACTIVE',
      approvedAt: Date.now(),
    });
    const updated = writeProposal({
      proposalId,
      status: 'APPROVED',
      projectId,
      projectKind: kind,
      targetDir: project.targetDir,
      ownerNote: cleanNote || null,
      decidedAt: Date.now(),
    });
    try {
      activityJournal?.record?.({
        source: 'pandawa',
        actor: 'owner',
        kind: 'project_approved',
        discussionId: prop.discussionId,
        detail: `${projectId} (${kind}) -> ${project.targetDir}`,
      });
    } catch {}
    return { proposal: updated, project };
  }

  const listProposals = (who = 'owner') => [...proposals.values()]
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 40)
    .map(p => who === 'owner' ? p : ({
      proposalId: p.proposalId,
      discussionId: p.discussionId,
      title: p.title,
      domain: p.domain,
      status: p.status,
      createdAt: p.createdAt,
      decidedAt: p.decidedAt || null,
      projectId: p.projectId || null,
    }));

  const pendingProposals = () => [...proposals.values()]
    .filter(p => p.status === 'PENDING_OWNER')
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const listProjects = () => [...projects.values()]
    .sort((a, b) => (b.approvedAt || 0) - (a.approvedAt || 0))
    .slice(0, 64);

  async function handle(req, res, url, { who, json, body, sessions }) {
    const p = url.pathname;
    if (p === '/api/r9/pandawa/cases' && req.method === 'GET' && !url.search) {
      const cases = collectCases();
      const out = who === 'owner' ? cases : cases.map(c => ({ id: c.id, source: c.source, domain: c.domain, severity: c.severity, title: c.title, at: c.at, discussed: c.discussed }));
      return json(200, { success: true, data: { cases: out, activeDiscussions: team?.counts?.().running || 0 } });
    }
    const mCase = /^\/api\/r9\/pandawa\/cases\/(case_[a-z0-9_]{6,48})\/discuss$/.exec(p);
    if (mCase) {
      if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
      if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
      const input = await body(req, 8192).catch(() => ({}));
      let cliSession = null, root = null;
      if (input.cliSession && /^[a-f0-9]{64}$/.test(input.cliSession)) {
        if (input.client && sessions) sessions.requireAttached(input.cliSession, input.client);
        cliSession = input.cliSession;
        root = sessions?.get?.(cliSession)?.cwd || null;
      }
      const resData = startFromCase(mCase[1], { autonomous: !cliSession, cliSession, root });
      return json(202, { success: true, data: resData });
    }
    if (p === '/api/r9/pandawa/proposals' && req.method === 'GET' && !url.search) {
      const all = listProposals(who);
      return json(200, { success: true, data: { proposals: all, pending: all.filter(x => x.status === 'PENDING_OWNER') } });
    }
    const mProp = /^\/api\/r9\/pandawa\/proposals\/(prop_[a-f0-9]{8,40})\/decide$/.exec(p);
    if (mProp) {
      if (req.method !== 'POST' || url.search) return json(405, { success: false, error: 'METHOD_NOT_ALLOWED' });
      if (who !== 'owner') return json(403, { success: false, error: 'OWNER_REQUIRED' });
      const input = await body(req, 16384);
      const data = decideProposal(mProp[1], input);
      return json(200, { success: true, data });
    }
    if (p === '/api/r9/pandawa/projects' && req.method === 'GET' && !url.search) {
      return json(200, { success: true, data: { projects: listProjects() } });
    }
    return false;
  }

  return {
    AUTONOMOUS_SESSION_ID,
    collectCases,
    startFromCase,
    tickAutonomous,
    createProposalFromDiscussion,
    decideProposal,
    listProposals,
    pendingProposals,
    listProjects,
    handle,
  };
}

module.exports = {
  createDiscussionToolExecutor,
  createCouncilEngine,
  isResearchTool,
  AUTONOMOUS_SESSION_ID,
};
