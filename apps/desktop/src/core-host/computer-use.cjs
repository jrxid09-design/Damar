'use strict';
// Core-owned Computer-Use broker for DAMAR and Pandawa (host bridge; no Core file edited).
// Real desktop control through src/core-host/desktop-broker.py (real Windows APIs) and a real
// Chromium-class browser over the DevTools protocol. The broker never runs agent code: the
// helpers are fixed Core-owned scripts driven by bounded JSON, spawned only after the exact target
// (window title+pid, screen or URL origin) was authorized: every computer_use_* card is an explicit
// Gate category (agent-turns.cjs gateExplicit), so Mandat and Tanya show the Owner a card per
// target; only Gate Nonaktif, set by the Owner, answers automatically (and records it). Agent subprocesses stay inside the
// no-capability AppContainer (job-run.py) and get no desktop access from here.
//
// Safety invariants (enforced in this module; the end-to-end test in the local suite needs an
// interactive desktop and is not shipped with the repository):
//   - serialized desktop control: all desktop operations across every session run one at a time
//     through one persistent broker process with exactly one command in flight;
//   - emergency stop: computer_use_stop halts the current chain and disables desktop control and
//     the automation browser for the rest of the host process (stop means stop; no re-arm);
//   - exact target scope: input dispatch re-verifies the foreground window inside the helper
//     process before any input is sent, and points must fall inside the target window rect;
//   - real desktop only: act is refused before dispatch unless the broker reports an interactive
//     session, window station and input desktop; observe reports that status as-is;
//   - ok means verified: a tool result has ok:true only when Core's authority bridge returns
//     EXECUTED_VERIFIED, i.e. every verification check passed; otherwise ok:false with the
//     outcome and failedChecks. The checks are what they are, no more: observe = helper answered
//     and the capture file exists; act = the helper confirmed ALL input was sent, the window still exists,
//     the cursor sits at the requested point (pointer actions), and either a UI Automation focus
//     post-condition (focus-moving keys, where UIA sees focus inside the app) or a before/after
//     luminance-grid change. The grid check is a heuristic: an effect that changes no pixels is
//     reported unverified, and an unrelated repaint can pass it - which is why computer_use_plan
//     never counts it as proof of a state-changing step (set/invoke/goto/save: real-state reads
//     only). uia = helper answered (plus a
//     value read-back for setvalue); browser = page state read (plus the expect predicate, when
//     given). A failure after input was dispatched - including a composite paste/setfield that
//     failed midway (partial_input) - is reported as such (dispatched:true), never as a refusal;
//   - truthful model capability: perception reports whether the ACTIVE provider can actually
//     accept images; without it the result says so and offers deterministic analysis only;
//   - no clipboard contents ever leave the helper, and screen pixels leave the scratch directory
//     only as the PNG attached for a model whose image input is verified; otherwise the model
//     gets a compact grid summary (mean, changed cells, change bounding box).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { spawn } = require('node:child_process');

const procedures = require('./cu-procedures.cjs');
const appmodelChannel = require('./cu-appmodel.cjs');
const { createPlanRunner, STEP_VOCABULARY, REPAIR_LIMITS } = require('./cu-plan.cjs');

const HELPER = path.join(__dirname, 'desktop-broker.py');
const MAX_WINDOWS = 60, MAX_INK = 1296, HELPER_MS = 15000, BROWSER_WAIT_MS = 20000, ACTION_MS = 30000;
const CAPTURES = 12, MAX_TEXT = 4000;

const state = { python: null, scratch: null, browserExe: null, appmodel: null, stopped: false, stoppedSessions: new Set(), chain: Promise.resolve(), generation: 0, busy: null, activeAbort: null, log: [], browser: null, ws: null, wsId: 0, wsPending: new Map() };

function isDesktopStopped(sessionKey = null) {
  if (state.stopped) return true;
  return Boolean(sessionKey && state.stoppedSessions.has(String(sessionKey)));
}

function rearmDesktop({ sessionKey = null } = {}) {
  if (sessionKey) {
    state.stoppedSessions.delete(String(sessionKey));
  } else {
    state.stopped = false;
    state.stoppedSessions.clear();
  }
  return { stopped: state.stopped, stoppedSessions: state.stoppedSessions.size };
}

function configureComputerUse({ python, scratch, browserExe = null } = {}) {
  state.python = python && path.isAbsolute(python) ? python : null;
  state.scratch = scratch || null;
  state.browserExe = browserExe || null;
  if (state.python && state.scratch) { try { fs.mkdirSync(state.scratch, { recursive: true }); } catch { state.python = null; state.scratch = null; } }
}

function browserAvailable() {
  if (state.browserExe) return state.browserExe;
  for (const candidate of ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// One desktop operation at a time, across every session. The stop generation invalidates
// queued work the moment the Owner (or the agent) trips the emergency stop. Every run is
// logged with monotonic timestamps so serialization is observable (and testable), never
// assumed: intervals in state.log must never overlap.
function enqueue(signal, reason, fn, sessionKey = null) {
  if (isDesktopStopped(sessionKey)) return Promise.reject(Error('DESKTOP_STOPPED'));
  const generation = state.generation;
  const run = state.chain.then(() => {
    if (isDesktopStopped(sessionKey) || state.generation !== generation) throw Error('DESKTOP_STOPPED');
    if (signal?.aborted) throw Error('DESKTOP_CANCELLED');
    const entry = { reason, start: performance.now(), end: null };
    state.log.push(entry); if (state.log.length > 32) state.log.shift();
    state.busy = reason;
    const operation = new AbortController();
    const abort = () => operation.abort();
    state.activeAbort = operation;
    signal?.addEventListener?.('abort', abort, { once: true });
    if (signal?.aborted) operation.abort();
    return Promise.resolve().then(() => fn(operation.signal)).finally(() => {
      signal?.removeEventListener?.('abort', abort);
      if (state.activeAbort === operation) state.activeAbort = null;
      entry.end = performance.now(); if (state.busy === reason) state.busy = null;
    });
  });
  state.chain = run.catch(() => {});
  return run;
}

// ONE persistent helper process per Core session ("desktop-broker.py --serve"): bounded JSON
// commands in, one JSON line out per command, matched by a correlation id. Exactly one
// command is in flight at a time (helper.queue, on top of the desktop serialization in
// enqueue). A timeout or a non-cooperative abort kills the process - stop means stop for
// the in-flight command - and the next command respawns it; a crashed process is respawned
// the same way. Drag/path stay cooperatively cancellable through their cancel-flag file.
const helper = { child: null, buf: '', pending: null, seq: 0, spawns: 0, queue: Promise.resolve() };

function killHelper() {
  const child = helper.child;
  helper.child = null; helper.buf = '';
  if (child) try { child.kill(); } catch {}
}

function helperProcess() {
  // A process killed from outside is gone before its 'close' event is delivered: probe the pid
  // so the next command never goes to a dead broker (it would fail DESKTOP_HELPER_NO_RESULT).
  const alive = c => { try { process.kill(c.pid, 0); return true; } catch { return false; } };
  if (helper.child && helper.child.exitCode === null && !helper.child.killed && alive(helper.child)) return helper.child;
  if (helper.child) killHelper();
  const child = spawn(state.python, ['-I', HELPER, '--serve'], { cwd: state.scratch, env: { SystemRoot: process.env.SystemRoot, TEMP: state.scratch, TMP: state.scratch }, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  helper.child = child; helper.buf = ''; helper.spawns++;
  const gone = error => {
    if (helper.child === child) { helper.child = null; helper.buf = ''; }
    const pending = helper.pending;
    if (pending && pending.child === child) pending.fail(error);
  };
  child.stdout.on('data', d => {
    if (helper.child !== child) return;
    helper.buf += d.toString('utf8');
    if (helper.buf.length > 4 * 1024 * 1024) { killHelper(); return gone(Error('DESKTOP_HELPER_OVERFLOW')); }
    let nl;
    while ((nl = helper.buf.indexOf('\n')) >= 0) {
      const line = helper.buf.slice(0, nl).trim(); helper.buf = helper.buf.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      const pending = helper.pending;
      if (pending && pending.child === child && msg.id === pending.id) { delete msg.id; pending.done(msg); }
    }
  });
  child.stderr.on('data', () => {});
  child.stdin.on('error', () => {});
  child.on('error', e => gone(Error('DESKTOP_SPAWN_FAILED_' + (e.code || 'UNKNOWN'))));
  child.on('close', () => gone(Error('DESKTOP_HELPER_NO_RESULT')));
  // The idle helper must not keep a host process alive on its own; a pending command's
  // timer keeps the event loop running while an answer is outstanding.
  child.unref(); child.stdout.unref?.(); child.stderr.unref?.(); child.stdin.unref?.();
  return child;
}

function runHelper(command, signal) {
  if (!state.python || !state.scratch) return Promise.reject(Error('DESKTOP_UNAVAILABLE'));
  if (signal?.aborted) return Promise.reject(Error('DESKTOP_CANCELLED'));
  const run = helper.queue.then(() => helperCall(command, signal));
  helper.queue = run.catch(() => {});
  return run;
}

function helperCall(command, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error('DESKTOP_CANCELLED'));
    let child;
    try { child = helperProcess(); } catch (e) { return reject(Error('DESKTOP_SPAWN_FAILED_' + (e.code || 'UNKNOWN'))); }
    const id = ++helper.seq;
    let finished = false;
    const cooperative = command?.op === 'mouse' && ['drag', 'path'].includes(command.action);
    const cancelFlag = cooperative ? path.join(state.scratch, 'cancel-' + crypto.randomUUID()) : null;
    if (cancelFlag) command = { ...command, cancel_flag: cancelFlag };
    const finish = (fn, value) => {
      if (finished) return; finished = true;
      clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort);
      if (helper.pending?.id === id) helper.pending = null;
      if (cancelFlag) try { fs.unlinkSync(cancelFlag); } catch {}
      fn(value);
    };
    const timer = setTimeout(() => { killHelper(); finish(reject, Error('DESKTOP_HELPER_TIMEOUT')); }, HELPER_MS);
    const onAbort = () => {
      if (cooperative) { try { fs.writeFileSync(cancelFlag, 'cancel'); } catch {} }
      else { killHelper(); finish(reject, Error('DESKTOP_CANCELLED')); }
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    helper.pending = { id, child,
      done: msg => (signal?.aborted ? finish(reject, Error('DESKTOP_CANCELLED')) : finish(resolve, msg)),
      fail: error => finish(reject, signal?.aborted ? Error('DESKTOP_CANCELLED') : error) };
    child.stdin.write(JSON.stringify({ ...command, id }) + '\n');
  });
}

function helperStats() {
  return { module: __filename, helperScript: HELPER, spawns: helper.spawns, pid: helper.child?.pid ?? null, commands: helper.seq };
}

function windowFingerprint(win) {
  return crypto.createHash('sha256').update(`${win.title}\u0000${win.pid}`).digest('hex').slice(0, 24);
}

function isDamarWindowTitle(title) {
  return /^(?:DAMAR\s*\|\s*(?:Pusat\s*Kontrol|Control)|DAMAR\s*Presence|Idle\s*Presence)/i.test(String(title || '').trim());
}

function findWindow(windows, { title, pid } = {}) {
  // An empty title is a valid target only together with the pid (an untitled dialog of that process).
  if (typeof title !== 'string' || (!title && !Number.isSafeInteger(pid))) throw Error('WINDOW_TARGET_INVALID');
  const matches = windows.filter(w => w.title === title && (pid === undefined || pid === null || w.pid === pid));
  if (!matches.length) throw Error('WINDOW_NOT_FOUND');
  if (isDamarWindowTitle(matches[0].title)) throw Error('DAMAR_SELF_WINDOW_FORBIDDEN');
  const [l, t, r, b] = matches[0].rect;
  if (r - l < 8 || b - t < 8) throw Error('WINDOW_TOO_SMALL');
  return matches[0];
}

function newCaptureDir() {
  const dir = path.join(state.scratch, 'cu-captures');
  fs.mkdirSync(dir, { recursive: true });
  // Keep the bounded set of captures; privacy-sensitive screen data never accumulates.
  const entries = fs.readdirSync(dir).filter(f => f.endsWith('.png')).sort();
  for (const old of entries.slice(0, Math.max(0, entries.length - CAPTURES))) try { fs.unlinkSync(path.join(dir, old)); } catch {}
  return dir;
}

function requirePoint(action, x, y, endX, endY, points) {
  if (['move', 'click', 'dblclick', 'right', 'wheel', 'setfield', 'paste'].includes(action) && (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)))
    throw Error('POINT_REQUIRED');
  if (action === 'drag' && (![x, y, endX, endY].every(Number.isSafeInteger))) throw Error('POINT_REQUIRED');
  if (action === 'path' && (!Array.isArray(points) || points.length < 2 || points.length > 128 ||
      points.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isSafeInteger)))) throw Error('PATH_INVALID');
}

