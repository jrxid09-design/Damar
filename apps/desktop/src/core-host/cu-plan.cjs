'use strict';
// Computer-Use plan executor (product path of computer_use_plan): grounding ladder, generic modal
// handling, plan-once execution with bounded small-context repair and guarded chunks.
//
// Every effect goes through the SAME gated Core tools the agent uses (call(tool, args) executes the
// tool, so each act/uia/appmodel/convert passes the Authority Gate and is verified there). This
// module adds no input channel of its own.
//
// Grounding ladder (per targeted step; first rung that passes wins):
//   (a) appmodel - the app's object model / scripting bridge (exact state, read-back verified);
//   (b) uia      - UI Automation: selectors are resolved against the LIVE tree (real names only);
//   (c) cli      - a deterministic command-line conversion (fixed vocabulary, gated);
//   (d) vision   - a fresh capture + the plan model proposes ONE coordinate act. Always present:
//                  without a model the capture is still taken and handed back to the caller, and
//                  the step is reported unfinished.
// A rung that is not available for the target is recorded as such and the ladder descends. A rung
// that dispatched input and failed is only followed by a lower rung when the step is idempotent
// (set/goto/save/export/appmodel/fill_down); otherwise the step stops there - the effect may have
// landed once. All rungs failing is ok:false with every attempt's failedChecks; never a success.
//
// Step pass rule: the rung's tool result is EXECUTED_VERIFIED (ok:true) AND every post-condition
// reads true from a fresh observation (UIA / appmodel / file read-back / window list). Guarded
// chunk: the acts inside run with verification deferred (each reported ok:false "deferred", never
// counted as verified one by one); the chunk passes only when its own post-condition reads true.
//
// Repair (plan-once with exception-only model calls): when a step fails, ONE small-context call
// sends the failed step, failInfo, failedChecks, a fresh UIA reading of the live window, the modal
// state and one capture, and asks for replacement step(s) as JSON. Bounded: REPAIR_LIMITS below.
// The replacement runs re-grounded (state re-read, selectors re-resolved) under the same pass rule.
// When the bound is reached without verified progress the plan stops and reports.
const procedures = require('./cu-procedures.cjs');

const REPAIR_LIMITS = Object.freeze({ perPlan: 4, perStep: 2, stepsPerRepair: 4 });
const PLAN_LIMITS = Object.freeze({ steps: 160, chunkSteps: 40, dialogRounds: 4 });
const RUNGS = ['appmodel', 'uia', 'cli', 'vision'];
const IDEMPOTENT = new Set(['set', 'goto', 'save', 'export', 'appmodel', 'fill_down']);
const CHUNK_DO = new Set(['key', 'type', 'act', 'wait']);
const VK = { enter: 13, return: 13, tab: 9, escape: 27, esc: 27, space: 32, home: 36, end: 35, left: 37, up: 38, right: 39, down: 40,
  delete: 46, del: 46, backspace: 8, pageup: 33, pagedown: 34, insert: 45 };
const CELL_RE = /^[A-Z]{1,3}\d{1,7}(:[A-Z]{1,3}\d{1,7})?$/;

function keyArgs(names) {
  const modifiers = {}; let vk = null;
  for (const raw of Array.isArray(names) ? names : String(names || '').split('+')) {
    const n = String(raw).trim().toLowerCase();
    if (n === 'ctrl' || n === 'control') modifiers.ctrl = true;
    else if (n === 'shift') modifiers.shift = true;
    else if (n === 'alt') modifiers.alt = true;
    else if (VK[n] !== undefined) vk = VK[n];
    else if (/^[a-z0-9]$/.test(n)) vk = n.toUpperCase().charCodeAt(0);
    else if (/^f\d{1,2}$/.test(n) && Number(n.slice(1)) <= 24) vk = 111 + Number(n.slice(1));
    else return null;
  }
  return vk === null ? null : { action: 'hotkey', vk, modifiers };
}

