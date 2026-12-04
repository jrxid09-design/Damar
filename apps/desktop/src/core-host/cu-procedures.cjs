'use strict';
// Computer-Use procedures and contracts (data + deterministic readers; no model calls, no input).
// Used by cu-plan.cjs (the computer_use_plan executor) on the product path.
//
//   - DIALOGS: per-dialog contracts. A dialog is RECOGNIZED from the controls UI Automation really
//     reports for it (button names, field names, static texts) - never from a list of window
//     titles. Each contract names its dismiss/commit buttons and whether dismissing is safe (loses
//     no user work). A dialog no contract recognizes is reported with its real controls and left
//     alone. The window title is reported for the record only.
//   - Save/export end-state contract (checkSavedFile): the target file exists, was written during
//     this plan, is readable again in the claimed format, and its key content (cells) reads back
//     as required. A save step passes only on this read-back, never on "the dialog closed".
//   - Selector helpers: names are matched against the names the live UIA tree really holds
//     (case, trailing colon, accelerator marks and ellipsis are normalized); an invented name that
//     matches nothing stays not-found and the real candidates are reported.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// ---------- selector normalization against the real UIA tree ----------
const normName = n => String(n ?? '').replace(/[~&]/g, '').replace(/(\.\.\.|…)\s*$/, '').replace(/[:\s]+$/, '')
  .replace(/\s+/g, ' ').trim().toLowerCase();

// Flatten a UIA tree (UiaHelper "tree" shape: {name, type, rect, value, patterns, children}).
function flattenTree(tree, max = 600) {
  const out = [];
  const walk = (n, depth) => {
    if (!n || out.length >= max) return;
    out.push({ name: String(n.name ?? ''), type: n.type ?? null, rect: Array.isArray(n.rect) ? n.rect : null,
      value: n.value ?? null, patterns: Array.isArray(n.patterns) ? n.patterns : [], depth });
    for (const ch of Array.isArray(n.children) ? n.children : []) walk(ch, depth + 1);
  };
  walk(tree, 0);
  return out;
}

// Resolve a wanted selector against real elements: exact name first, then normalized name.
// Returns { element, how } or { element: null, candidates } (real names of the same kind).
const FIELD_TYPES = ['Edit', 'ComboBox', 'Spinner', 'Document'];
function resolveSelector(elements, { name, type } = {}) {
  const typed = elements.filter(e => !type || e.type === type || (FIELD_TYPES.includes(type) && FIELD_TYPES.includes(e.type)));
  const exact = typed.find(e => e.name === name);
  if (exact) return { element: exact, how: 'exact' };
  const want = normName(name);
  const norm = want ? typed.find(e => normName(e.name) === want) : null;
  if (norm) return { element: norm, how: 'normalized' };
  return { element: null, candidates: [...new Set(typed.map(e => e.name).filter(Boolean))].slice(0, 40) };
}

// ---------- dialog contracts ----------
// controlsOf(tree) -> { buttons, fields, texts, checks, tabs } - names exactly as UIA reports them.
function controlsOf(tree) {
  const els = flattenTree(tree);
  const pick = types => [...new Set(els.filter(e => types.includes(e.type) && e.name).map(e => e.name))];
  return { buttons: pick(['Button', 'SplitButton']), fields: pick(['Edit', 'ComboBox', 'Spinner']),
    texts: pick(['Text']).slice(0, 20), textCount: pick(['Text']).length, checks: pick(['CheckBox', 'RadioButton']), tabs: pick(['TabItem']) };
}

const has = (list, re) => list.some(x => re.test(normName(x)));
const find = (list, re) => list.find(x => re.test(normName(x))) || null;

