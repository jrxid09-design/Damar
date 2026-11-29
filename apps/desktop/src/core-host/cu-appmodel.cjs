'use strict';
// Computer use, app object-model channel (LibreOffice Calc over UNO), shipped with Damar.
//
// Damar itself starts the bridge when a document is opened through this channel: it copies the
// shipped cu_uno_server.py into a Damar-owned LibreOffice profile (the user's own profile and
// running instance are never touched), starts LibreOffice on the document with that profile, and
// hands the bridge a fresh per-session token and a handshake file through the environment. The
// bridge binds a loopback port the OS picks and reports it in the handshake file; every request
// carries the token. No environment variable or fixed port gates the channel.
//
// Verification never trusts the bridge's answer to a write: each write is followed by a separate
// read of the document through UNO (cell value/formula, format, charts) or by reading the written
// file on disk, and the checks compare that state with what the command asked for.

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const BRIDGE_SCRIPT = path.join(__dirname, 'cu_uno_server.py');
const START_MS = 90000, CMD_MS = 120000;
const READS = new Set(['ping', 'get_cell', 'get_range', 'get_format', 'get_charts']);
const WRITES = new Set(['set_cell', 'set_range', 'fill_down', 'set_bold', 'set_number_format', 'insert_chart', 'save_as', 'export_pdf']);
const DOC_EXT = /\.(ods|xlsx|xls|csv)$/i;

// LibreOffice install: the operator may point DAMAR_SOFFICE at soffice.exe; otherwise the usual
// install folders, then PATH. Only an executable named soffice(.exe) qualifies.
function findSoffice(env = process.env) {
  const named = p => p && /^soffice(\.exe)?$/i.test(path.basename(p)) && fs.existsSync(p) ? p : null;
  const candidates = [env.DAMAR_SOFFICE,
    ...[env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]
      .filter(Boolean).map(d => path.join(d, 'LibreOffice', 'program', 'soffice.exe'))];
  for (const c of candidates) { const hit = named(c); if (hit) return hit; }
  try {
    const found = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['soffice'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const f of found) { const hit = named(f) || named(f.replace(/\.com$/i, '.exe')); if (hit) return hit; }
  } catch {}
  return null;
}

const fileUrl = p => 'file:///' + path.resolve(p).replace(/\\/g, '/').replace(/^\/+/, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Start LibreOffice with the bridge on one document. Returns the session used by send().
async function startCalcBridge({ doc, scratch, exe = findSoffice(), headless = false, signal = null }) {
  if (!exe) throw Error('APPMODEL_OFFICE_NOT_FOUND');
  if (!scratch) throw Error('APPMODEL_NO_SCRATCH');
  const docPath = path.resolve(String(doc || ''));
  if (!DOC_EXT.test(docPath) || !fs.existsSync(docPath)) throw Error('APPMODEL_DOC_NOT_FOUND');
  const profile = path.join(scratch, 'cu-appmodel-profile');
  const scripts = path.join(profile, 'user', 'Scripts', 'python');
  fs.mkdirSync(scripts, { recursive: true });
  fs.copyFileSync(BRIDGE_SCRIPT, path.join(scripts, 'cu_uno_server.py'));
  const id = crypto.randomUUID();
  const handshake = path.join(scratch, `cu-appmodel-${id}.json`);
  const token = crypto.randomBytes(32).toString('hex');
  // Only what LibreOffice needs from the environment (no provider keys), plus the bridge contract.
  const env = {};
  for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATH', 'Path', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'HOME', 'DISPLAY', 'LANG'])
    if (process.env[k] !== undefined) env[k] = process.env[k];
  Object.assign(env, { DAMAR_CU_BRIDGE_TOKEN: token, DAMAR_CU_BRIDGE_HANDSHAKE: handshake, DAMAR_CU_BRIDGE_DOC: docPath });
  const child = spawn(exe, [...(headless ? ['--headless'] : []), '--norestore', '--nologo', `-env:UserInstallation=${fileUrl(profile)}`,
    'vnd.sun.star.script:cu_uno_server.py$start?language=Python&location=user', docPath],
  { shell: false, windowsHide: headless, stdio: 'ignore', detached: false, env });
  child.on('error', () => {});
  const session = { id, exe, doc: docPath, docUrl: fileUrl(docPath), profile, token, port: 0, child, handshake };
  const deadline = Date.now() + START_MS;
  while (Date.now() < deadline) {
    if (signal?.aborted) { stopBridge(session); throw Error('APPMODEL_START_ABORTED'); }
    try { const hs = JSON.parse(fs.readFileSync(handshake, 'utf8')); if (Number.isSafeInteger(hs.port) && hs.port > 0) { session.port = hs.port; break; } } catch {}
    await sleep(250);
  }
  try { fs.rmSync(handshake, { force: true }); } catch {}
  if (!session.port) { stopBridge(session); throw Error('APPMODEL_BRIDGE_DID_NOT_START'); }
  const pong = await send(session, { cmd: 'ping' }, { signal });
  if (pong?.ok !== true || String(pong.docUrl || '').toLowerCase() !== session.docUrl.toLowerCase()) { stopBridge(session); throw Error('APPMODEL_BRIDGE_WRONG_DOCUMENT'); }
  return session;
}

function send(session, cmd, { signal = null, timeoutMs = CMD_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (!session?.port) return reject(Error('APPMODEL_NO_SESSION'));
    const sock = net.connect(session.port, '127.0.0.1');
    let buf = '';
    const done = (fn, v) => { clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort); try { sock.destroy(); } catch {} fn(v); };
    const onAbort = () => done(reject, Error('APPMODEL_ABORTED'));
    const timer = setTimeout(() => done(reject, Error('APPMODEL_TIMEOUT')), timeoutMs);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    sock.on('connect', () => sock.write(JSON.stringify({ ...cmd, token: session.token }) + '\n'));
    sock.on('data', d => { buf += d.toString('utf-8'); if (buf.includes('\n')) { try { done(resolve, JSON.parse(buf.slice(0, buf.indexOf('\n')))); } catch (e) { done(reject, e); } } });
    sock.on('error', e => done(reject, e));
  });
}

