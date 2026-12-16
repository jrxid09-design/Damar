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
const RESEARCH_PLUGIN_RE = /(?:^|[._-])(?:search|web|fetch|browse|read|readfile|list|listdirectory|get|head|status|check|inspect|query|find|lookup|docs|wiki|arxiv|paper|news|info|stats|health|summary|recall|overview|view|show|describe|exists|calculator|currenttime|currentweather|providers|assets_near)(?:$|[._-])/i;
const MUTATING_TOOL_RE = /(?:write|writefile|edit|patch|delete|deletefile|movefile|copyfile|createdirectory|remove|erase|purge|wipe|drop|create|update|save|append|shell|exec|run|send|post|put|push|publish|pay|transfer|trade|swap|kill|stop|restart|install|uninstall|download|computer_use_)/i;

const PLUGIN_SCHEMA_FALLBACKS = Object.freeze({
  http__get: {
    description: 'Fetch external web / literature / API URL via HTTP GET (e.g. arXiv API, Crossref, GitHub, docs, RFCs) to gather real research sources.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full https:// URL to fetch (e.g. https://export.arxiv.org/api/query?search_query=all:llm&max_results=3 or https://api.crossref.org/works?query=...&rows=3).' },
      },
      required: ['url'],
    },
  },
  http__head: {
    description: 'Check external URL availability and headers via HTTP HEAD.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full https:// URL to check.' },
      },
      required: ['url'],
    },
  },
  filesystem__exists: {
    description: 'Check whether a file or directory path exists.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to check.' },
      },
      required: ['path'],
    },
  },
  filesystem__readFile: {
    description: 'Read a text file from disk.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to read.' },
      },
      required: ['path'],
    },
  },
  filesystem__listDirectory: {
    description: 'List entries inside a directory.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path to list.' },
      },
      required: ['path'],
    },
  },
});

const clean = (s, n = 400) => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim().slice(0, n);
const hashId = (prefix, seed) => prefix + '_' + crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 16);
const AUTONOMOUS_SESSION_ID = crypto.createHash('sha256').update('damar-council-autonomous-session-v1').digest('hex');

function normSigToken(value, fallback = 'umum') {
  const s = String(value ?? '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return (s || fallback).slice(0, 64);
}

function normSigSubject(actor, fallback = 'core') {
  const raw = String(actor ?? '').trim();
  if (/^mcp-[0-9a-f-]{8,}$/i.test(raw)) return 'mcp_worker';
  return normSigToken(raw, fallback);
}

// Stable case signature derived strictly from structured detection fields:
//   { category, subject, signalClass }
// Never reads free-text titles, reprimand/error text, dynamic failure counts, dynamic severity, or timestamps.
function extractCaseSignatureFields(input = {}) {
  const obj = input && typeof input === 'object' ? input : {};
  const src = normSigToken(obj.source || '', '');
  const rawDom = obj.category || (obj.domain && obj.domain !== 'Kasus Otonom Core' && obj.domain !== 'Pandawa Council' ? obj.domain : '') || '';
  const dom = normSigToken(rawDom, '');

  if (src === 'werkudara' || dom === 'pengawasan_werkudara') {
    return {
      category: 'pengawasan_werkudara',
      subject: normSigSubject(obj.subject || obj.actor || 'werkudara', 'werkudara'),
      signalClass: normSigToken(obj.signalClass || 'vonis_kritis', 'vonis_kritis'),
    };
  }
  if (src === 'turn_failures' || dom === 'stabilitas_giliran') {
    return {
      category: 'stabilitas_giliran',
      subject: normSigSubject(obj.subject || obj.actor || 'damar', 'damar'),
      signalClass: normSigToken(obj.signalClass || 'kegagalan_giliran_berulang', 'kegagalan_giliran_berulang'),
    };
  }
  if (dom === 'patroli_cybersec' || obj.patrolKind) {
    return {
      category: 'patroli_cybersec',
      subject: normSigSubject(obj.subject || obj.patrolKind || obj.actor || 'sistem', 'sistem'),
      signalClass: normSigToken(obj.signalClass || 'patroli_gagal', 'patroli_gagal'),
    };
  }
  if (src === 'cybersec' || dom === 'cyber_defense') {
    return {
      category: 'cyber_defense',
      subject: normSigSubject(obj.subject || obj.target || obj.actor || 'werkudara', 'werkudara'),
      signalClass: normSigToken(obj.signalClass || obj.alertCategory || obj.alertType || obj.ruleId || 'cyber_alert', 'cyber_alert'),
    };
  }
  return {
    category: dom || src || 'kasus_otonom',
    subject: normSigSubject(obj.subject || obj.actor || 'core', 'core'),
    signalClass: normSigToken(obj.signalClass || obj.kind || src || 'kasus_otonom', 'kasus_otonom'),
  };
}

function computeCaseSignature(input = {}) {
  const f = extractCaseSignatureFields(input);
  return hashId('csig', `${f.category}|${f.subject}|${f.signalClass}`);
}

function inferLegacyCaseSignature(record = {}) {
  if (!record || typeof record !== 'object') return null;
  if (typeof record.caseSignature === 'string' && /^csig_[0-9a-f]{16}$/.test(record.caseSignature)) {
    return {
      caseSignature: record.caseSignature,
      signatureFields: record.signatureFields && typeof record.signatureFields === 'object' ? record.signatureFields : null,
    };
  }
  if (record.autonomous === false && !record.caseId) return null;
  const cid = String(record.caseId || '');
  const txt = String(record.topic || record.title || '');
  let signatureFields = null;
  if (cid.startsWith('case_turns_') || /^\[CASE\s+Stabilitas Giliran\]/i.test(txt)) {
    signatureFields = extractCaseSignatureFields({ source: 'turn_failures', domain: 'Stabilitas Giliran', actor: 'damar' });
  } else if (cid.startsWith('case_wk_') || /^\[CASE\s+Pengawasan Werkudara\]/i.test(txt)) {
    const mActor = /Vonis Kritis Werkudara\s*\(([^)]+)\)/i.exec(txt);
    signatureFields = extractCaseSignatureFields({
      source: 'werkudara',
      domain: 'Pengawasan Werkudara',
      actor: mActor ? mActor[1].trim() : 'werkudara',
    });
  } else if (cid.startsWith('case_patrol_') || /^\[CASE\s+Patroli Cybersec\]/i.test(txt)) {
    const mKind = /Temuan Patroli Cybersec\s*\(([^)]+)\)/i.exec(txt);
    signatureFields = extractCaseSignatureFields({
      source: 'cybersec',
      domain: 'Patroli Cybersec',
      patrolKind: mKind ? mKind[1].trim() : 'sistem',
    });
  } else if (cid.startsWith('case_cy_open_') || /^\[CASE\s+Cyber Defense\]\s+\d+\s+Insiden Aktif/i.test(txt)) {
    signatureFields = extractCaseSignatureFields({
      source: 'cybersec',
      domain: 'Cyber Defense',
      actor: 'werkudara',
      signalClass: 'open_incidents',
    });
  } else if (cid.startsWith('case_cy_') || /^\[CASE\s+Cyber Defense\]/i.test(txt)) {
    signatureFields = extractCaseSignatureFields({
      source: 'cybersec',
      domain: 'Cyber Defense',
      actor: 'werkudara',
      signalClass: 'cyber_alert',
    });
  } else if (!cid && !record.autonomous) {
    return null;
  } else {
    signatureFields = extractCaseSignatureFields({
      category: 'kasus_otonom',
      subject: 'core',
      signalClass: cid.replace(/_[0-9a-f]{8,}$/i, '') || 'kasus_otonom',
    });
  }
  return { caseSignature: computeCaseSignature(signatureFields), signatureFields };
}