// safeDismiss: the dismiss button provably discards nothing the user made (an informational
// message, a start-up tip, an import/paste that the failing step itself started, a file dialog
// before anything was written). Dialogs that guard user work (format choice on save, overwrite
// confirmation) are never dismissed unasked: they are committed only when the running step
// expects exactly that dialog, else reported.
const ERROR_TEXT_RE = /error|fail|cannot|can't|could not|couldn't|unable|denied|invalid|not saved|lost|corrupt|disk full|no space|read-only|warning|galat|gagal|kesalahan|tidak dapat|tidak bisa|ditolak/i;
// AUDIT3-001: the error-word check above can only judge English/Indonesian text. A message is
// acknowledged as harmless only when its text is in a language that check can actually judge
// (most of its words are common English/Indonesian words); any other language (German, French,
// ...) or script is NEVER dismissed as success: the step fails and the text is reported.
const JUDGEABLE_WORDS = new Set(('the a an and or of to in on at for with from by as is are was were be been being has have had ' +
  'it its this that these those there here you your we our all any some each more most one two three new old ' +
  'no not yes ok done complete completed finished success successfully ready now already will would can may ' +
  'document documents file files sheet sheets cell cells row rows column columns page pages text data value values ' +
  'item items record records entry entries name names format search searched key keys found match matches occurrence occurrences ' +
  'replace replaced replacement save saved open opened close closed export exported import imported print printed copy copied ' +
  'change changes changed update updated create created continue please click end reached beginning wrap wrapped ' +
  'yang dan atau di ke dari ini itu untuk dengan pada akan sudah telah belum sedang berhasil selesai tuntas siap ' +
  'dokumen berkas lembar sel baris kolom halaman teks nilai data nama format pencarian cari kata kunci ditemukan ' +
  'kemunculan diganti ganti simpan disimpan buka dibuka tutup ditutup ekspor diekspor impor diimpor cetak dicetak ' +
  'salin disalin ubah diubah perubahan baru semua beberapa satu dua tiga tidak ada silakan lanjutkan akhir awal').split(' '));
