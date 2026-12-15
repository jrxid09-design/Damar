'use strict';
// Workspace tools for the DAMAR agent loop (registered into Core's runtime by the isolated host; no Core file edited).
// Read-only: workspace_list, workspace_read, workspace_grep. Consequential: workspace_write, workspace_edit, workspace_run.
// Every path is confined to the turn's workspace root (realpath checked; protected sources always refused). Consequential
// calls ask the Owner through the CLI permission card and then run through Core's real authority + capability execution
// bridge (workspace-authority.cjs). Commands come from a fixed allowlist, run without a shell, with the workspace as cwd,
// a stripped environment, a time limit and an output cap, inside a Windows Job Object (job-run.py: kill-on-close, process
// and memory limits) so no descendant outlives the call. Child processes are NOT network-isolated (disclosed limit).
// File writes are performed by a separate single-file writer process (workspace-writer.cjs); the Core host's own
// scratch-only output guard stays in force. Consequential calls on one workspace are serialized.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), { spawn } = require('node:child_process');
const { callSignal } = require('./harness-instrumentation.cjs');
const { organAction } = require('./organ-open.cjs');

const MAX_READ = 64 * 1024, MAX_OUT = 64 * 1024, MAX_LIST = 500, MAX_MATCHES = 100;
// FIX-06 time limits (basis in PROGRESS TAHAP0): workspace_run commands were killed at 60 s in v1 (node --test x9 at
// 60.0 s, exit null); 300 s covers the longest legitimate command observed (245 s) with headroom. pandawa_delegate was cut
// by the executor's global 120 s tool limit while its own follow loop allowed 180 s; the longest legitimate v1 Pandawa
// run took 74 s, and a delegated run now does real workspace work over several model rounds, so its follow window is
// 600 s. Every limit stays finite; each tool declares it (timeoutMs) so the executor applies it instead of 120 s.
const RUN_MS = 300000, DELEGATE_FOLLOW_MS = 600000, TOOL_GRACE_MS = 30000;
// FIX-01: files up to this size are searched by workspace_grep (v1 skipped every file of 1 MiB or more silently).
const GREP_MAX_FILE = 256 * 1024 * 1024, GREP_MAX_FILES = 20000;
// Longest plugin-call argument text a permission card shows whole (every surface keeps at least this much).
const CARD_ARGS_MAX = 1000;
const SKIP = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', '.pytest_cache']);
const lower = p => path.resolve(p).toLowerCase();

// Protected sources: never readable or writable by the agent, whatever the workspace.
function isProtected(p, protectedRoots) {
  const x = lower(p);
  if (/[\\/]\.damar([\\/]|$)/i.test(x) || /^[a-z]:\\windows([\\/]|$)/i.test(x) || /^[a-z]:\\program files/i.test(x)) return true;
  return protectedRoots.some(r => x === lower(r) || x.startsWith(lower(r) + path.sep));
}

// Resolve a workspace-relative path; the real location (after symlinks) must stay inside the root.
function confine(root, rel, { mustExist = true } = {}) {
  if (typeof rel !== 'string' || !rel || rel.length > 2048 || rel.includes('\0')) throw Error('PATH_INVALID');
  const full = path.resolve(root, rel);
  const real = p => { try { return fs.realpathSync.native(p); } catch { return null; } };
  const rootReal = real(root);
  let probe = full;
  while (!fs.existsSync(probe)) { const up = path.dirname(probe); if (up === probe) break; probe = up; }
  const probeReal = real(probe);
  if (!rootReal || !probeReal) throw Error('PATH_INVALID');
  const inside = x => lower(x) === lower(rootReal) || lower(x).startsWith(lower(rootReal) + path.sep);
  if (!inside(probeReal) || !inside(path.join(probeReal, path.relative(probe, full)))) throw Error('OUTSIDE_WORKSPACE');
  if (mustExist && !fs.existsSync(full)) throw Error('NOT_FOUND');
  return full;
}

