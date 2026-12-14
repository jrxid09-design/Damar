'use strict';
// Deterministic "open my own organ" intent (Owner 2026-12-14): a command to
// open Cybersec (or any organ) must actually open that surface, never turn
// into a text explanation of it. The model is not consulted for this: the
// Presence broker parses the command before a turn starts, and the
// organ_open tool lets Damar trigger the same action mid-turn. One mapping
// is shared by both paths so every organ opens the same way everywhere.
const ORGANS = {
  presence: { label: 'Presence', action: 'presence', workspace: null },
  orb: { label: 'Orb', action: 'orb', workspace: null },
  notch: { label: 'Notch', action: 'notch', workspace: null },
  cli: { label: 'CLI', action: 'cli', workspace: null },
  control: { label: 'Control', action: 'control', workspace: null },
  'mata-dewa': { label: 'Mata Dewa', action: 'workspace', workspace: 'matadewa' },
  council: { label: 'Pandawa Council', action: 'workspace', workspace: 'missions' },
  cybersec: { label: 'Cybersec', action: 'workspace', workspace: 'dcd' },
  otomasi: { label: 'Otomasi', action: 'workspace', workspace: 'otomasi' },
  finance: { label: 'Finance', action: 'workspace', workspace: 'money' },
  projects: { label: 'Projects', action: 'workspace', workspace: 'developer' },
};
const ALIASES = [
  ['cybersec', /\b(?:cyber\s?sec|cybersecurity|panel keamanan|pantauan keamanan)\b/],
  ['mata-dewa', /\b(?:mata\s?dewa|gods?\s?eye|globe pantauan)\b/],
  ['council', /\b(?:pandawa council|council|pandawa)\b/],
  ['projects', /\b(?:projects?|proyek|foundry)\b/],
  ['finance', /\b(?:finance|keuangan)\b/],
  ['otomasi', /\b(?:otomasi|automation)\b/],
  ['control', /\b(?:control|kontrol|dashboard admin)\b/],
  ['cli', /\b(?:cli|terminal damar)\b/],
  ['notch', /\bnotch\b/],
  ['orb', /\borb\b/],
  ['presence', /\b(?:idle presence|presence)\b/],
];
const OPEN_VERB = /^(?:buka(?:in|kan)?|tampil(?:kan|in)?|lihat(?:kan)?|show|open|display|launch|jalankan|masuk(?:kan)? ke|pergi ke|ke)\b/;
const PREFIX = /^(?:damar|mar|broo?|coy|tolong|please|coba|ayo|hei|halo)\b[\s,:-]*/;

function organAction(organ, id) {
  const spec = ORGANS[organ];
  if (!spec) return null;
  return { type: 'open_organ', organ, label: spec.label, action: spec.action, workspace: spec.workspace, ...(id ? { id: String(id).slice(0, 80) } : {}) };
}

// Returns an organ action for a direct open command, else null. Questions,
// explanations, negations, and long task sentences are not open commands:
// "jelaskan cybersec", "apa itu finance", "jangan buka notch", and
// "buka diskusi council tentang X" (start a discussion) all stay turns.
function parseOpenOrganCommand(text) {
  let s = String(text || '').toLowerCase().replace(/[.!?]+$/g, '').trim();
  if (!s || s.length > 160) return null;
  if (/^(?:jangan|tidak usah|nggak usah|gak usah|stop|batal)/.test(s)) return null;
  for (let i = 0; i < 3 && PREFIX.test(s); i++) s = s.replace(PREFIX, '').trim();
  if (!OPEN_VERB.test(s)) return null;
  const rest = s.replace(OPEN_VERB, '').trim();
  if (!rest) return null;
  // Starting a Council discussion is a task, not opening the Council panel.
  if (/^(?:diskusi|debat|topik|brief)\b/.test(rest)) return null;
  // Opening a file/folder/app named like an organ is a task, not a panel.
  if (/^(?:file|berkas|folder|aplikasi|app|website|situs|link|url)\b/.test(rest)) return null;
  const words = rest.split(/\s+/).filter(Boolean);
  for (const [organ, re] of ALIASES) {
    const m = rest.match(re);
    if (!m) continue;
    // The organ must be named early; a long sentence that merely mentions
    // an organ later is a task about it, not a command to open it. Trailing
    // purpose phrases stay allowed ("buka cybersec mau lihat pantauan
    // langsung", "buka mata dewa sekarang").
    const before = rest.slice(0, m.index).trim();
    if (before && !/^(?:panel|jendela|menu|halaman|layar|mode|pantauan|globe|the|my)$/.test(before)) continue;
    if (words.length > 10) return null;
    return organAction(organ);
  }
  return null;
}

module.exports = { ORGANS, organAction, parseOpenOrganCommand };