// Real desktop availability, reported by the broker with every window listing (session, window
// station, input desktop): a helper in Session 0, on a non-interactive window station or while
// the lock/UAC desktop has input sees nothing useful and its input goes nowhere. Reported as-is.
function desktopOf(listing) {
  const d = listing?.desktop;
  return { interactive: d?.desktop === true, session: d?.session ?? null, station: d?.station ?? null,
    inputDesktop: d?.inputDesktop ?? null, reason: d ? d.reason ?? null : 'BROKER_DID_NOT_REPORT' };
}
function requireInteractive(listing) {
  const desktop = desktopOf(listing);
  if (!desktop.interactive) throw Error('DESKTOP_NOT_INTERACTIVE_' + (desktop.reason || 'UNKNOWN'));
}

// Generic modal state of one window (broker op modal_state; no title lists). "blocked" is the
// strong Win32 signal (the window refuses input); "popup" is an owned dialog holding the
// foreground while the window stays enabled (toolkit-managed modality) - modal only if focusing
// the window is then refused. With describe, the dialog's REAL controls are read through UIA
// and matched against the per-dialog contracts (cu-procedures.cjs); nothing is acted on here.
const brief = w => w ? { hwnd: w.hwnd, pid: w.pid, title: w.title, class: w.class } : null;
async function modalOf(win, signal, { describe = true } = {}) {
  const m = await runHelper({ op: 'modal_state', hwnd: win.hwnd }, signal).catch(() => null);
  if (!m || m.ok !== true) return null;
  const out = { blocked: m.blocked === true, blocking: brief(m.blocking), detectedBy: m.detectedBy || null,
    popup: m.popup ? { ...brief(m.popup), holdsForeground: m.popup.holdsForeground === true } : null, owned: m.owned || [] };
  if (describe) await describeDialog(out, out.blocking || out.popup, signal);
  return out;
}
async function describeDialog(out, dialog, signal) {
  if (!dialog) return out;
  const t = await runHelper({ op: 'uia_tree', expect_hwnd: dialog.hwnd, expect_title: dialog.title, max_depth: 8, max_nodes: 600 }, signal).catch(() => null);
  if (t?.ok === true && t.tree) {
    out.controls = procedures.controlsOf(t.tree);
    const d = procedures.decideDialog(out.controls, {});
    out.contract = d.contract; out.unanticipated = { action: d.action, button: d.button, reason: d.reason };
  } else out.controlsError = t?.error || 'UIA_TREE_FAILED';
  return out;
}

// Focus the target, telling a modal dialog apart from any other refusal. Throws MODAL_BLOCKING
// (with the dialog and its real controls) or FOCUS_REFUSED (with focus evidence); both happen
// before any input is dispatched.
async function focusTarget(win, signal) {
  const pre = await modalOf(win, signal, { describe: false });
  if (pre?.blocked) {
    const e = Error(pre.blocking ? 'MODAL_BLOCKING' : 'WINDOW_DISABLED');
    e.modal = await describeDialog(pre, pre.blocking, signal);
    throw e;
  }
  const focused = await runHelper({ op: 'focus', hwnd: win.hwnd }, signal);
  if (focused.ok === true && focused.foreground?.hwnd === win.hwnd) return focused;
  const after = await modalOf(win, signal, { describe: false });
  const holder = after?.blocking || (after?.popup && focused.foreground?.hwnd === after.popup.hwnd ? after.popup : null);
  const error = Error(holder ? 'MODAL_BLOCKING' : 'FOCUS_REFUSED');
  error.foreground = focused.foreground;
  error.focusEvidence = { target: { hwnd: win.hwnd, pid: win.pid }, helperError: focused.error || null,
    helperSucceeded: focused.ok === true, foreground: focused.foreground || null };
  if (holder) { after.blocking = holder; after.detectedBy = after.detectedBy || 'owned-popup-took-focus-back'; error.modal = await describeDialog(after, holder, signal); }
  throw error;
}

async function observe({ target = 'screen', title = null, pid = null, capture: wantCapture = true, region = null, maxDim = null } = {}, signal) {
  const __ow = Date.now();
  const windows = await runHelper({ op: 'windows', limit: MAX_WINDOWS }, signal);
  const __windowsMs = Date.now() - __ow;
  if (windows.ok !== true) throw Error('DESKTOP_HELPER_FAILED_' + (windows.error || 'UNKNOWN'));
  const list = windows.windows.slice(0, MAX_WINDOWS);
  const result = { desktop: desktopOf(windows), windows: list.map(w => ({ title: w.title, pid: w.pid, rect: w.rect })) };
  const fg = await runHelper({ op: 'foreground' }, signal);
  result.foreground = fg.ok ? fg.foreground : null;
  result.phaseMs = { windows: __windowsMs, capture: 0 };
  // Generic modal state of the named window (no title lists): whether a dialog blocks it.
  if (title) {
    const named = list.find(w => w.title === title && (pid === null || pid === undefined || w.pid === pid));
    if (named) result.modal = await modalOf(named, signal, { describe: false });
  }
  if (wantCapture) {
    const win = target === 'window' ? findWindow(list, { title, pid }) : null;
    // Optional tight read-back: a window-relative region captured at native
    // resolution, so small values (a 2-digit dialog field) stay legible instead
    // of dissolving into a whole-window grid.
    let reg = null;
    if (win && region) {
      const [l, t, r, b] = win.rect, ww = r - l, wh = b - t;
      const w = Math.max(8, Math.min(Math.floor(region.w) || 8, ww));
      const h = Math.max(8, Math.min(Math.floor(region.h) || 8, wh));
      reg = [Math.max(0, Math.min(Math.floor(region.x) || 0, ww - w)),
        Math.max(0, Math.min(Math.floor(region.y) || 0, wh - h)), w, h];
    }
    const dir = newCaptureDir();
    const file = path.join(dir, crypto.randomUUID() + '.png');
    const __oc = Date.now();
    const shot = await runHelper({ op: 'capture', path: file, hwnd: win ? win.hwnd : null, region: reg,
      max_dim: Number.isSafeInteger(maxDim) && maxDim >= 64 ? maxDim : null }, signal);
    result.phaseMs.capture = Date.now() - __oc;
    if (shot.ok !== true) throw Error('DESKTOP_CAPTURE_FAILED_' + (shot.error || 'UNKNOWN'));
    result.capture = { path: file, sha256: shot.sha256, width: shot.width, height: shot.height, region: reg, scale: shot.scale || 1 };
    result.analysis = { ink: Array.isArray(shot.ink) ? shot.ink.slice(0, MAX_INK) : [], mean: shot.mean, width: shot.width, height: shot.height };
  }
  return result;
}

// Bring the authorized target to the front and keep re-verifying inside the helper process.
async function act({ title, pid, action, x = null, y = null, endX = null, endY = null, points = null, durationMs = 500,
  text = null, vk = null, modifiers = null, wheel = 1, horizontal = false, selectAll = false,
  commit = 'enter', regionW = 280, regionH = 64 } = {}, signal) {
  requirePoint(action, x, y, endX, endY, points);
  if (!Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > 5000) throw Error('DURATION_INVALID');
  const windows = await runHelper({ op: 'windows', limit: MAX_WINDOWS }, signal);
  if (windows.ok !== true) throw Error('DESKTOP_HELPER_FAILED_' + (windows.error || 'UNKNOWN'));
  requireInteractive(windows);
  const win = findWindow(windows.windows, { title, pid });
  await focusTarget(win, signal);
  const readbackFile = action === 'setfield' ? path.join(newCaptureDir(), crypto.randomUUID() + '.png') : null;
  const dispatch = action === 'type' ? { op: 'type', text: String(text || ''), expect_hwnd: win.hwnd, expect_title: win.title }
    : action === 'setfield' ? { op: 'setfield', x, y, text: String(text || ''), commit, region_w: regionW, region_h: regionH,
        path: readbackFile, expect_hwnd: win.hwnd, expect_title: win.title }
    : action === 'paste' ? { op: 'paste', x, y, text: String(text || ''), select_all: selectAll === true, expect_hwnd: win.hwnd, expect_title: win.title }
    : action === 'hotkey' ? { op: 'hotkey', vk, modifiers: modifiers || {}, expect_hwnd: win.hwnd, expect_title: win.title }
    : action === 'wheel' ? { op: 'mouse', action: 'wheel', x, y, delta: wheel, horizontal, expect_hwnd: win.hwnd, expect_title: win.title }
    : action === 'drag' ? { op: 'mouse', action: 'drag', x, y, end_x: endX, end_y: endY, expect_hwnd: win.hwnd, expect_title: win.title }
    : action === 'path' ? { op: 'mouse', action: 'path', x: points[0][0], y: points[0][1], points, duration_ms: durationMs, expect_hwnd: win.hwnd, expect_title: win.title }
    : { op: 'mouse', action, x, y, expect_hwnd: win.hwnd, expect_title: win.title };
  const sent = await runHelper(dispatch, signal);
  // A composite helper operation (paste, setfield) that failed after its first input event reports
  // partial_input: that failure happened AFTER input reached the window (dispatched, unverified).
  if (sent.ok !== true) { const e = Error(sent.error || 'DISPATCH_FAILED'); e.foreground = sent.foreground; if (sent.partial_input === true) e.partialInput = { title: win.title, pid: win.pid }; throw e; }
  // sent:false = the helper answered but not all input went out (drag/path interrupted, SendInput
  // refused, text stopped early or cut): kept so the check below never calls it verified.
  return { target: { title: win.title, pid: win.pid }, rect: win.rect, cursor: sent.cursor, foreground: sent.foreground, sent: sent.sent !== false, typed: sent.typed ?? null,
    readback: sent.readback ? { path: readbackFile, width: sent.readback.width, height: sent.readback.height,
      mean: sent.readback.mean, region: sent.readback.region || null } : null };
}