// AUDIT4-010: compatibility forms and invisible characters are folded before any check, so a decomposed accent
// or a zero-width space cannot split or disguise a word.
const cleanText = text => String(text).normalize('NFKC').replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '');
function judgeableText(text) {
  const words = cleanText(text).toLowerCase().match(/[\p{L}\p{M}]+/gu) || [];
  if (!words.length) return false;   // AUDIT4-007: no words = nothing readable to judge
  if (words.some(w => /[^a-z]/.test(w))) return false;   // letters outside a-z (umlaut, accents, other scripts)
  return words.filter(w => JUDGEABLE_WORDS.has(w)).length / words.length >= 0.5;
}
// AUDIT4-004/008: a message is dismissed ONLY when it positively reads as success. Every sentence of every
// text must match a known success pattern and carry no negation; anything else (an error phrased without an
// error keyword, "has not been saved", "Save aborted", "Berkas tidak ditemukan", a foreign sentence hidden in a
// mixed text, ...) is reported. Judged per sentence so one failing sentence cannot hide among successful ones.
const SUCCESS_RE = /\b(saved|exported|imported|printed|copied|replaced|completed?|finished|done|successfully|search key not found|reached the end|continued from the beginning|berhasil|selesai|tuntas|disimpan|tersimpan|diekspor|diimpor|dicetak|disalin|diganti)\b/i;
const NEGATION_RE = /\b(not|no|never|nothing|none|nobody|cannot|without|tidak|tak|belum|bukan|gagal|aborted|abort|cancel(l)?ed|dibatalkan|batal|unsupported|missing|hilang)\b/i;
const ALLOWED_NEGATED = /\bsearch key not found\b/gi;   // LibreOffice find/replace: nothing to replace, harmless
const sentencesOf = text => String(text).split(/[.!?;](?=\s|$)|[\r\n]+/).map(t => t.trim()).filter(Boolean);
function successSentence(sentence) {
  if (!judgeableText(sentence)) return 'in a language the failure check cannot judge';
  if (NEGATION_RE.test(sentence.replace(ALLOWED_NEGATED, ' '))) return 'negated';
  if (!SUCCESS_RE.test(sentence)) return 'not a recognized success message';
  return null;
}
const DIALOGS = [
  { id: 'replace-existing', describe: 'confirmation to replace an existing file',
    recognize: c => has(c.buttons, /^yes$/) && has(c.buttons, /^no$/) && c.texts.some(t => /already exists|replace/i.test(t)),
    commit: c => find(c.buttons, /^yes$/), dismiss: c => find(c.buttons, /^no$/), safeDismiss: false,
    post: 'dialog gone; the step post-condition re-reads the target file' },
  { id: 'keep-format', describe: 'choice between keeping the requested foreign format and the native format',
    recognize: c => c.buttons.filter(b => /^use .+/i.test(b.trim())).length >= 2,
    commit: (c, ctx) => {
      const fam = { xlsx: /excel|xlsx|ooxml|2007/, xls: /excel|xls/, docx: /word|docx|2007/, pptx: /powerpoint|pptx/, csv: /text|csv/ }[String(ctx?.format || '').toLowerCase()];
      return fam ? c.buttons.find(b => /^use /i.test(b.trim()) && fam.test(b.toLowerCase())) || null : null;
    },
    dismiss: () => null, safeDismiss: false, post: 'dialog gone; the saved file is re-read in the requested format' },
  { id: 'file-dialog', describe: 'file open/save dialog',
    recognize: c => has(c.fields, /^file name$/) && (has(c.buttons, /^save$/) || has(c.buttons, /^open$/) || has(c.buttons, /^export$/)),
    commit: c => find(c.buttons, /^(save|export|open)$/), dismiss: c => find(c.buttons, /^cancel$/), safeDismiss: true,
    post: 'dialog gone' },
  { id: 'export-options', describe: 'export options sheet (e.g. PDF options) before the file dialog',
    recognize: c => has(c.buttons, /^export$/) && has(c.buttons, /^cancel$/) && !has(c.fields, /^file name$/),
    commit: c => find(c.buttons, /^export$/), dismiss: c => find(c.buttons, /^cancel$/), safeDismiss: true, post: 'dialog gone' },
  { id: 'import-options', describe: 'text/paste import options',
    recognize: c => has(c.buttons, /^ok$/) && has(c.buttons, /^cancel$/) && c.texts.concat(c.checks, c.fields).some(t => /separat|delimit|character set/i.test(t)),
    commit: c => find(c.buttons, /^ok$/), dismiss: c => find(c.buttons, /^cancel$/), safeDismiss: true, post: 'dialog gone' },
  { id: 'startup-tip', describe: 'start-up tip window',
    recognize: c => c.checks.some(t => /tips? on start|show tips/i.test(t)) && has(c.buttons, /^(ok|close)$/),
    commit: c => find(c.buttons, /^(ok|close)$/), dismiss: c => find(c.buttons, /^(ok|close)$/), safeDismiss: true, post: 'dialog gone' },
  // A single-button message is acknowledged only after its text was read: a message that reports a
  // failure (write error, disk full, access denied, ...) or whose text cannot be read is never
  // dismissed as if nothing happened - the step fails and the text is reported.
  { id: 'message', describe: 'informational message with a single acknowledge button',
    recognize: c => c.buttons.length === 1 && /^(ok|close)$/.test(normName(c.buttons[0])) && c.fields.length === 0,
    refuse: c => {
      // AUDIT4-011: only the first 20 texts are read; a longer message is never judged from a cut reading.
      if ((c.textCount ?? c.texts.length) > 20) return `the message has ${c.textCount} texts, more than the 20 read; not dismissed as success`;
      // AUDIT4-007: blank, digit-only or punctuation-only text cannot be read as success.
      const unreadable = c.texts.find(t => !/\p{L}/u.test(cleanText(t)));
      if (unreadable !== undefined) return `the message text could not be read (${JSON.stringify(String(unreadable).slice(0, 200))}); not dismissed blind`;
      const bad = c.texts.find(t => ERROR_TEXT_RE.test(cleanText(t)));
      if (bad) return `the message reports a failure: ${JSON.stringify(String(bad).slice(0, 200))}; not dismissed as success`;
      if (!c.texts.length) return 'the message text could not be read; not dismissed blind';
      for (const t of c.texts) for (const sentence of sentencesOf(cleanText(t))) {
        const why = successSentence(sentence);
        if (why) return `the message is not a recognized success (${why}): ${JSON.stringify(String(sentence).slice(0, 200))}; not dismissed as success`;
      }
      return null;
    },
    commit: c => c.buttons[0], dismiss: c => c.buttons[0], safeDismiss: true, post: 'dialog gone' },
];

function recognizeDialog(controls) {
  for (const d of DIALOGS) { try { if (d.recognize(controls)) return d; } catch {} }
  return null;
}