function parseJsonObject(text) {
  const s = String(text || '').replace(/^```(?:json)?/m, '').replace(/```\s*$/m, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

const sleepMs = ms => new Promise(r => setTimeout(r, ms));
// A post-condition that reads real state AND could fail if the input did nothing: not "nothing
// blocks the window" and not "the window is there" (a no-op satisfies both); a window that must
// be GONE does count (bench l8-p2-1: an Escape chunk passed on "window present" alone).
const strongPost = posts => Array.isArray(posts) && posts.some(p => p && (p.uia || p.namebox || p.file || p.appmodel || (p.window && p.window.absent === true)));

const STEP_VOCABULARY = [
  'Step vocabulary (JSON objects; optional "pre"/"post" arrays of predicates):',
  '{"do":"key","keys":["ctrl","s"]} | {"do":"type","text":"...","enter":true} | {"do":"goto","cell":"F2"} (or a range "A1:F1")',
  '{"do":"fill_down","from":"F2","to":"F41"} | {"do":"set","target":{"name":"File name:","type":"ComboBox","window":"<optional>"},"value":"..."}',
  '{"do":"invoke","target":{"name":"OK","type":"Button"}} | {"do":"appmodel","command":{"cmd":"set_cell","cell":"A1","value":"x"}}',
  '{"do":"save","path":"C:\\\\dir\\\\file.xlsx","format":"xlsx","cells":{"F1":"amount"}} | {"do":"export","path":"C:\\\\dir\\\\file.pdf","format":"pdf"}',
  '{"do":"act","args":{"action":"click","x":100,"y":200}} | {"do":"wait","ms":500}',
  '{"chunk":[<key/type/act/wait steps; any other step makes the chunk run step by step, each verified>],"post":[<at least one real-state predicate that a no-op would fail: uia/namebox/file/appmodel or {"window":{...,"absent":true}}>]}',
  'Predicates: {"namebox":"F2"} | {"uia":{"name":"..","type":"..","within":"..","equals":".."}} | {"file":{"path":"..","format":"xlsx","cells":{"A1":"x"}}}',
  '| {"appmodel":{"command":{"cmd":"get_cell","cell":"F2"},"expect":{"formula":"~D2*E2"}}} | {"window":{"titleContains":".."}} | {"noModal":true}',
  'A targeted set/invoke without target.window addresses the dialog that currently blocks the window (if any).',
  'Saving/exporting: use exactly ONE {"do":"save"} or {"do":"export"} step per file. It opens and drives the file dialog itself, selects the file type, answers format/replace confirmations by contract and passes only when the file reads back. Never script Save As / Export dialogs with key/set/invoke steps (pressing Enter on a format question can silently pick the wrong format).',
  'In "cells" read-backs list only what you know exactly: typed labels, and formulas as {"formula":"SUMIF"} (substring). Never guess computed numbers.',
].join('\n');

// call(tool, args) -> parsed result object (a throw becomes { ok:false, error }).
// model: { complete({ messages, maxTokens }) -> { text, usage? } } | null.
// visionCapable(): whether the plan model verifiably accepts images.
function createPlanRunner({ call, model = null, visionCapable = () => false, appmodelConfigured = () => false, log = () => {}, sleep = sleepMs, now = Date.now } = {}) {
  const tool = async (name, args) => { try { const r = await call(name, args); return r && typeof r === 'object' ? r : { ok: false, error: 'TOOL_NO_RESULT' }; } catch (e) { return { ok: false, error: String(e?.message || e).slice(0, 160) }; } };
  const verified = r => r?.ok === true && r?.outcome === 'EXECUTED_VERIFIED';
  const pidOf = w => (w?.pid ? { pid: w.pid } : {});

  async function run({ title, pid = null, steps, post = [], context = {} }) {
    const S = { title, pid, startedAt: now(), records: [], model: { calls: 0, promptTokens: 0, completionTokens: 0 },
      repairs: { used: 0, perStep: new Map() }, lastSaved: null, context };
    const out = (ok, extra) => ({ ok, steps: S.records, model: S.model, repairs: { used: S.repairs.used, limits: REPAIR_LIMITS },
      window: { title: S.title, pid: S.pid }, elapsedMs: now() - S.startedAt, ...extra });
    if (!Array.isArray(steps) || !steps.length) return out(false, { stopped: { reason: 'PLAN_EMPTY' } });
    if (steps.length > PLAN_LIMITS.steps) return out(false, { stopped: { reason: 'PLAN_TOO_LONG', limit: PLAN_LIMITS.steps } });
    // Resolve the plan window once (pid pins it across retitles such as Save As).
    const first = await observeWindow(S);
    if (!first.window) return out(false, { stopped: { reason: 'WINDOW_NOT_FOUND', title } });
    const queue = steps.map((st, i) => ({ st, origin: i, repaired: false }));
    let index = 0;
    while (queue.length) {
      const item = queue.shift();
      if (Array.isArray(item.st?.chunk) && item.st.chunk.some(sub => !CHUNK_DO.has(sub?.do))) {
        // A chunk holding full plan steps (goto/set/invoke/...) cannot run blind: it is expanded into
        // ordinary steps, each verified on its own, and the chunk's post is read after them.
        const posts = Array.isArray(item.st.post) ? item.st.post : [];
        queue.unshift(...item.st.chunk.map(st => ({ st, origin: item.origin, repaired: item.repaired })),
          ...(posts.length ? [{ st: { __recheck: true, of: { post: posts } }, origin: item.origin, repaired: item.repaired }] : []));
        log({ kind: 'plan-chunk-expanded', step: item.origin, steps: item.st.chunk.length });
        continue;
      }
      const rec = await runStep(S, item.st, { origin: item.origin, repaired: item.repaired, index: index++ });
      S.records.push(rec);
      if (rec.verdict === 'PASS') continue;
      const replacement = await repair(S, item, rec);
      // The repair judged a promise-free key step unnecessary (e.g. a second Escape with nothing left to
      // close): skip it. Its record stays FAIL and counts against the plan, so the plan can never claim
      // ok through a skip; later steps and the end-state contract decide.
      if (Array.isArray(replacement) && !replacement.length) {
        const original = item.st?.__recheck ? item.st.of : item.st;
        if (original?.do === 'key' && !(Array.isArray(original.post) && original.post.length)) { rec.skippedByRepair = true; continue; }
      }
      if (!replacement?.length) return out(false, { stopped: { step: item.origin, reason: rec.failInfo, failedChecks: rec.failedChecks, repair: rec.repair || null } });
      // The replacement must achieve what the failed step promised: after it, the ORIGINAL step's
      // post-conditions are read again (a repair that drops the step's intent cannot pass).
      rec.replacedByRepair = true;
      const original = item.st?.__recheck ? item.st.of : item.st;
      queue.unshift(...replacement.map(st => ({ st, origin: item.origin, repaired: true })), { st: { __recheck: true, of: original }, origin: item.origin, repaired: true });
    }
    const final = post.length ? await checkAll(S, post) : { ok: true, checks: [] };
    if (!final.ok) return out(false, { stopped: { reason: 'PLAN_POSTCONDITION_FAILED', failedChecks: final.checks.filter(c => !c.passed).map(c => c.name) }, post: final.checks });
    return out(!S.records.some(r => r.skippedByRepair), { post: final.checks });
  }

  // ---------- observation ----------
  async function observeWindow(S) {
    const r = await tool('computer_use_observe', { capture: false, target: 'window', title: S.title, ...pidOf(S) });
    let win = (r.windows || []).find(w => w.title === S.title && (!S.pid || w.pid === S.pid));
    if (!win && S.pid) {
      // Retitled (Save As renames the document window): same process; never the blocking dialog.
      const dialogTitle = r.modal?.blocking?.title;
      win = (r.windows || []).find(w => w.pid === S.pid && w.title !== dialogTitle) || null;
      if (win) { log({ kind: 'plan-title-refresh', from: S.title, to: win.title }); S.title = win.title; }
    }
    if (win && !S.pid) S.pid = win.pid;
    return { window: win || null, modal: r.modal || null, windows: r.windows || [] };
  }

  // The dialog that blocks the plan window (strong signal: the window refuses input). With
  // includePopup, also an owned dialog that holds the foreground while the window stays enabled
  // (toolkit-managed modality, e.g. LibreOffice VCL dialogs) - used to ADDRESS a just-opened
  // dialog, never to pre-emptively dismiss one (a non-modal popup is not a blocker; act() tells
  // them apart by the focus test and reports MODAL_BLOCKING).
  async function modalOf(S, { includePopup = false } = {}) {
    const o = await observeWindow(S);
    if (o.modal?.blocked && o.modal.blocking) return o.modal.blocking;
    if (includePopup && o.modal?.popup?.holdsForeground) return o.modal.popup;
    return null;
  }

  async function dialogControls(dialog) {
    const r = await tool('computer_use_uia', { title: dialog.title, ...pidOf(dialog), action: 'tree', maxDepth: 8, maxNodes: 600 });
    if (!verified(r) || !r.tree) return { error: r.error || r.outcome || 'UIA_TREE_FAILED' };
    return { controls: procedures.controlsOf(r.tree), elements: procedures.flattenTree(r.tree) };
  }

  // Resolve the dialog currently blocking the plan window (or the one a refused act reported)
  // through its contract.
  async function handleModal(S, expect, format, known = null) {
    const dialog = known || await modalOf(S);
    if (!dialog) return { handled: false, none: true };
    const read = await dialogControls(dialog);
    if (read.error) return { handled: false, dialog: dialog.title, failInfo: `modal "${dialog.title}" blocks the window; its controls could not be read (${read.error})` };
    const d = procedures.decideDialog(read.controls, { expect, format });
    const entry = { kind: 'plan-modal', dialog: dialog.title, contract: d.contract, action: d.action, button: d.button, reason: d.reason, controls: read.controls };
    if (d.action === 'report') {
      log(entry);
      return { handled: false, dialog: dialog.title, controls: read.controls, contract: d.contract,
        failInfo: `modal "${dialog.title}" blocks the window: ${d.reason}; real buttons ${JSON.stringify(read.controls.buttons)}, fields ${JSON.stringify(read.controls.fields)}` };
    }
    const r = await tool('computer_use_uia', { title: dialog.title, ...pidOf(dialog), action: 'invoke', name: d.button, type: 'Button' });
    // Post-condition: that dialog no longer blocks the window.
    let gone = false;
    for (let k = 0; k < 15 && !gone; k++) { await sleep(200); const m2 = await modalOf(S, { includePopup: true }); gone = !m2 || m2.hwnd !== dialog.hwnd; }
    entry.invoked = { ok: r.ok === true, outcome: r.outcome || null, error: r.error || null }; entry.gone = gone;
    log(entry);
    return { handled: gone, dialog: dialog.title, contract: d.contract, action: d.action, button: d.button,
      failInfo: gone ? null : `contract ${d.contract}: ${d.action} via "${d.button}" did not close "${dialog.title}" (${r.error || r.outcome})` };
  }

  // ---------- predicates (pre/post) ----------
  async function checkAll(S, preds) {
    const checks = [];
    for (const p of preds) checks.push(...await checkOne(S, p));
    return { ok: checks.every(c => c.passed), checks };
  }
  async function checkOne(S, p) {
    if (!p || typeof p !== 'object') return [{ name: 'predicate is an object', passed: false }];
    if (p.namebox) return checkOne(S, { uia: { type: 'Edit', within: 'Formula Tool Bar', equals: String(p.namebox).toUpperCase(), field: 'value' } });
    if (p.uia) {
      const q = p.uia; const field = q.field || 'value';
      const r = await tool('computer_use_uia', { title: q.window || S.title, ...(q.window ? {} : pidOf(S)), action: 'get',
        name: q.name || '', type: q.type || '', within: q.within || '', automationId: q.automationId || '' });
      const el = verified(r) ? r.element : null;
      const label = `uia ${q.within ? q.within + ' > ' : ''}${q.type || ''} "${q.name || ''}"`;
      if (q.absent) return [{ name: `${label} is absent`, passed: !el, observed: el ? el.name : null }];
      if (!el) return [{ name: `${label} found`, passed: false, observed: r.error || r.outcome }];
      const seen = String(el[field] ?? '');
      if (q.equals !== undefined) return [{ name: `${label} ${field} equals ${JSON.stringify(q.equals)}`, passed: seen.toUpperCase() === String(q.equals).toUpperCase(), observed: seen }];
      if (q.contains !== undefined) return [{ name: `${label} ${field} contains ${JSON.stringify(q.contains)}`, passed: seen.includes(String(q.contains)), observed: seen }];
      return [{ name: `${label} found`, passed: true }];
    }
    if (p.file) return procedures.checkSavedFile({ sinceMs: p.file.fresh === false ? null : S.startedAt, ...p.file }).checks;
    if (p.appmodel) {
      const r = await tool('computer_use_appmodel', { command: p.appmodel.command });
      const resp = verified(r) ? r.response : null;
      if (!resp) return [{ name: `appmodel ${p.appmodel.command?.cmd} answered`, passed: false, observed: r.error || r.outcome }];
      return Object.entries(p.appmodel.expect || {}).map(([k, v]) => {
        // A text cell reads value 0 and carries its text in "string": an expected text "value" is
        // matched against both real read-backs (either one equal is a real match, never a guess).
        const got = k === 'value' && typeof v === 'string' && typeof resp.string === 'string' && resp.string !== '' && String(resp[k] ?? '') !== v.replace(/^~/, '') ? resp.string : resp[k];
        const contains = typeof v === 'string' && v.startsWith('~');
        const pass = typeof v === 'number' ? Math.abs(Number(got) - v) < 1e-6 : contains ? String(got ?? '').toUpperCase().includes(v.slice(1).toUpperCase()) : String(got ?? '') === String(v);
        return { name: `appmodel ${p.appmodel.command?.cmd} ${k} ${contains ? 'contains ' + v.slice(1) : '= ' + JSON.stringify(v)}`, passed: pass, observed: got ?? null };
      });
    }
    if (p.window) {
      const o = await observeWindow(S);
      const hit = o.windows.some(w => String(w.title).includes(String(p.window.titleContains || '')));
      return [{ name: `window titled ~${JSON.stringify(p.window.titleContains)} ${p.window.absent ? 'absent' : 'present'}`, passed: p.window.absent ? !hit : hit }];
    }
    if (p.noModal) { const m = await modalOf(S); return [{ name: 'no dialog blocks the window', passed: !m, observed: m ? m.title : null }]; }
    return [{ name: `known predicate ${JSON.stringify(Object.keys(p))}`, passed: false }];
  }

  // ---------- one step ----------
  const targetsDialog = st => ['set', 'invoke'].includes(st.do) && !st.target?.window;

  async function runStep(S, st, meta) {
    const rec = { i: meta.origin, index: meta.index, repaired: meta.repaired, do: st?.chunk ? 'chunk' : st?.do ?? null, attempts: [], verdict: 'FAIL', failInfo: null, failedChecks: [] };
    const t0 = now();
    try {
      if (!st || typeof st !== 'object') { rec.failInfo = 'step is not an object'; return rec; }
      if (Array.isArray(st.pre) && st.pre.length) {
        const pre = await checkAll(S, st.pre);
        rec.pre = pre.checks;
        if (!pre.ok) { rec.failInfo = 'pre-condition failed (nothing dispatched)'; rec.failedChecks = pre.checks.filter(c => !c.passed).map(c => c.name); return rec; }
      }
      if (st.__recheck) {
        rec.do = 'recheck';
        const posts = st.of && typeof st.of === 'object' ? [...(st.of.chunk ? [] : defaultPost(st.of)), ...(Array.isArray(st.of.post) ? st.of.post : [])] : [];
        if (!posts.length) { rec.verdict = 'PASS'; rec.verifiedBy = 'replacement steps verified one by one (the failed step had no post-condition)'; return rec; }
        const post = await checkAll(S, posts);
        rec.post = post.checks;
        if (!post.ok) { rec.failInfo = 'after the repair, the post-condition of the failed step still does not hold'; rec.failedChecks = post.checks.filter(c => !c.passed).map(c => c.name); return rec; }
        rec.verdict = 'PASS'; rec.verifiedBy = 'original step post-condition re-read after the repair';
        return rec;
      }
      if (st.chunk) return await runChunk(S, st, rec);
      if (st.do === 'wait') { await sleep(Math.min(Math.max(Number(st.ms) || 0, 0), 10000)); rec.verdict = 'PASS'; rec.grounding = 'none'; return rec; }
      // A dialog the step does not address blocks the plan window: resolve it through its contract
      // (anticipated, or safe to dismiss) or stop and report it with its real controls.
      if (!targetsDialog(st)) {
        const m = await handleModal(S, Array.isArray(st.expect) ? st.expect : [], st.format);
        if (m.handled) rec.dialog = { title: m.dialog, contract: m.contract, action: m.action, button: m.button };
        else if (!m.none) { rec.failInfo = m.failInfo; rec.failedChecks = ['no dialog blocks the window']; return rec; }
      }
      let res = await ladder(S, st, rec);
      // A rung refused before dispatch because a dialog took the window (MODAL_BLOCKING from the
      // focus test): resolve that dialog through its contract, then re-ground and retry once.
      const refused = !res && rec.attempts.find(a => a.modal?.blocking && a.dispatched !== true);
      if (refused) {
        const m = await handleModal(S, Array.isArray(st.expect) ? st.expect : [], st.format, refused.modal.blocking);
        if (!m.handled) { rec.failInfo = m.failInfo || rec.failInfo; rec.failedChecks = ['no dialog blocks the window']; return rec; }
        rec.dialog = { title: m.dialog, contract: m.contract, action: m.action, button: m.button };
        rec.retriedAfterDialog = true;
        res = await ladder(S, st, rec);
      }
      if (!res) return rec;
      const posts = [...defaultPost(st), ...(Array.isArray(st.post) ? st.post : [])];
      if (posts.length) {
        const post = await checkAll(S, posts);
        rec.post = post.checks;
        if (!post.ok) { rec.failInfo = `post-condition failed after rung ${rec.grounding}`; rec.failedChecks = post.checks.filter(c => !c.passed).map(c => c.name); return rec; }
      }
      rec.verdict = 'PASS';
      if (st.do === 'save') S.lastSaved = st.path;
      return rec;
    } finally { rec.ms = now() - t0; log({ kind: 'plan-step', ...rec }); }
  }

  function defaultPost(st) {
    if (st.do === 'goto') return [{ namebox: st.cell }];
    if (st.do === 'save' || st.do === 'export') return [{ file: { path: st.path, format: st.format, cells: st.cells || null, parts: st.parts || null } }];
    return [];
  }

  // ---------- grounding ladder ----------
  async function ladder(S, st, rec) {
    const rungs = rungsFor(S, st);
    if (!rungs) { rec.failInfo = `unknown step shape ${JSON.stringify(st).slice(0, 160)}`; rec.failedChecks = ['step shape is in the vocabulary']; return null; }
    for (const name of RUNGS) {
      const fn = rungs[name];
      if (!fn) { rec.attempts.push({ rung: name, status: 'unavailable', reason: 'no ' + name + ' route for this step' }); continue; }
      const a = await fn();
      rec.attempts.push({ rung: name, ...a });
      if (a.status === 'passed') { rec.grounding = name; return a; }
      if (a.status === 'unavailable' || a.status === 'handed-back') continue;
      // Keyboard/pointer input that WAS dispatched but whose effect the act's own check could not
      // see (a no-op-looking Escape, a dialog opening elsewhere): only the step's own real-state
      // post-condition may decide, and the record says so. Without such a post it stays failed.
      if (a.dispatched && ['key', 'type', 'act'].includes(st.do) && strongPost(st.post)) {
        a.status = rec.attempts.at(-1).status = 'dispatched-unverified'; rec.grounding = name; rec.verifiedBy = 'step post-condition (act check unverified)';
        return a;
      }
      if (a.dispatched && !IDEMPOTENT.has(st.do)) {
        rec.failInfo = `rung ${name} dispatched input and failed; a lower rung would repeat a non-idempotent step (${a.error || a.outcome || (a.failedChecks || []).join('; ')})`;
        rec.failedChecks = (a.failedChecks || []).map(c => `${name}: ${c}`);
        if (!rec.failedChecks.length) rec.failedChecks = [`${name}: effect verified`];
        return null;
      }
    }
    const tried = rec.attempts.filter(a => a.status === 'failed');
    const handed = rec.attempts.find(a => a.status === 'handed-back');
    rec.failInfo = (tried.length ? 'every available grounding rung failed: ' + tried.map(a => `${a.rung}: ${a.error || a.reason || (a.failedChecks || []).join('; ') || a.outcome}`).join(' | ')
      : 'no grounding rung could act on this step') + (handed ? ' | vision: capture handed back to the caller' : '');
    rec.failedChecks = tried.flatMap(a => (a.failedChecks || []).map(c => `${a.rung}: ${c}`));
    if (!rec.failedChecks.length) rec.failedChecks = ['step effect verified by some grounding rung'];
    if (handed) rec.capture = handed.capture;
    return null;
  }

  const fromTool = (r, extra = {}) => verified(r) ? { status: 'passed', dispatched: true, outcome: r.outcome, ...extra }
    : { status: 'failed', dispatched: r?.dispatched === true, outcome: r?.outcome ?? null, error: r?.error ?? null,
      failedChecks: r?.failedChecks?.length ? r.failedChecks : [r?.error ? 'tool refused or failed: ' + String(r.error).slice(0, 80) : 'tool outcome EXECUTED_VERIFIED'],
      ...(r?.modal ? { modal: r.modal } : {}), ...extra };

  function rungsFor(S, st) {
    const via = st.via && typeof st.via === 'object' ? st.via : {};
    const appmodelCmd = via.appmodel || (st.do === 'appmodel' ? st.command : null)
      || (st.do === 'save' && /^xlsx$/i.test(String(st.format || st.path?.split('.').pop())) ? { cmd: 'save_as', path: st.path } : null)
      || (st.do === 'export' && /^pdf$/i.test(String(st.format || 'pdf')) ? { cmd: 'export_pdf', path: st.path } : null)
      || (st.do === 'fill_down' ? { cmd: 'fill_down', from: st.from, to: st.to } : null);
    const appmodel = appmodelCmd && appmodelConfigured() ? async () => fromTool(await tool('computer_use_appmodel', { command: appmodelCmd }), { command: appmodelCmd.cmd }) : null;
    const vision = () => visionRung(S, st);
    const input = args => async () => fromTool(await tool('computer_use_act', { title: S.title, ...pidOf(S), ...args }), { via: 'keyboard input to the plan window' });
    switch (st.do) {
      case 'appmodel': return st.command && typeof st.command === 'object' ? { appmodel, vision } : null;
      // Keyboard input is grounded by the window itself (no element target); it rides the UIA
      // rung because the window and its foreground state are UIA/Win32 facts, not pixels.
      case 'key': { const k = keyArgs(st.keys); return k ? { appmodel, uia: input(k), vision } : null; }
      case 'type': return typeof st.text === 'string' ? { appmodel, uia: input({ action: 'type', text: st.text + (st.enter === false ? '' : '\n') }), vision } : null;
      case 'act': return st.args && typeof st.args === 'object' ? { appmodel, vision: async () => fromTool(await tool('computer_use_act', { ...st.args, title: st.args.title || S.title, ...(st.args.title ? {} : pidOf(S)) }), { source: 'plan-supplied coordinates' }) } : null;
      case 'set': return st.target && st.value !== undefined ? { appmodel, uia: () => uiaSet(S, st), vision } : null;
      case 'invoke': return st.target ? { appmodel, uia: () => uiaInvoke(S, st), vision } : null;
      case 'goto': return CELL_RE.test(String(st.cell || '').toUpperCase()) ? { appmodel, uia: () => nameBoxGoto(S, String(st.cell).toUpperCase()), vision } : null;
      case 'fill_down': return st.from && st.to ? { appmodel, uia: () => fillDownUia(S, st), vision } : null;
      case 'save': return st.path ? { appmodel, uia: () => saveViaDialog(S, st, 'save'), cli: async () => ({ status: 'unavailable', reason: 'a CLI conversion of the on-disk document would drop unsaved edits' }), vision } : null;
      case 'export': return st.path ? { appmodel, uia: () => saveViaDialog(S, st, 'export'), cli: () => cliConvert(S, st), vision } : null;
      default: return null;
    }
  }

  // Which window a targeted step addresses: explicit target.window, else the dialog blocking the
  // plan window (a just-opened dialog), else the plan window.
  async function targetWindow(S, st) {
    if (st.target?.window) return { title: st.target.window, pid: null };
    const m = await modalOf(S, { includePopup: true });
    return m ? { title: m.title, pid: m.pid, dialog: true } : { title: S.title, pid: S.pid };
  }

  // Resolve a selector against the LIVE UIA tree of that window (real names only).
  async function liveElements(win, maxNodes = 900) {
    const r = await tool('computer_use_uia', { title: win.title, ...pidOf(win), action: 'tree', maxDepth: 10, maxNodes });
    if (!verified(r) || !r.tree) return { error: 'UIA tree unreadable: ' + (r.error || r.outcome) };
    return { elements: procedures.flattenTree(r.tree, maxNodes) };
  }
  async function resolveLive(win, target) {
    const live = await liveElements(win);
    if (live.error) return { error: live.error };
    const els = live.elements;
    let scope = els;
    if (target.within) {
      const i = els.findIndex(e => procedures.normName(e.name) === procedures.normName(target.within));
      if (i < 0) return { error: `ancestor "${target.within}" not in the live tree` };
      scope = [];
      for (let k = i + 1; k < els.length && els[k].depth > els[i].depth; k++) scope.push(els[k]);
    }
    const hit = procedures.resolveSelector(scope, { name: target.name, type: target.type });
    return hit.element ? { element: hit.element, how: hit.how }
      : { error: `no element named ${JSON.stringify(target.name)}${target.type ? ' (' + target.type + ')' : ''} in the live tree`, candidates: hit.candidates };
  }

  async function uiaSet(S, st) {
    const win = await targetWindow(S, st);
    const found = await resolveLive(win, st.target);
    if (!found.element) return { status: 'failed', dispatched: false, error: found.error, candidates: found.candidates, failedChecks: ['selector resolves to a real element'] };
    // File-name boxes of file dialogs: UIA SetValue is read back but not used by the dialog (see
    // saveViaDialog) - real keyboard entry only.
    if (procedures.normName(found.element.name) === 'file name' && Array.isArray(found.element.rect) && found.element.rect[2] > 0)
      return { ...await keyboardSet(win, found.element, st.value), resolvedName: found.element.name, how: found.how };
    const sel = { title: win.title, ...pidOf(win), name: found.element.name, type: found.element.type, within: st.target.within || '' };
    const r = await tool('computer_use_uia', { ...sel, action: 'setvalue', value: String(st.value) });
    if (verified(r)) return { status: 'passed', dispatched: true, via: 'uia setvalue', resolvedName: found.element.name, how: found.how };
    // Value pattern refused or read-only (file-dialog combo boxes): paste at the element's real
    // rect, then read the value back through UIA. Still UIA-grounded (rect from the live tree).
    const rect = found.element.rect;
    if (!rect || rect[2] <= 0) return { ...fromTool(r), via: 'uia setvalue' };
    const p = await tool('computer_use_act', { title: win.title, ...pidOf(win), action: 'paste', selectAll: true, x: Math.round(rect[0] + rect[2] / 2), y: Math.round(rect[1] + rect[3] / 2), text: String(st.value) });
    const back = await tool('computer_use_uia', { ...sel, action: 'get' });
    const seen = verified(back) ? String(back.element?.value ?? '') : null;
    if (seen !== null && seen === String(st.value)) return { status: 'passed', dispatched: true, via: 'uia rect paste + uia read-back', resolvedName: found.element.name, pasteOutcome: p.outcome || p.error || null };
    return { status: 'failed', dispatched: p.dispatched === true || p.ok === true, via: 'uia rect paste', error: p.error || null,
      failedChecks: [`field "${found.element.name}" reads back ${JSON.stringify(seen)}, expected ${JSON.stringify(String(st.value))}`] };
  }

  // Real keyboard entry into one live element (select-all + paste at its rect), then the value is
  // read back from that element through UIA.
  async function keyboardSet(win, el, value) {
    const p = await tool('computer_use_act', { title: win.title, ...pidOf(win), action: 'paste', selectAll: true,
      x: Math.round(el.rect[0] + el.rect[2] / 2), y: Math.round(el.rect[1] + el.rect[3] / 2), text: String(value) });
    if (p.dispatched !== true && p.ok !== true) return { status: 'failed', dispatched: false, error: p.error || p.outcome, failedChecks: ['paste dispatched'] };
    const back = await tool('computer_use_uia', { title: win.title, ...pidOf(win), action: 'get', name: el.name, type: el.type });
    const seen = verified(back) ? String(back.element?.value ?? '') : null;
    return seen === String(value) ? { status: 'passed', dispatched: true, via: 'keyboard paste + uia read-back' }
      : { status: 'failed', dispatched: true, via: 'keyboard paste', failedChecks: [`field "${el.name}" reads back ${JSON.stringify(seen)}, expected ${JSON.stringify(String(value))}`] };
  }

  async function uiaInvoke(S, st) {
    const win = await targetWindow(S, st);
    const found = await resolveLive(win, st.target);
    if (!found.element) return { status: 'failed', dispatched: false, error: found.error, candidates: found.candidates, failedChecks: ['selector resolves to a real element'] };
    return fromTool(await tool('computer_use_uia', { title: win.title, ...pidOf(win), action: 'invoke', name: found.element.name, type: found.element.type, within: st.target.within || '' }),
      { resolvedName: found.element.name, how: found.how });
  }

  // Name Box goto (spreadsheet frames that expose it: the Edit under "Formula Tool Bar"):
  // pre-read -> setfield at the live rect -> the step post-condition re-reads it (defaultPost).
  async function nameBoxGoto(S, want) {
    const pre = await tool('computer_use_uia', { title: S.title, ...pidOf(S), action: 'get', type: 'Edit', within: 'Formula Tool Bar' });
    if (!verified(pre) || !pre.element) return { status: 'failed', dispatched: false, error: 'Name Box not readable via UIA: ' + (pre.error || pre.outcome), failedChecks: ['Name Box exists in the live tree'] };
    if (String(pre.element.value ?? '').toUpperCase() === want) return { status: 'passed', dispatched: false, alreadyAtTarget: true };
    const rect = pre.element.rect;
    if (!Array.isArray(rect) || rect[2] <= 0) return { status: 'failed', dispatched: false, error: 'Name Box has no rect', failedChecks: ['Name Box has a rect'] };
    return fromTool(await tool('computer_use_act', { title: S.title, ...pidOf(S), action: 'setfield', x: Math.round(rect[0] + rect[2] / 2), y: Math.round(rect[1] + rect[3] / 2), text: want, commit: 'enter' }), { via: 'Name Box setfield' });
  }

  async function fillDownUia(S, st) {
    const range = `${String(st.from).toUpperCase()}:${String(st.to).toUpperCase()}`;
    const g = await nameBoxGoto(S, range);
    if (g.status !== 'passed') return g;
    const back = await checkOne(S, { namebox: range });
    if (!back.every(c => c.passed)) return { status: 'failed', dispatched: true, failedChecks: back.filter(c => !c.passed).map(c => c.name) };
    return fromTool(await tool('computer_use_act', { title: S.title, ...pidOf(S), action: 'hotkey', vk: 68, modifiers: { ctrl: true } }), { via: 'range select + Ctrl+D' });
  }

  async function waitDialog(S, tries = 30) {
    for (let k = 0; k < tries; k++) { await sleep(200); const d = await modalOf(S, { includePopup: true }); if (d) return d; }
    return null;
  }

  // Save/export through the app's own dialogs, every control resolved from the live tree: open
  // the dialog (save: Ctrl+Shift+S; export: the window's real export-to-PDF control), set the
  // file type (when offered) and name, commit, then resolve follow-up dialogs through their
  // contracts. The rung finishing proves nothing by itself: the end-state contract decides.
  async function saveViaDialog(S, st, kind) {
    const fmt = String(st.format || String(st.path).split('.').pop()).toLowerCase();
    let open;
    if (kind === 'save') open = await tool('computer_use_act', { title: S.title, ...pidOf(S), action: 'hotkey', vk: 83, modifiers: { ctrl: true, shift: true } });
    else {
      const live = await liveElements({ title: S.title, pid: S.pid }, 1500);
      if (live.error) return { status: 'failed', dispatched: false, error: live.error, failedChecks: ['window tree readable'] };
      const buttons = live.elements.filter(e => ['Button', 'MenuItem', 'SplitButton'].includes(e.type) && /export/i.test(e.name) && /pdf/i.test(e.name));
      const control = buttons.find(e => /direct/i.test(e.name)) || buttons[0];
      if (!control) return { status: 'failed', dispatched: false, error: 'no export-to-PDF control in the live tree', failedChecks: ['export control exists in the live tree'] };
      open = await tool('computer_use_uia', { title: S.title, ...pidOf(S), action: 'invoke', name: control.name, type: control.type });
    }
    // Post-condition of "open": a dialog now blocks the frame (input landing alone proves nothing).
    let dialog = await waitDialog(S);
    if (!dialog) return { status: 'failed', dispatched: open.dispatched === true || open.ok === true, error: 'no dialog appeared (' + (open.error || open.outcome) + ')', failedChecks: ['a file dialog opened'] };
    let committed = false;
    for (let round = 0; round < 2 && !committed; round++) {
      const read = await dialogControls(dialog);
      if (read.error) return { status: 'failed', dispatched: true, error: read.error, failedChecks: ['dialog controls readable'] };
      const contract = procedures.recognizeDialog(read.controls);
      if (contract?.id === 'export-options') {
        await tool('computer_use_uia', { title: dialog.title, ...pidOf(dialog), action: 'invoke', name: contract.commit(read.controls), type: 'Button' });
        dialog = await waitDialog(S);
        if (!dialog) return { status: 'failed', dispatched: true, error: 'no file dialog after the export options', failedChecks: ['a file dialog opened'] };
        continue;
      }
      if (contract?.id !== 'file-dialog') {
        const cancel = read.controls.buttons.find(b => /^cancel$/i.test(b));
        if (cancel) await tool('computer_use_uia', { title: dialog.title, ...pidOf(dialog), action: 'invoke', name: cancel, type: 'Button' });
        return { status: 'failed', dispatched: true, error: `dialog "${dialog.title}" is not a file dialog by its real controls ${JSON.stringify(read.controls.buttons)}`, failedChecks: ['a file dialog opened'] };
      }
      // File type first (a type change may rewrite the name): the live list item for the format
      // (cu-procedures FILE_TYPE_ITEMS). Its selection is proven by the end-state contract (the
      // file must read back in that format), not assumed.
      const typeName = procedures.fileTypeItem(fmt, read.elements.filter(e => e.type === 'ListItem').map(e => e.name));
      const typeItem = typeName ? { name: typeName } : null;
      const typed = typeItem ? await tool('computer_use_uia', { title: dialog.title, ...pidOf(dialog), action: 'invoke', name: typeItem.name, type: 'ListItem' }) : null;
      // The name is entered as real keyboard input (select-all + paste at the live rect of the
      // inner Edit) and read back from that Edit. UIA SetValue on the file-name box is NOT used:
      // on the Windows file dialog it changes what UIA reads while the dialog keeps saving under
      // its default name (bench smoke-l8-2/3: "L8-result.xlsx" read back, "sales.xlsx" written).
      const field = read.elements.find(e => e.type === 'Edit' && procedures.normName(e.name) === 'file name' && Array.isArray(e.rect) && e.rect[2] > 0)
        || read.elements.find(e => e.type === 'ComboBox' && procedures.normName(e.name) === 'file name' && Array.isArray(e.rect) && e.rect[2] > 0);
      if (!field) return { status: 'failed', dispatched: true, error: 'file dialog has no file-name field', failedChecks: ['file-name field exists'] };
      const set = await keyboardSet(dialog, field, st.path);
      if (set.status !== 'passed') {
        const cancel = contract.dismiss(read.controls);
        if (cancel) await tool('computer_use_uia', { title: dialog.title, ...pidOf(dialog), action: 'invoke', name: cancel, type: 'Button' });
        return { ...set, dispatched: true, via: 'file dialog name field', typeItem: typeItem?.name || null };
      }
      const c = await tool('computer_use_uia', { title: dialog.title, ...pidOf(dialog), action: 'invoke', name: contract.commit(read.controls), type: 'Button' });
      log({ kind: 'plan-save-dialog', dialog: dialog.title, typeItem: typeItem?.name || null, typeSelected: typed ? typed.ok === true : null, name: set.via, commit: c.ok === true || c.outcome });
      committed = true;
    }
    if (!committed) return { status: 'failed', dispatched: true, error: 'file dialog not committed', failedChecks: ['file dialog committed'] };
    // Follow-up dialogs (format keep, replace confirmation): contracts only, bounded rounds. The
    // file dialog itself must close first; if it stays it refused the name/type - reported, never
    // "dismissed" as if it were an unrelated dialog.
    const fileDialogHwnd = dialog.hwnd;
    const handled = [];
    for (let round = 0; round < PLAN_LIMITS.dialogRounds; round++) {
      let cur = null;
      for (let k = 0; k < 15; k++) { await sleep(200); cur = await modalOf(S, { includePopup: true }); if (!cur || cur.hwnd !== fileDialogHwnd) break; }
      if (cur && cur.hwnd === fileDialogHwnd) {
        const read = await dialogControls(cur);
        const cancel = read.controls ? procedures.recognizeDialog(read.controls)?.dismiss?.(read.controls) : null;
        if (cancel) await tool('computer_use_uia', { title: cur.title, ...pidOf(cur), action: 'invoke', name: cancel, type: 'Button' });
        return { status: 'failed', dispatched: true, error: `file dialog "${cur.title}" stayed open after commit (name or type refused); cancelled`, failedChecks: ['file dialog accepted the name'], dialogs: handled };
      }
      const m = await handleModal(S, [{ id: 'keep-format', mode: 'commit' }, { id: 'replace-existing', mode: st.overwrite === false ? 'dismiss' : 'commit' }], fmt, cur);
      if (m.none) break;
      if (!m.handled) return { status: 'failed', dispatched: true, error: m.failInfo, failedChecks: ['follow-up dialog resolved by its contract'], dialogs: handled };
      handled.push({ dialog: m.dialog, contract: m.contract, action: m.action, button: m.button });
    }
    // Writing can lag the dialog closing: wait (bounded) before the contract reads the file.
    for (let k = 0; k < 25; k++) { if (procedures.checkSavedFile({ path: st.path, format: fmt, sinceMs: S.startedAt }).ok) break; await sleep(200); }
    return { status: 'passed', dispatched: true, via: kind === 'save' ? 'save dialog' : 'export dialog', dialogs: handled, note: 'rung finished; the end-state contract decides' };
  }

  async function cliConvert(S, st) {
    const source = st.source || S.lastSaved;
    if (!source) return { status: 'unavailable', reason: 'no saved source document in this plan (converting the on-disk file would drop unsaved edits)' };
    const r = await tool('computer_use_convert', { title: S.title, ...pidOf(S), input: source, output: st.path, format: String(st.format || 'pdf') });
    if (/^(CONVERTER_UNAVAILABLE|CONVERT_NOT_CONFIGURED)/.test(String(r.error || ''))) return { status: 'unavailable', reason: r.error };
    return fromTool(r, { source });
  }

  // ---------- vision rung (always present) ----------
  async function visionRung(S, st) {
    const shot = await tool('computer_use_observe', { target: 'window', title: S.title, ...pidOf(S), capture: true });
    const capture = shot.capture ? { path: shot.capture.path, width: shot.capture.width, height: shot.capture.height } : null;
    if (!verified(shot)) return { status: 'failed', dispatched: false, error: 'capture failed: ' + (shot.error || shot.outcome), failedChecks: ['window capture taken'] };
    if (!model) return { status: 'handed-back', dispatched: false, capture, reason: 'no plan model in this session: the capture is handed back to the caller for a vision decision' };
    const image = visionCapable() ? shot.__damarComputerUseImage : null;
    const win = (shot.windows || []).find(w => w.title === S.title);
    const prompt = `Window "${win?.title || ''}" rect ${JSON.stringify(win?.rect || null)}. Step to perform: ${JSON.stringify(st).slice(0, 600)}`;
    const reply = await ask1(S, [
      { role: 'system', content: 'You ground ONE desktop step visually. Reply with ONLY a JSON object: either {"act": <computer_use_act arguments: action plus absolute screen x/y, and text/vk/modifiers when needed>} or {"giveUp": "<why>"}. Coordinates must lie inside the window rect.' },
      { role: 'user', content: image ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: image } }]
        : prompt + '\n(No image input is verified for this model: only the window geometry above is known. Give up unless it alone determines the point.)' },
    ], 400);
    const j = parseJsonObject(reply);
    if (!j || !j.act || typeof j.act !== 'object') return { status: 'failed', dispatched: false, capture, imageSent: !!image, error: 'vision model gave no act: ' + String(j?.giveUp || reply || 'no reply').slice(0, 160), failedChecks: ['vision rung produced an act'] };
    return fromTool(await tool('computer_use_act', { ...j.act, title: S.title, ...pidOf(S) }), { capture, imageSent: !!image, act: j.act });
  }

  async function ask1(S, messages, maxTokens) {
    S.model.calls++;
    try {
      const r = await model.complete({ messages, maxTokens });
      S.model.promptTokens += Number(r?.usage?.prompt_tokens || 0); S.model.completionTokens += Number(r?.usage?.completion_tokens || 0);
      return String(r?.text || '');
    } catch (e) { log({ kind: 'plan-model-error', error: String(e?.message || e).slice(0, 160) }); return ''; }
  }

  // ---------- bounded small-context repair ----------
  async function repair(S, item, rec) {
    const per = S.repairs.perStep.get(item.origin) || 0;
    const limited = !model ? 'no plan model in this session' : S.repairs.used >= REPAIR_LIMITS.perPlan ? `plan repair limit ${REPAIR_LIMITS.perPlan} reached`
      : per >= REPAIR_LIMITS.perStep ? `step repair limit ${REPAIR_LIMITS.perStep} reached` : null;
    if (limited) { rec.repair = { attempted: false, reason: limited }; return null; }
    S.repairs.used++; S.repairs.perStep.set(item.origin, per + 1);
    // Re-grounding: a fresh observation of the live state, never the plan-time picture.
    const o = await observeWindow(S);
    const m = o.modal?.blocked ? o.modal.blocking : o.modal?.popup?.holdsForeground ? o.modal.popup : null;
    const win = m ? { title: m.title, pid: m.pid } : { title: S.title, pid: S.pid };
    const live = await liveElements(win, 500);
    const controls = live.elements ? live.elements.filter(e => e.name && ['Button', 'Edit', 'ComboBox', 'ListItem', 'MenuItem', 'CheckBox', 'RadioButton', 'TabItem', 'Spinner'].includes(e.type))
      .slice(0, 120).map(e => `${e.type}:${e.name}${e.value != null && e.value !== '' ? '=' + String(e.value).slice(0, 40) : ''}`) : [];
    const shot = await tool('computer_use_observe', { target: 'window', title: win.title, ...pidOf(win), capture: true });
    const image = visionCapable() ? shot.__damarComputerUseImage : null;
    const packet = { failedStep: item.st, failInfo: rec.failInfo, failedChecks: rec.failedChecks,
      attempts: rec.attempts.map(a => ({ rung: a.rung, status: a.status, error: a.error || a.reason || null, ...(a.candidates ? { realNames: a.candidates } : {}) })),
      window: S.title, blockingDialog: m ? m.title : null, liveControls: controls, goal: S.context?.goal ? String(S.context.goal).slice(0, 1200) : undefined };
    const text = 'A plan step failed. Using ONLY control names that appear in liveControls/realNames (real UI Automation names), reply with ONLY {"steps":[...]} (1-'
      + REPAIR_LIMITS.stepsPerRepair + ' replacement steps) or {"giveUp":"<why>"}.\n' + STEP_VOCABULARY + '\n' + JSON.stringify(packet);
    const reply = await ask1(S, [{ role: 'system', content: 'You repair one failed step of a desktop plan. Be minimal; use only real control names.' },
      { role: 'user', content: image ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: image } }] : text }], 1200);
    const j = parseJsonObject(reply);
    const steps = Array.isArray(j?.steps) ? j.steps.slice(0, REPAIR_LIMITS.stepsPerRepair).filter(x => x && typeof x === 'object') : [];
    rec.repair = { attempted: true, n: S.repairs.used, steps: steps.length, giveUp: j?.giveUp ? String(j.giveUp).slice(0, 200) : null, imageSent: !!image, packetChars: text.length };
    log({ kind: 'plan-repair', step: item.origin, ...rec.repair, replacement: steps });
    // An explicit empty list (no giveUp) means "this step is not needed"; anything else is a failed repair.
    return steps.length ? steps : Array.isArray(j?.steps) && !j.steps.length && !j.giveUp ? [] : null;
  }

  // ---------- guarded chunk ----------
  async function runChunk(S, st, rec) {
    const inner = Array.isArray(st.chunk) ? st.chunk : [];
    const posts = Array.isArray(st.post) ? st.post : [];
    if (!inner.length || inner.length > PLAN_LIMITS.chunkSteps) { rec.failInfo = `a chunk needs 1-${PLAN_LIMITS.chunkSteps} steps`; rec.failedChecks = ['chunk size within bounds']; return rec; }
    if (!strongPost(posts)) {
      rec.failInfo = 'a chunk needs a post-condition that reads real state (uia/namebox/file/appmodel/window)'; rec.failedChecks = ['chunk post-condition reads real state']; return rec;
    }
    const m = await handleModal(S, Array.isArray(st.expect) ? st.expect : [], null);
    if (!m.handled && !m.none) { rec.failInfo = m.failInfo; rec.failedChecks = ['no dialog blocks the window']; return rec; }
    rec.chunk = { acts: [], individuallyVerified: false, verifiedBy: 'chunk post-condition' };
    for (const sub of inner) {
      let args = null;
      if (sub?.do === 'key') args = keyArgs(sub.keys);
      else if (sub?.do === 'type' && typeof sub.text === 'string') args = { action: 'type', text: sub.text + (sub.enter === false ? '' : '\n') };
      else if (sub?.do === 'act' && sub.args && typeof sub.args === 'object') args = { ...sub.args };
      else if (sub?.do === 'wait') { await sleep(Math.min(Number(sub.ms) || 0, 5000)); continue; }
      if (!args) { rec.failInfo = 'chunk steps are key/type/act/wait only: ' + JSON.stringify(sub).slice(0, 120); rec.failedChecks = ['chunk step in vocabulary']; return rec; }
      const r = await tool('computer_use_act', { ...args, title: S.title, ...pidOf(S), verify: 'deferred' });
      rec.chunk.acts.push({ action: args.action, dispatched: r.dispatched === true, ok: r.ok === true, outcome: r.outcome || null, error: r.error || null });
      if (r.dispatched !== true) { rec.failInfo = 'chunk act was not dispatched: ' + (r.error || r.outcome); rec.failedChecks = ['every chunk act dispatched']; return rec; }
    }
    const post = await checkAll(S, posts);
    rec.post = post.checks;
    if (!post.ok) { rec.failInfo = 'chunk post-condition failed'; rec.failedChecks = post.checks.filter(c => !c.passed).map(c => c.name); return rec; }
    rec.verdict = 'PASS'; rec.grounding = 'chunk';
    return rec;
  }

  return { run };
}

module.exports = { createPlanRunner, REPAIR_LIMITS, PLAN_LIMITS, RUNGS, STEP_VOCABULARY, keyArgs, parseJsonObject };