// Verification shot for act: the target's window list entry plus the broker's area-averaged
// luminance grid (op "ink": no PNG encode, nothing written). Capture reuse: when the window
// (hwnd, title, rect) and the grid hash equal the previous act's AFTER shot, that shot IS the
// new BEFORE shot (identical data, reported as reused). The grid is always re-taken first:
// skipping it would let a repaint that lands after the previous AFTER shot be credited to
// the next action as "its" change.
let lastAfterShot = null;
async function verifyShot({ title, pid }, signal, { reuse = false } = {}) {
  const listing = await runHelper({ op: 'windows', limit: MAX_WINDOWS }, signal);
  if (listing.ok !== true) throw Error('DESKTOP_HELPER_FAILED_' + (listing.error || 'UNKNOWN'));
  requireInteractive(listing);
  const windows = listing.windows.slice(0, MAX_WINDOWS);
  const win = findWindow(windows, { title, pid });
  const grid = await runHelper({ op: 'ink', hwnd: win.hwnd }, signal);
  if (grid.ok !== true) throw Error('DESKTOP_CAPTURE_FAILED_' + (grid.error || 'UNKNOWN'));
  const prev = lastAfterShot;
  if (reuse && prev && prev.hwnd === win.hwnd && prev.title === win.title && prev.rect.join() === win.rect.join() && prev.capture.sha256 === grid.hash)
    return { ...prev, reused: true };
  return { hwnd: win.hwnd, title: win.title, rect: win.rect, reused: false,
    windows: windows.map(w => ({ title: w.title, pid: w.pid, rect: w.rect })),
    capture: { sha256: grid.hash }, analysis: { ink: grid.ink } };
}

// Settled AFTER shot: with one persistent helper the AFTER shot lands ~20 ms after dispatch,
// before the app has processed the input and repainted (the old spawn-per-call stack hid
// this behind ~200 ms of process start-up). Poll the grid until it has changed from BEFORE
// and then holds still for one poll interval; an action whose effect never appears within
// SETTLE_MAX_MS is reported as unchanged (VERIFICATION_FAILED), exactly as before.
const SETTLE_POLL_MS = 40, SETTLE_MAX_MS = 700;
function inkChanged(before, after) {
  const a = before?.analysis?.ink, b = after?.analysis?.ink;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 12) return true;
  return false;
}
async function settledShot(args, signal, before) {
  const t0 = Date.now();
  let shot = await verifyShot(args, signal), prev = null, polls = 1;
  while (Date.now() - t0 < SETTLE_MAX_MS) {
    if (inkChanged(before, shot) && prev && prev.capture.sha256 === shot.capture.sha256) break;
    await new Promise(r => setTimeout(r, SETTLE_POLL_MS));
    if (signal?.aborted) throw Error('DESKTOP_CANCELLED');
    prev = shot; shot = await verifyShot(args, signal); polls++;
  }
  return { ...shot, settleMs: Date.now() - t0, settlePolls: polls };
}

// Keyboard actions that by nature move focus or the selection instead of drawing anything
// (Tab, arrows, Home/End, PageUp/PageDown, F6 pane cycling, Ctrl+Shift+F5 Name Box focus in
// LibreOffice) - with or without modifiers. Their verification is a UIA post-condition (the
// focused element changed) wherever UIA can see focus inside the app (see uiaBlind); every
// other action keeps the pixel check.
const FOCUS_MOVE_VKS = new Set([9, 33, 34, 35, 36, 37, 38, 39, 40, 117]);
function isFocusMoveKey(args) {
  if (args?.action !== 'hotkey' || !Number.isSafeInteger(args?.vk)) return false;
  return FOCUS_MOVE_VKS.has(args.vk) || (args.vk === 116 && !!args.modifiers?.ctrl && !!args.modifiers?.shift);
}
async function focusProbe(win, signal) {
  const r = await runHelper({ op: 'uia_focus', expect_hwnd: win.hwnd, expect_title: win.title }, signal).catch(() => null);
  if (!r || r.ok !== true || !r.element) return null;
  const e = r.element;
  return { inTarget: r.inTargetProcess === true, isWindow: r.isTargetWindow === true, key: JSON.stringify([e.name ?? '', e.type ?? '', e.rect ?? null, e.value ?? null]),
    name: String(e.name ?? '').slice(0, 80), type: e.type ?? null, value: e.value === undefined ? null : String(e.value).slice(0, 80) };
}

// UIA decides a focus move only when it sees focus INSIDE the app at both ends. When either
// end reports just the top-level window (LibreOffice Calc 26.2 mostly reports the frame while
// the cell cursor moves, and flips between frame and cell element unpredictably) or the probe
// failed, UIA cannot tell a real move from a reporting flicker, so the pixel check - the only
// observation left - decides instead.
function uiaBlind(before, after) {
  return !before || !after || before.isWindow || after.isWindow;
}

async function compareRegion(before, after) {
  if (!before?.analysis || !after?.capture) return null;
  const a = before.analysis.ink, b = after.analysis.ink;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return null;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 12) diff++;
  return { changedCells: diff, total: a.length };
}

// ---- Real browser automation over the DevTools protocol (Core-owned Edge/Chrome child) ----

function wsSend(method, params = {}, sessionId = null) {
  return new Promise((resolve, reject) => {
    if (!state.ws || state.ws.readyState !== 1) return reject(Error('BROWSER_NOT_ATTACHED'));
    const id = ++state.wsId;
    const timer = setTimeout(() => { state.wsPending.delete(id); reject(Error('CDP_TIMEOUT')); }, ACTION_MS);
    state.wsPending.set(id, { resolve, reject, timer });
    state.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

async function attachBrowser(signal) {
  if (state.ws && state.ws.readyState === 1) return;
  const exe = browserAvailable();
  if (!exe) throw Error('BROWSER_UNAVAILABLE');
  const profile = path.join(state.scratch, 'cu-browser-profile');
  fs.mkdirSync(profile, { recursive: true });
  const portFile = path.join(profile, 'DevToolsActivePort');
  try { fs.unlinkSync(portFile); } catch {}
  const child = spawn(exe, [`--remote-debugging-port=0`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-extensions', '--window-size=1280,900', 'about:blank'],
    { shell: false, windowsHide: false, stdio: 'ignore', detached: false });
  state.browser = child;
  child.on('exit', () => { state.browser = null; try { state.ws?.close(); } catch {} state.ws = null; });
  const deadline = Date.now() + BROWSER_WAIT_MS;
  while (Date.now() < deadline && (!fs.existsSync(portFile) || child.pid === undefined)) await new Promise(r => setTimeout(r, 200));
  if (!fs.existsSync(portFile)) throw Error('BROWSER_DEVTOOLS_TIMEOUT');
  const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0].trim());
  if (!port) throw Error('BROWSER_DEVTOOLS_INVALID');
  const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
  const page = list.find(t => t.type === 'page');
  if (!page?.webSocketDebuggerUrl) throw Error('BROWSER_NO_PAGE_TARGET');
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    state.ws = ws; state.wsId = 0; state.wsPending.clear();
    ws.onopen = resolve;
    ws.onerror = () => reject(Error('BROWSER_WS_FAILED'));
    ws.onmessage = event => {
      const data = JSON.parse(typeof event.data === 'string' ? event.data : '');
      if (data.id && state.wsPending.has(data.id)) {
        const { resolve: res, reject: rej, timer } = state.wsPending.get(data.id);
        state.wsPending.delete(data.id); clearTimeout(timer);
        data.error ? rej(Error('CDP_ERROR_' + (data.error.message || 'UNKNOWN').slice(0, 80))) : res(data.result);
      }
    };
    ws.onclose = () => { for (const [id, p] of state.wsPending) { clearTimeout(p.timer); p.reject(Error('BROWSER_WS_CLOSED')); } state.wsPending.clear(); state.ws = null; };
  });
  await wsSend('Page.enable');
  signal?.addEventListener?.('abort', () => { try { state.ws?.close(); } catch {} try { state.browser?.kill(); } catch {} }, { once: true });
}

function evaluate(expression) {
  return wsSend('Runtime.evaluate', { expression, returnByValue: true, timeout: 15000 }).then(r => r?.result?.value);
}

function pageState() {
  return evaluate(`JSON.stringify({title:document.title,url:location.href,text:(document.body?document.body.innerText:'').slice(0,${MAX_TEXT})})`)
    .then(s => { try { return JSON.parse(s); } catch { return null; } });
}

function originOf(url) {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw Error('BROWSER_SCHEME_REFUSED');
  return u.origin;
}

async function browserNavigate(url, signal) {
  await attachBrowser(signal);
  await wsSend('Page.navigate', { url });
  const deadline = Date.now() + ACTION_MS;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 250));
    if (signal?.aborted) throw Error('DESKTOP_CANCELLED');
    const ready = await evaluate('document.readyState').catch(() => null);
    if (ready === 'complete') break;
  }
  const page = await pageState();
  if (!page) throw Error('BROWSER_PAGE_STATE_FAILED');
  return page;
}

async function browserClick(selector, expect, signal) {
  await attachBrowser(signal);
  const box = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(String(selector))}); if (!el) return null;
    const r = el.getBoundingClientRect(); return JSON.stringify({x: r.left + r.width / 2, y: r.top + r.height / 2}); })()`);
  if (!box) throw Error('BROWSER_SELECTOR_NOT_FOUND');
  const { x, y } = JSON.parse(box);
  for (const [type, extra] of [['mouseMoved', {}], ['mousePressed', { clickCount: 1, button: 'left' }], ['mouseReleased', { clickCount: 1, button: 'left' }]]) {
    await wsSend('Input.dispatchMouseEvent', { type, x, y, ...extra });
  }
  await new Promise(r => setTimeout(r, 400));
  return verifyBrowserExpect(expect);
}

async function browserType(selector, text, expect, signal) {
  await attachBrowser(signal);
  const box = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(String(selector))}); if (!el) return null;
    const r = el.getBoundingClientRect(); return JSON.stringify({x: r.left + r.width / 2, y: r.top + r.height / 2}); })()`);
  if (!box) throw Error('BROWSER_SELECTOR_NOT_FOUND');
  const { x, y } = JSON.parse(box);
  for (const [type, extra] of [['mouseMoved', {}], ['mousePressed', { clickCount: 1, button: 'left' }], ['mouseReleased', { clickCount: 1, button: 'left' }]]) {
    await wsSend('Input.dispatchMouseEvent', { type, x, y, ...extra });
  }
  await wsSend('Input.insertText', { text: String(text || '').slice(0, 2000) });
  await new Promise(r => setTimeout(r, 250));
  return verifyBrowserExpect(expect);
}