// Decide what to do about a blocking dialog in the context of the running step.
//   expect: [{ id, mode: 'commit'|'dismiss' }] - dialogs the step itself anticipates.
// -> { contract, action: 'commit'|'dismiss'|'report', button, reason }
function decideDialog(controls, { expect = [], format = null } = {}) {
  const contract = recognizeDialog(controls);
  if (!contract) return { contract: null, action: 'report', button: null, reason: 'no contract recognizes this dialog from its real controls; left untouched' };
  const refused = contract.refuse?.(controls);
  if (refused) return { contract: contract.id, action: 'report', button: null, reason: refused };
  const wanted = expect.find(e => e.id === contract.id);
  if (wanted) {
    const button = wanted.mode === 'dismiss' ? contract.dismiss(controls, { format }) : contract.commit(controls, { format });
    return button ? { contract: contract.id, action: wanted.mode, button, reason: 'anticipated by the step' }
      : { contract: contract.id, action: 'report', button: null, reason: `contract ${contract.id}: no ${wanted.mode} button for this context among ${JSON.stringify(controls.buttons)}` };
  }
  if (contract.safeDismiss) {
    const button = contract.dismiss(controls, { format });
    if (button) return { contract: contract.id, action: 'dismiss', button, reason: 'unanticipated dialog whose dismissal discards no user work' };
  }
  return { contract: contract.id, action: 'report', button: null, reason: `unanticipated ${contract.describe}; acting on it could discard or overwrite work` };
}

// ---------- file readers (deterministic) ----------
function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw Error('ZIP_NO_EOCD');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw Error('ZIP_BAD_CDIR');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    entries.set(buf.toString('utf8', p + 46, p + 46 + nlen), { method, csize, local });
    p += 46 + nlen + xlen + clen;
  }
  return { names: [...entries.keys()], read(name) {
    const e = entries.get(name);
    if (!e) return null;
    if (buf.readUInt32LE(e.local) !== 0x04034b50) throw Error('ZIP_BAD_LOCAL');
    const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
    const data = buf.subarray(start, start + e.csize);
    if (e.method === 0) return data.toString('utf8');
    if (e.method === 8) return zlib.inflateRawSync(data).toString('utf8');
    throw Error('ZIP_METHOD_' + e.method);
  } };
}

const unxml = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// First worksheet of an xlsx: { A1: { value, formula } }.
function readXlsxCells(zip) {
  const wb = zip.read('xl/workbook.xml') || '';
  const rels = zip.read('xl/_rels/workbook.xml.rels') || '';
  const rid = (/<sheet\b[^>]*\br:id="([^"]+)"/.exec(wb) || [])[1];
  let target = null;
  if (rid) { const m = new RegExp('<Relationship\\b[^>]*Id="' + rid + '"[^>]*Target="([^"]+)"').exec(rels) || new RegExp('<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="' + rid + '"').exec(rels); if (m) target = m[1]; }
  const sheetPath = target ? (target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '')) : 'xl/worksheets/sheet1.xml';
  const sheet = zip.read(sheetPath);
  if (!sheet) throw Error('SHEET_MISSING');
  const sst = [];
  for (const m of (zip.read('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)) sst.push(unxml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')));
  const cells = {};
  for (const m of sheet.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = (/\br="([A-Z]+\d+)"/.exec(m[1]) || [])[1];
    if (!ref) continue;
    const t = (/\bt="([^"]+)"/.exec(m[1]) || [])[1] || 'n';
    const inner = m[2] || '';
    const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
    const f = /<f\b[^>]*?(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
    let value = null;
    if (t === 's' && v !== undefined) value = sst[Number(v)] ?? null;
    else if (t === 'inlineStr') value = unxml(((/<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)) || [])[1] ?? '');
    else if (v !== undefined) value = t === 'str' || t === 'e' ? unxml(v) : Number(v);
    cells[ref] = { value, formula: f ? unxml(f[1] ?? '') : null };
  }
  return cells;
}

const FORMATS = {
  xlsx: { zip: true, mark: z => z.names.includes('xl/workbook.xml') },
  docx: { zip: true, mark: z => z.names.includes('word/document.xml') },
  pptx: { zip: true, mark: z => z.names.includes('ppt/presentation.xml') },
  ods: { zip: true, mark: z => /opendocument\.spreadsheet/.test(z.read('mimetype') || '') },
  odt: { zip: true, mark: z => /opendocument\.text/.test(z.read('mimetype') || '') },
  pdf: { zip: false, mark: b => b.subarray(0, 5).toString('latin1') === '%PDF-' && b.subarray(Math.max(0, b.length - 1024)).toString('latin1').includes('%%EOF') },
  csv: { zip: false, mark: b => !b.includes(0) },
  txt: { zip: false, mark: b => !b.includes(0) },
};