function mergeOccurrenceLists(...lists) {
  const byKey = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const o of list) {
      if (!o || typeof o !== 'object') continue;
      const key = o.occurrenceId
        || (o.caseId && o.sourceProposalId ? `${o.caseId}:${o.sourceProposalId}` : null)
        || (o.caseId ? `${o.caseId}:${o.discussionId || ''}` : null)
        || `${o.discussionId || ''}:${o.at || ''}:${clean(o.evidence || o.title || '', 64)}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          occurrenceId: o.occurrenceId || o.caseId || hashId('occ', key),
          caseId: o.caseId || null,
          discussionId: o.discussionId || null,
          ...(o.sourceProposalId ? { sourceProposalId: o.sourceProposalId } : {}),
          title: clean(o.title || '', 160),
          ...(o.domain ? { domain: clean(o.domain, 80) } : {}),
          ...(o.severity ? { severity: clean(o.severity, 24) } : {}),
          evidence: clean(o.evidence || o.trigger || o.title || '', 800),
          at: typeof o.at === 'number' ? o.at : Date.now(),
        });
      }
    }
  }
  return [...byKey.values()]
    .sort((a, b) => (a.at || 0) - (b.at || 0))
    .map((o, idx) => ({ ...o, occurrenceNumber: idx + 1 }));
}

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
  const fb = PLUGIN_SCHEMA_FALLBACKS[t.name] || null;
  const rawParams = (t.parameters && typeof t.parameters === 'object') ? t.parameters : null;
  const hasProps = rawParams && rawParams.properties && Object.keys(rawParams.properties).length > 0;
  return {
    type: 'function',
    function: {
      name: t.name,
      description: clean((fb && fb.description) || t.description || `Tool ${t.name}`, 320),
      parameters: hasProps ? rawParams : (fb ? fb.parameters : (rawParams || { type: 'object', properties: {} })),
    },
  };
}

const LOOPBACK_OR_PRIVATE_URL_RE = /^https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[::1?\])(?:[:/]|$)/i;

function createDiscussionToolExecutor({
  getTools = () => [],
  settings = null,
  registerContext = () => {},
  unregisterContext = () => {},
  defaultRoot = null,
  // PRE-01: every refusal decided here is reported to the policy-denial journal (optional; never blocks a discussion).
  onDenial = () => {},
} = {}) {
  const resolveTools = () => {
    try {
      const all = Array.isArray(getTools()) ? getTools() : [];
      const seen = new Set();
      const primary = [];
      const secondary = [];
      for (const t of all) {
        if (!isResearchTool(t) || seen.has(t.name)) continue;
        seen.add(t.name);
        if (RESEARCH_TOOL_ALLOW.has(t.name) || /^(?:http__(?:get|head)|git__git_|mataDewa__|calculator__)/.test(t.name)) primary.push(t);
        else secondary.push(t);
      }
      return [...primary, ...secondary].slice(0, 28);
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
        try { onDenial({ category: 'DISCUSSION_GATE', tool: toolName, args, rule: 'gateExplicit() category is blocked inside a Council discussion', mode, actor: { kind: 'council-member', id: member, discussionId } }); } catch {}
        return { ok: false, error: 'GATE_EXPLICIT_REQUIRES_OWNER', summary: `${toolName}: ditolak (aksi butuh persetujuan eksplisit Owner)` };
      }
      const allowed = resolveTools();
      const tool = allowed.find(t => t.name === toolName);
      if (!tool) {
        try { onDenial({ category: 'DISCUSSION_TOOL_CLASS', tool: toolName, args, rule: 'Council discussions offer the research/read tool class only', mode, actor: { kind: 'council-member', id: member, discussionId } }); } catch {}
        return { ok: false, error: 'TOOL_NOT_ALLOWED_IN_DISCUSSION', summary: `${toolName}: tidak tersedia di kelas riset/baca Council` };
      }
      if (mode === 'read-only' && !(tool.readOnly === true || tool.meta?.readOnly === true || RESEARCH_TOOL_ALLOW.has(tool.name))) {
        try { onDenial({ category: 'GATE_READ_ONLY', tool: toolName, args, rule: "Authority Gate mode 'read-only' refuses every consequential call", mode, actor: { kind: 'council-member', id: member, discussionId } }); } catch {}
        return { ok: false, error: 'READ_ONLY_PROFILE', summary: `${toolName}: ditolak oleh profil read-only` };
      }
      // Block SSRF against loopback / private internal Core endpoints from HTTP research tools
      if ((toolName === 'http__get' || toolName === 'http__head') && typeof args?.url === 'string' && LOOPBACK_OR_PRIVATE_URL_RE.test(args.url.trim())) {
        try { onDenial({ category: 'DISCUSSION_GATE', tool: toolName, args, rule: 'Loopback/private network URLs are blocked in Council HTTP research', mode, actor: { kind: 'council-member', id: member, discussionId } }); } catch {}
        return { ok: false, error: 'LOOPBACK_URL_BLOCKED_IN_DISCUSSION', summary: `${toolName}: URL internal/loopback ditolak pada riset eksternal` };
      }
      const effRoot = (typeof root === 'string' && root && fs.existsSync(root))
        ? root
        : (typeof defaultRoot === 'string' && defaultRoot && fs.existsSync(defaultRoot) ? defaultRoot : process.cwd());
      const ctxKey = `council:${discussionId}:${member}:${crypto.randomUUID().slice(0, 8)}`;
      const ctx = {
        root: effRoot,
        councilResearchReadOnly: true,
        cliSession: cliSession || AUTONOMOUS_SESSION_ID,
        turnId: discussionId,
        signal: signal || new AbortController().signal,
        sessionEndsAt: Date.now() + 300000,
        emit: () => {},
        requestPermission: async permCard => {
          const m = gateMode(settings?.autonomy?.() || 'mandat');
          const refuse = (category, rule) => { try { onDenial({ category, tool: permCard?.tool || toolName, args: { run: permCard?.run ?? null }, rule, mode: m, actor: { kind: 'council-member', id: member, discussionId } }); } catch {} return 'deny'; };
          if (m === 'read-only') return refuse('GATE_READ_ONLY', "Authority Gate mode 'read-only' refuses every consequential call");
          if (gateExplicit(permCard)) return refuse('DISCUSSION_GATE', 'gateExplicit() category is blocked inside a Council discussion');
          if (m === 'mandat' || m === 'nonaktif') return 'once';
          return refuse('DISCUSSION_GATE', "mode 'tanya': a Council discussion cannot raise an Owner card");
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
          : (typeof args?.path === 'string' ? args.path
            : (typeof args?.url === 'string' ? args.url.slice(0, 120)
            : (typeof args?.query === 'string' ? args.query
            : (typeof args?.pattern === 'string' ? args.pattern
            : (typeof args?.name === 'string' ? args.name
            : (typeof args?.repo === 'string' ? args.repo : 'selesai'))))));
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

const SCIENTIFIC_HYP_PARTS = [
  { key: 'statement', re: /\b(?:pernyataan|statement)\s*:\s*([^;\n]+)/i },
  { key: 'basis', re: /\b(?:dasar|basis|landasan)\s*:\s*([^;\n]+)/i },
  { key: 'prediction', re: /\b(?:prediksi|prediction)\s*:\s*([^;\n]+)/i },
  { key: 'test', re: /\b(?:cara\s+menguji(?:nya)?|pengujian|uji|how\s+to\s+test|test)\s*:\s*([^;\n]+)/i },
];

function extractScientificHypotheses(events) {
  const out = [];
  const seen = new Set();
  for (const e of (Array.isArray(events) ? events : [])) {
    if ((e.type !== 'message' && e.type !== 'interjection') || !e.text) continue;
    const text = String(e.text);
    const matched = SCIENTIFIC_HYP_PARTS.map(p => ({ key: p.key, m: p.re.exec(text) }));
    if (matched.every(x => Boolean(x.m && x.m[1] && x.m[1].trim()))) {
      const who = e.memberName || (e.member ? e.member.charAt(0).toUpperCase() + e.member.slice(1) : 'Pandawa');
      const formatted = clean(
        `[${who}] Pernyataan: ${matched[0].m[1].trim()} | Dasar: ${matched[1].m[1].trim()} | Prediksi: ${matched[2].m[1].trim()} | Cara menguji: ${matched[3].m[1].trim()}`,
        460
      );
      const sig = formatted.toLowerCase();
      if (!seen.has(sig)) {
        seen.add(sig);
        out.push(formatted);
      }
    }
  }
  return out;
}

const SOURCE_CITATION_RE = /\[sumber\s*:[^\]]{3,}\]|https?:\/\/\S+|\b[A-Za-z0-9_./-]+\.(?:cjs|mjs|js|ts|tsx|py|md|json|jsonl|html|css|sql|yaml|yml)(?:#L\d+(?:-L?\d+)?)?\b|\b(?:arxiv|doi|rfc|cve|owasp|nist)\s*[:#-]?\s*[A-Za-z0-9._/-]+/i;
const FACTUAL_OR_UNPROVEN_CLAIM_RE = /\b(?:faktanya|terbukti|pasti|disebabkan\s+oleh|akar\s+masalah(?:nya)?|menyebabkan|kebocoran|galat|kegagalan|menunjukkan\s+bahwa|berdasarkan\s+data|\d+(?:[.,]\d+)?\s*(?:%|mb|gb|kb|ms|detik|baris|kali))\b/i;
const UNPROVEN_CLAIM_RE = /\b(?:hipotesis|dugaan|kemungkinan|diduga|berpotensi|belum\s+terbukti|prediksi|asumsi|perkiraan|diperkirakan)\b/i;
const DISSENT_SIGNAL_RE = /\b(?:dissent|keberatan|tidak\s+setuju|tidak\s+sepakat|menolak|tetap\s+menolak|menyanggah|sanggahan\s+bertahan|berbeda\s+pendapat|catatan\s+keberatan|syarat\s+wajib\s+yang\s+belum\s+terpenuhi)\b/i;
const FULL_CONCESSION_RE = /^\W*(?:setuju\s+penuh|sepenuhnya\s+setuju|saya\s+mencabut\s+keberatan)\b/i;

function extractSurvivingDissent(events, synthesisDissent = '') {
  const latestByMember = new Map();
  for (const e of (Array.isArray(events) ? events : [])) {
    if ((e.type === 'message' || e.type === 'interjection') && e.member && e.member !== 'damar' && e.text) {
      latestByMember.set(e.member, e);
    }
  }
  const surviving = [];
  for (const [member, ev] of latestByMember.entries()) {
    const txt = String(ev.text || '').trim();
    if (!txt || FULL_CONCESSION_RE.test(txt)) continue;
    if (DISSENT_SIGNAL_RE.test(txt) || ev.dissent === true) {
      const who = ev.memberName || (member.charAt(0).toUpperCase() + member.slice(1));
      surviving.push(`${who}: ${clean(txt, 220)}`);
    }
  }
  const rawSyn = String(synthesisDissent || '').trim();
  const synIsEmpty = !rawSyn || /^(?:tidak\s+ada|nihil|none|tidak\s+ada\s+perbedaan)\.?$/i.test(rawSyn);
  if (!synIsEmpty) {
    if (surviving.length) {
      const missing = surviving.filter(s => !rawSyn.toLowerCase().includes(s.split(':')[0].toLowerCase()));
      return clean([rawSyn, ...missing].join(' | '), 600);
    }
    return clean(rawSyn, 600);
  }
  if (surviving.length) return clean(surviving.join(' | '), 600);
  return 'Tidak ada dissent yang bertahan (seluruh klaim konvergen berdasar bukti).';
}

function evaluateProposalQualityGate({ events = [], literature = [], hypotheses = [], dissent = '' } = {}) {
  const memberTurns = (Array.isArray(events) ? events : []).filter(e => (e.type === 'message' || e.type === 'interjection') && e.member && e.member !== 'damar' && e.text);
  const combinedText = memberTurns.map(e => String(e.text || '')).join('\n');
  const makesFactualClaims = FACTUAL_OR_UNPROVEN_CLAIM_RE.test(combinedText);
  const hasUnprovenClaims = UNPROVEN_CLAIM_RE.test(combinedText) || (makesFactualClaims && literature.length === 0);
  const deficiencies = [];

  if (makesFactualClaims && literature.length === 0) {
    deficiencies.push('Diskusi membuat klaim faktual tetapi bidang literatur kosong (0 sumber/berkas/tool riset berhasil dikonsultasikan selama diskusi).');
  }
  if (hasUnprovenClaims && hypotheses.length === 0) {
    deficiencies.push('Diskusi memuat klaim yang belum terbukti tanpa hipotesis berformat ilmiah lengkap (Pernyataan, Dasar, Prediksi, Cara menguji).');
  }
  if (!dissent || !String(dissent).trim()) {
    deficiencies.push('Catatan dissent belum tercatat.');
  }

  return {
    passed: deficiencies.length === 0,
    consultedSourcesCount: literature.length,
    scientificHypothesesCount: hypotheses.length,
    makesFactualClaims,
    hasUnprovenClaims,
    hasDissentRecord: Boolean(dissent && String(dissent).trim()),
    deficiencies,
    checkedAt: Date.now(),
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
  // PRE-01: every refusal decided here is reported to the policy-denial journal (optional; never blocks a discussion).
  onDenial = () => {},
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
      if (Array.isArray(st?.handledCases)) handledCases = new Set(st.handledCases.filter(x => typeof x === 'string').slice(-1000));
    } catch {}
  }
  const saveState = () => {
    if (!stateFile) return;
    try { fs.writeFileSync(stateFile, JSON.stringify({ handledCases: [...handledCases].slice(-1000) })); } catch {}
  };

  function writeProposal(row) {
    const prev = row?.proposalId ? proposals.get(row.proposalId) : null;
    const now = Date.now();
    const minTs = prev ? Math.max(prev.updatedAt || 0, prev.createdAt || 0) + 1 : 0;
    const r = { ...row, updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : Math.max(now, minTs) };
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

  function buildOccurrenceFromCase(c, discussionId = null) {
    return {
      occurrenceId: c.id,
      caseId: c.id,
      ...(discussionId ? { discussionId } : {}),
      title: clean(c.title, 160),
      domain: clean(c.domain, 80),
      severity: clean(c.severity, 24),
      evidence: clean(c.trigger, 800),
      at: typeof c.at === 'number' ? c.at : Date.now(),
    };
  }

  function legacyOccurrenceOfProposal(p) {
    return {
      occurrenceId: p.caseId || p.discussionId || p.proposalId,
      caseId: p.caseId || null,
      discussionId: p.discussionId || null,
      sourceProposalId: p.proposalId,
      title: clean(p.title || 'Pengajuan Pandawa Council', 160),
      evidence: clean(p.trigger || p.title || '', 800),
      at: typeof p.createdAt === 'number' ? p.createdAt : (typeof p.updatedAt === 'number' ? p.updatedAt : Date.now()),
    };
  }

  // One-time / idempotent backlog consolidation:
  //  - Links legacy autonomous discussions to their caseSignature without altering transcript content.
  //  - Groups all PENDING_OWNER proposals sharing a caseSignature into 1 canonical PENDING_OWNER proposal
  //    carrying the combined chronological occurrence history; absorbed duplicates are marked MERGED with
  //    mergedInto -> canonical.proposalId (nothing deleted, no decision made on Owner's behalf).
  function consolidateBacklog() {
    let linkedDiscussions = 0;
    let consolidatedGroups = 0;
    let mergedProposals = 0;

    if (team && typeof team.listAll === 'function' && typeof team.linkSignature === 'function') {
      for (const d of team.listAll('owner')) {
        if (!d || !d.discussionId || d.caseSignature) continue;
        const inf = inferLegacyCaseSignature(d);
        if (!inf) continue;
        team.linkSignature(d.discussionId, {
          caseSignature: inf.caseSignature,
          signatureFields: inf.signatureFields,
          occurrence: {
            occurrenceId: d.caseId || d.discussionId,
            caseId: d.caseId || null,
            discussionId: d.discussionId,
            title: clean(d.topic || '', 160),
            evidence: clean(d.topic || '', 800),
            at: typeof d.createdAt === 'number' ? d.createdAt : Date.now(),
          },
        });
        linkedDiscussions++;
      }
    }

    const bySig = new Map();
    for (const p of proposals.values()) {
      if (!p || p.status !== 'PENDING_OWNER') continue;
      const inf = inferLegacyCaseSignature(p);
      if (!inf) continue;
      const bucket = bySig.get(inf.caseSignature) || [];
      bucket.push({ prop: p, sig: inf.caseSignature, fields: p.signatureFields || inf.signatureFields });
      bySig.set(inf.caseSignature, bucket);
    }

    for (const [sig, entries] of bySig.entries()) {
      entries.sort((a, b) => ((a.prop.createdAt || 0) - (b.prop.createdAt || 0)) || String(a.prop.proposalId).localeCompare(String(b.prop.proposalId)));
      if (entries.length === 1) {
        const only = entries[0].prop;
        const occs = mergeOccurrenceLists(only.occurrences, [legacyOccurrenceOfProposal(only)]);
        const latestDisc = team?.findLatestBySignature?.(sig) || null;
        const targetDiscId = latestDisc?.discussionId || only.discussionId;
        if (only.caseSignature === sig && only.discussionId === targetDiscId && Array.isArray(only.occurrences) && only.occurrences.length >= 1) continue;
        writeProposal({
          proposalId: only.proposalId,
          discussionId: targetDiscId,
          caseSignature: sig,
          signatureFields: entries[0].fields,
          occurrences: occs,
          occurrenceCount: occs.length,
          updatedAt: only.updatedAt || only.createdAt || Date.now(),
        });
        continue;
      }

      consolidatedGroups++;
      const canonicalEntry = entries[entries.length - 1];
      const canonical = canonicalEntry.prop;
      const absorbed = entries.slice(0, -1).map(e => e.prop);
      const mergedOccurrences = mergeOccurrenceLists(
        ...entries.map(e => (Array.isArray(e.prop.occurrences) && e.prop.occurrences.length ? e.prop.occurrences : [legacyOccurrenceOfProposal(e.prop)]))
      );
      const allMergedFrom = [...new Set([
        ...entries.flatMap(e => (Array.isArray(e.prop.mergedFrom) ? e.prop.mergedFrom : [])),
        ...absorbed.map(p => p.proposalId),
      ])].filter(id => id && id !== canonical.proposalId);
      const allDiscussionIds = [...new Set(
        entries.flatMap(e => [...(Array.isArray(e.prop.discussionIds) ? e.prop.discussionIds : []), e.prop.discussionId]).filter(Boolean)
      )];
      const combinedLiterature = [...new Set(
        entries.flatMap(e => (Array.isArray(e.prop.literature) ? e.prop.literature : []))
      )].slice(-16);
      const latestDisc = team?.findLatestBySignature?.(sig) || null;
      const now = Date.now();

      for (const oldProp of absorbed) {
        writeProposal({
          proposalId: oldProp.proposalId,
          caseSignature: sig,
          signatureFields: canonicalEntry.fields,
          status: 'MERGED',
          mergedInto: canonical.proposalId,
          mergedAt: now,
        });
        mergedProposals++;
      }

      const baseReqs = (Array.isArray(canonical.dataRequirements) ? canonical.dataRequirements : [])
        .filter(x => !/^Riwayat kemunculan tercatat:/i.test(String(x)));
      baseReqs.push(`Riwayat kemunculan tercatat: ${mergedOccurrences.length} kejadian terkonsolidasi.`);

      writeProposal({
        proposalId: canonical.proposalId,
        discussionId: latestDisc?.discussionId || canonical.discussionId,
        discussionIds: allDiscussionIds,
        caseSignature: sig,
        signatureFields: canonicalEntry.fields,
        occurrences: mergedOccurrences,
        occurrenceCount: mergedOccurrences.length,
        mergedFrom: allMergedFrom,
        literature: combinedLiterature,
        dataRequirements: baseReqs,
        status: 'PENDING_OWNER',
        consolidatedAt: now,
      });
    }

    if (mergedProposals > 0 || linkedDiscussions > 0) {
      try {
        activityJournal?.record?.({
          source: 'pandawa',
          actor: 'damar',
          kind: 'council_backlog_consolidated',
          detail: `${consolidatedGroups} kelompok kasus, ${mergedProposals} proposal MERGED, ${linkedDiscussions} diskusi dikaitkan tanda tangan.`,
        });
      } catch {}
    }

    return { consolidatedGroups, mergedProposals, linkedDiscussions };
  }

  // Real Core case detection (strictly zero simulated data).
  function collectCases(now = Date.now()) {
    const cases = [];
    const seen = new Set();
    const pushCase = c => {
      if (!c || !c.id || seen.has(c.id)) return;
      seen.add(c.id);
      const signatureFields = extractCaseSignatureFields(c);
      const caseSignature = computeCaseSignature(signatureFields);
      const existingDisc = team?.findLatestBySignature?.(caseSignature) || null;
      cases.push({
        ...c,
        caseSignature,
        signatureFields,
        existingDiscussionId: existingDisc?.discussionId || null,
        discussed: handledCases.has(c.id),
      });
    };

    const journalRows = activityJournal ? activityJournal.recent(1000) : [];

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
        signalClass: 'vonis_kritis',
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
          signalClass: a.category || a.type || a.ruleId || a.code || 'cyber_alert',
          severity: clean(String(a.severity || 'TINGGI').toUpperCase(), 20),
          title,
          trigger: detail,
          actor: a.target || a.service || a.host || a.actor || 'werkudara',
          at: typeof a.at === 'number' ? a.at : (Date.parse(a.at || a.updatedAt || '') || now),
        });
      }
      if (Number(cyber.openIncidents || 0) > 0 && alerts.length === 0) {
        const count = Number(cyber.openIncidents);
        pushCase({
          id: hashId('case_cy_open', `open-${count}`),
          source: 'cybersec',
          domain: 'Cyber Defense',
          signalClass: 'open_incidents',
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
          patrolKind: p.kind || 'sistem',
          signalClass: 'patroli_gagal',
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
        signalClass: 'kegagalan_giliran_berulang',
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

  function startFromCase(caseId, { autonomous = true, cliSession = null, root = null, extraCases = [] } = {}) {
    if (!team) throw Object.assign(Error('PANDAWA_TEAM_UNAVAILABLE'), { status: 503 });
    const all = collectCases();
    const picked = all.find(c => c.id === caseId);
    if (!picked) throw Object.assign(Error('CASE_NOT_FOUND'), { status: 404 });
    const topic = clean(`[CASE ${picked.domain}] ${picked.title} — ${picked.trigger}`, 4000);
    const sid = cliSession || AUTONOMOUS_SESSION_ID;

    // Requirement 5: Owner manual path is excluded from autonomous deduplication.
    if (!autonomous) {
      const startedManual = team.start({
        cliSession: sid,
        root: root || defaultRoot || null,
        mode: 'debate',
        topic,
        caseId: picked.id,
        autonomous: false,
      });
      return { case: picked, discussion: startedManual, reopened: false };
    }

    const batchCases = [...(Array.isArray(extraCases) ? extraCases : []), picked]
      .filter((c, i, arr) => c && c.id && arr.findIndex(x => x?.id === c.id) === i)
      .sort((a, b) => (a.at || 0) - (b.at || 0));
    const occs = batchCases.map(c => buildOccurrenceFromCase(c));

    // Requirement 2: Reopen the LAST existing discussion sharing this caseSignature (any state), never create a duplicate.
    const existing = typeof team.findLatestBySignature === 'function'
      ? team.findLatestBySignature(picked.caseSignature)
      : null;

    if (existing && typeof team.reopenCase === 'function') {
      const reopened = team.reopenCase(existing.discussionId, {
        caseId: picked.id,
        caseSignature: picked.caseSignature,
        signatureFields: picked.signatureFields,
        occurrences: occs.map(o => ({ ...o, discussionId: existing.discussionId })),
      });
      for (const c of batchCases) handledCases.add(c.id);
      saveState();
      try {
        activityJournal?.record?.({
          source: 'pandawa',
          actor: 'damar',
          kind: 'autonomous_case_reopened',
          discussionId: reopened.discussionId,
          detail: `${picked.caseSignature} (#${reopened.occurrenceCount}): ${picked.title}`,
        });
      } catch {}
      return { case: picked, discussion: reopened, reopened: true };
    }

    const started = team.start({
      cliSession: sid,
      root: root || defaultRoot || null,
      mode: 'debate',
      topic,
      caseId: picked.id,
      caseSignature: picked.caseSignature,
      signatureFields: picked.signatureFields,
      occurrences: occs,
      autonomous: true,
    });
    for (const c of batchCases) handledCases.add(c.id);
    saveState();
    try {
      activityJournal?.record?.({
        source: 'pandawa',
        actor: 'damar',
        kind: 'autonomous_case_started',
        discussionId: started.discussionId,
        detail: `${picked.id} (${picked.caseSignature}): ${picked.title}`,
      });
    } catch {}
    return { case: picked, discussion: started, reopened: false };
  }

  function tickAutonomous() {
    // A settings change can arrive while the host awaits the posture refresh.
    if (settings?.automation?.().councilAuto === false) return { started: false, reason: 'AUTOMATION_DISABLED' };
    if (!team) return { started: false, reason: 'TEAM_UNAVAILABLE' };
    const counts = team.counts?.() || { running: 0 };
    if (counts.running >= 2) return { started: false, reason: 'MAX_DISCUSSIONS_REACHED' };
    const activeAuto = (team.list?.(AUTONOMOUS_SESSION_ID, 'owner') || []).some(d => d.state === 'RUNNING');
    if (activeAuto) return { started: false, reason: 'AUTONOMOUS_ALREADY_RUNNING' };
    const pending = collectCases().filter(c => !c.discussed && (c.severity === 'KRITIS' || c.source === 'cybersec' || c.source === 'turn_failures'));
    if (!pending.length) return { started: false, reason: 'NO_NEW_CASE' };
    try {
      const chosen = pending[0];
      const extraCases = pending.slice(1).filter(c => c.caseSignature === chosen.caseSignature);
      const res = startFromCase(chosen.id, { autonomous: true, extraCases });
      return {
        started: true,
        reopened: res.reopened === true,
        caseId: chosen.id,
        caseSignature: chosen.caseSignature,
        discussionId: res.discussion.discussionId,
      };
    } catch (err) {
      return { started: false, reason: clean(err?.message || 'START_FAILED', 80) };
    }
  }

  function createProposalFromDiscussion(discussion, synthesisText) {
    if (!discussion || !discussion.discussionId) return null;
    const isManualOwner = discussion.autonomous !== true && !discussion.caseSignature && !discussion.caseId;
    const sigInfo = isManualOwner ? null : inferLegacyCaseSignature(discussion);
    const sig = sigInfo?.caseSignature || null;
    const sigFields = discussion.signatureFields || sigInfo?.signatureFields || null;

    // For manual Owner discussions (no autonomous signature), avoid exact duplicate PENDING_OWNER on same discussionId.
    if (!sig) {
      const existingManual = [...proposals.values()].find(p => p.discussionId === discussion.discussionId && p.status === 'PENDING_OWNER');
      if (existingManual) return existingManual;
    }

    const events = Array.isArray(discussion.events) ? discussion.events : [];
    const sec = parseSynthesisSections(synthesisText);
    const literature = [];
    const packages = [];
    const dataRequirements = [];

    // Literature ONLY includes tool_step events that genuinely succeeded (ok === true) during the discussion,
    // plus verified citations explicitly grounded by successful tool steps.
    for (const e of events) {
      if (e.type === 'tool_step' && e.ok === true && e.summary) {
        const who = e.memberName || e.member || 'pandawa';
        const line = `[${who}] ${e.summary}`;
        if (!literature.includes(line)) literature.push(line);
      }
    }

    // Latest substantive contribution per member for strategy packages (preserving canonical name & role)
    const latestMemberTurn = new Map();
    for (const e of events) {
      if ((e.type === 'message' || e.type === 'interjection') && e.member && e.member !== 'damar' && e.text) {
        latestMemberTurn.set(e.member, e);
      }
    }
    for (const [memberId, e] of latestMemberTurn.entries()) {
      const displayName = e.memberName || (memberId.charAt(0).toUpperCase() + memberId.slice(1));
      const roleTag = e.memberRole ? ` (${clean(e.memberRole, 60)})` : '';
      packages.push({
        agent: memberId,
        label: `Kontribusi ${displayName}${roleTag}`,
        detail: clean(e.text, 260),
      });
    }

    const hypotheses = extractScientificHypotheses(events);
    const finalDissent = extractSurvivingDissent(events, sec.dissent);
    const qualityGate = evaluateProposalQualityGate({
      events,
      literature,
      hypotheses,
      dissent: finalDissent,
    });

    if (sec.basis) dataRequirements.push(`Dasar bukti utama: ${clean(sec.basis, 280)}`);
    if (literature.length) {
      dataRequirements.push(`Sumber riset & berkas terverifikasi: ${literature.length} langkah tool berhasil.`);
    }
    if (!qualityGate.passed) {
      for (const def of qualityGate.deficiencies) {
        dataRequirements.push(`PERINGATAN MUTU PROPOSAL: ${clean(def, 260)}`);
      }
    }
    if (!dataRequirements.length) dataRequirements.push('Konfirmasi data & lingkup berkas pada folder tujuan project.');

    const honestMissionPrefix = !qualityGate.passed && qualityGate.makesFactualClaims && literature.length === 0
      ? '[PERINGATAN MUTU: Klaim faktual tanpa literatur terverifikasi] '
      : '';
    const missionText = clean(honestMissionPrefix + (sec.decision || synthesisText || discussion.topic), 800);

    const discOccurrences = Array.isArray(discussion.occurrences) && discussion.occurrences.length
      ? discussion.occurrences.map(o => ({ ...o, discussionId: o.discussionId || discussion.discussionId }))
      : (sig ? [{
          occurrenceId: discussion.caseId || discussion.discussionId,
          caseId: discussion.caseId || null,
          discussionId: discussion.discussionId,
          title: clean(discussion.topic || 'Pengajuan Pandawa Council', 160),
          evidence: clean(discussion.topic || '', 800),
          at: typeof discussion.updatedAt === 'number' ? discussion.updatedAt : Date.now(),
        }] : []);

    // Requirement 3: Maximum ONE PENDING_OWNER proposal per caseSignature forever.
    const existingBySig = sig
      ? [...proposals.values()].find(p => p.status === 'PENDING_OWNER' && (p.caseSignature || inferLegacyCaseSignature(p)?.caseSignature) === sig)
      : null;

    if (existingBySig) {
      const mergedOccurrences = mergeOccurrenceLists(
        Array.isArray(existingBySig.occurrences) && existingBySig.occurrences.length
          ? existingBySig.occurrences
          : [legacyOccurrenceOfProposal(existingBySig)],
        discOccurrences
      );
      const mergedLit = literature.length
        ? [...new Set([...(Array.isArray(existingBySig.literature) ? existingBySig.literature : []), ...literature])].slice(-16)
        : (qualityGate.makesFactualClaims ? [] : (Array.isArray(existingBySig.literature) ? existingBySig.literature.slice(-16) : []));
      const mergedHyp = hypotheses.length
        ? [...new Set([...(Array.isArray(existingBySig.hypotheses) ? existingBySig.hypotheses : []), ...hypotheses])].slice(-8)
        : [];
      const allDiscussionIds = [...new Set([
        ...(Array.isArray(existingBySig.discussionIds) ? existingBySig.discussionIds : []),
        existingBySig.discussionId,
        discussion.discussionId,
      ].filter(Boolean))];
      const latestOcc = mergedOccurrences[mergedOccurrences.length - 1] || null;
      const reqs = [...dataRequirements, `Riwayat kemunculan tercatat: ${mergedOccurrences.length} kejadian.`];
      const updated = writeProposal({
        proposalId: existingBySig.proposalId,
        discussionId: discussion.discussionId,
        discussionIds: allDiscussionIds,
        caseId: discussion.caseId || existingBySig.caseId || null,
        caseSignature: sig,
        signatureFields: sigFields,
        autonomous: discussion.autonomous === true || existingBySig.autonomous === true,
        title: clean(discussion.topic || existingBySig.title || 'Pengajuan Pandawa Council', 160),
        domain: existingBySig.domain || (discussion.caseId ? 'Kasus Otonom Core' : 'Pandawa Council'),
        trigger: clean(latestOcc?.evidence || discussion.topic || existingBySig.trigger || '', 360),
        mission: missionText,
        basis: clean(sec.basis, 600),
        dissent: clean(finalDissent, 600),
        synthesis: clean(synthesisText, 2400),
        literature: mergedLit,
        hypotheses: mergedHyp,
        qualityGate,
        packages: packages.slice(0, 5),
        dataRequirements: reqs,
        occurrences: mergedOccurrences,
        occurrenceCount: mergedOccurrences.length,
        suggestedRoot: (typeof discussion.root === 'string' && discussion.root) ? discussion.root : (existingBySig.suggestedRoot || null),
        status: 'PENDING_OWNER',
      });
      try {
        activityJournal?.record?.({
          source: 'pandawa',
          actor: 'damar',
          kind: 'proposal_updated',
          discussionId: discussion.discussionId,
          detail: `${updated.proposalId} (${sig}, #${mergedOccurrences.length}): ${updated.title}`,
        });
      } catch {}
      return updated;
    }

    const initialOccurrences = sig ? mergeOccurrenceLists(discOccurrences) : [];
    if (initialOccurrences.length > 1) {
      dataRequirements.push(`Riwayat kemunculan tercatat: ${initialOccurrences.length} kejadian.`);
    }
    const proposalId = 'prop_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const created = writeProposal({
      proposalId,
      discussionId: discussion.discussionId,
      ...(sig ? {
        discussionIds: [discussion.discussionId],
        caseSignature: sig,
        signatureFields: sigFields,
        occurrences: initialOccurrences,
        occurrenceCount: initialOccurrences.length,
      } : {}),
      caseId: discussion.caseId || null,
      autonomous: discussion.autonomous === true,
      title: clean(discussion.topic || 'Pengajuan Pandawa Council', 160),
      domain: discussion.caseId ? 'Kasus Otonom Core' : 'Pandawa Council',
      trigger: clean(discussion.topic || '', 360),
      mission: missionText,
      basis: clean(sec.basis, 600),
      dissent: clean(finalDissent, 600),
      synthesis: clean(synthesisText, 2400),
      literature: literature.slice(0, 16),
      hypotheses: hypotheses.slice(0, 8),
      qualityGate,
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
    if (prop.status === 'MERGED') {
      throw Object.assign(Error('PROPOSAL_MERGED'), { status: 409, mergedInto: prop.mergedInto || null });
    }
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

  const redactProposal = (p, who = 'owner') => (who === 'owner' ? p : ({
    proposalId: p.proposalId,
    discussionId: p.discussionId,
    caseSignature: p.caseSignature || null,
    occurrenceCount: p.occurrenceCount || 1,
    title: p.title,
    domain: p.domain,
    status: p.status,
    mergedInto: p.mergedInto || null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt || p.createdAt || null,
    decidedAt: p.decidedAt || null,
    projectId: p.projectId || null,
  }));

  const listProposals = (who = 'owner') => [...proposals.values()]
    .sort((a, b) => {
      const pa = a.status === 'PENDING_OWNER' ? 1 : 0;
      const pb = b.status === 'PENDING_OWNER' ? 1 : 0;
      if (pb !== pa) return pb - pa;
      return ((b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    })
    .slice(0, 40)
    .map(p => redactProposal(p, who));

  const pendingProposals = (who = 'owner') => [...proposals.values()]
    .filter(p => p.status === 'PENDING_OWNER')
    .sort((a, b) => ((b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)))
    .map(p => redactProposal(p, who));

  const listProjects = () => [...projects.values()]
    .sort((a, b) => (b.approvedAt || 0) - (a.approvedAt || 0))
    .slice(0, 64);

  // Consolidate any legacy duplicate PENDING_OWNER proposals and link legacy autonomous discussions on startup.
  consolidateBacklog();

  async function handle(req, res, url, { who, json, body, sessions }) {
    const p = url.pathname;
    if (p === '/api/r9/pandawa/cases' && req.method === 'GET' && !url.search) {
      const cases = collectCases();
      const out = who === 'owner' ? cases : cases.map(c => ({ id: c.id, caseSignature: c.caseSignature, source: c.source, domain: c.domain, severity: c.severity, title: c.title, at: c.at, discussed: c.discussed, existingDiscussionId: c.existingDiscussionId }));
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
      const autonomous = typeof input.autonomous === 'boolean' ? input.autonomous : !cliSession;
      const resData = startFromCase(mCase[1], { autonomous, cliSession, root });
      return json(202, { success: true, data: resData });
    }
    if (p === '/api/r9/pandawa/proposals' && req.method === 'GET' && !url.search) {
      const all = listProposals(who);
      const pending = pendingProposals(who);
      return json(200, { success: true, data: { proposals: all, pending } });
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
    consolidateBacklog,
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
  computeCaseSignature,
  extractCaseSignatureFields,
  inferLegacyCaseSignature,
  extractScientificHypotheses,
  extractSurvivingDissent,
  evaluateProposalQualityGate,
  SOURCE_CITATION_RE,
  AUTONOMOUS_SESSION_ID,
};