// Observed-result verification for the browser: allowlisted predicates evaluated in the page.
async function verifyBrowserExpect(expect) {
  const page = await pageState();
  if (!page) throw Error('BROWSER_PAGE_STATE_FAILED');
  let verified = null;
  if (expect?.kind === 'text') verified = page.text.includes(String(expect.value).slice(0, 200));
  else if (expect?.kind === 'selector') verified = await evaluate(`!!document.querySelector(${JSON.stringify(String(expect.value).slice(0, 200))})`);
  else if (expect?.kind === 'url') verified = page.url.startsWith(String(expect.value).slice(0, 300));
  return { ...page, verified, expect: expect ? { kind: expect.kind, value: String(expect.value).slice(0, 200) } : null };
}

function closeBrowser() {
  try { state.ws?.close(); } catch {}
  try { state.browser?.kill(); } catch {}
  state.ws = null; state.browser = null;
}

// ok means verified: only Core's canonical EXECUTED_VERIFIED outcome is a success. Every other
// outcome (UNVERIFIED, FAILED, AMBIGUOUS_AFTER_INVOCATION, ...) is ok:false and names the checks
// that did not pass, even when the action itself ran. Core's bridge reports the checks under
// r.verification.checks; a plain authority stub may report them as r.checks.
const checksOf = r => (Array.isArray(r?.checks) ? r.checks : Array.isArray(r?.verification?.checks) ? r.verification.checks : []);
const verdict = r => r?.outcome === 'EXECUTED_VERIFIED' ? { ok: true, outcome: r.outcome }
  : { ok: false, outcome: r?.outcome ?? null, failedChecks: checksOf(r).filter(c => !c.passed).map(c => c.name),
    ...(r?.error ? { error: String(r.error).slice(0, 160) } : {}) };
const notExecuted = (r, extra = null) => JSON.stringify({ ok: false, error: 'NOT_EXECUTED_' + (r.reason || r.outcome), outcome: r.outcome ?? null,
  ...(r.error ? { detail: String(r.error).slice(0, 160) } : {}), ...(extra || {}) });
// Pre- vs post-dispatch failures of computer_use_act. `applied` is set only once the helper
// reported the input as sent, so a failure without it is a refusal (nothing reached the
// desktop) and a failure with it happened AFTER the input landed: the window vanished or
// could not be re-observed, so the effect is unverified - never reported as "refused".
const REFUSED_BEFORE_DISPATCH = ['FOREGROUND_MISMATCH', 'POINT_OUTSIDE_TARGET', 'WINDOW_NOT_FOUND', 'DESKTOP_NOT_INTERACTIVE', 'MODAL_BLOCKING', 'WINDOW_DISABLED'];
// A modal dialog holding the target is reported with its real controls and the contract that
// recognizes it (cu-procedures.cjs); the caller (agent or computer_use_plan) decides what to do.
const dispatchFailure = (message, foreground, applied, extra = null) => {
  if (applied) return JSON.stringify({ ok: false, error: message.startsWith('WINDOW_NOT_FOUND') ? 'WINDOW_NOT_FOUND_AFTER_DISPATCH' : message.slice(0, 160),
    dispatched: true, target: applied.target || null, foreground: foreground || applied.foreground || null,
    note: applied.target && !applied.rect ? 'input WAS (at least partly) dispatched before the operation failed, so the effect is unverified; do not repeat it blind'
      : 'input WAS dispatched; the target window could not be re-observed afterwards, so the effect is unverified' });
  if (REFUSED_BEFORE_DISPATCH.some(code => message.startsWith(code)))
    return JSON.stringify({ ok: false, error: message.slice(0, 160), dispatched: false, foreground, note: 'refused before any input was dispatched', ...(extra || {}) });
  return null;
};

// Compact deterministic analysis for the model (AUD-059): the raw 48x27 luminance grid (1,296
// numbers) stays inside Core for diffing; the model gets the mean and, when the same target was
// observed before, how many grid cells changed and where (bounding box in captured-area pixels).
const INK_COLS = 48, INK_ROWS = 27, INK_DELTA = 12;
function inkSummary(ink, previous, width, height) {
  const summary = { mean: ink?.length ? Math.round(ink.reduce((a, b) => a + b, 0) / ink.length) : null, grid: `${INK_COLS}x${INK_ROWS}` };
  if (!Array.isArray(ink) || ink.length !== INK_COLS * INK_ROWS || !Array.isArray(previous) || previous.length !== ink.length) {
    summary.changedVsPrevious = null; return summary;
  }
  let cells = 0, x0 = INK_COLS, y0 = INK_ROWS, x1 = -1, y1 = -1;
  for (let i = 0; i < ink.length; i++) {
    if (Math.abs(ink[i] - previous[i]) <= INK_DELTA) continue;
    const gx = i % INK_COLS, gy = Math.floor(i / INK_COLS);
    cells++; x0 = Math.min(x0, gx); y0 = Math.min(y0, gy); x1 = Math.max(x1, gx); y1 = Math.max(y1, gy);
  }
  summary.changedVsPrevious = { cells, total: ink.length, bbox: cells ? [Math.floor(x0 / INK_COLS * width), Math.floor(y0 / INK_ROWS * height),
    Math.ceil((x1 + 1) / INK_COLS * width), Math.ceil((y1 + 1) / INK_ROWS * height)] : null };
  return summary;
}

// Fixed-vocabulary CLI rung: the office suite that owns the authorized window converts a SAVED
// document in a separate headless instance (own profile, so the user's running instance is never
// touched). Only executables named soffice(.bin/.exe) qualify; anything else is unavailable.
const CONVERT_FORMATS = new Set(['pdf', 'xlsx', 'ods', 'csv', 'docx', 'odt']);
async function officeConvert({ title, pid, input, output, format }, signal) {
  const listing = await runHelper({ op: 'windows', limit: MAX_WINDOWS }, signal);
  if (listing.ok !== true) throw Error('DESKTOP_HELPER_FAILED_' + (listing.error || 'UNKNOWN'));
  const win = findWindow(listing.windows, { title, pid });
  const img = await runHelper({ op: 'process_image', hwnd: win.hwnd }, signal);
  if (img.ok !== true || !/^soffice(\.bin|\.exe)?$/i.test(path.basename(String(img.image || '')))) throw Error('CONVERTER_UNAVAILABLE');
  const exe = path.join(path.dirname(img.image), 'soffice.exe');
  if (!fs.existsSync(exe)) throw Error('CONVERTER_UNAVAILABLE');
  const work = path.join(state.scratch, 'cu-convert', crypto.randomUUID());
  fs.mkdirSync(work, { recursive: true });
  const profile = 'file:///' + path.join(state.scratch, 'cu-convert-profile').replace(/\\/g, '/');
  await new Promise((resolve, reject) => {
    const child = spawn(exe, ['--headless', '--norestore', '--nologo', `-env:UserInstallation=${profile}`, '--convert-to', format, '--outdir', work, input],
      { shell: false, windowsHide: true, stdio: 'ignore', env: { SystemRoot: process.env.SystemRoot, TEMP: state.scratch, TMP: state.scratch } });
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(Error('CONVERT_TIMEOUT')); }, 120000);
    const onAbort = () => { try { child.kill(); } catch {} };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    child.on('error', e => { clearTimeout(timer); reject(Error('CONVERT_SPAWN_FAILED_' + (e.code || 'UNKNOWN'))); });
    child.on('close', () => { clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort); resolve(); });
  });
  // soffice.exe may hand off and return before the headless worker finished: wait for the file.
  const produced = path.join(work, path.basename(input, path.extname(input)) + '.' + format);
  for (let k = 0; k < 150 && !fs.existsSync(produced); k++) await new Promise(r => setTimeout(r, 200));
  if (!fs.existsSync(produced)) throw Error('CONVERT_NO_OUTPUT');
  fs.copyFileSync(produced, output);
  try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  return { exe: path.basename(exe), output };
}

// One signal that fires when any of the given signals fires (turn cancel + per-call tool limit).
function anySignal(signals) {
  const list = signals.filter(Boolean);
  if (list.length <= 1) return list[0] || null;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(list);
  const c = new AbortController();
  for (const s of list) { if (s.aborted) { c.abort(s.reason); break; } s.addEventListener?.('abort', () => c.abort(s.reason), { once: true }); }
  return c.signal;
}

// computer_use_plan runs many gated steps in one call: an explicit time limit (instead of the
// executor's per-tool default), and the call's abort signal stops it - no input after the limit.
const PLAN_TIMEOUT_MS = 600000;