// Cell expectation: a string/number (value equality, numbers within 1e-6) or
// { value?, formula?: true | 'SUMIF' (substring, case-insensitive) }.
function cellMatches(cell, want) {
  if (!cell) return false;
  const eq = (a, b) => typeof b === 'number' ? Math.abs(Number(a) - b) < 1e-6 : String(a ?? '') === String(b);
  if (want === null || typeof want !== 'object') return eq(cell.value, want);
  if (want.value !== undefined && !eq(cell.value, want.value)) return false;
  if (want.formula === true && !cell.formula) return false;
  if (typeof want.formula === 'string' && !String(cell.formula || '').toUpperCase().includes(want.formula.toUpperCase())) return false;
  return true;
}

// End-state contract for a save/export step. -> { ok, checks: [{ name, passed, observed }] }
function checkSavedFile({ path: file, format = null, sinceMs = null, minBytes = 1, cells = null, parts = null } = {}) {
  const checks = [];
  const add = (name, passed, observed) => { checks.push({ name, passed: !!passed, ...(observed !== undefined ? { observed } : {}) }); return !!passed; };
  const fmt = String(format || path.extname(String(file || '')).slice(1)).toLowerCase();
  let stat = null;
  try { stat = fs.statSync(file); } catch {}
  if (!add('target file exists', !!stat && stat.isFile(), String(file || ''))) return { ok: false, checks };
  add(`file has at least ${minBytes} bytes`, stat.size >= minBytes, stat.size);
  if (Number.isFinite(sinceMs)) add('file was written during this plan', stat.mtimeMs >= sinceMs - 2000, new Date(stat.mtimeMs).toISOString());
  const spec = FORMATS[fmt];
  if (!add(`format ${fmt} is a known contract format`, !!spec)) return { ok: false, checks };
  let zip = null, readable = false;
  try {
    if (spec.zip) { zip = readZip(file); readable = spec.mark(zip); }
    else readable = spec.mark(fs.readFileSync(file));
  } catch (e) { add(`file reads back as ${fmt}`, false, String(e.message || e).slice(0, 80)); return { ok: false, checks }; }
  add(`file reads back as ${fmt}`, readable);
  if (readable && parts && zip) for (const re of parts) add(`package part matching ${re}`, zip.names.some(n => new RegExp(re).test(n)));
  if (readable && cells && fmt === 'xlsx') {
    let read = null;
    try { read = readXlsxCells(zip); } catch (e) { add('cells read back', false, String(e.message || e).slice(0, 80)); }
    if (read) for (const [ref, want] of Object.entries(cells)) add(`cell ${ref} reads back as required`, cellMatches(read[ref], want), read[ref] || null);
  } else if (cells && fmt !== 'xlsx') add(`cell read-back supported for ${fmt}`, false);
  return { ok: checks.every(c => c.passed), checks };
}

// File-type list items as save/export dialogs really name them, matched against the live list
// (LibreOffice 26.2 lists "Excel 2010–365 Spreadsheet"; older builds "Excel 2007-365 (.xlsx)").
const FILE_TYPE_ITEMS = {
  xlsx: [/excel 20(07|10).{0,3}365 spreadsheet/i, /\(\.xlsx\)/i, /^excel 2007$/i],
  ods: [/^odf spreadsheet$/i, /\(\.ods\)/i], csv: [/^text csv/i, /\(\.csv\)/i],
  pdf: [/^pdf(?![a-z])/i, /\(\.pdf\)/i], docx: [/^word 20(07|10)/i, /\(\.docx\)/i], odt: [/^odf text document$/i, /\(\.odt\)/i],
};
function fileTypeItem(format, names) {
  for (const re of FILE_TYPE_ITEMS[String(format || '').toLowerCase()] || []) {
    const hit = names.find(n => re.test(n) && !/template|macro/i.test(n));
    if (hit) return hit;
  }
  return null;
}

module.exports = { DIALOGS, ERROR_TEXT_RE, judgeableText, FILE_TYPE_ITEMS, fileTypeItem, controlsOf, recognizeDialog, decideDialog, normName, flattenTree, resolveSelector,
  readZip, readXlsxCells, cellMatches, checkSavedFile, FORMATS };