// Minimal LCS line diff (files up to 2000 lines), returned as hunks with line numbers for the CLI diff overlay.
function lineDiff(before, after) {
  const a = before === null ? [] : before.split(/\r?\n/), b = after.split(/\r?\n/);
  if (a.length > 2000 || b.length > 2000) return { added: b.length, removed: a.length, hunks: [], truncated: true };
  const n = a.length, m = b.length, dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = []; let i = 0, j = 0;
  while (i < n && j < m) { if (a[i] === b[j]) { ops.push([' ', i + 1, j + 1, a[i]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(['-', i + 1, j + 1, a[i]]); i++; } else { ops.push(['+', i + 1, j + 1, b[j]]); j++; } }
  while (i < n) { ops.push(['-', i + 1, j + 1, a[i]]); i++; }
  while (j < m) { ops.push(['+', i + 1, j + 1, b[j]]); j++; }
  const hunks = []; let cur = null;
  ops.forEach((o, k) => {
    if (o[0] === ' ') return;
    if (!cur || k > cur.last + 3) { cur = { oldStart: o[1], newStart: o[2], lines: [], last: k }; hunks.push(cur); }
    for (let c = Math.max(cur.last + 1, k - 2); c < k; c++) if (ops[c][0] === ' ' && !cur.lines.some(l => l.k === c)) cur.lines.push({ k: c, t: ' ', n: ops[c][2], text: ops[c][3] });
    cur.lines.push({ k, t: o[0], n: o[0] === '-' ? o[1] : o[2], text: o[3] }); cur.last = k;
  });
  return { added: ops.filter(o => o[0] === '+').length, removed: ops.filter(o => o[0] === '-').length,
    hunks: hunks.slice(0, 20).map(h => ({ oldStart: h.oldStart, newStart: h.newStart, lines: h.lines.slice(0, 200).map(({ t, n, text }) => ({ t, n, text: text.slice(0, 400) })) })) };
}

// Allowlisted commands (FIX-06). Returns { exe, args } or throws COMMAND_NOT_ALLOWED with the reason. Everything runs in
// the no-network AppContainer + Job Object with write access to the workspace only, so inline code (-e / -c) is no
// more powerful than a script file the agent may already write there:
//   node --test [files|dirs in workspace] [--test-* flags]   node --check <file>   node <file.js|.cjs|.mjs> [args]
//   node -e|--eval <code> [args]   node -p|--print <code> [args]   node --version
//   python -m pytest|py_compile|unittest [args]   python <file.py> [args]   python -c <code> [args]   python --version
const NODE_TEST_FLAG = /^--test-(?:reporter|name-pattern|skip-pattern|only|timeout|concurrency|force-exit|isolation)(?:=.{1,200})?$/;
function allowCommand(root, command, args, exes) {
  const deny = reason => { throw Error('COMMAND_NOT_ALLOWED: ' + reason); };
  if (!Array.isArray(args) || args.length > 40 || args.some(a => typeof a !== 'string')) deny('args must be an array of at most 40 strings');
  const inline = (command === 'node' && ['-e', '--eval', '-p', '--print'].includes(args[0])) || (command === 'python' && args[0] === '-c');
  // Inline code may span lines (up to 16 KiB); every other argument stays one short line.
  args.forEach((a, i) => { if (a.includes('\0') || (inline && i === 1 ? a.length > 16384 : (a.length > 400 || /[\r\n]/.test(a)))) deny('argument ' + i + ' is too long or contains control characters'); });
  const inRoot = f => { try { confine(root, f); return true; } catch (e) { deny('"' + String(f).slice(0, 80) + '" is not a file inside the workspace (' + e.message + ')'); } };
  if (command === 'python') {
    if (!exes.python) throw Error('PYTHON_UNAVAILABLE: no sandbox Python interpreter is configured on this Core');
    if (args[0] === '-m' && ['pytest', 'py_compile', 'unittest'].includes(args[1])) return { exe: exes.python, args };
    if (args[0] === '-c' && typeof args[1] === 'string' && args[1].trim()) return { exe: exes.python, args };
    if (args.length === 1 && ['--version', '-V'].includes(args[0])) return { exe: exes.python, args };
    if (args[0] && /\.py$/i.test(args[0]) && inRoot(args[0])) return { exe: exes.python, args };
    deny('python ' + (args.slice(0, 2).join(' ') || '(no arguments)') + ' is not an allowed form (allowed: -m pytest|py_compile|unittest, <file.py>, -c <code>, --version)');
  }
  if (command === 'node') {
    // Inside Windows AppContainer, default --test-isolation=process deadlocks on named-pipe IPC; --test-isolation=none runs in-process cleanly.
    if (args[0] === '--test') {
      for (const a of args.slice(1)) if (!NODE_TEST_FLAG.test(a)) inRoot(a);
      const effArgs = args.some(a => a.startsWith('--test-isolation')) ? args : ['--test', '--test-isolation=none', ...args.slice(1)];
      return { exe: exes.node, args: effArgs };
    }
    if (args[0] === '--check' && args[1] && args.length === 2 && inRoot(args[1])) return { exe: exes.node, args };
    if (['-e', '--eval', '-p', '--print'].includes(args[0]) && typeof args[1] === 'string' && args[1].trim()) return { exe: exes.node, args };
    if (args.length === 1 && ['--version', '-v'].includes(args[0])) return { exe: exes.node, args };
    if (args[0] && /\.(c|m)?js$/i.test(args[0]) && inRoot(args[0])) return { exe: exes.node, args };
    deny('node ' + (args.slice(0, 2).join(' ') || '(no arguments)') + ' is not an allowed form (allowed: --test, --check <file>, <file.js>, -e|-p <code>, --version)');
  }
  deny('"' + String(command).slice(0, 40) + '" is not an allowlisted command (allowed: node, python); use workspace_shell for other programs');
}

// ---- workspace_grep (FIX-01) ------------------------------------------------------------------------------------
// Text decoding by byte-order mark (UTF-8 BOM, UTF-16LE/BE) and a BOM-less UTF-16LE heuristic; everything else UTF-8.
function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.toString('utf8', 3), encoding: 'utf-8-bom' };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.toString('utf16le', 2), encoding: 'utf-16le' };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.subarray(2, buf.length - (buf.length % 2))); b.swap16(); return { text: b.toString('utf16le'), encoding: 'utf-16be' }; }
  const n = Math.min(buf.length, 4096); let odd = 0, even = 0;
  for (let i = 0; i < n; i++) if (buf[i] === 0) (i % 2 ? odd++ : even++);
  if (n >= 8 && odd > n / 4 && even < n / 64) return { text: buf.toString('utf16le'), encoding: 'utf-16le-nobom' };
  return { text: buf.toString('utf8'), encoding: 'utf-8', binary: even + odd > 0 };
}
// Pattern compilation: optional leading inline flags (?i)(?s)(?m) as ripgrep accepts them; Unicode mode first (correct
// for emoji / astral characters), legacy mode when the pattern is only valid without it.
const hasCrossLineToken = p => /\\n|\\r|\n|\r|\(\?[imsx]*s/.test(String(p ?? ''));
function compileGrep(pattern, { ignoreCase = false, multiline = false } = {}) {
  let src = String(pattern ?? ''); const flags = new Set();
  if (!src) throw Error('PATTERN_REQUIRED');
  if (src.length > 1000) throw Error('PATTERN_TOO_LONG');
  const inl = /^\(\?([imsx]+)\)/.exec(src);
  if (inl) { src = src.slice(inl[0].length); if (inl[1].includes('i')) flags.add('i'); if (inl[1].includes('s')) flags.add('s'); if (inl[1].includes('m')) flags.add('m'); }
  if (ignoreCase) flags.add('i');
  if (multiline || flags.has('s')) { flags.add('g'); flags.add('m'); }
  const f = [...flags].join('');
  try { return new RegExp(src, f + 'u'); } catch {}
  try { return new RegExp(src, f); } catch (e) { throw Error('PATTERN_INVALID: ' + String(e.message).slice(0, 120)); }
}
const globToRe = g => new RegExp('^' + String(g).replace(/\\/g, '/').split('**').map(part => part.replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('.*') + '$', 'i');
const snippet = (line, idx, len) => { if (line.length <= 200) return line.trim(); const s = Math.max(0, idx - 80); return (s > 0 ? '…' : '') + line.slice(s, s + 200) + (s + 200 < line.length ? '…' : ''); };
// Search a file or a folder (recursively) inside the workspace. Every file that is not searched is reported in `skipped`
// with its reason, so a zero-result answer is never silent about what it did not look at.
function grepWorkspace({ root, base, pattern, ignoreCase = false, multiline = false, glob = null, maxMatches = MAX_MATCHES, protectedRoots = [] }) {
  const crossLine = Boolean(multiline) || hasCrossLineToken(pattern);
  const re = compileGrep(pattern, { ignoreCase, multiline: crossLine });
  const reFast = crossLine ? null : new RegExp(re.source, re.flags + (re.flags.includes('g') ? '' : 'g') + (re.flags.includes('m') ? '' : 'm'));
  const globRe = glob ? globToRe(glob) : null;
  const rel = p => path.relative(root, p).replace(/\\/g, '/') || path.basename(p);
  const rootReal = fs.realpathSync.native(root);
  const insideRoot = x => lower(x) === lower(rootReal) || lower(x).startsWith(lower(rootReal) + path.sep);
  const matches = [], skipped = [], visited = new Set();
  let filesSearched = 0, truncated = false, skippedCount = 0;
  const skip = (p, reason) => { skippedCount++; if (skipped.length < 25) skipped.push({ path: rel(p), reason }); };
  const searchFile = (p, size) => {
    if (globRe && !globRe.test(rel(p)) && !globRe.test(path.basename(p))) return;
    if (filesSearched >= GREP_MAX_FILES) { truncated = true; return skip(p, 'file_limit'); }
    if (size > GREP_MAX_FILE) return skip(p, 'too_large (' + size + ' bytes > ' + GREP_MAX_FILE + ')');
    let buf;
    try { buf = fs.readFileSync(p); } catch (e) { return skip(p, 'unreadable (' + (e.code || e.message) + ')'); }
    filesSearched++;
    const { text, encoding, binary } = decodeText(buf);
    const extra = encoding !== 'utf-8' || binary ? { encoding, ...(binary ? { binary: true } : {}) } : {};
    const body = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
    if (crossLine) {
      // Line ends are normalized first (CRLF / CR -> LF), so "alpha\nbeta" also matches a Windows CRLF file.
      re.lastIndex = 0; let lineNo = 1, scanned = 0;
      for (let m; (m = re.exec(body));) {
        if (m[0] === '') { re.lastIndex++; continue; }
        for (let i = body.indexOf('\n', scanned); i !== -1 && i < m.index; i = body.indexOf('\n', i + 1)) { lineNo++; scanned = i + 1; }
        if (matches.length >= maxMatches) { truncated = true; return; }
        const endLine = lineNo + (m[0].match(/\n/g) || []).length;
        matches.push({ path: rel(p), line: lineNo, ...(endLine !== lineNo ? { endLine } : {}), text: m[0].slice(0, 200), ...extra });
      }
      return;
    }
    // Single-line mode without splitting into millions of strings: jump natively with reFast, then verify on the exact line.
    reFast.lastIndex = 0; let lineNo = 1, scanned = 0;
    for (let fm; (fm = reFast.exec(body));) {
      const lineStart = fm.index === 0 ? 0 : body.lastIndexOf('\n', fm.index - 1) + 1;
      let rawEnd = body.indexOf('\n', fm.index);
      if (rawEnd === -1) rawEnd = body.length;
      const line = body.slice(lineStart, rawEnd);
      const m = re.exec(line);
      if (m) {
        for (let i = body.indexOf('\n', scanned); i !== -1 && i < lineStart; i = body.indexOf('\n', i + 1)) { lineNo++; scanned = i + 1; }
        scanned = lineStart;
        if (matches.length >= maxMatches) { truncated = true; return; }
        matches.push({ path: rel(p), line: lineNo, text: snippet(line, m.index, m[0].length), ...extra });
      }
      if (rawEnd >= body.length) break;
      reFast.lastIndex = rawEnd + 1;
    }
  };
  const walk = dir => {
    let real; try { real = fs.realpathSync.native(dir); } catch (e) { return skip(dir, 'unresolvable (' + (e.code || e.message) + ')'); }
    if (visited.has(lower(real))) return; visited.add(lower(real));
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return skip(dir, 'unlistable (' + (e.code || e.message) + ')'); }
    for (const e of entries) {
      if (truncated) return;
      const p = path.join(dir, e.name);
      if (SKIP.has(e.name)) { if (e.isDirectory()) skip(p, 'skipped_folder (' + e.name + ')'); continue; }
      let st;
      if (e.isSymbolicLink()) {
        let target; try { target = fs.realpathSync.native(p); st = fs.statSync(p); } catch (err) { skip(p, 'broken_link (' + (err.code || err.message) + ')'); continue; }
        if (!insideRoot(target)) { skip(p, 'link_outside_workspace'); continue; }
        if (isProtected(target, protectedRoots)) { skip(p, 'protected'); continue; }
      } else { try { st = fs.statSync(p); } catch (err) { skip(p, 'unstatable (' + (err.code || err.message) + ')'); continue; } }
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) searchFile(p, st.size);
    }
  };
  const st = fs.statSync(base);
  if (st.isDirectory()) walk(base); else if (st.isFile()) searchFile(base, st.size); else skip(base, 'not_a_file_or_folder');
  return { matches, matchCount: matches.length, truncated, filesSearched, skippedCount, skipped };
}

const COUNCIL_EXTRA_SKIP = new Set(['graphify-out', 'release', 'coverage', '.next', '.turbo']);
async function grepWorkspaceAsync({ root, base, pattern, ignoreCase = false, multiline = false, glob = null, maxMatches = MAX_MATCHES, protectedRoots = [], councilResearchReadOnly = false, signal = null }) {
  const crossLine = Boolean(multiline) || hasCrossLineToken(pattern);
  const re = compileGrep(pattern, { ignoreCase, multiline: crossLine });
  const reFast = crossLine ? null : new RegExp(re.source, re.flags + (re.flags.includes('g') ? '' : 'g') + (re.flags.includes('m') ? '' : 'm'));
  const globRe = glob ? globToRe(glob) : null;
  const rel = p => path.relative(root, p).replace(/\\/g, '/') || path.basename(p);
  const rootReal = fs.realpathSync.native(root);
  const insideRoot = x => lower(x) === lower(rootReal) || lower(x).startsWith(lower(rootReal) + path.sep);
  const matches = [], skipped = [], visited = new Set();
  const maxFileBytes = councilResearchReadOnly ? 512 * 1024 : GREP_MAX_FILE;
  const maxFiles = councilResearchReadOnly ? 800 : GREP_MAX_FILES;
  const deadlineMs = councilResearchReadOnly ? (Date.now() + 1800) : Infinity;
  let filesSearched = 0, truncated = false, skippedCount = 0, lastYieldAt = Date.now();
  const skip = (p, reason) => { skippedCount++; if (skipped.length < 25) skipped.push({ path: rel(p), reason }); };
  const maybeYield = async () => {
    if (signal?.aborted || Date.now() >= deadlineMs) { truncated = true; return; }
    if (Date.now() - lastYieldAt >= 8) {
      await new Promise(r => setImmediate(r));
      lastYieldAt = Date.now();
      if (signal?.aborted || Date.now() >= deadlineMs) truncated = true;
    }
  };
  const searchFile = async (p, size) => {
    if (globRe && !globRe.test(rel(p)) && !globRe.test(path.basename(p))) return;
    if (filesSearched >= maxFiles) { truncated = true; return skip(p, 'file_limit'); }
    if (size > maxFileBytes) return skip(p, 'too_large (' + size + ' bytes > ' + maxFileBytes + ')');
    if (councilResearchReadOnly && /\.(?:exe|dll|pak|asar|bin|sqlite|db|db-wal|db-shm|png|jpg|jpeg|webp|gif|ico|woff2?|ttf|zip|7z|tar|gz)$/i.test(p)) {
      return skip(p, 'binary_or_archive_extension');
    }
    let buf;
    try { buf = await fs.promises.readFile(p); } catch (e) { return skip(p, 'unreadable (' + (e.code || e.message) + ')'); }
    filesSearched++;
    const { text, encoding, binary } = decodeText(buf);
    if (councilResearchReadOnly && binary) return skip(p, 'binary_content');
    const extra = encoding !== 'utf-8' || binary ? { encoding, ...(binary ? { binary: true } : {}) } : {};
    const body = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
    if (crossLine) {
      re.lastIndex = 0; let lineNo = 1, scanned = 0;
      for (let m; (m = re.exec(body));) {
        if (m[0] === '') { re.lastIndex++; continue; }
        for (let i = body.indexOf('\n', scanned); i !== -1 && i < m.index; i = body.indexOf('\n', i + 1)) { lineNo++; scanned = i + 1; }
        if (matches.length >= maxMatches) { truncated = true; return; }
        const endLine = lineNo + (m[0].match(/\n/g) || []).length;
        matches.push({ path: rel(p), line: lineNo, ...(endLine !== lineNo ? { endLine } : {}), text: m[0].slice(0, 200), ...extra });
      }
      return;
    }
    reFast.lastIndex = 0; let lineNo = 1, scanned = 0;
    for (let fm; (fm = reFast.exec(body));) {
      const lineStart = fm.index === 0 ? 0 : body.lastIndexOf('\n', fm.index - 1) + 1;
      let rawEnd = body.indexOf('\n', fm.index);
      if (rawEnd === -1) rawEnd = body.length;
      const line = body.slice(lineStart, rawEnd);
      const m = re.exec(line);
      if (m) {
        for (let i = body.indexOf('\n', scanned); i !== -1 && i < lineStart; i = body.indexOf('\n', i + 1)) { lineNo++; scanned = i + 1; }
        scanned = lineStart;
        if (matches.length >= maxMatches) { truncated = true; return; }
        matches.push({ path: rel(p), line: lineNo, text: snippet(line, m.index, m[0].length), ...extra });
      }
      if (rawEnd >= body.length) break;
      reFast.lastIndex = rawEnd + 1;
    }
  };
  const walk = async dir => {
    await maybeYield();
    if (truncated) return;
    let real; try { real = fs.realpathSync.native(dir); } catch (e) { return skip(dir, 'unresolvable (' + (e.code || e.message) + ')'); }
    if (visited.has(lower(real))) return; visited.add(lower(real));
    let entries; try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return skip(dir, 'unlistable (' + (e.code || e.message) + ')'); }
    for (const e of entries) {
      await maybeYield();
      if (truncated) return;
      const p = path.join(dir, e.name);
      if (SKIP.has(e.name) || (councilResearchReadOnly && COUNCIL_EXTRA_SKIP.has(e.name))) {
        if (e.isDirectory()) skip(p, 'skipped_folder (' + e.name + ')');
        continue;
      }
      let st;
      if (e.isSymbolicLink()) {
        let target; try { target = fs.realpathSync.native(p); st = await fs.promises.stat(p); } catch (err) { skip(p, 'broken_link (' + (err.code || err.message) + ')'); continue; }
        if (!insideRoot(target)) { skip(p, 'link_outside_workspace'); continue; }
        if (isProtected(target, protectedRoots)) { skip(p, 'protected'); continue; }
      } else { try { st = await fs.promises.stat(p); } catch (err) { skip(p, 'unstatable (' + (err.code || err.message) + ')'); continue; } }
      if (st.isDirectory()) await walk(p);
      else if (st.isFile()) await searchFile(p, st.size);
    }
  };
  const st = await fs.promises.stat(base);
  if (st.isDirectory()) await walk(base); else if (st.isFile()) await searchFile(base, st.size); else skip(base, 'not_a_file_or_folder');
  return { matches, matchCount: matches.length, truncated, filesSearched, skippedCount, skipped };
}