function stopBridge(session) {
  if (!session?.child) return;
  try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(session.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else session.child.kill(); } catch {}
  session.port = 0;
}

async function alive(session) {
  if (!session?.port) return false;
  try { return (await send(session, { cmd: 'ping' }, { timeoutMs: 5000 }))?.ok === true; } catch { return false; }
}

// ---- verification: a separate read of real state after each write ----
const normFormula = f => String(f ?? '').replace(/\s+/g, '').toUpperCase();
function parseCell(ref) { const m = /^([A-Z]+)(\d+)$/.exec(String(ref || '').trim().toUpperCase()); if (!m) return null; let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return [c - 1, Number(m[2]) - 1]; }
function cellName(c, r) { let s = ''; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s + (r + 1); }
function parseRange(ref) { const [a, b] = String(ref || '').split(':'); const p = parseCell(a), q = b ? parseCell(b) : p; return p && q ? [p[0], p[1], q[0], q[1]] : null; }
// One requested cell value vs the cell as read back ({v,f} from get_range or {value,string,formula}).
function cellMatches(want, got) {
  const formula = got.f ?? got.formula ?? '', value = got.v ?? got.value, str = got.string ?? (typeof got.v === 'string' ? got.v : null);
  if (want && typeof want === 'object' && 'formula' in want) return normFormula(formula) === normFormula(want.formula);
  if (typeof want === 'string' && want.startsWith('=')) return normFormula(formula) === normFormula(want);
  if (typeof want === 'number') return Number(value) === want;
  if (want === null || want === undefined) return (str ?? '') === '' && !formula;
  return String(str ?? formula) === String(want);
}
function fileCheck(p, startedAt, kind) {
  let st = null, head = Buffer.alloc(0), tail = '';
  try { st = fs.statSync(p); const fd = fs.openSync(p, 'r'); head = Buffer.alloc(8); fs.readSync(fd, head, 0, 8, 0);
    const t = Buffer.alloc(Math.min(1024, st.size)); fs.readSync(fd, t, 0, t.length, Math.max(0, st.size - t.length)); tail = t.toString('latin1'); fs.closeSync(fd); } catch {}
  const checks = [{ name: `${kind} file exists on disk`, passed: !!st && st.size > 0, observed: st ? st.size : null },
    { name: `${kind} file written during this command`, passed: !!st && st.mtimeMs >= startedAt - 2000 }];
  if (kind === 'pdf') checks.push({ name: 'pdf file has a PDF header and end-of-file marker', passed: head.toString('latin1').startsWith('%PDF-') && tail.includes('%%EOF') });
  else checks.push({ name: 'xlsx file is an OOXML zip package', passed: head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4 });
  return checks;
}