function createComputerUseTools({ AITool, authority, broker, settings = null, visionCapable = null, planModel = null, planLog = null }) {
  const tool = (spec, flags) => { const t = new AITool(spec); t.meta = flags; if (flags.canonicalAuthority) t.canonicalAuthority = true; if (flags.timeoutMs) t.timeoutMs = flags.timeoutMs; return t; };
  const out = value => JSON.stringify(value);
  const fail = error => out({ ok: false, error: String(error?.message || error).slice(0, 160),
    ...(error?.focusEvidence ? { focusEvidence: error.focusEvidence } : {}) });
  // ctx.signal is the turn signal combined with the per-call signal (execution.signal) that the
  // runtime executor aborts when the tool's time limit is reached (RT-001): queued desktop work,
  // the in-flight helper command, permission cards and plan steps all stop on either.
  const ctxOf = execution => {
    const sessionId = execution?.ingress?.sessionId ?? execution?.exec?.sessionId ?? null;
    const ctx = sessionId ? broker.context(sessionId) : null;
    if (!ctx) throw Error('NO_ACTIVE_TURN');
    const sessionKey = ctx.cliSession || sessionId || null;
    const signal = anySignal([ctx.signal, execution?.signal]);
    return { ...ctx, sessionKey, signal, requestPermission: (card, s = signal) => ctx.requestPermission(card, s) };
  };

  // Owner authorization identical to the workspace tools: real grants through Core's bridge.
  async function authorize(ctx, { op, scopeToken, card, parameters, driver, verify }) {
    if (isDesktopStopped(ctx.sessionKey)) return { ok: false, error: 'DESKTOP_STOPPED' };
    if (settings?.autonomy() === 'read-only' && op !== 'cu-observe') return { ok: false, error: 'READ_ONLY_PROFILE' };
    const scope = [scopeToken, 'root:' + crypto.createHash('sha256').update(String(ctx.root || '')).digest('hex').slice(0, 16)];
    let mode = null;
    const existing = await authority.evaluate(op, scope).catch(() => null);
    if (!existing?.allowed) {
      const answer = await ctx.requestPermission(card);
      if (answer !== 'once' && answer !== 'session') return { ok: false, error: 'DENIED_BY_OWNER' };
      mode = answer;
      await authority.grant({ op, scope, mode, sessionEndsAt: ctx.sessionEndsAt, summary: card.change });
    }
    const result = await authority.execute({ op, scope, parameters, driver, verify, invocation: 'inv-' + crypto.randomUUID() });
    if (mode === 'once') await authority.consume(op, scope).catch(() => {});
    return result;
  }

  const appmodelAvailable = () => !!state.appmodel?.port;
  const lastInk = new Map(); // observe target key -> previous grid, bounded
  const vision = () => { try { return visionCapable ? visionCapable() === true : false; } catch { return false; } };

  const list = [
    tool({ name: 'computer_use_stop', description: 'EMERGENCY STOP: ONLY call this when the Owner explicitly commands an emergency halt of desktop/browser automation. Do NOT call it after normal task completion or retryable UI errors/pop-ups. Immediately halts active Computer-Use control and disables Computer-Use for the rest of this CLI session (no re-approval re-enables it in this session).',
      parameters: { type: 'object', properties: {} },
       execute: async (args, execution) => { try {
         const ctx = ctxOf(execution);
         const pending = state.chain;
         state.generation++;
         if (ctx.sessionKey) state.stoppedSessions.add(String(ctx.sessionKey));
         else state.stopped = true;
         state.activeAbort?.abort(); closeBrowser(); killHelper(); appmodelChannel.stopBridge(state.appmodel);
         await pending;
         ctx.emit({ type: 'tool', badge: 'STOP', target: 'computer-use emergency stop engaged' });
        return out({ ok: true, stopped: true, scope: ctx.sessionKey ? 'session' : 'host', note: ctx.sessionKey ? 'desktop control disabled for the rest of this session; new sessions start clean' : 'desktop control disabled until the Core host restarts' });
      } catch (e) { return fail(e); } } },
      { readOnly: true }),
    tool({ name: 'computer_use_observe', description: 'Observe the desktop: list windows, optionally capture the screen or one window, and report what the active model can actually perceive. Capture asks the Owner to approve each exact target (one window, or the whole screen) unless the Owner set Gate Nonaktif; analysis is deterministic, never raw pixels. For a window target, regionX/regionY/regionW/regionH capture a tight window-relative region at native resolution (use it to READ small values such as dialog fields), and maxDim downscales the delivered image for fast loops (the result reports the scale; window coordinates stay authoritative).',
      parameters: { type: 'object', properties: { target: { type: 'string', enum: ['screen', 'window'] }, title: { type: 'string' }, pid: { type: 'integer' }, capture: { type: 'boolean' },
        regionX: { type: 'integer' }, regionY: { type: 'integer' }, regionW: { type: 'integer' }, regionH: { type: 'integer' }, maxDim: { type: 'integer' } } },
      execute: async (args, execution) => { try {
        const ctx = ctxOf(execution);
        if (isDesktopStopped(ctx.sessionKey)) return out({ ok: false, error: 'DESKTOP_STOPPED' });
        const target = args?.target === 'window' ? 'window' : 'screen';
        const wantCapture = args?.capture !== false;
        const fingerprint = target === 'window'
          ? windowFingerprint({ title: String(args?.title || ''), pid: args?.pid ?? null })
          : 'screen:' + crypto.createHash('sha256').update(String(process.env.COMPUTERNAME || '')).digest('hex').slice(0, 12);
        let observed = null;
        // Card run strings carry the window title up to 200 chars (not 60):
        // permission policies match on this string, and document apps retitle
        // to "<file> [<full path>] - App" after Save As - a 60-char cut silently
        // amputated the app name and flipped act grants to DENIED_BY_OWNER (R2-9).
        const r = await authorize(ctx, { op: 'cu-observe', scopeToken: 'cu-observe:' + fingerprint,
          card: { tool: 'computer_use_observe', run: target === 'window' ? `capture window "${String(args?.title || '').slice(0, 200)}"` : 'capture the whole screen',
            change: 'observe the desktop for the current task', scope: target === 'window' ? 'exact window title+pid' : 'full screen (privacy-sensitive)',
            risk: 'A screen image is written to the private scratch directory; pixels are never sent to a model unless it can actually accept images' },
          parameters: { target, fingerprint },
          driver: async () => { observed = await enqueue(ctx.signal, 'observe', signal => observe({ target, title: args?.title, pid: args?.pid, capture: wantCapture,
            region: target === 'window' && Number.isSafeInteger(args?.regionW) && Number.isSafeInteger(args?.regionH)
              ? { x: args?.regionX || 0, y: args?.regionY || 0, w: args.regionW, h: args.regionH } : null,
            maxDim: Number.isSafeInteger(args?.maxDim) ? args.maxDim : null }, signal)); return { observed: true }; },
          verify: async () => ({ checks: [
            { name: 'helper answered', passed: !!observed && Array.isArray(observed.windows) },
            ...(wantCapture ? [{ name: 'capture written', passed: !!observed?.capture?.path && fs.existsSync(observed.capture.path) }] : []) ] }) });
        if (r.ok === false) return out(r);
        if (!observed) return notExecuted(r);
        ctx.emit({ type: 'tool', badge: 'CU-OBSERVE', target: `${target}${args?.title ? ' ' + String(args.title).slice(0, 40) : ''} (${observed.windows.length} windows)` });
        const result = { ...verdict(r), desktop: observed.desktop, windows: observed.windows, foreground: observed.foreground,
          ...(observed.modal ? { modal: observed.modal } : {}),
          capture: observed.capture ? { sha256: observed.capture.sha256, width: observed.capture.width, height: observed.capture.height, path: observed.capture.path,
            region: observed.capture.region || null, scale: observed.capture.scale || 1 } : null,
          analysis: observed.analysis ? (() => {
            const key = fingerprint + ':' + JSON.stringify(observed.capture?.region || null) + ':' + (observed.capture?.scale || 1);
            const summary = inkSummary(observed.analysis.ink, lastInk.get(key), observed.capture?.width || 0, observed.capture?.height || 0);
            lastInk.delete(key); lastInk.set(key, observed.analysis.ink);
            if (lastInk.size > 16) lastInk.delete(lastInk.keys().next().value);
            return summary;
          })() : null,
          phases: observed.phaseMs || null,
          visionCapability: vision() ? 'verified' : 'unverified',
          visionAvailable: vision(), visionNote: vision() ? 'selected model capability is verified' : 'selected model image input is not verified; only deterministic analysis is available' };
        if (vision() && observed.capture?.path) {
          const stat = fs.statSync(observed.capture.path);
          if (stat.size <= 3 * 1024 * 1024) {
            const image = fs.readFileSync(observed.capture.path);
            const signature = image.subarray(0, 8).toString('hex');
            if (signature === '89504e470d0a1a0a') result.__damarComputerUseImage = 'data:image/png;base64,' + image.toString('base64');
          }
        }
        return out(result);
      } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: false, readOnly: true }),
    tool({ name: 'computer_use_act', description: 'Act on one authorized desktop window: focus it, then move/click/right-click/double-click/drag/freehand-path/vertical-or-horizontal-scroll/type/hotkey. Drag and path are one bounded down-move-up helper operation; every path point must be inside the exact target window. Input is re-verified against the foreground window before dispatch, and the result reports what was actually observed. For entering a value into a small dialog field, use action "setfield" with x/y at the field center and text: it focuses the field, selects its content, types as real key events, commits (commit: "enter" | "tab" | "none"), and returns a zoomed read-back image of the field so the landed value can be confirmed; verification compares that tight region, not the whole window. For filling a RANGE of cells in a spreadsheet, use action "paste" with x/y at the top-left target cell and text as a tab-separated block (rows separated by newlines): it anchor-clicks the cell, places the text on the clipboard (write-only) and pastes it in one operation.',
      parameters: { type: 'object', properties: { title: { type: 'string' }, pid: { type: 'integer' },
        action: { type: 'string', enum: ['move', 'click', 'dblclick', 'right', 'drag', 'path', 'wheel', 'type', 'hotkey', 'setfield', 'paste'] },
        x: { type: 'integer' }, y: { type: 'integer' }, endX: { type: 'integer' }, endY: { type: 'integer' },
        points: { type: 'array', maxItems: 128, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer' } } },
        durationMs: { type: 'integer', minimum: 0, maximum: 5000 }, horizontal: { type: 'boolean' },
        text: { type: 'string' }, vk: { type: 'integer' },
        commit: { type: 'string', enum: ['enter', 'tab', 'none'] }, regionW: { type: 'integer' }, regionH: { type: 'integer' },
         modifiers: { type: 'object', properties: { ctrl: { type: 'boolean' }, alt: { type: 'boolean' }, shift: { type: 'boolean' }, win: { type: 'boolean' } } }, wheel: { type: 'integer' },
        selectAll: { type: 'boolean', description: 'paste only: replace the field content (Ctrl+A before pasting).' },
        verify: { type: 'string', enum: ['deferred'], description: 'Only inside a guarded chunk: skip the per-act check; the result is then ok:false (unverified) by construction.' } },
        required: ['title', 'action'] },
      // partial (declared outside try: the catch below reports it): input that already reached the
      // window before a composite operation failed.
      execute: async (args, execution) => { let applied = null, modalSeen = null, partial = null; try {
        const ctx = ctxOf(execution);
        if (isDesktopStopped(ctx.sessionKey)) return out({ ok: false, error: 'DESKTOP_STOPPED' });
        const fingerprint = windowFingerprint({ title: String(args?.title || ''), pid: args?.pid ?? null });
        let before = null, after = null, focusBefore = null, focusAfter = null;
        // Deferred verification (guarded chunks in computer_use_plan): no before/after shots; the
        // result is ok:false by construction and names the enclosing chunk post-condition as the
        // only verification. Never applies to setfield (its read-back IS the act).
        const deferred = args?.verify === 'deferred' && args.action !== 'setfield';
        const focusMove = !deferred && isFocusMoveKey(args);
        const actOnce = async signal => { try { return await act(args, signal); } catch (e) { if (e.modal) modalSeen = e.modal; if (e.partialInput) partial = { target: e.partialInput, foreground: e.foreground || null }; throw e; } };
        const __t0 = Date.now(); const phases = {};
        const r = await authorize(ctx, { op: 'cu-act', scopeToken: 'cu-act:' + fingerprint,
          card: { tool: 'computer_use_act', run: `${args.action} on window "${String(args?.title || '').slice(0, 200)}"${args.action === 'type' ? ` (text ${String(args?.text || '').length} chars)` : ''}`,
            change: 'operate this exact window with mouse/keyboard', scope: 'exact window title+pid, re-verified at dispatch time',
            risk: 'Real input events are sent to the desktop; serialized and immediately stoppable' },
          parameters: { title: String(args?.title || '').slice(0, 120), pid: args?.pid ?? null, action: args.action,
            point: args.action === 'type' || args.action === 'hotkey' ? null : { x: args?.x, y: args?.y },
            endPoint: args.action === 'drag' ? { x: args?.endX, y: args?.endY } : null,
            pathPoints: args.action === 'path' ? args.points : null,
            inputDigest: (args.action === 'type' || args.action === 'paste') ? crypto.createHash('sha256').update(String(args?.text || '')).digest('hex').slice(0, 24) : null },
          driver: async () => {
            phases.gateMs = Date.now() - __t0;
            await enqueue(ctx.signal, 'act', async signal => {
              if (args.action === 'setfield') {
                // Verify against a tight region around the field: a whole-window
                // grid cannot see a 2-digit change, a native-res crop can.
                const listing = await observe({ target: 'window', title: args?.title, pid: args?.pid, capture: false }, signal);
                const win = listing.windows.find(w => w.title === String(args?.title || '') && (args?.pid == null || w.pid === args?.pid));
                if (!win) throw Error('WINDOW_NOT_FOUND');
                const [l, t, r, b] = win.rect, ww = r - l, wh = b - t;
                const rw = Math.max(16, Math.min(args?.regionW || 280, ww)), rh = Math.max(16, Math.min(args?.regionH || 64, wh));
                const region = { x: Math.max(0, Math.min((args.x - l) - Math.floor(rw / 2), ww - rw)),
                  y: Math.max(0, Math.min((args.y - t) - Math.floor(rh / 2), wh - rh)), w: rw, h: rh };
                before = await observe({ target: 'window', title: args?.title, pid: args?.pid, region }, signal);
                applied = await actOnce(signal);
                after = await observe({ target: 'window', title: args?.title, pid: args?.pid, region }, signal);
              } else if (deferred) {
                const __d0 = Date.now();
                applied = await actOnce(signal);
                phases.dispatchMs = Date.now() - __d0;
                const listing = await runHelper({ op: 'windows', limit: MAX_WINDOWS }, signal);
                after = { windows: (listing.windows || []).map(w => ({ title: w.title, pid: w.pid, rect: w.rect })) };
                lastAfterShot = null;
              } else {
                // Verification shots feed only the grid diff (and the window
                // check), so they skip PNG encoding entirely (verifyShot).
                const __b0 = Date.now();
                before = await verifyShot(args, signal, { reuse: true });
                if (focusMove) focusBefore = await focusProbe(before, signal);
                phases.beforeMs = Date.now() - __b0;
                phases.beforeReused = before.reused;
                const __d0 = Date.now();
                applied = await actOnce(signal);
                phases.dispatchMs = Date.now() - __d0;
                const __a0 = Date.now();
                after = await settledShot(args, signal, before);
                phases.settleMs = after.settleMs; phases.settlePolls = after.settlePolls;
                if (focusMove) focusAfter = await focusProbe(after, signal);
                lastAfterShot = after;
                phases.afterMs = Date.now() - __a0;
              }
            });
            return { applied: true };
          },
          verify: async () => { const region = await compareRegion(before, after); return { checks: [
            { name: 'dispatch verified in helper (all input sent)', passed: !!applied && !!applied.target && applied.sent !== false },
            { name: 'window still exists', passed: !!after && after.windows.some(w => w.title === String(args?.title || '') && (args?.pid == null || w.pid === args.pid)) },
            ...(args.action === 'move' || args.action === 'click' || args.action === 'dblclick' || args.action === 'right' || args.action === 'drag' || args.action === 'path' || args.action === 'wheel' || args.action === 'setfield' || args.action === 'paste'
              ? [{ name: 'cursor at the requested point (±1px)', passed: !!applied?.cursor && Math.abs(applied.cursor[0] - (args.action === 'drag' ? args?.endX : args.action === 'path' ? args.points.at(-1)?.[0] : args?.x)) <= 1 && Math.abs(applied.cursor[1] - (args.action === 'drag' ? args?.endY : args.action === 'path' ? args.points.at(-1)?.[1] : args?.y)) <= 1 }]
              : []),
            ...(deferred ? [{ name: 'effect verified (deferred to the enclosing chunk post-condition)', passed: false }]
              : focusMove && !uiaBlind(focusBefore, focusAfter)
              ? [{ name: 'focus/selection moved (UIA post-condition)', passed: focusAfter.inTarget && focusAfter.key !== focusBefore.key,
                observed: { before: { name: focusBefore.name, type: focusBefore.type, value: focusBefore.value },
                  after: { name: focusAfter.name, type: focusAfter.type, value: focusAfter.value, inTarget: focusAfter.inTarget } } }]
              : !['move', 'wheel'].includes(args.action) ? [{ name: focusMove ? 'screen region changed (observation; UIA exposes no inner focus here)' : 'screen region changed (observation)',
                passed: region ? region.changedCells > 0 : false, observed: region }] : []),
          ] }; } });
        phases.verifyResidualMs = Math.max(0, (Date.now() - __t0) - (phases.gateMs || 0) - (phases.beforeMs || 0) - (phases.dispatchMs || 0) - (phases.afterMs || 0));
        if (r.ok === false) return out(r);
        // Core's bridge turns a driver throw into outcome FAILED + r.error instead of rethrowing.
        if (r.reason === 'DRIVER_THREW' && r.error) { const failure = dispatchFailure(String(r.error), null, applied || partial, modalSeen ? { modal: modalSeen } : null); if (failure) return failure; }
        if (!applied && partial) return dispatchFailure(String(r.error || 'DISPATCH_FAILED'), null, partial);
        if (!applied) return notExecuted(r, modalSeen ? { modal: modalSeen } : null);
        ctx.emit({ type: 'tool', badge: 'CU-ACT', target: `${args.action} ${String(args?.title || '').slice(0, 40)}` });
        const result = { ...verdict(r), dispatched: true, ...(deferred ? { deferred: true } : {}), phases, target: applied.target, rect: applied.rect, cursor: applied.cursor,
          foreground: applied.foreground, region: checksOf(r).find(c => c.name.startsWith('screen region'))?.observed || null,
          verifiedBy: checksOf(r).map(c => c.name).find(n => n.startsWith('focus/selection') || n.startsWith('screen region')) || null,
          ...(focusMove ? { focusCheck: checksOf(r).find(c => c.name.startsWith('focus/selection'))?.observed || null } : {}),
          readback: applied.readback ? { width: applied.readback.width, height: applied.readback.height,
            mean: applied.readback.mean, region: applied.readback.region } : null };
        if (vision() && applied.readback?.path && fs.existsSync(applied.readback.path)) {
          const stat = fs.statSync(applied.readback.path);
          if (stat.size <= 3 * 1024 * 1024) {
            const image = fs.readFileSync(applied.readback.path);
            if (image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
              result.visionCapability = 'verified';
              result.__damarComputerUseImage = 'data:image/png;base64,' + image.toString('base64');
            }
          }
        }
        return out(result);
      } catch (e) {
        return dispatchFailure(String(e?.message || e), e?.foreground || null, applied || partial, e?.modal || modalSeen ? { modal: e?.modal || modalSeen } : null) || fail(e);
      } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false }),
    tool({ name: 'computer_use_uia', description: 'Structured UI Automation channel for one authorized window. Action "tree" returns the element tree as TEXT (control type, name, bounding rect, current value, actionable patterns) - for native apps (LibreOffice, VS Code, system dialogs) prefer this over a screenshot: it is exact and cheap. Action "get" reads ONE element - its current value, rect and patterns - without changing anything (use it to confirm a field value). get/invoke/setvalue select the element by name, optional control type, optional automationId, and optional "within" (the name of an ancestor to search under - e.g. the LibreOffice Calc Name Box: type "Edit" within "Formula Tool Bar", since its name is the current cell reference). Action "invoke" activates an element by name (and optional control type) via its Invoke/Toggle/SelectionItem pattern. Action "setvalue" writes a field through the Value pattern and verifies by reading the value back from the element. Canvas surfaces (games, image-editor canvases, Blender viewport) expose almost nothing here - keep using observe/act for those.',
      parameters: { type: 'object', properties: { title: { type: 'string' }, pid: { type: 'integer' },
        action: { type: 'string', enum: ['tree', 'get', 'invoke', 'setvalue'] },
        name: { type: 'string' }, type: { type: 'string' }, value: { type: 'string' },
        automationId: { type: 'string' }, within: { type: 'string' },
        maxDepth: { type: 'integer' }, maxNodes: { type: 'integer' } },
        required: ['title', 'action'] },
      execute: async (args, execution) => { try {
        const ctx = ctxOf(execution);
        if (isDesktopStopped(ctx.sessionKey)) return out({ ok: false, error: 'DESKTOP_STOPPED' });
        const fingerprint = windowFingerprint({ title: String(args?.title || ''), pid: args?.pid ?? null });
        let applied = null, modalSeen = null;
        const r = await authorize(ctx, { op: 'cu-uia', scopeToken: 'cu-uia:' + fingerprint,
          card: { tool: 'computer_use_uia', run: `${args.action} on window "${String(args?.title || '').slice(0, 200)}"`,
            change: 'read or operate this exact window via UI Automation', scope: 'exact window title+pid, re-verified at dispatch time',
            risk: 'Structured element access on the authorized window only; invoke/setvalue change app state like a user would' },
          parameters: { title: String(args?.title || '').slice(0, 120), pid: args?.pid ?? null, action: args.action,
            name: args?.name || null, type: args?.type || null, automationId: args?.automationId || null, within: args?.within || null },
          driver: async () => {
            await enqueue(ctx.signal, 'act', async signal => {
              const windows = await runHelper({ op: 'windows', limit: MAX_WINDOWS }, signal);
              if (windows.ok !== true) throw Error('DESKTOP_HELPER_FAILED_' + (windows.error || 'UNKNOWN'));
              const win = findWindow(windows.windows, { title: args?.title, pid: args?.pid });
              if (args.action !== 'tree' && args.action !== 'get') {
                try { await focusTarget(win, signal); } catch (e) { if (e.modal) modalSeen = e.modal; throw e; }
              }
              const op = args.action === 'tree' ? 'uia_tree' : args.action === 'get' ? 'uia_get' : args.action === 'invoke' ? 'uia_invoke' : 'uia_setvalue';
              applied = await runHelper({ op, expect_hwnd: win.hwnd, expect_title: win.title,
                name: args?.name || '', type: args?.type || '', value: args?.value || '',
                automation_id: args?.automationId || '', within: args?.within || '',
                max_depth: Number.isSafeInteger(args?.maxDepth) ? args.maxDepth : 6,
                max_nodes: Number.isSafeInteger(args?.maxNodes) ? args.maxNodes : 300 }, signal);
              if (applied.ok !== true) { const e = Error(applied.error || 'UIA_FAILED'); e.foreground = applied.foreground; throw e; }
              applied.__win = { title: win.title, pid: win.pid };
            });
            return { applied: true };
          },
          verify: async () => ({ checks: [
            { name: 'uia helper answered ok', passed: !!applied && applied.ok === true },
            ...(args.action === 'setvalue' ? [{ name: 'element value read-back matches', passed: applied?.element?.value === String(args?.value || '') }] : []),
          ] }) });
        if (r.ok === false) return out(r);
        if (!applied) return notExecuted(r, modalSeen ? { modal: modalSeen, dispatched: false } : null);
        const result = { ...verdict(r), channel: 'uia', target: applied.__win,
          ...(args.action === 'tree' ? { tree: applied.tree, truncated: !!applied.truncated }
            : { element: applied.element || null, matches: applied.matches ?? null }) };
        return out(result);
      } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false }),
    tool({ name: 'computer_use_appmodel', description: 'App object-model channel for LibreOffice Calc (shipped with Damar). First open the document with {"open":"<absolute path of a .ods/.xlsx/.xls/.csv file>"}: Damar starts LibreOffice on it with its own UNO bridge (a Damar-owned LibreOffice profile, a loopback port the system picks, a per-session token; the user\'s own LibreOffice is not touched; LibreOffice must be installed, or DAMAR_SOFFICE must point at soffice.exe). Then send ONE fixed-vocabulary command per call with {"command":{...}}: reads ping, get_cell {cell}, get_range {range}, get_format {cell}, get_charts; writes set_cell {cell,value}, set_range {start,rows}, fill_down {from,to}, set_bold {range,bold}, set_number_format {range,format}, insert_chart {range,name,firstRowLabel,firstColLabel}, save_as {path} (xlsx), export_pdf {path}; optional "sheet". This reads/writes the document MODEL directly - exact state, no pixels. A write is EXECUTED_VERIFIED only when a separate read of the document afterwards (cell value/formula, format, charts) or of the written file on disk matches what was asked; the bridge\'s own answer is never the proof.',
      parameters: { type: 'object', properties: { open: { type: 'string' }, command: { type: 'object' } } },
      execute: async (args, execution) => { try {
        const ctx = ctxOf(execution);
        if (isDesktopStopped(ctx.sessionKey)) return out({ ok: false, error: 'DESKTOP_STOPPED' });
        if (typeof args?.open === 'string' && args.open) {
          const doc = path.resolve(args.open);
          if (!path.isAbsolute(args.open) || !appmodelChannel.DOC_EXT.test(doc)) return out({ ok: false, error: 'APPMODEL_DOC_INVALID' });
          if (!state.scratch) return out({ ok: false, error: 'APPMODEL_NO_SCRATCH' });
          const exe = appmodelChannel.findSoffice();
          if (!exe) return out({ ok: false, error: 'APPMODEL_OFFICE_NOT_FOUND', note: 'install LibreOffice or set DAMAR_SOFFICE to soffice.exe' });
          let session = null;
          const r = await authorize(ctx, { op: 'cu-appmodel', scopeToken: 'cu-appmodel:' + doc.toLowerCase(),
            card: { tool: 'computer_use_appmodel', run: 'open in LibreOffice with the object-model bridge: ' + doc.slice(0, 200),
              change: 'start LibreOffice on this document and operate it through its object model', scope: 'this one document; the bridge listens on localhost only with a per-session token',
              risk: 'Fixed-vocabulary model commands (no arbitrary code); effects equal the user editing the document in LibreOffice' },
            parameters: { doc, exe: path.basename(exe) },
            driver: async () => {
              appmodelChannel.stopBridge(state.appmodel); state.appmodel = null;
              session = await appmodelChannel.startCalcBridge({ doc, scratch: state.scratch, exe, signal: ctx.signal });
              session.names = [path.basename(doc).toLowerCase()];
              state.appmodel = session;
              return { applied: true };
            },
            verify: async () => {
              const pong = session ? await appmodelChannel.send(session, { cmd: 'ping' }, { signal: ctx.signal }).catch(() => null) : null;
              return { checks: [{ name: 'bridge serves the opened document', passed: !!pong && String(pong.docUrl || '').toLowerCase() === session.docUrl.toLowerCase() }] };
            } });
          if (r.ok === false) return out(r);
          return out({ ...verdict(r), channel: 'appmodel', document: doc });
        }
        const cmd = args?.command && typeof args.command === 'object' ? args.command : null;
        if (!cmd || typeof cmd.cmd !== 'string' || !(appmodelChannel.READS.has(cmd.cmd) || appmodelChannel.WRITES.has(cmd.cmd))) return out({ ok: false, error: 'APPMODEL_CMD_INVALID' });
        const session = state.appmodel;
        if (!session?.port) return out({ ok: false, error: 'APPMODEL_NOT_OPEN', note: 'open the document first with {"open":"<path>"}' });
        let resp = null, startedAt = 0;
        const r = await authorize(ctx, { op: 'cu-appmodel', scopeToken: 'cu-appmodel:' + session.doc.toLowerCase(),
          card: { tool: 'computer_use_appmodel', run: 'appmodel ' + cmd.cmd + ' on ' + path.basename(session.doc),
            change: 'operate this document through its object model', scope: 'this one document; the bridge listens on localhost only with a per-session token',
            risk: 'Fixed-vocabulary model commands (no arbitrary code); effects equal the user editing the document in LibreOffice' },
          parameters: { doc: session.doc, cmd: cmd.cmd },
          driver: async () => {
            startedAt = Date.now();
            resp = await appmodelChannel.send(session, cmd, { signal: ctx.signal });
            if (!resp || resp.ok !== true) throw Error('APPMODEL_CMD_FAILED_' + (resp?.error || 'NORESP'));
            return { applied: true };
          },
          // The bridge's answer is not the proof: a separate read of the document (or of the file
          // written on disk) must match what the command asked for.
          verify: async () => ({ checks: await appmodelChannel.verifyCommand(session, cmd, resp, startedAt, { signal: ctx.signal }) }) });
        if (r.ok === false) return out(r);
        // The plan's appmodel rung serves only the window of this session's document (by name).
        if (cmd.cmd === 'save_as' && verdict(r).ok) session.names.push(path.basename(String(cmd.path)).toLowerCase());
        return out({ ...verdict(r), channel: 'appmodel', response: resp });
      } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false }),
    tool({ name: 'computer_use_dom', description: 'DOM channel for the bench-staged Edge instance (enabled only when DAMAR_CU_DOM_PORT is set): evaluates a JavaScript expression in the current page via CDP and returns its value as JSON text. For web apps with a real DOM (e.g. 2048: tiles and score are DOM elements) this reads EXACT state with zero screenshots - prefer it for reading game/document state; keep using act for input (key presses). Canvas apps expose almost nothing here.',
      parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] },
      execute: async (args, execution) => { try {
        const ctx = ctxOf(execution);
        if (isDesktopStopped(ctx.sessionKey)) return out({ ok: false, error: 'DESKTOP_STOPPED' });
        const port = Number(process.env.DAMAR_CU_DOM_PORT || 0);
        if (!port) return out({ ok: false, error: 'DOM_NOT_CONFIGURED', note: 'no CDP port configured for this session' });
        const expr = String(args?.expression || '');
        if (!expr || expr.length > 4000) return out({ ok: false, error: 'DOM_EXPR_INVALID' });
        let value = null, evalError = null;
        const r = await authorize(ctx, { op: 'cu-dom', scopeToken: 'cu-dom:' + port,
          card: { tool: 'computer_use_dom', run: 'evaluate in staged page: ' + expr.slice(0, 80),
            change: 'read page state through the DOM of the bench-staged browser', scope: 'the hermetic staged Edge instance only (debug port on localhost)',
            risk: 'Expression evaluation inside the staged page; the bench gate scopes it to the staged browser instance' },
          parameters: { port, expression: expr.slice(0, 200) },
          driver: async () => {
            const listRes = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(5000) });
            const targets = await listRes.json();
            const page = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl && !/devtools/.test(t.url || ''));
            if (!page) throw Error('DOM_NO_PAGE_TARGET');
            value = await new Promise((resolve, reject) => {
              const ws = new WebSocket(page.webSocketDebuggerUrl);
              const timer = setTimeout(() => { try { ws.close(); } catch {} reject(Error('DOM_EVAL_TIMEOUT')); }, 15000);
              ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
              ws.onmessage = (ev) => { try { const m = JSON.parse(ev.data); if (m.id !== 1) return; clearTimeout(timer); try { ws.close(); } catch {}
                const res = m.result?.result;
                if (m.result?.exceptionDetails) { evalError = String(m.result.exceptionDetails.text || 'EVAL_EXCEPTION').slice(0, 200); resolve(null); }
                else resolve(res && 'value' in res ? res.value : (res?.description ?? null)); } catch (e) { clearTimeout(timer); reject(e); } };
              ws.onerror = () => { clearTimeout(timer); reject(Error('DOM_WS_ERROR')); };
            });
            return { applied: true };
          },
          verify: async () => ({ checks: [ { name: 'cdp evaluate answered', passed: evalError === null } ] }) });
        if (r.ok === false) return out(r);
        if (evalError) return out({ ok: false, error: 'DOM_EVAL_EXCEPTION', detail: evalError });
        return out({ ...verdict(r), channel: 'dom', value: value === undefined ? null : value });
      } catch (e) { return fail(e); } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false }),
    tool({ name: 'computer_use_browser', description: 'Automate a real Core-owned browser window (fresh isolated profile): navigate an Owner-approved origin, click or fill a selector, read the page text, and verify the observed result with an allowlisted predicate. Other origins are refused.',
      parameters: { type: 'object', properties: { op: { type: 'string', enum: ['open', 'navigate', 'click', 'type', 'read', 'close'] },
        url: { type: 'string' }, selector: { type: 'string' }, text: { type: 'string' },
        expect: { type: 'object', properties: { kind: { type: 'string', enum: ['text', 'selector', 'url'] }, value: { type: 'string' } } } },
        required: ['op'] },
      execute: async (args, execution) => { try {
        const ctx = ctxOf(execution);
        if (isDesktopStopped(ctx.sessionKey)) return out({ ok: false, error: 'DESKTOP_STOPPED' });
        const op = String(args?.op || '');
        if (op === 'close') { const wasOpen = !!state.browser; closeBrowser(); return out({ ok: true, closed: true, wasOpen: wasOpen }); }
        if (!['open', 'navigate', 'click', 'type', 'read'].includes(op)) throw Error('BROWSER_OP_UNKNOWN');
        let origin = null;
        if (op === 'open' || op === 'navigate') {
          if (typeof args?.url !== 'string' || args.url.length > 2000) throw Error('BROWSER_URL_INVALID');
          origin = originOf(args.url);
        } else {
          // click/type/read act on the page that is already open, so they are scoped to its
          // exact origin: a page moved to another origin needs a fresh Owner approval first.
          if (!state.ws || state.ws.readyState !== 1) throw Error('BROWSER_NOT_OPEN');
          const current = await pageState();
          if (!current?.url) throw Error('BROWSER_PAGE_STATE_FAILED');
          origin = originOf(current.url);
        }
        let page = null;
        const r = await authorize(ctx, { op: 'cu-web', scopeToken: 'cu-web:' + op + ':' + origin,
          card: { tool: 'computer_use_browser', run: `${op}${args?.url ? ' ' + String(args.url).slice(0, 100) : ''}${args?.selector ? ' on ' + String(args.selector).slice(0, 60) : ''}`,
            change: 'automate a Core-owned isolated browser window', scope: `exact origin ${origin}`,
            risk: 'A visible browser window is controlled; a fresh profile is used and other origins are refused' },
          parameters: { op, origin, selector: args?.selector ? String(args.selector).slice(0, 200) : null },
          driver: async () => {
            page = await enqueue(ctx.signal, 'browser', async () => {
              if (op === 'navigate' || op === 'open') {
                const result = await browserNavigate(String(args.url), ctx.signal);
                if (new URL(result.url).origin !== origin) throw Error('BROWSER_REDIRECT_REFUSED');
                return result;
              }
              if (op === 'click') return browserClick(args.selector, args.expect, ctx.signal);
              if (op === 'type') return browserType(args.selector, args.text, args.expect, ctx.signal);
              if (op === 'read') { await attachBrowser(ctx.signal); return pageState(); }
              throw Error('BROWSER_OP_UNKNOWN');
            });
            return { page: true };
          },
          verify: async () => ({ checks: [
            { name: 'page state observed', passed: !!page && typeof page.url === 'string' },
            ...(args?.expect ? [{ name: 'expect predicate (observed)', passed: page?.verified === true, observed: page?.verified }] : []) ] }) });
        if (r.ok === false) return out(r);
        if (!page) return notExecuted(r);
        ctx.emit({ type: 'tool', badge: 'CU-WEB', target: `${op} ${String(page.url || '').slice(0, 60)}` });
        return out({ ...verdict(r), url: page.url, title: page.title, text: page.text,
          verified: page.verified, expect: page.expect });
      } catch (e) {
        const message = String(e?.message || e);
        if (message.startsWith('BROWSER_REDIRECT_REFUSED'))
          return out({ ok: false, error: message, note: 'the page left the authorized origin; the move is reported, never followed silently' });
        if (message.startsWith('BROWSER_')) return out({ ok: false, error: message, note: 'refused before anything was dispatched' });
        return fail(e);
      } } },
      { canonicalAuthority: true, sideEffects: true, readOnly: false }),
  ];

  // Deterministic CLI conversion (the ladder's CLI rung; also callable directly).
  list.push(tool({ name: 'computer_use_convert', description: 'Deterministic command-line conversion (fixed vocabulary): the office suite that owns one authorized window converts a SAVED document file (input) into pdf/xlsx/ods/csv/docx/odt at the exact output path, in a separate headless instance. Verified by reading the output back in that format. Unsaved edits in the open window are NOT included - save first.',
    parameters: { type: 'object', properties: { title: { type: 'string' }, pid: { type: 'integer' }, input: { type: 'string' }, output: { type: 'string' },
      format: { type: 'string', enum: [...CONVERT_FORMATS] } }, required: ['title', 'input', 'output', 'format'] },
    execute: async (args, execution) => { try {
      const ctx = ctxOf(execution);
      if (isDesktopStopped(ctx.sessionKey)) return out({ ok: false, error: 'DESKTOP_STOPPED' });
      const format = String(args?.format || '').toLowerCase();
      const input = String(args?.input || ''), output = String(args?.output || '');
      if (!CONVERT_FORMATS.has(format)) return out({ ok: false, error: 'CONVERT_FORMAT_INVALID', dispatched: false });
      if (!path.isAbsolute(input) || !path.isAbsolute(output) || path.extname(output).slice(1).toLowerCase() !== format) return out({ ok: false, error: 'CONVERT_PATH_INVALID', dispatched: false });
      let st = null; try { st = fs.statSync(input); } catch {}
      if (!st?.isFile()) return out({ ok: false, error: 'CONVERT_INPUT_MISSING', dispatched: false });
      if (!fs.existsSync(path.dirname(output))) return out({ ok: false, error: 'CONVERT_OUTPUT_DIR_MISSING', dispatched: false });
      const fingerprint = windowFingerprint({ title: String(args?.title || ''), pid: args?.pid ?? null });
      let done = null; const t0 = Date.now();
      const r = await authorize(ctx, { op: 'cu-cli', scopeToken: 'cu-cli:' + fingerprint,
        card: { tool: 'computer_use_convert', run: `convert "${input.slice(0, 160)}" to ${format} at "${output.slice(0, 160)}"`,
          change: 'write one converted file with the office suite of this window', scope: 'exact input and output paths; fixed converter only',
          risk: 'A file is written (overwritten if it exists) at the output path' },
        parameters: { title: String(args?.title || '').slice(0, 120), pid: args?.pid ?? null, input, output, format },
        driver: async () => { done = await enqueue(ctx.signal, 'convert', signal => officeConvert({ title: args.title, pid: args.pid, input, output, format }, signal)); return { converted: true }; },
        verify: async () => procedures.checkSavedFile({ path: output, format, sinceMs: t0 }) });
      if (r.ok === false) return out(r);
      if (!done) return notExecuted(r, /CONVERTER_UNAVAILABLE/.test(String(r.error || '')) ? { error: 'CONVERTER_UNAVAILABLE', dispatched: false } : null);
      ctx.emit({ type: 'tool', badge: 'CU-CLI', target: `convert to ${format}` });
      return out({ ...verdict(r), channel: 'cli', output, converter: done.exe });
    } catch (e) { return fail(e); } } },
    { canonicalAuthority: true, sideEffects: true, readOnly: false }));

  // Plan-once on the product path: the caller (the agent) sends the whole step program in ONE
  // call; cu-plan.cjs runs it through the tools above (each act/uia/appmodel/convert passes the
  // Authority Gate and its own verification). The plan's own outcome comes from Core's authority
  // bridge (op cu-plan) over checks read from real state: ok:true only when every step verified,
  // the required plan post-conditions read true and no dialog is left open; otherwise the result
  // names the step, rung attempts and checks.
  const byName = () => new Map(list.map(t => [t.name, t]));
  list.push(tool({ name: 'computer_use_plan', description: 'Run a whole desktop step program in ONE call (plan-once) against one authorized window, with a grounding ladder per step (app object model -> UI Automation with selectors resolved against the LIVE tree -> deterministic CLI conversion -> vision), generic modal-dialog handling through per-dialog contracts, guarded chunks, and bounded small-context repair of a failed step (' + REPAIR_LIMITS.perPlan + ' per plan, ' + REPAIR_LIMITS.perStep + ' per step) when a plan model is available. Every step passes only on verified tool outcomes plus its post-conditions read from real state; save/export steps pass only when the file reads back in the requested format (and the given cells match). The plan REQUIRES a real-state "post" (refused otherwise, nothing dispatched); its outcome is decided by the Core authority bridge from those reads, and it is EXECUTED_VERIFIED only when every step verified, the post reads true and no dialog is left open. Time limit ' + Math.round(PLAN_TIMEOUT_MS / 60000) + ' minutes; on the limit, a cancel or the emergency stop no further input is sent.\n' + STEP_VOCABULARY,
    parameters: { type: 'object', properties: { title: { type: 'string' }, pid: { type: 'integer' }, goal: { type: 'string' },
      steps: { type: 'array', maxItems: 160, items: { type: 'object' } }, post: { type: 'array', minItems: 1, items: { type: 'object' } } }, required: ['title', 'steps', 'post'] },
    execute: async (args, execution) => { try {
      const ctx = ctxOf(execution);
      if (isDesktopStopped(ctx.sessionKey)) return out({ ok: false, error: 'DESKTOP_STOPPED' });
      const title = String(args?.title || ''), pid = Number.isSafeInteger(args?.pid) ? args.pid : null;
      const steps = Array.isArray(args?.steps) ? args.steps : [], post = Array.isArray(args?.post) ? args.post : [];
      const tools = byName();
      const call = async (name, a) => { const t = tools.get(name); if (!t || name === 'computer_use_plan') return { ok: false, error: 'TOOL_UNKNOWN' }; return JSON.parse(await t.execute(a, execution)); };
      const trace = [];
      const runner = createPlanRunner({ call, model: planModel, visionCapable: vision, appmodelConfigured: winTitle => appmodelAvailable() && state.appmodel.names.some(n => String(winTitle || '').toLowerCase().includes(n)),
        stopped: () => isDesktopStopped(ctx.sessionKey), log: e => { trace.push(e); try { planLog?.(e); } catch {} } });
      let res = null;
      // The plan verdict goes through Core's authority bridge like every other result point: the
      // driver runs the plan (each step is itself a gated, verified tool call), the verifier's
      // checks come from the runner's real-state reads, and the bridge alone decides the outcome.
      const r = await authorize(ctx, { op: 'cu-plan', scopeToken: 'cu-plan:' + windowFingerprint({ title, pid }),
        card: { tool: 'computer_use_plan', run: `run a ${steps.length}-step desktop plan on window "${title.slice(0, 200)}"`,
          change: 'operate this exact window with a multi-step plan (mouse, keyboard, UI Automation)', scope: 'exact window title+pid; any other window asks again',
          risk: `Real input events are sent to the desktop for up to ${Math.round(PLAN_TIMEOUT_MS / 60000)} minutes; serialized and immediately stoppable` },
        parameters: { title: title.slice(0, 120), pid, steps: steps.length, planDigest: crypto.createHash('sha256').update(JSON.stringify({ steps, post })).digest('hex').slice(0, 24) },
        driver: async () => {
          res = await runner.run({ title, pid, steps, post, context: { goal: args?.goal || null }, signal: ctx.signal });
          return { ran: true };
        },
        // A step superseded by a repair is reported (verdict FAIL, replacedByRepair) but not counted:
        // its replacement steps and the re-read of ITS OWN real-state post-condition are.
        verify: async () => ({ checks: !res ? [{ name: 'plan ran', passed: false }] : [
          ...res.steps.filter(s => !s.replacedByRepair).map(s => ({ name: `step ${s.i}${s.repaired ? ' (repair)' : ''} ${s.do}`, passed: s.verdict === 'PASS' })),
          { name: 'plan ran to its end', passed: !res.stopped },
          ...(res.post || []).map(c => ({ name: 'plan post: ' + c.name, passed: c.passed })),
          { name: 'plan post-condition read from real state', passed: (res.post || []).length > 0 },
          { name: 'every step verified, none skipped', passed: res.ok === true },
        ] }) });
      if (r.ok === false) return out(r);
      if (!res) return notExecuted(r);
      ctx.emit({ type: 'tool', badge: 'CU-PLAN', target: `${res.steps.filter(s => s.verdict === 'PASS').length}/${res.steps.length} steps verified` });
      const result = { ...verdict(r), channel: 'plan', window: res.window, elapsedMs: res.elapsedMs, model: res.model, repairs: res.repairs,
        stopped: res.stopped || null, post: res.post || [],
        steps: res.steps.map(s => ({ i: s.i, do: s.do, verdict: s.verdict, repaired: s.repaired || undefined, replacedByRepair: s.replacedByRepair || undefined, skippedByRepair: s.skippedByRepair || undefined, grounding: s.grounding || null, ...(s.verifiedBy ? { verifiedBy: s.verifiedBy } : {}), ms: s.ms,
          rungs: s.attempts.map(a => `${a.rung}:${a.status}`), ...(s.verdict === 'PASS' ? {} : { failInfo: s.failInfo, failedChecks: s.failedChecks }),
          ...(s.dialog ? { dialog: s.dialog } : {}), ...(s.chunk ? { chunk: { acts: s.chunk.acts.length, individuallyVerified: false, verifiedBy: s.chunk.verifiedBy } } : {}) })) };
      const handed = [...res.steps].reverse().find(s => s.capture?.path);
      if (handed && vision() && fs.existsSync(handed.capture.path)) {
        const image = fs.readFileSync(handed.capture.path);
        if (image.length <= 3 * 1024 * 1024 && image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') result.__damarComputerUseImage = 'data:image/png;base64,' + image.toString('base64');
      }
      return out(result);
    } catch (e) { return fail(e); } } },
    { canonicalAuthority: true, sideEffects: true, readOnly: false, timeoutMs: () => PLAN_TIMEOUT_MS }));
  return list;
}

module.exports = { configureComputerUse, createComputerUseTools, closeBrowser, state, browserAvailable, helperStats, shutdownHelper: killHelper, isDesktopStopped, rearmDesktop,
  resultContract: { verdict, checksOf, dispatchFailure, inkSummary } };