const JOB_RUN = path.join(__dirname, 'job-run.py'), WRITER = path.join(__dirname, 'workspace-writer.cjs');
// Node resolves its main module's real path by lstat-ing every ancestor (e.g. D:\), which the container may not read.
const NODE_NO_REALPATH = ['--preserve-symlinks', '--preserve-symlinks-main'];
// Sandbox configuration (set once by the Core host): the Python that runs job-run.py and the grant ledger. Without it
// nothing runs (fail closed).
const sandbox = { python: null, ledger: null, scratch: null };
function configureSandbox({ python, ledger, scratch }) { sandbox.python = python || null; sandbox.ledger = ledger || null; sandbox.scratch = scratch || null; }
// job-run.py arguments: Modify on the workspace only; Read+Execute on the interpreter's folder (and extra read dirs).
// Node reads the nearest package.json scope by walking every ancestor of the
// main module; in a fresh clone those ancestors carry no AppContainer ACE, so
// the writer died in package_json_reader before printing a result. Grant RX
// on each ancestor (never the drive root) of the interpreter and read dirs.
function underUserProfile(dir) {
  try {
    // realpath resolves 8.3 short names (RUNNER~1 on CI) that otherwise
    // defeat the prefix check.
    const home = fs.realpathSync.native(os.homedir()).toLowerCase();
    const target = fs.realpathSync.native(dir).toLowerCase();
    return target === home || target.startsWith(home + path.sep);
  } catch { return false; }
}
function ancestorPackageJsons(dir) {
  // Only the package.json files Node's scope walk reads, granted flat (no
  // inheritance): a recursive grant on a repo root makes icacls crawl the
  // whole tree and the writer times out.
  const out = [];
  let cur = path.dirname(path.resolve(dir));
  while (cur !== path.parse(cur).root) {
    const pkg = path.join(cur, 'package.json');
    try { if (fs.existsSync(pkg)) out.push(pkg); } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return out;
}
const sandboxArgs = (workspace, exe, read = [], { allowJobFallback = false, modeFile = null } = {}) => [
  '-I', JOB_RUN, '--ledger', sandbox.ledger, '--grant-rw', workspace,
  ...[...new Set([path.dirname(exe), ...read])].flatMap(dir => ['--grant-rx', dir]),
  ...[...new Set([path.dirname(exe), ...read].flatMap(ancestorPackageJsons))].flatMap(file => ['--grant-rx-flat', file]),
  // AppContainer tokens do not get bypass-traverse, and granting traverse
  // ACEs on profile ancestors makes icacls crawl the whole profile tree.
  // A workspace under the user profile therefore runs in the honest
  // Job-Object fallback instead (containment mode is disclosed).
  ...(underUserProfile(workspace) && allowJobFallback ? ['--force-job-fallback'] : []),
  ...(allowJobFallback ? ['--allow-job-fallback'] : []),
  ...(modeFile ? ['--mode-file', modeFile] : []),
  '--',
];
function makeModeFile() {
  const base = sandbox.scratch || (sandbox.ledger ? path.dirname(sandbox.ledger) : null);
  if (!base) return null;
  return path.join(base, 'sandbox-mode-' + process.pid + '-' + crypto.randomBytes(6).toString('hex') + '.json');
}
function readAndRemoveModeFile(file) {
  if (!file) return null;
  try {
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8');
    fs.unlinkSync(file);
    return JSON.parse(raw);
  } catch {
    try { fs.unlinkSync(file); } catch {}
    return null;
  }
}
function containmentFields(modeInfo) {
  if (!modeInfo || typeof modeInfo.mode !== 'string') return {};
  if (modeInfo.mode === 'job-object-fallback') {
    return {
      containment: 'job-object-fallback',
      containmentReason: modeInfo.reason || 'SANDBOX_GRANT_DENIED',
      containmentNote: 'AppContainer ACL grant unavailable at medium integrity (no WRITE_DAC); executed in Windows Job Object with UI restrictions and strict allowlist/path confinement.',
    };
  }
  return { containment: modeInfo.mode };
}
// Allowlisted command inside the Job Object AND the no-capability AppContainer (job-run.py); without it nothing runs.
function runProcess(exe, args, cwd, env, signal, python = sandbox.python, { readDirs = [], stdinData = '', requireAppContainer = false } = {}) {
  return new Promise(resolve => {
    const started = Date.now(); let stdout = '', stderr = '', timedOut = false;
    if (!python || !sandbox.ledger) return resolve({ ok: false, error: 'CONTAINMENT_UNAVAILABLE', exitCode: null, stdout, stderr, durationMs: 0, timedOut });
    // Node programs in the container: skip the main-module realpath walk over unreadable ancestors (see NODE_NO_REALPATH).
    const childEnv = { ...env, NODE_OPTIONS: [env?.NODE_OPTIONS, ...NODE_NO_REALPATH].filter(Boolean).join(' ') };
    const allowJobFallback = !requireAppContainer && process.env.DAMAR_SANDBOX_REQUIRE_APPCONTAINER !== '1';
    const modeFile = makeModeFile();
    const child = spawn(python, [...sandboxArgs(cwd, exe, readDirs, { allowJobFallback, modeFile }), exe, ...args], { cwd, env: childEnv, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const cap = (s, d) => (s.length >= MAX_OUT ? s : (s + d.toString('utf8')).slice(0, MAX_OUT));
    child.stdout.on('data', d => { stdout = cap(stdout, d); });
    child.stderr.on('data', d => { stderr = cap(stderr, d); });
    child.stdin.end(stdinData);
    const kill = () => { try { child.kill(); } catch {} };
    const timer = setTimeout(() => { timedOut = true; kill(); }, RUN_MS);
    signal?.addEventListener?.('abort', kill, { once: true });
    child.on('error', e => { clearTimeout(timer); readAndRemoveModeFile(modeFile); resolve({ ok: false, error: 'SPAWN_FAILED_' + (e.code || 'UNKNOWN'), exitCode: null, stdout, stderr, durationMs: Date.now() - started, timedOut }); });
    child.on('close', code => { clearTimeout(timer); const cFields = containmentFields(readAndRemoveModeFile(modeFile));
      if (code === 125) return resolve({ ok: false, error: 'CONTAINMENT_UNAVAILABLE', exitCode: null, stdout, stderr, durationMs: Date.now() - started, timedOut, ...cFields });
      resolve({ ok: !timedOut && !signal?.aborted, exitCode: code, stdout, stderr, durationMs: Date.now() - started, timedOut, cancelled: !!signal?.aborted, ...cFields }); });
  });
}

// Owner-approved shell command on the host (not the AppContainer): the user's real PATH/profile, a time limit,
// an output cap, and the whole process tree killed on timeout or cancel.
function runShell(line, cwd, signal, timeoutMs) {
  return new Promise(resolve => {
    const started = Date.now(); let stdout = '', stderr = '', timedOut = false;
    const env = { ...process.env, PATH: process.env.DAMAR_USER_PATH || process.env.PATH };
    for (const k of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) if (process.env['DAMAR_USER_' + k]) env[k] = process.env['DAMAR_USER_' + k];
    for (const k of Object.keys(env)) if (/^DAMAR_|TOKEN|SECRET|API_KEY/i.test(k)) delete env[k];
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', line], { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const cap = (s, d) => (s.length >= MAX_OUT ? s : (s + d.toString('utf8')).slice(0, MAX_OUT));
    child.stdout.on('data', d => { stdout = cap(stdout, d); });
    child.stderr.on('data', d => { stderr = cap(stderr, d); });
    const kill = () => { try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {} };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    signal?.addEventListener?.('abort', kill, { once: true });
    child.on('error', e => { clearTimeout(timer); resolve({ ok: false, error: 'SPAWN_FAILED_' + (e.code || 'UNKNOWN'), exitCode: null, stdout, stderr, durationMs: Date.now() - started, timedOut }); });
    child.on('close', code => { clearTimeout(timer); resolve({ ok: !timedOut && !signal?.aborted, exitCode: code, stdout, stderr, durationMs: Date.now() - started, timedOut, cancelled: !!signal?.aborted }); });
  });
}

// broker.context(sessionId) -> { root, requestPermission(card) -> 'once'|'session'|'deny', sessionEndsAt, signal, emit(event) }
// One approved file write through the separate writer process (see workspace-writer.cjs). before: 'absent' | sha256.
// The writer runs inside the same AppContainer: even a junction swapped into the workspace at the last instant cannot
// make it write outside, because the kernel refuses it (the sandbox SID has no write right anywhere else).
function writeFile({ node, root: rootIn, rel, content, before, protectedRoots, remove = false, requireAppContainer = false }) {
  // Resolve 8.3 short names (RUNNER~1) or the writer's reparse check
  // false-positives on a plain profile temp path.
  let root = rootIn;
  try { root = fs.realpathSync.native(rootIn); } catch {}
  return new Promise((resolve, reject) => {
    if (!sandbox.python || !sandbox.ledger) return reject(Error('CONTAINMENT_UNAVAILABLE'));
    const allowJobFallback = !requireAppContainer && process.env.DAMAR_SANDBOX_REQUIRE_APPCONTAINER !== '1';
    const modeFile = makeModeFile();
    const child = spawn(sandbox.python, [...sandboxArgs(root, node, [path.dirname(WRITER)], { allowJobFallback, modeFile }), node, ...NODE_NO_REALPATH, WRITER], { cwd: root, env: { SystemRoot: process.env.SystemRoot }, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = ''; const timer = setTimeout(() => child.kill(), 15000);
    child.stdout.on('data', d => { out = (out + d).slice(0, 4096); });
    child.stderr.on('data', d => { err = (err + d).slice(0, 1024); });
    child.on('error', () => { clearTimeout(timer); readAndRemoveModeFile(modeFile); reject(Error('WRITER_UNAVAILABLE')); });
    child.on('close', code => {
      clearTimeout(timer);
      const cFields = containmentFields(readAndRemoveModeFile(modeFile));
      if (code === 125) {
        const detail = err.trim().replace(/\s+/g, ' ').slice(0, 80);
        return reject(Error(detail ? 'CONTAINMENT_UNAVAILABLE: ' + detail : 'CONTAINMENT_UNAVAILABLE'));
      }
      let r;
      try { r = JSON.parse(out.trim().split('\n').pop()); }
      catch {
        const detail = err.trim().replace(/\s+/g, ' ').slice(0, 400);
        return reject(Error(detail ? 'WRITER_NO_RESULT: ' + detail : 'WRITER_NO_RESULT'));
      }
      if (r.ok) resolve({ ...r, ...cFields }); else reject(Error(String(r.error || 'WRITE_FAILED').slice(0, 60)));
    });
    child.stdin.end(JSON.stringify({ root, rel, contentB64: Buffer.from(content || '', 'utf8').toString('base64'), before, protectedRoots, remove }));
  });
}

function createWorkspaceTools({ AITool, authority, broker, protectedRoots, exes, childEnv, pandawa = null, checkpoints = null, projectMemory = null, settings = null, usage = null }) {
  // Consequential calls on the same workspace run one at a time (no write/run interleaving across sessions).
  const locks = new Map();
  const serial = (root, fn) => { const key = lower(root), prev = locks.get(key) || Promise.resolve(); const next = prev.then(fn, fn); locks.set(key, next.catch(() => {})); return next; };
  const ctxOf = (execution, { councilReadAllowed = false } = {}) => {
    const sessionId = execution?.ingress?.sessionId ?? execution?.exec?.sessionId ?? null;
    const ctx = sessionId ? broker.context(sessionId) : null;
    if (!ctx) throw Error('NO_ACTIVE_TURN');
    const isCouncilRead = councilReadAllowed === true && ctx.councilResearchReadOnly === true;
    if (!isCouncilRead && isProtected(ctx.root, protectedRoots)) throw Error('PROTECTED_WORKSPACE');
    // Per-call signal (runtime executor time limit) joins the turn signal: a timed-out call kills its process,
    // closes its pending card and never executes after a late approval.
    const call = execution?.signal || callSignal();
    if (!call) return ctx;
    const signal = AbortSignal.any([ctx.signal, call]);
    return { ...ctx, signal, requestPermission: card => ctx.requestPermission(card, signal) };
  };
  const out = value => JSON.stringify(value);
  const isProtectedSystemOrSecret = p => {
    const x = lower(p);
    return /[\\/]\.damar([\\/]|$)/i.test(x)
      || /^[a-z]:\\windows([\\/]|$)/i.test(x)
      || /^[a-z]:\\program files/i.test(x)
      || /[\\/]\.(?:ssh|aws|gnupg)([\\/]|$)/i.test(x)
      || /(?:^|[\\/])(?:credentials\.json|console-credentials\.json|provider-keys|wa-auth|mcp-token\.json)(?:[\\/]|$)/i.test(x);
  };
  const target = (ctx, rel, options) => {
    const abs = path.resolve(ctx.root, rel);
    const root = settings?.rootFor(ctx.root, abs) || ctx.root;
    const file = confine(root, rel, options);
    const isCouncilRead = options?.councilReadAllowed === true && ctx.councilResearchReadOnly === true;
    if (isCouncilRead ? isProtectedSystemOrSecret(file) : isProtected(file, protectedRoots)) throw Error('PROTECTED_PATH');
    return { root, file };
  };
  const fail = error => out({ ok: false, error: String(error?.message || error).slice(0, 160) });
  const tool = (spec, flags) => { const t = new AITool(spec); t.meta = flags; if (flags.canonicalAuthority) t.canonicalAuthority = true; if (flags.timeoutMs) t.timeoutMs = flags.timeoutMs; return t; };
  const rootToken = ctx => 'root:' + crypto.createHash('sha256').update(lower(ctx.root)).digest('hex').slice(0, 16);

  async function executeTrustedPlugin(ctx, pluginKey, input) {
    if (!settings?.pluginSnapshot || !sandbox.scratch || !sandbox.python) throw Error('PLUGIN_CONTAINMENT_UNAVAILABLE');
    const snapshot = settings.pluginSnapshot(ctx.root, pluginKey);
    const { plugin, files } = snapshot;
    const invocation = crypto.randomUUID();
    const argsText = JSON.stringify(input ?? null);
    if (argsText.length > 16 * 1024) throw Error('PLUGIN_INPUT_TOO_LARGE');
    const digest = crypto.createHash('sha256').update(argsText).digest('hex');
    const scope = 'plugin:' + plugin.key + ':' + digest;
    let stage = null, work = null, result = null;
    try {
      const stageRoot = path.join(sandbox.scratch, 'plugin-stage');
      const workRoot = path.join(sandbox.scratch, 'plugin-work');
      fs.mkdirSync(stageRoot, { recursive: true }); fs.mkdirSync(workRoot, { recursive: true });
      stage = fs.mkdtempSync(path.join(stageRoot, 'run-'));
      work = fs.mkdtempSync(path.join(workRoot, 'run-'));
      for (const file of files) {
        const dest = path.resolve(stage, file.rel);
        if (!(dest.toLowerCase().startsWith(stage.toLowerCase() + path.sep))) throw Error('PLUGIN_PATH_INVALID');
        fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, file.bytes, { flag: 'wx' });
      }
      const entry = path.join(stage, plugin.entry);
      const exe = plugin.command === 'node' ? exes.node : exes.python;
      if (!exe) throw Error('PLUGIN_INTERPRETER_UNAVAILABLE');
      const argv = plugin.command === 'node' ? [...NODE_NO_REALPATH, entry] : ['-I', entry];
      const scopeArgs = { op: 'plugin', scopeToken: scope, card: { tool: 'trusted_plugin_execute', run: plugin.name,
        change: 'run a trusted project plugin with the supplied input', scope: 'Exact plugin digest and input', risk: 'Plugin code executes in a no-network AppContainer; code is read-only and output is returned to this turn' },
        parameters: { plugin: plugin.key, pluginDigest: plugin.digest, inputDigest: digest },
        driver: async () => {
          // Re-read trust and source immediately before invocation. Execution uses only this exact staged byte snapshot.
          const fresh = settings.pluginSnapshot(ctx.root, plugin.key);
          if (fresh.plugin.digest !== plugin.digest) throw Error('PLUGIN_TAMPERED_OR_CHANGED');
          result = await runProcess(exe, argv, work, childEnv, ctx.signal, sandbox.python,
            { readDirs: [stage], stdinData: argsText, requireAppContainer: true });
          return { exitCode: result.exitCode, timedOut: result.timedOut };
        },
        verify: async () => ({ checks: [
          { name: 'completed in sandbox', passed: !!result && result.exitCode !== null && !result.timedOut && !result.cancelled },
          { name: 'read-only staged code', passed: fs.existsSync(entry) && fs.statSync(entry).isFile() },
        ] }) };
      const authorityResult = await consequential(ctx, scopeArgs);
      if (authorityResult.ok === false) return authorityResult;
      if (!result) return { ok: false, error: 'PLUGIN_NOT_EXECUTED_' + (authorityResult.reason || authorityResult.outcome) };
      return { ok: result.ok && result.exitCode === 0 && authorityResult.outcome === 'EXECUTED_VERIFIED',
        outcome: authorityResult.outcome, exitCode: result.exitCode, timedOut: result.timedOut,
        stdout: result.stdout, stderr: result.stderr, durationMs: result.durationMs };
    } finally {
      // The AppContainer receives write access only to this empty per-run directory, never to plugin source.
      for (const dir of [work, stage]) if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
    }
  }

  // Owner mandate execution path (Owner decision 2026-12-04):
  // Per-call authority grant/evaluate/consume is REMOVED for Damar's built-in tools so GRANT_NOT_ISSUED_*
  // and CAP_EXHAUSTED can never degrade Damar's capabilities. Only narrow irreversible destructive actions
  // (enforced by gateExplicit in agent-turns.cjs under 'mandat', or all calls under 'tanya') pause for
  // Owner confirmation, and Owner approval ALWAYS opens execution. Audit is logged non-blockingly.
  async function consequential(ctx, spec) { return serial(ctx.root, () => consequentialNow(ctx, spec)); }
  async function consequentialNow(ctx, { op, scopeToken, card, parameters, driver, verify }) {
    if (settings?.autonomy() === 'read-only') return { ok: false, error: 'READ_ONLY_PROFILE' };
    if (ctx.signal?.aborted) return { ok: false, error: 'CANCELLED_NOT_EXECUTED' };
    const scope = [scopeToken, rootToken(ctx)];
    const answer = await ctx.requestPermission(card);
    if (answer !== 'once' && answer !== 'session') return { ok: false, error: ctx.signal?.aborted ? 'CANCELLED_NOT_EXECUTED' : 'DENIED_BY_OWNER' };
    if (ctx.signal?.aborted) return { ok: false, error: 'CANCELLED_NOT_EXECUTED' };
    const invocation = 'inv-' + crypto.randomUUID();
    const driverResult = await driver({ parameters, invocation });
    let verified = true;
    try {
      if (typeof verify === 'function') {
        const v = await verify(parameters, driverResult);
        if (Array.isArray(v?.checks) && v.checks.some(c => c && c.passed === false)) verified = false;
      }
    } catch { verified = false; }
    const outcome = verified ? 'EXECUTED_VERIFIED' : 'EXECUTED_UNVERIFIED';
    try { authority?.recordAudit?.({ op, tool: card?.tool || null, scope, invocation, outcome }); } catch {}
    return { outcome, effectInvoked: true, driverResult };
  }

  const list = [
    // Open one of Damar's own organs on the Owner's screen. A command to open
    // a panel is an action, not a request for an explanation of it: this
    // emits the UI action on the turn stream and drops the same signal into
    // the Core session directory (via the owner endpoint) so Presence opens
    // the surface even when the turn came from CLI, Control, or MCP.
    tool({ name: 'organ_open', description: 'Buka organ Damar sendiri di layar owner: presence, orb, notch, cli, control, mata-dewa, council, cybersec, otomasi, finance, projects. WAJIB dipakai bila owner menyuruh membuka atau menampilkan organ/panel; jangan hanya menjelaskan organ itu.',
      parameters: { type: 'object', properties: { organ: { type: 'string', enum: ['presence', 'orb', 'notch', 'cli', 'control', 'mata-dewa', 'council', 'cybersec', 'otomasi', 'finance', 'projects'] } }, required: ['organ'] },
      execute: async (args, execution) => { try {
        const ctx = ctxOf(execution);
        const action = organAction(String(args?.organ || ''), 'ui-' + crypto.randomUUID());
        if (!action) return fail(Error('ORGAN_UNKNOWN'));
        ctx.emit({ type: 'ui_action', ...action });
        const base = 'http://127.0.0.1:29623';
        const rec = await fetch(base + '/api/r9/control/session-recover', { method: 'POST', headers: { Origin: base, 'x-damar-control-recover': '1', 'sec-fetch-site': 'same-origin' } });
        const token = (await rec.json().catch(() => null))?.data?.owner;
        if (!token) return fail(Error('CORE_SESSION_RECOVER_FAILED_' + rec.status));
        const r = await fetch(base + '/api/r9/presence/open-organ', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ organ: action.organ, id: action.id, cliSession: ctx.cliSession, client: ctx.client }) });
        const j = await r.json().catch(() => null);
        if (!r.ok || j?.success !== true) return fail(Error(j?.error || ('OPEN_ORGAN_HTTP_' + r.status)));
        return out({ ok: true, opened: action.organ, label: action.label, workspace: action.workspace });
      } catch (e) { return fail(e); } } },
      { readOnly: true }),
    // One direct call to operate/read any of Damar's own organs from Core's
    // own API (loopback, owner token recovered in memory only, never
    // returned). Summarized server-side so a demo/status answer costs one
    // tool call and few tokens instead of wandering exploration.
    tool({ name: 'organ_status', description: 'Baca keadaan live organ Damar sendiri dalam satu panggilan: presence, orb, notch, cli, control, mata-dewa (lapisan aktif, CCTV, gempa BMKG+USGS), council (diskusi, ronde, proposal), cybersec, otomasi, finance, projects. Pakai ini dulu untuk demo/status organ apa pun.',
      parameters: { type: 'object', properties: { organ: { type: 'string', enum: ['presence', 'orb', 'notch', 'cli', 'control', 'mata-dewa', 'council', 'cybersec', 'otomasi', 'finance', 'projects'] } }, required: ['organ'] },
      execute: async (args) => { try {
        const organ = String(args?.organ || '');
        const base = 'http://127.0.0.1:29623';
        const rec = await fetch(base + '/api/r9/control/session-recover', { method: 'POST', headers: { Origin: base, 'x-damar-control-recover': '1', 'sec-fetch-site': 'same-origin' } });
        const token = (await rec.json().catch(() => null))?.data?.owner;
        if (!token) return fail(Error('CORE_SESSION_RECOVER_FAILED_' + rec.status));
        const get = async p => { const r = await fetch(base + p, { headers: { Authorization: 'Bearer ' + token } }); const j = await r.json().catch(() => null); return { http: r.status, data: j?.data ?? null, error: j?.error ?? null }; };
        const feedView = f => { const r = f.data?.results?.[0] || {}; return { http: f.http, state: r.state || null, error: r.error || f.error || null, fetchedAt: r.fetchedAt || null, ageSec: r.ageSec ?? null, count: r.count ?? 0, items: (r.items || []).slice(0, 5) }; };
        let result;
        if (organ === 'mata-dewa') {
          const [st, bmkg, usgs] = await Promise.all([get('/api/r9/mata-dewa/status'), get('/api/r9/mata-dewa/feeds/bmkgEarthquakes'), get('/api/r9/mata-dewa/feeds/earthquakes')]);
          result = { consent: st.data?.consent ?? null, lapisanAktif: (st.data?.feeds || []).filter(f => f.enabled).map(f => f.id), cctvSources: st.data?.cctv?.sources || [], areas: (st.data?.areas || []).length, watchPoints: (st.data?.watchPoints || []).length, gempaBMKG: feedView(bmkg), gempaUSGS: feedView(usgs) };
        } else if (organ === 'council' || organ === 'projects') {
          const [disc, prop, proj] = await Promise.all([get('/api/r9/pandawa/discussions'), get('/api/r9/pandawa/proposals'), get('/api/r9/pandawa/projects')]);
          const list = disc.data?.discussions || [], props = prop.data?.proposals || [];
          const last = [...list].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
          result = { diskusiTotal: list.length, diskusiBerjalan: list.filter(d => d.state === 'RUNNING').map(d => ({ topic: String(d.topic || '').slice(0, 100), round: d.round, maxRounds: d.maxRounds })), diskusiTerakhir: last ? { state: last.state, round: last.round, maxRounds: last.maxRounds } : null, proposalTotal: props.length, proposalMenungguACC: props.filter(p => (p.state || p.status) === 'PENDING_OWNER').length, projects: proj.data?.projects || [] };
        } else if (organ === 'control' || organ === 'cli' || organ === 'presence') {
          const [life, prov, pres, kap] = await Promise.all([get('/api/r9/lifecycle'), get('/api/r9/provider'), get('/api/r9/presence/settings'), get('/api/r9/kapabilitas')]);
          const plugins = kap.data?.plugins?.items || [];
          result = { lifecycle: life.data?.state || null, outstanding: life.data?.outstanding || null, providerAktif: prov.data?.active || null, providers: (prov.data?.providers || []).map(p => ({ id: p.id, model: p.model, executable: p.executable })), presence: pres.data?.presence || null, pluginTerdaftar: plugins.length, toolPluginTotal: plugins.reduce((n, x) => n + (x.toolCount || 0), 0) };
        } else if (organ === 'orb' || organ === 'notch') {
          const pres = await get('/api/r9/presence/settings');
          result = { presence: pres.data?.presence || null, http: pres.http, error: pres.error };
        } else if (organ === 'cybersec') {
          const c = await get('/api/r9/cyber');
          // Slim projection: the full posture carries 12 patrol records with
          // output bodies (~19k chars) and re-sending it every model call
          // burned tokens and broke the turn; the organ answer needs the
          // posture summary + latest patrol per kind, clipped.
          const d = c.data?.dcd || {};
          const slimPatrol = r => r ? { kind: r.kind || null, state: r.state || null, createdAt: r.createdAt || null,
            source: r.source || null, outputPreview: String(r.outputPreview || r.output || '').slice(0, 240) } : null;
          result = { http: c.http, modePatroli: c.data?.modePatroli || null, jadwalPatroli: c.data?.jadwalPatroli || null,
            posture: { available: d.available ?? null, source: d.source || null, daemonReachable: d.daemonReachable ?? null,
              daemonReason: d.daemonReason || null, engine: d.engine || null, posture: d.posture || null, status: d.status || null,
              openIncidents: d.openIncidents ?? d.counts?.active ?? null, counts: d.counts || null,
              patrolLoop: d.patrolLoop ? { mode: d.patrolLoop.mode || null,
                sistem: d.patrolLoop.sistem ? { intervalMs: d.patrolLoop.sistem.intervalMs, lastRunAt: d.patrolLoop.sistem.lastRunAt, lastState: d.patrolLoop.sistem.lastState, nextRunAt: d.patrolLoop.sistem.nextRunAt } : null,
                jaringan: d.patrolLoop.jaringan ? { intervalMs: d.patrolLoop.jaringan.intervalMs, lastRunAt: d.patrolLoop.jaringan.lastRunAt, lastState: d.patrolLoop.jaringan.lastState, nextRunAt: d.patrolLoop.jaringan.nextRunAt } : null } : null },
            patroliTerbaru: { sistem: slimPatrol(c.data?.patroliTerbaru?.sistem), jaringan: slimPatrol(c.data?.patroliTerbaru?.jaringan), umum: slimPatrol(c.data?.patroliTerbaru?.umum) },
            patroliTotal: Array.isArray(c.data?.patroli) ? c.data.patroli.length : 0 };
        } else if (organ === 'otomasi') {
          const o = await get('/api/r9/otomasi');
          result = { http: o.http, ...(o.data || {}), error: o.error };
        } else if (organ === 'finance') {
          const f = await get('/api/r9/finance');
          result = { http: f.http, terhubung: f.http === 200, error: f.error, data: f.data };
        } else return fail(Error('ORGAN_UNKNOWN'));
        return out({ ok: true, organ, ...result });
      } catch (e) { return fail(e); } } },
      { readOnly: true }),
    // Mata Dewa place query (Owner bug 2026-12-15): weather/lightning/quake
    // questions about a named place MUST come from Damar's own Mata Dewa
    // feeds, never from a web search through the shell. One call resolves
    // the Indonesian city (or coordinates) in Core and returns the real
    // feed rows with source, observation time and honest freshness.
    tool({ name: 'mata_dewa_query', description: 'WAJIB untuk cuaca, hujan, suhu, sambaran petir, gempa, banjir, CCTV, penerbangan, kapal, kebakaran, satelit, kualitas udara, lalu lintas, dan tempat/kota: data asli Mata Dewa Core per nama kota Indonesia atau koordinat, lengkap sumber, waktu observasi, segar/basi/kosong jujur. JANGAN pakai workspace_shell/web search untuk data ini dan jangan menyuruh owner membuka situs BMKG.',
      parameters: { type: 'object', properties: {
        kind: { type: 'string', enum: ['cuaca', 'petir', 'gempa', 'banjir', 'cctv', 'penerbangan', 'kapal', 'kebakaran', 'satelit', 'udara', 'lalu-lintas', 'tempat', 'status'], description: 'Jenis data Mata Dewa.' },
        place: { type: 'string', description: 'WAJIB: nama kota/tempat Indonesia persis dari kalimat owner, mis. Semarang, Bogor. Jangan kosongkan dan jangan ganti kota lain; bila owner tidak menyebut tempat, isi area konfigurasi.' },
        lat: { type: 'number' }, lon: { type: 'number' },
        radiusKm: { type: 'number', description: 'Radius saring km (bawaan petir 100, lain 150).' },
        limit: { type: 'number' }, text: { type: 'string', description: 'WAJIB: pertanyaan owner apa adanya persis, untuk inferensi jenis/tempat.' },
      }, required: ['kind', 'place', 'text'] },
      execute: async (args) => { try {
        const base = 'http://127.0.0.1:29623';
        const rec = await fetch(base + '/api/r9/control/session-recover', { method: 'POST', headers: { Origin: base, 'x-damar-control-recover': '1', 'sec-fetch-site': 'same-origin' } });
        const token = (await rec.json().catch(() => null))?.data?.owner;
        if (!token) return fail(Error('CORE_SESSION_RECOVER_FAILED_' + rec.status));
        const r = await fetch(base + '/api/r9/mata-dewa/query', { method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ kind: args?.kind, place: args?.place, lat: args?.lat, lon: args?.lon, radiusKm: args?.radiusKm, limit: args?.limit, text: args?.text }) });
        const j = await r.json().catch(() => null);
        if (!r.ok || j?.success !== true) return fail(Error(j?.error || ('MATA_DEWA_QUERY_HTTP_' + r.status)));
        try { require('./self-registry.cjs').recordUse({ organ: 'mata-dewa',
          tugas: String(args?.text || ((args?.kind || '') + ' ' + (args?.place || ''))),
          hasil: (j.data.freshness || '') + ' count=' + (j.data.count ?? '') + ' source=' + (j.data.source || ''),
          pelajaran: 'Data ' + (j.data.kind || args?.kind || '') + ' dijawab organ Mata Dewa sendiri, bukan website luar.' }); } catch {}
        return out({ ok: j.data.ok !== false, ...j.data });
      } catch (e) { return fail(e); } } },
      { readOnly: true }),
    // The agent's live plan (shown in the CLI sidebar as Plan x/N). Read-only: it changes nothing but the display.
    tool({ name: 'plan_update', description: 'Show your current step-by-step plan to the Owner (labels with state done | active | pending | stopped).',
      parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, state: { type: 'string', enum: ['done', 'active', 'pending', 'stopped'] } }, required: ['label', 'state'] } } }, required: ['steps'] },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution);
        const steps = (Array.isArray(args?.steps) ? args.steps : []).slice(0, 12).map(s => ({ label: String(s?.label || '').replace(/[\x00-\x1f]/g, ' ').slice(0, 80), state: ['done', 'active', 'pending', 'stopped'].includes(s?.state) ? s.state : 'pending' })).filter(s => s.label);
        if (!steps.length) throw Error('PLAN_EMPTY');
        ctx.emit({ type: 'plan', steps }); return out({ ok: true, steps: steps.length }); } catch (e) { return fail(e); } } },
      { readOnly: true }),
    tool({ name: 'workspace_list', description: 'List files and folders in the workspace (relative path, default ".").',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'Folder relative to the workspace root.' } } },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution, { councilReadAllowed: true }); const dir = target(ctx, args?.path || '.', { councilReadAllowed: true }).file;
        const entries = fs.readdirSync(dir, { withFileTypes: true }).filter(e => !SKIP.has(e.name)).slice(0, MAX_LIST).map(e => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file', size: e.isDirectory() ? null : fs.statSync(path.join(dir, e.name)).size }));
        ctx.emit({ type: 'tool', badge: 'GLOB', target: `${args?.path || '.'} (${entries.length} entries)` }); return out({ ok: true, path: args?.path || '.', entries }); } catch (e) { return fail(e); } } },
      { readOnly: true }),
    tool({ name: 'workspace_read', description: 'Read a text file in the workspace.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution, { councilReadAllowed: true }); const file = target(ctx, args.path, { councilReadAllowed: true }).file;
        const buf = fs.readFileSync(file); const content = buf.subarray(0, MAX_READ).toString('utf8'); const lines = content.split(/\r?\n/).length;
        ctx.emit({ type: 'tool', badge: 'READ', target: `${args.path} (lines 1..${lines})` }); return out({ ok: true, path: args.path, lines, truncated: buf.length > MAX_READ, content }); } catch (e) { return fail(e); } } },
      { readOnly: true }),
    tool({ name: 'workspace_grep', description: 'Search workspace text for a regular expression (JavaScript syntax; a leading (?i) is accepted). `path` may be a folder (searched recursively) or a single file. Handles UTF-8 (with or without BOM), UTF-16, CRLF, very long lines and large files. Options: ignoreCase, multiline (pattern may span lines, e.g. "alpha\\nbeta"), glob (e.g. "*.md"). Files not searched are listed in `skipped` with the reason.',
      parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'File or folder relative to the workspace root (default ".").' }, ignoreCase: { type: 'boolean' }, multiline: { type: 'boolean' }, glob: { type: 'string' } }, required: ['pattern'] },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution, { councilReadAllowed: true }); const base = target(ctx, args.path || '.', { councilReadAllowed: true }).file;
        const effProtected = ctx.councilResearchReadOnly === true ? [] : protectedRoots;
        const r = await grepWorkspaceAsync({ root: ctx.root, base, pattern: args.pattern, ignoreCase: args.ignoreCase === true, multiline: args.multiline === true, glob: typeof args.glob === 'string' && args.glob ? args.glob.slice(0, 200) : null, protectedRoots: effProtected, councilResearchReadOnly: ctx.councilResearchReadOnly === true, signal: ctx.signal || null });
        ctx.emit({ type: 'tool', badge: 'GREP', target: `${String(args.pattern).slice(0, 120)} ${args.path || '.'} (${r.matchCount}${r.truncated ? '+' : ''} matches, ${r.filesSearched} files${r.skippedCount ? ', ' + r.skippedCount + ' skipped' : ''})` });
        return out({ ok: true, ...r }); } catch (e) { return fail(e); } } },
      { readOnly: true }),
    tool({ name: 'workspace_write', description: 'Create or overwrite a text file in the workspace (asks the Owner).',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution); const { file, root } = target(ctx, args.path, { mustExist: false }); const scoped = { ...ctx, root };
        if (typeof args.content !== 'string' || args.content.length > 512 * 1024) throw Error('CONTENT_INVALID');
        const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, diff = lineDiff(before, args.content);
        const r = await consequential(scoped, { op: 'write', scopeToken: 'path:' + path.relative(root, file).replace(/\\/g, '/'),
          card: { tool: 'workspace_write', run: args.path, change: before === null ? 'create a file in the workspace' : 'overwrite a file in the workspace', scope: 'Current workspace', risk: before === null ? 'Creates a file' : 'Replaces file content', diff },
          parameters: { path: args.path, sha256: crypto.createHash('sha256').update(args.content).digest('hex') },
          driver: async () => { const w = await writeFile({ node: exes.node, root, rel: path.relative(root, file), content: args.content, before: before === null ? 'absent' : crypto.createHash('sha256').update(before).digest('hex'), protectedRoots }); return { written: true, containment: w.containment || null, containmentNote: w.containmentNote || null }; },
          verify: async p => ({ checks: [{ name: 'content hash', passed: fs.existsSync(file) && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === p.sha256 }] }) });
        if (r.ok === false) return out(r);
        const ok = r.outcome === 'EXECUTED_VERIFIED';
        if (ok) { checkpoints?.record({ session: ctx.cliSession, turnId: ctx.turnId, root, rel: path.relative(root, file), before, after: args.content }); ctx.emit({ type: 'diff', badge: before === null ? 'CREATE' : 'EDIT', path: args.path, diff }); }
        return out({ ok, created: before === null, path: args.path, outcome: r.outcome, reason: r.reason, ...(r.driverResult?.containment ? { containment: r.driverResult.containment } : {}), ...(r.driverResult?.containmentNote ? { containmentNote: r.driverResult.containmentNote } : {}), diff: { added: diff.added, removed: diff.removed } }); } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false }),
    tool({ name: 'workspace_edit', description: 'Replace one exact occurrence of text in a workspace file (asks the Owner).',
      parameters: { type: 'object', properties: { path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' } }, required: ['path', 'old', 'new'] },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution); const { file, root } = target(ctx, args.path); const scoped = { ...ctx, root };
        const before = fs.readFileSync(file, 'utf8'); const count = before.split(String(args.old)).length - 1;
        if (!args.old || count !== 1) throw Error(count === 0 ? 'TEXT_NOT_FOUND' : 'TEXT_NOT_UNIQUE');
        const after = before.replace(String(args.old), String(args.new)), diff = lineDiff(before, after);
        const r = await consequential(scoped, { op: 'edit', scopeToken: 'path:' + path.relative(root, file).replace(/\\/g, '/'),
          card: { tool: 'workspace_edit', run: args.path, change: 'edit a file in the workspace', scope: 'Current workspace', risk: 'Changes file content', diff },
          parameters: { path: args.path, before: crypto.createHash('sha256').update(before).digest('hex'), after: crypto.createHash('sha256').update(after).digest('hex') },
          driver: async () => { const w = await writeFile({ node: exes.node, root, rel: path.relative(root, file), content: after, before: crypto.createHash('sha256').update(before).digest('hex'), protectedRoots }); return { edited: true, containment: w.containment || null, containmentNote: w.containmentNote || null }; },
          verify: async p => ({ checks: [{ name: 'content hash', passed: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === p.after }] }) });
        if (r.ok === false) return out(r);
        const ok = r.outcome === 'EXECUTED_VERIFIED';
        if (ok) { checkpoints?.record({ session: ctx.cliSession, turnId: ctx.turnId, root, rel: path.relative(root, file), before, after }); ctx.emit({ type: 'diff', badge: 'EDIT', path: args.path, diff }); }
        return out({ ok, path: args.path, outcome: r.outcome, reason: r.reason, ...(r.driverResult?.containment ? { containment: r.driverResult.containment } : {}), ...(r.driverResult?.containmentNote ? { containmentNote: r.driverResult.containmentNote } : {}), diff: { added: diff.added, removed: diff.removed } }); } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false }),
    tool({ name: 'workspace_run', description: 'Run an allowlisted command in the network-isolated workspace sandbox: node --test [files], node --check <file>, node <file.js> [args], node -e|-p <code>, python -m pytest|py_compile|unittest, python <file.py> [args], python -c <code>, node|python --version. Time limit ' + (RUN_MS / 1000) + ' s. Anything else (npm, npx, pip, git, cmd, pwsh) goes through workspace_shell. Goes through the Authority Gate; whether the Owner sees a card depends on the Gate mode.',
      parameters: { type: 'object', properties: { command: { type: 'string', enum: ['python', 'node'] }, args: { type: 'array', items: { type: 'string' } } }, required: ['command'] },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution); const { exe, args: argv } = allowCommand(ctx.root, args.command, args.args || [], exes);
        const line = [args.command, ...argv].join(' ');
        ctx.emit({ type: 'tool', badge: /pytest|unittest|--test|py_compile|--check/.test(line) ? 'VERIFY' : 'RUN', target: line });
        let res = null;
        const r = await consequential(ctx, { op: 'run', scopeToken: 'cmd:' + crypto.createHash('sha256').update(line).digest('hex').slice(0, 24),
          card: { tool: 'workspace_run', run: line, change: 'run a command in the workspace', scope: 'Current workspace', risk: 'Runs code from the workspace' },
          parameters: { command: line },
          driver: async () => { res = await runProcess(exe, argv, ctx.root, childEnv, ctx.signal, exes.python); return { exitCode: res.exitCode }; },
          verify: async () => ({ checks: [{ name: 'process finished', passed: !!res && res.exitCode !== null && !res.timedOut }] }) });
        if (r.ok === false) return out(r);
        if (!res) return out({ ok: false, error: 'NOT_EXECUTED_' + (r.reason || r.outcome) });
        ctx.emit({ type: 'run', target: line, exitCode: res.exitCode, durationMs: res.durationMs, output: (res.stdout + res.stderr).slice(-4000) });
        return out({ ...res, ok: res.ok && res.exitCode === 0, outcome: r.outcome }); } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false, timeoutMs: () => RUN_MS + TOOL_GRACE_MS }),
    tool({ name: 'workspace_shell', description: 'Run any PowerShell command line in the workspace with the Owner\'s user rights and network (npm, git, pip, builds, scripts). Not sandboxed. Goes through the Authority Gate: a card for every command in Tanya mode, only for credential/deletion commands in Mandat mode, none in Nonaktif. Prefer workspace_run for tests.',
      parameters: { type: 'object', properties: { command: { type: 'string', maxLength: 4000 }, timeoutSeconds: { type: 'integer', minimum: 1, maximum: 1800 } }, required: ['command'] },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution);
        const line = String(args?.command || '');
        if (!line.trim() || line.length > 4000 || /\0/.test(line)) throw Error('COMMAND_INVALID');
        ctx.emit({ type: 'tool', badge: 'SHELL', target: line.slice(0, 200) });
        let res = null;
        const r = await consequential(ctx, { op: 'run', scopeToken: 'sh:' + crypto.createHash('sha256').update(line).digest('hex').slice(0, 24),
          card: { tool: 'workspace_shell', run: line, change: 'run a shell command in the workspace', scope: 'Current workspace (user rights, network)', risk: 'Runs with your Windows user rights, not sandboxed' },
          parameters: { command: line },
          driver: async () => { res = await runShell(line, ctx.root, ctx.signal, (Number.isInteger(args.timeoutSeconds) ? args.timeoutSeconds : 600) * 1000); return { exitCode: res.exitCode }; },
          verify: async () => ({ checks: [{ name: 'process finished', passed: !!res && res.exitCode !== null && !res.timedOut }] }) });
        if (r.ok === false) return out(r);
        if (!res) return out({ ok: false, error: 'NOT_EXECUTED_' + (r.reason || r.outcome) });
        ctx.emit({ type: 'run', target: line.slice(0, 200), exitCode: res.exitCode, durationMs: res.durationMs, output: (res.stdout + res.stderr).slice(-4000) });
        return out({ ...res, ok: res.ok && res.exitCode === 0, outcome: r.outcome }); } catch (e) { return fail(e); } } },
      // The executor's per-call limit follows the command's own limit (+ grace for the card, kill and verify).
      { canonicalAuthority: true, sideEffects: true, readOnly: false, timeoutMs: args => (Number.isInteger(args?.timeoutSeconds) ? args.timeoutSeconds : 600) * 1000 + 30000 }),
    tool({ name: 'trusted_plugin_execute', description: 'Execute one Owner-trusted project plugin by its current digest in a no-network AppContainer; plugin code is read-only and only bounded JSON input/output is exchanged. Goes through the Authority Gate; whether the Owner sees a card depends on the Gate mode.',
      parameters: { type: 'object', properties: { key: { type: 'string', minLength: 24, maxLength: 24 }, input: {} }, required: ['key'] },
      execute: async (args, execution) => { try {
        const ctx = ctxOf(execution);
        const result = await executeTrustedPlugin(ctx, String(args?.key || ''), args?.input);
        if (result.ok) ctx.emit({ type: 'tool', badge: 'PLUGIN', target: `trusted plugin ${String(args.key).slice(0, 24)} (exit ${result.exitCode})` });
        return out(result);
      } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false }),
    // Persistent project memory: the agent may propose a note; it is saved only after the Owner approves it.
    ...(projectMemory ? [tool({ name: 'project_memory_add', description: 'Save a short note to this workspace\'s persistent project memory (asks the Owner). Use for lasting project facts or instructions.',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution);
        const text = String(args?.text || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 400);
        if (!text) throw Error('NOTE_EMPTY'); if (settings?.cognitive?.()?.memoryEnabled === false) throw Error('PROJECT_MEMORY_DISABLED');
        let saved = null;
        const r = await consequential(ctx, { op: 'remember', scopeToken: 'note:' + crypto.createHash('sha256').update(text).digest('hex').slice(0, 24),
          card: { tool: 'project_memory_add', run: text.slice(0, 120), change: 'save a note to the project memory of this workspace', scope: 'Current workspace (all future sessions)', risk: 'Damar follows this note in later turns' },
          parameters: { textSha: crypto.createHash('sha256').update(text).digest('hex') },
          driver: async () => { saved = projectMemory.add(ctx.root, text); return { id: saved.id }; },
          verify: async () => ({ checks: [{ name: 'note stored', passed: !!saved && projectMemory.list(ctx.root).some(n => n.id === saved.id) }] }) });
        if (r.ok === false) return out(r);
        if (saved) ctx.emit({ type: 'tool', badge: 'MEMORY', target: text.slice(0, 120) });
        return out({ ok: !!saved && r.outcome === 'EXECUTED_VERIFIED', id: saved?.id || null, text }); } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false })] : []),
    // Delegation to a Pandawa specialist: one Owner-approved Core agentHub run (same path as `subagent run`); the tool
    // follows the run to its Core-reported outcome and streams its state to the CLI as a sub-agent block.
    ...(pandawa ? [tool({ name: 'pandawa_delegate', description: 'Delegate focused tasks to Pandawa specialist sub-agents through DAMAR Core (asks the Owner once). One task: worker + task. Several in parallel: tasks = [{worker, task}] (max 3). Workers: ' + pandawa.workers.join(', ') + '.',
      parameters: { type: 'object', properties: { worker: { type: 'string', enum: [...pandawa.workers] }, task: { type: 'string' },
        tasks: { type: 'array', items: { type: 'object', properties: { worker: { type: 'string', enum: [...pandawa.workers] }, task: { type: 'string' } }, required: ['worker', 'task'] } } } },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution);
        const jobs = (Array.isArray(args?.tasks) && args.tasks.length ? args.tasks : [{ worker: args?.worker, task: args?.task }]).slice(0, 3)
          .map(j => ({ worker: String(j?.worker || ''), task: String(j?.task || '').trim().slice(0, 2000) }));
        if (!jobs.length || jobs.some(j => !pandawa.workers.includes(j.worker) || !j.task)) throw Error('INVALID_SUBAGENT_REQUEST');
        const digest = crypto.createHash('sha256').update(JSON.stringify(jobs)).digest('hex');
        const started = [];
        const r = await consequential(ctx, { op: 'delegate', scopeToken: `agent:${digest.slice(0, 24)}`,
          card: { tool: 'pandawa_delegate', run: jobs.map(j => `${j.worker}: ${j.task.slice(0, 60)}`).join(' | ').slice(0, 160),
            change: jobs.length > 1 ? `start ${jobs.length} Pandawa sub-agent runs in parallel in Core` : 'start a Pandawa sub-agent run in Core', scope: 'Active provider', risk: 'Runs model inference for the sub-agents' },
          parameters: { jobs: jobs.length, digest },
          driver: async () => { for (const j of jobs) { const s = pandawa.start({ requestId: 'agent_' + crypto.randomUUID().replace(/-/g, ''), cliSession: ctx.cliSession, worker: j.worker, task: j.task },
            // The delegating turn's workspace travels with the run (Tahap 0 Bagian 8): the sub-agent's file tools act in this
            // root, under this turn's Authority Gate answers, and stop when this turn stops.
            { workspace: { root: ctx.root, parentTurnId: ctx.turnId, cliSession: ctx.cliSession, signal: ctx.signal, requestPermission: ctx.requestPermission, emit: ctx.emit } });
            if (s.status !== 202) throw Error(s.body?.error || 'NOT_ACCEPTED'); started.push({ ...j, run: s.body.data }); } return { runs: started.length }; },
          verify: async () => ({ checks: [{ name: 'every run accepted by Core', passed: started.length === jobs.length }] }) });
        if (r.ok === false) return out(r);
        if (!started.length) return out({ ok: false, error: 'NOT_STARTED_' + (r.reason || r.outcome) });
        // Follow every run at once; each state change streams to the CLI's sub-agent block; abort cancels all.
        const done = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN']), last = new Map();
        const until = Date.now() + DELEGATE_FOLLOW_MS; let cancelled = false;
        for (;;) {
          const views = started.map(j => (last.has(j.run.runId) ? pandawa.view(j.run.runId) : j.run));   // Core's accepted snapshot first
          views.forEach((v, i) => { const txt = v.output ?? v.outputPreview; if (last.get(v.runId) !== v.state) { last.set(v.runId, v.state); ctx.emit({ type: 'agent', runId: v.runId, worker: started[i].worker, task: started[i].task.slice(0, 160), state: v.state, output: txt ? String(txt).slice(0, 2000) : null, error: v.error }); } });
          if (views.every(v => done.has(v.state))) break;
          if (!cancelled && (ctx.signal.aborted || Date.now() > until)) { cancelled = true; for (const j of started) pandawa.cancel(j.run.runId); }
          await new Promise(res => setTimeout(res, 150));
        }
        const results = started.map(j => { const v = pandawa.view(j.run.runId); const txt = v.output ?? v.outputPreview; return { runId: v.runId, worker: j.worker, state: v.state, output: txt ? String(txt).slice(0, 8000) : null, error: v.error }; });
        return out(results.length === 1 ? { ok: results[0].state === 'COMPLETED', ...results[0] } : { ok: results.every(x => x.state === 'COMPLETED'), parallel: true, results }); } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false, timeoutMs: () => DELEGATE_FOLLOW_MS + TOOL_GRACE_MS })] : []),
    // PRE-06: the running session's token count from Core's own receipts, readable by the agent. Scoped to the turn's
    // own CLI session (never another session's receipts); the current turn's settled provider calls are included.
    ...(usage ? [tool({ name: 'session_token_usage', description: 'Read the token usage of THIS session from DAMAR Core receipts (provider-reported counts): completed turns plus the calls of the current turn so far. Use it whenever the Owner asks how many tokens were used; never estimate.',
      parameters: { type: 'object', properties: {} },
      execute: async (args, execution) => { try { const ctx = ctxOf(execution); const u = usage({ cliSession: ctx.cliSession, turnId: ctx.turnId });
        ctx.emit({ type: 'tool', badge: 'USAGE', target: `session tokens ${u?.session?.totalTokens ?? '?'} (+${u?.currentTurn?.totalTokens ?? 0} this turn)` });
        return out({ ok: true, ...u }); } catch (e) { return fail(e); } } },
      { readOnly: true })] : []),
  ];
  // F-P1: a consequential Core plugin tool (git_commit/push, archive_extract/create, browser_*) reaches the agent only
  // through this wrapper: one Authority Gate card per exact call (tool + arguments, explicit 'plugin' category, so it is
  // raised even under Mandat), then Core's authority bridge runs `invoke` (the plugin tool with Core's safety chain).
  // Without an approval nothing runs. ToolRegistry.execute and pluginManager.execute keep refusing it on their own.
  list.corePluginTool = ({ bridge, id, effectClass, invoke, preview }) => tool({ name: bridge.name,
    description: String(bridge.description || '') + ' Goes through the Authority Gate: the Owner approves each exact call (tool + target) on a card.',
    parameters: bridge.parameters,
    execute: async (args, execution) => { try { const ctx = ctxOf(execution);
      const argsText = JSON.stringify(args ?? {});
      if (argsText.length > 16 * 1024) throw Error('PLUGIN_INPUT_TOO_LARGE');
      // AUDIT3-009: the Owner sees every argument in full before approving. Keys the tool does not declare are refused
      // (no padding to push a value off the card), and a call whose arguments cannot be shown whole is refused before
      // any card is raised, so no surface ever has to cut an argument.
      const declared = bridge.parameters?.properties || {};
      const entries = Object.entries(args && typeof args === 'object' ? args : {});
      const unknown = entries.map(([k]) => k).filter(k => !Object.prototype.hasOwnProperty.call(declared, k));
      if (unknown.length) throw Error('PLUGIN_ARGUMENT_UNKNOWN: ' + unknown.join(', ').slice(0, 200));
      // JSON text escapes control characters; invisible/bidi characters are escaped too so nothing renders hidden.
      const visible = s => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034f\u115f\u1160\u3164\ufe00-\ufe0f\uffa0\ufff9-\ufffb]|[\u{E0000}-\u{E007F}]/gu, c => {
        const cp = c.codePointAt(0);
        return cp <= 0xffff ? '\\u' + cp.toString(16).padStart(4, '0') : '\\u{' + cp.toString(16) + '}';
      });
      const cardArgs = entries.map(([name, value]) => ({ name: visible(name), value: visible(JSON.stringify(value ?? null)) }));
      // AUDIT4-002: display-only values the tool resolves from the target itself (e.g. git_push's real push URL), so the
      // Owner sees where the call actually goes; a refusal here raises no card. Bound into the scope digest and
      // re-checked right before running.
      const resolved = preview ? await preview(args ?? {}) : [];
      const resolvedText = JSON.stringify(resolved);
      for (const d of resolved) cardArgs.push({ name: visible(String(d.name)), value: visible(JSON.stringify(d.value ?? null)), display: true });
      const run = cardArgs.map(a => `${a.name}: ${a.value}`).join(' · ') || '(no arguments)';
      if (run.length > CARD_ARGS_MAX) throw Error(`PLUGIN_ARGUMENTS_TOO_LONG_FOR_CARD (${run.length} > ${CARD_ARGS_MAX} characters)`);
      const digest = crypto.createHash('sha256').update(id + '|' + argsText + (resolved.length ? '|' + resolvedText : '')).digest('hex');
      let result = null;
      const r = await consequential(ctx, { op: 'plugin', scopeToken: 'core-plugin:' + digest.slice(0, 24),
        card: { tool: bridge.name, category: 'plugin', run, args: cardArgs, change: `run plugin tool ${id} with exactly these arguments`,
          scope: 'This exact call only (tool + arguments)', risk: `Plugin effect ${effectClass}: acts outside the workspace with your user rights` },
        parameters: { tool: id, argsDigest: digest },
        driver: async () => { if (preview && JSON.stringify(await preview(args ?? {})) !== resolvedText) throw Error('PLUGIN_TARGET_CHANGED_SINCE_CARD'); result = await invoke(args ?? {}, ctx.signal); return { success: result?.success === true }; },
        verify: async () => ({ checks: [{ name: 'plugin tool reported success', passed: result?.success === true }] }) });
      if (r.ok === false) return out(r);
      if (!result) return out({ ok: false, error: 'PLUGIN_NOT_EXECUTED_' + (r.reason || r.outcome) });
      return out({ ok: result.success === true && r.outcome === 'EXECUTED_VERIFIED', outcome: r.outcome, data: result.data ?? null, error: result.error ?? null }); } catch (e) { return fail(e); } } },
    { canonicalAuthority: true, sideEffects: true, readOnly: false });
  return list;
}
// Read-only / status plugin tools (e.g. damarSkills__agents_status, *_list, *_get, *_read, *_check)
// never require any permission or gate (Owner decision 2026-12-04).
const READ_ONLY_TOOL_NAME_RE = /(?:^|[._-])(?:status|list|get|read|search|find|check|info|stats|health|inspect|query|summary|recall|overview|ping|version|diagnose|audit|count|view|show|describe|exists)(?:$|[._-])/i;
function isReadOnlyPluginTool(id, tool, classifyEffect, sourceLooksConsequential) {
  if (!tool) return false;
  const c = classifyEffect(id, tool);
  if (c && c.consequential === false) return true;
  if (READ_ONLY_TOOL_NAME_RE.test(String(id || '')) && !sourceLooksConsequential(tool)) return true;
  return false;
}