async function verifyCommand(session, cmd, resp, startedAt, { signal = null } = {}) {
  const op = cmd.cmd;
  if (READS.has(op)) {
    const field = { ping: 'docUrl', get_cell: 'formula', get_range: 'rows', get_format: 'weight', get_charts: 'charts' }[op];
    return [{ name: `read ${op} answered with document state`, passed: resp?.ok === true && resp[field] !== undefined }];
  }
  const read = c => send(session, { ...c, ...(cmd.sheet ? { sheet: cmd.sheet } : {}) }, { signal });
  if (op === 'save_as') return fileCheck(String(cmd.path || ''), startedAt, 'xlsx');
  if (op === 'export_pdf') return fileCheck(String(cmd.path || ''), startedAt, 'pdf');
  if (op === 'set_cell') {
    const r = await read({ cmd: 'get_cell', cell: cmd.cell });
    return [{ name: `cell ${cmd.cell} reads back as requested`, passed: r?.ok === true && cellMatches(cmd.value, r), observed: r?.ok ? { value: r.value, string: r.string, formula: r.formula } : r?.error }];
  }
  if (op === 'set_range') {
    const p = parseCell(cmd.start), rows = Array.isArray(cmd.rows) ? cmd.rows : [];
    const width = Math.max(0, ...rows.map(r => Array.isArray(r) ? r.length : 0));
    if (!p || !rows.length || !width) return [{ name: 'set_range has a start cell and rows', passed: false }];
    const r = await read({ cmd: 'get_range', range: `${cellName(p[0], p[1])}:${cellName(p[0] + width - 1, p[1] + rows.length - 1)}` });
    const bad = [];
    rows.forEach((row, i) => (row || []).forEach((want, j) => { const got = r?.rows?.[i]?.[j]; if (!got || !cellMatches(want, got)) bad.push(cellName(p[0] + j, p[1] + i)); }));
    return [{ name: `range from ${cmd.start} reads back as requested`, passed: r?.ok === true && !bad.length, observed: bad.length ? { mismatched: bad.slice(0, 10) } : null }];
  }
  if (op === 'fill_down') {
    const a = parseCell(cmd.from), b = parseCell(cmd.to);
    if (!a || !b || b[1] <= a[1]) return [{ name: 'fill_down has from above to', passed: false }];
    const r = await read({ cmd: 'get_range', range: `${cellName(a[0], a[1])}:${cellName(a[0], b[1])}` });
    const rows = r?.rows || [], src = rows[0]?.[0];
    const srcFormula = String(src?.f || '').startsWith('=');
    const ok = r?.ok === true && rows.length === b[1] - a[1] + 1 && rows.slice(1).every(x => srcFormula ? String(x?.[0]?.f || '').startsWith('=') : x?.[0]?.v === src?.v);
    return [{ name: `${cmd.from}..${cmd.to} filled from the source cell`, passed: ok }];
  }
  if (op === 'set_bold' || op === 'set_number_format') {
    const g = parseRange(cmd.range); if (!g) return [{ name: 'range parses', passed: false }];
    const out = [];
    for (const [c, rr] of [[g[0], g[1]], [g[2], g[3]]]) {
      const r = await read({ cmd: 'get_format', cell: cellName(c, rr) });
      out.push(op === 'set_bold'
        ? { name: `${cellName(c, rr)} weight is ${cmd.bold === false ? 'normal' : 'bold'}`, passed: r?.ok === true && (cmd.bold === false ? r.weight <= 100 : r.weight >= 150), observed: r?.weight ?? r?.error }
        : { name: `${cellName(c, rr)} number format reads back`, passed: r?.ok === true && r.numberFormat === ((cmd.format || 'thousands') === 'thousands' ? '#,##0' : cmd.format), observed: r?.numberFormat ?? r?.error });
    }
    return out;
  }
  if (op === 'insert_chart') {
    const g = parseRange(cmd.range), name = cmd.name || 'CUChart';
    const r = await read({ cmd: 'get_charts' });
    const ch = (r?.charts || []).find(c => c.name === name);
    return [{ name: `chart ${name} exists on the sheet`, passed: !!ch },
      { name: `chart ${name} plots ${cmd.range}`, passed: !!ch && !!g && ch.ranges.some(x => x.join() === g.join()) }];
  }
  return [{ name: `command ${op} is in the fixed vocabulary`, passed: false }];
}

module.exports = { findSoffice, startCalcBridge, send, stopBridge, alive, verifyCommand, READS, WRITES, DOC_EXT };