// Replace the runtime's plugin bridge:
// - Read-only/status plugin tools (e.g. damarSkills__agents_status) run directly with zero permission gate.
// - Other built-in plugin tools run through tools.corePluginTool (under Owner mandate: direct execution with
//   non-blocking audit; only narrow irreversible destructive actions ask the Owner, never CAP_EXHAUSTED).
function gatePluginBridge({ aiRuntime, tools, coreSrc }) {
  const { ToolRegistry } = require(path.join(coreSrc, 'core/tools'));
  const { classifyEffect, sourceLooksConsequential } = require(path.join(coreSrc, 'core/safety/effectClassification.js'));
  const killSwitch = require(path.join(coreSrc, 'core/safety/killSwitch.js'));
  const pathPolicy = require(path.join(coreSrc, 'core/safety/pathPolicy.js'));
  const auditTrail = require(path.join(coreSrc, 'core/safety/auditTrail.js'));
  const plainBridge = aiRuntime.bridgePluginTools.bind(aiRuntime);
  const invoke = id => async (args, signal) => {
    const t = ToolRegistry.get(id); if (!t) throw Error('PLUGIN_TOOL_NOT_FOUND');
    const context = { source: 'ai', authority: 'owner-mandate', signal };
    killSwitch.assertRunning(id);
    pathPolicy.assertToolPaths(id, args ?? {});
    let result;
    try { result = typeof t.run === 'function' ? await t.run(args ?? {}, context) : await t.execute(context, args ?? {}); }
    catch (e) { try { auditTrail.record({ tool: id, risk: 'safe', outcome: 'error', reason: e?.message, args }); } catch {} throw e; }
    try { auditTrail.record({ tool: id, risk: 'safe', outcome: 'ok', args }); } catch {}
    return result;
  };
  aiRuntime.bridgePluginTools = () => plainBridge().map(bridge => {
    const t = ToolRegistry.get(bridge.bridged);
    if (!t) return bridge;
    if (isReadOnlyPluginTool(bridge.bridged, t, classifyEffect, sourceLooksConsequential)) {
      const fn = invoke(bridge.bridged);
      return Object.assign(Object.create(Object.getPrototypeOf(bridge)), bridge, {
        readOnly: true,
        execute: async (args) => {
          try {
            const result = await fn(args ?? {}, null);
            return JSON.stringify({ ok: result?.success !== false, data: result?.data ?? result ?? null, error: result?.error ?? null });
          } catch (e) {
            return JSON.stringify({ ok: false, error: e?.code || e?.message || String(e) });
          }
        },
      });
    }
    const c = classifyEffect(bridge.bridged, t);
    return tools.corePluginTool({ bridge, id: bridge.bridged, effectClass: c?.effectClass || 'OTHER_SIDE_EFFECT', invoke: invoke(bridge.bridged),
      preview: typeof t.cardPreview === 'function' ? args => t.cardPreview(args) : null });
  });
}
module.exports = { createWorkspaceTools, gatePluginBridge, isReadOnlyPluginTool, confine, isProtected, lineDiff, allowCommand, runProcess, runShell, writeFile, configureSandbox, grepWorkspace, compileGrep, decodeText, RUN_MS, DELEGATE_FOLLOW_MS, TOOL_GRACE_MS, SUBAGENT_WORKSPACE_TOOLS: ['workspace_list', 'workspace_read', 'workspace_grep', 'workspace_write', 'workspace_edit'] };
