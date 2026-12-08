'use strict';
// In-memory Session 1 screen & worker-window capture engine for the 3D Foundry monitors.
// Strictly memory-only JPEG data URLs via Electron desktopCapturer (zero disk writes, zero network egress),
// gated to run ONLY while damar_project_3d.html is open and throttled to >= 4000 ms per source.
const { execFile } = require('node:child_process');
const { FOUNDRY_WORKER_DEFS } = require('./renderer/modules/module-mappers.js');

const MIN_CAPTURE_INTERVAL_MS = 4000;
const DAMAR_MAX_WIDTH = 1024;
const WORKER_MAX_WIDTH = 640;
const JPEG_QUALITY = 78;

const BROWSER_PROC_RE = /^(?:chrome|msedge|firefox|brave|opera|vivaldi|iexplore|msedgewebview2|waterfox|arc)(?:\.exe)?$/i;
const BROWSER_TITLE_SUFFIX_RE = /\s[-—–]\s(?:Google Chrome|Microsoft\u200b?\s*Edge|Mozilla Firefox|Brave|Opera|Vivaldi|Arc)\s*$/i;
const PRESENCE_WINDOW_TITLE_RE = /^DAMAR\s+(?:Super\s+AI\s+Agent|Presence)\b/i;
const DROP_TARGET_TITLE_RE = /^Damar\s+drop\s+target$/i;
const DAMAR_OWN_TITLE_RE = /^(?:DAMAR\s+(?:Super\s+AI\s+Agent|Presence|Control|Notch)\b|Damar\s+drop\s+target$|Damar\s*·\s*(?:3D\s*Kraton|Spatial Command))/i;
const SYSTEM_SKIP_TITLE_RE = /^(?:Program Manager|Windows Input Experience|MSCTFIME UI|Default IME|PopupHost|XamlExplorerHostIslandWindow)$/i;

const TERMINAL_PROC_RE = /^(?:windowsterminal|openconsole|cmd|powershell|pwsh|conhost|mintty|alacritty|wezterm(?:-gui)?|kitty|hyper|wt|wsl|bash)(?:\.exe)?$/i;
const MULTITAB_TERMINAL_PROC_RE = /^(?:windowsterminal|openconsole|wezterm(?:-gui)?|hyper|kitty|wt)(?:\.exe)?$/i;
const SHELL_CHILD_PROC_RE = /^(?:powershell|pwsh|cmd|wsl|bash|ubuntu|debian)(?:\.exe)?$/i;

// Per-worker app/title/CLI matchers anchored to FOUNDRY_WORKER_DEFS identities.
const WORKER_MATCH_RULES = Object.freeze({
  claudecode: {
    appRe: /^(?:claude[-_ ]?code|claudecode|claude)(?:\.exe)?$/i,
    titleRe: /\bclaude[-_ ]?code\b|\bclaudecode\b|(?:^|[\s✳●•\[(|—–-])claude(?:$|[\s\])|—–:-])/i,
    cliRe: /\bclaude[-_ ]?code\b|@anthropic-ai[\\/]claude-code|(?:^|[\\/\s"'])claude(?:\.exe|\.cmd|\.ps1)?(?:\s|["']|$)/i,
  },
  codex: {
    appRe: /^(?:codex|codex[-_ ]?cli)(?:\.exe)?$/i,
    titleRe: /\bcodex\b/i,
    cliRe: /@openai[\\/]codex|(?:^|[\\/\s"'])codex(?:\.exe|\.cmd|\.ps1)?(?:\s|["']|$)/i,
  },
  antigravity: {
    appRe: /^(?:antigravity|agy)(?:\.exe)?$/i,
    titleRe: /\bantigravity\b|(?:^|[\s\[(|—–-])agy(?:$|[\s\])|—–:-])/i,
    cliRe: /\bantigravity(?:-cli)?\b|(?:^|[\\/\s"'])agy(?:\.exe|\.cmd|\.ps1)?(?:\s|["']|$)/i,
  },
  opencode: {
    appRe: /^(?:open[-_ ]?code|opencode)(?:\.exe)?$/i,
    titleRe: /\bopen[-_ ]?code\b/i,
    cliRe: /\bopencode(?:-ai)?\b|(?:^|[\\/\s"'])opencode(?:\.exe|\.cmd|\.ps1)?(?:\s|["']|$)/i,
  },
  hermes: {
    appRe: /^(?:hermes|hermes[-_ ]?agent)(?:\.exe)?$/i,
    titleRe: /\bhermes\b/i,
    cliRe: /\bhermes(?:-agent)?\b|(?:^|[\\/\s"'])hermes(?:\.exe|\.cmd|\.ps1)?(?:\s|["']|$)/i,
  },
});

const HWND_PROBE_SCRIPT = [
  "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class DamarHwnd{[DllImport(\"user32.dll\")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);}';",
  "$map = @{};",
  "foreach ($s in ($env:DAMAR_HWNDS -split ',')) {",
  "  if ($s -match '^\\d+$') {",
  "    $p = [uint32]0;",
  "    [DamarHwnd]::GetWindowThreadProcessId([IntPtr][int64]$s, [ref]$p) | Out-Null;",
  "    if ($p -gt 0) { $map[$s] = [int]$p }",
  "  }",
  "}",
  "$procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object {",
  "  $c = [string]$_.CommandLine; if ($c.Length -gt 240) { $c = $c.Substring(0, 240) };",
  "  @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; cmd = $c }",
  "});",
  "@{ hwndPids = $map; procs = $procs } | ConvertTo-Json -Depth 4 -Compress",
].join(' ');

function clipLabel(str, max = 56) {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

function emptyWorkersMap() {
  const out = {};
  for (const def of FOUNDRY_WORKER_DEFS) out[def.id] = null;
  return out;
}

function parseWindowHwnd(sourceId) {
  const m = /^window:(\d+):/.exec(String(sourceId || ''));
  return m ? m[1] : null;
}

function hasVisibleAlpha(thumb) {
  if (!thumb || typeof thumb.toBitmap !== 'function') return true;
  try {
    const bmp = thumb.toBitmap();
    if (!Buffer.isBuffer(bmp) || bmp.length < 4) return false;
    const totalPixels = Math.floor(bmp.length / 4);
    const step = Math.max(1, Math.floor(totalPixels / 256));
    let hasOpaque = false;
    let hasLuma = false;
    for (let p = 0; p < totalPixels; p += step) {
      const idx = p * 4;
      if (bmp[idx + 3] > 0) {
        hasOpaque = true;
        if ((bmp[idx] | bmp[idx + 1] | bmp[idx + 2]) > 0) return true;
      }
    }
    return hasOpaque && hasLuma;
  } catch {
    return true;
  }
}

function encodeThumbnailJpeg(thumb, maxWidth, quality = JPEG_QUALITY) {
  if (!thumb || typeof thumb.isEmpty !== 'function' || thumb.isEmpty()) return null;
  let size = thumb.getSize();
  if (!size || !(size.width >= 32 && size.height >= 32)) return null;
  if (!hasVisibleAlpha(thumb)) return null;
  let img = thumb;
  if (size.width > maxWidth) {
    img = img.resize({ width: maxWidth });
    size = img.getSize();
  }
  if (!size || !(size.width > 0 && size.height > 0)) return null;
  const jpegBuf = img.toJPEG(quality);
  if (!Buffer.isBuffer(jpegBuf) || jpegBuf.length < 4) return null;
  return {
    dataUrl: 'data:image/jpeg;base64,' + jpegBuf.toString('base64'),
    width: size.width,
    height: size.height,
  };
}

function createDefaultWindowMetaProbe() {
  let cache = { at: 0, key: '', value: { hwndPids: {}, procs: [] } };
  return function probeWindowMeta(hwnds, nowMs = Date.now()) {
    if (process.platform !== 'win32') return Promise.resolve({ hwndPids: {}, procs: [] });
    const valid = Array.from(new Set((hwnds || []).map(String).filter(h => /^\d{1,14}$/.test(h)))).slice(0, 48);
    if (!valid.length) return Promise.resolve({ hwndPids: {}, procs: [] });
    const key = valid.slice().sort().join(',');
    if (cache.key === key && nowMs - cache.at < 15000) return Promise.resolve(cache.value);
    return new Promise(resolve => {
      try {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', HWND_PROBE_SCRIPT],
          {
            windowsHide: true,
            timeout: 2200,
            maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env, DAMAR_HWNDS: valid.join(',') },
          },
          (err, stdout) => {
            if (err) {
              resolve({ hwndPids: {}, procs: [] });
              return;
            }
            try {
              const line = String(stdout || '').trim().split(/\r?\n/).pop() || '{}';
              const parsed = JSON.parse(line);
              const val = {
                hwndPids: parsed && typeof parsed.hwndPids === 'object' && parsed.hwndPids ? parsed.hwndPids : {},
                procs: Array.isArray(parsed?.procs) ? parsed.procs : [],
              };
              cache = { at: Date.now(), key, value: val };
              resolve(val);
            } catch {
              resolve({ hwndPids: {}, procs: [] });
            }
          }
        );
      } catch {
        resolve({ hwndPids: {}, procs: [] });
      }
    });
  };
}

function inspectWindowProcessTree(rootPid, procByPid, childrenByPpid) {
  const rootProc = procByPid.get(rootPid) || null;
  if (!rootProc) return null;
  const processName = String(rootProc.name || '').trim();
  const directChildren = childrenByPpid.get(rootPid) || [];
  const shellTabsCount = directChildren.filter(c => SHELL_CHILD_PROC_RE.test(String(c.name || ''))).length;

  const descendants = [];
  const visited = new Set([rootPid]);
  const queue = [...directChildren];
  while (queue.length > 0 && descendants.length < 64) {
    const cur = queue.shift();
    if (!cur || visited.has(cur.pid)) continue;
    visited.add(cur.pid);
    descendants.push(cur);
    const kids = childrenByPpid.get(cur.pid) || [];
    for (const k of kids) {
      if (!visited.has(k.pid)) queue.push(k);
    }
  }

  const matchedCliWorkers = [];
  for (const def of FOUNDRY_WORKER_DEFS) {
    const rule = WORKER_MATCH_RULES[def.id];
    const hit = descendants.some(p => {
      const pName = String(p.name || '');
      const pCmd = String(p.cmd || '');
      return (rule && (rule.appRe.test(pName) || rule.cliRe.test(pName) || rule.cliRe.test(pCmd))) || def.matchRe.test(pName);
    });
    if (hit) matchedCliWorkers.push(def.id);
  }

  return {
    pid: rootPid,
    processName,
    isBrowser: BROWSER_PROC_RE.test(processName),
    isTerminal: TERMINAL_PROC_RE.test(processName),
    isMultiTabTerminal: MULTITAB_TERMINAL_PROC_RE.test(processName),
    shellTabsCount,
    matchedCliWorkers,
  };
}

function matchWorkerCandidates(windowSources, windowMeta, excludeSet, mcpSessions = []) {
  const hwndPids = windowMeta?.hwndPids || {};
  const rawProcs = Array.isArray(windowMeta?.procs) ? windowMeta.procs : [];
  const procByPid = new Map();
  const childrenByPpid = new Map();
  for (const p of rawProcs) {
    const pid = Number(p?.pid);
    const ppid = Number(p?.ppid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    procByPid.set(pid, p);
    if (Number.isInteger(ppid) && ppid > 0) {
      let arr = childrenByPpid.get(ppid);
      if (!arr) { arr = []; childrenByPpid.set(ppid, arr); }
      arr.push(p);
    }
  }

  const candidates = [];
  for (const src of windowSources) {
    if (!src || !String(src.id || '').startsWith('window:')) continue;
    if (excludeSet.has(String(src.id))) continue;
    const title = String(src.name || '').trim();
    if (DAMAR_OWN_TITLE_RE.test(title) || SYSTEM_SKIP_TITLE_RE.test(title)) continue;
    if (BROWSER_TITLE_SUFFIX_RE.test(title)) continue;

    const hwnd = parseWindowHwnd(src.id);
    const pidRaw = hwnd ? (hwndPids[hwnd] ?? hwndPids[Number(hwnd)]) : null;
    const pid = Number(pidRaw);
    const tree = Number.isInteger(pid) && pid > 0 ? inspectWindowProcessTree(pid, procByPid, childrenByPpid) : null;
    if (tree && tree.isBrowser) continue;

    candidates.push({ src, title, tree });
  }

  // Score each (workerDef, candidate) pair honestly; assign each window to at most one worker.
  const scored = [];
  for (const def of FOUNDRY_WORKER_DEFS) {
    const rule = WORKER_MATCH_RULES[def.id];
    const workerSessions = (Array.isArray(mcpSessions) ? mcpSessions : []).filter(s =>
      s && s.state !== 'disconnected' && def.matchRe.test(`${s.harness || ''} ${s.clientName || ''} ${s.sessionId || ''}`)
    );

    for (const cand of candidates) {
      const { title, tree } = cand;
      const procBase = tree ? tree.processName.replace(/\.exe$/i, '') : '';
      let score = 0;
      let matchedBy = null;
      let label = null;

      // 1. Dedicated worker application process (non-terminal)
      if (tree && !tree.isTerminal && ((rule && rule.appRe.test(tree.processName)) || def.matchRe.test(procBase))) {
        score = 100;
        matchedBy = 'app-name';
        label = title ? `${def.name} · ${clipLabel(title, 44)}` : `${def.name} (${procBase})`;
      } else {
        // Check unambiguous title match across workers
        const titleMatchesThis = Boolean(title) && ((rule && rule.titleRe.test(title)) || def.matchRe.test(title));
        const otherTitleMatches = titleMatchesThis
          ? FOUNDRY_WORKER_DEFS.filter(other => {
              if (other.id === def.id) return false;
              const oRule = WORKER_MATCH_RULES[other.id];
              return (oRule && oRule.titleRe.test(title)) || other.matchRe.test(title);
            }).length
          : 0;

        if (titleMatchesThis && otherTitleMatches === 0) {
          if (tree && tree.isTerminal) {
            score = 85;
            matchedBy = 'terminal-title';
            label = `${def.name} (Terminal) · ${clipLabel(title, 40)}`;
          } else {
            score = 90;
            matchedBy = 'window-title';
            label = `${def.name} · ${clipLabel(title, 44)}`;
          }
        } else if (tree && tree.isTerminal) {
          // 3. Terminal window matched via live Core MCP session clientName in active title
          const sessionTitleHit = Boolean(title) && workerSessions.some(s => {
            const cn = String(s.clientName || '').trim();
            return cn.length >= 4 && !/^worker mcp$/i.test(cn) && title.toLowerCase().includes(cn.toLowerCase());
          });
          if (sessionTitleHit) {
            score = 80;
            matchedBy = 'terminal-title';
            label = `${def.name} (Terminal) · ${clipLabel(title, 40)}`;
          } else if (tree.matchedCliWorkers.length === 1 && tree.matchedCliWorkers[0] === def.id) {
            // 4. Single-worker CLI terminal process tree — ONLY when unambiguous!
            // Multi-tab terminals (e.g. WindowsTerminal with >1 shell tab and a generic title) are rejected
            // because we cannot know if the worker's tab is the currently visible tab.
            const ambiguousMultiTab = tree.isMultiTabTerminal && tree.shellTabsCount > 1;
            if (!ambiguousMultiTab) {
              score = 70;
              matchedBy = 'terminal-session';
              label = `${def.name} (Terminal) · ${clipLabel(title || procBase, 40)}`;
            }
          }
        }
      }

      if (score > 0) {
        scored.push({ workerId: def.id, cand, score, matchedBy, label });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const usedWindowIds = new Set();
  const assigned = new Map();
  for (const item of scored) {
    if (assigned.has(item.workerId)) continue;
    const wid = String(item.cand.src.id);
    if (usedWindowIds.has(wid)) continue;
    usedWindowIds.add(wid);
    assigned.set(item.workerId, item);
  }
  return assigned;
}

function matchPresenceWindow(windowSources, windowMeta, presenceInfo = null, dropExcludeIds = new Set()) {
  const hwndPids = windowMeta?.hwndPids || {};
  const rawProcs = Array.isArray(windowMeta?.procs) ? windowMeta.procs : [];
  const procByPid = new Map();
  for (const p of rawProcs) {
    const pid = Number(p?.pid);
    if (Number.isInteger(pid) && pid > 0) procByPid.set(pid, p);
  }

  const wantId = presenceInfo?.sourceId ? String(presenceInfo.sourceId) : null;
  const wantHwnd = wantId ? parseWindowHwnd(wantId) : null;
  const wantPidRaw = Number(presenceInfo?.pid);
  const wantPid = Number.isInteger(wantPidRaw) && wantPidRaw > 0 ? wantPidRaw : null;

  const scored = [];
  for (const src of Array.isArray(windowSources) ? windowSources : []) {
    if (!src || !String(src.id || '').startsWith('window:')) continue;
    const srcId = String(src.id);
    const title = String(src.name || '').trim();
    if (DROP_TARGET_TITLE_RE.test(title) || SYSTEM_SKIP_TITLE_RE.test(title)) continue;
    if (BROWSER_TITLE_SUFFIX_RE.test(title)) continue;
    if (dropExcludeIds.has(srcId) && !PRESENCE_WINDOW_TITLE_RE.test(title) && (!wantId || srcId !== wantId)) continue;

    const hwnd = parseWindowHwnd(srcId);
    const pid = Number(hwnd ? (hwndPids[hwnd] ?? hwndPids[Number(hwnd)]) : 0);
    const proc = Number.isInteger(pid) && pid > 0 ? procByPid.get(pid) : null;
    if (proc && BROWSER_PROC_RE.test(String(proc.name || ''))) continue;

    let score = 0;
    let matchedBy = null;
    if ((wantId && srcId === wantId) || (wantHwnd && hwnd && hwnd === wantHwnd)) {
      score = 100;
      matchedBy = 'source-id';
    } else if (PRESENCE_WINDOW_TITLE_RE.test(title)) {
      score = wantPid && pid === wantPid ? 96 : 90;
      matchedBy = wantPid && pid === wantPid ? 'owner-pid+title' : 'window-title';
    } else if (wantPid && pid === wantPid && !/\bControl\b|\bNotch\b/i.test(title)) {
      score = 88;
      matchedBy = 'owner-pid';
    }

    if (score > 0) {
      scored.push({ src, title, score, matchedBy });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored[0] || null;
}

function createFoundryScreenCapturer({
  desktopCapturer,
  probeWindowMeta = createDefaultWindowMetaProbe(),
  isFoundryOpen = () => false,
  getPresenceWindowInfo = () => null,
  capturePresenceWindow = null,
  getExcludeSourceIds = () => [],
  getTargetDisplayId = () => null,
  getMcpSessions = () => [],
  now = () => Date.now(),
} = {}) {
  const sourceCache = new Map(); // sourceKey -> { checkedAt: number, frame: object|null }
  let inFlight = null;

  function clearCache() {
    sourceCache.clear();
  }

  async function capture(opts = {}) {
    const nowMs = now();
    if (!isFoundryOpen()) {
      clearCache();
      return {
        available: true,
        active: false,
        blockedReason: null,
        sampledAt: nowMs,
        damar: null,
        workers: emptyWorkersMap(),
      };
    }

    if (!desktopCapturer || typeof desktopCapturer.getSources !== 'function') {
      return {
        available: false,
        active: true,
        blockedReason: 'desktopCapturer tidak tersedia pada proses Electron ini.',
        sampledAt: nowMs,
        damar: null,
        workers: emptyWorkersMap(),
      };
    }

    const allKeys = ['damar', ...FOUNDRY_WORKER_DEFS.map(d => d.id)];
    const requestedKeys = Array.isArray(opts?.sources) && opts.sources.length > 0
      ? allKeys.filter(k => opts.sources.includes(k))
      : allKeys;

    const anyDue = requestedKeys.some(k => {
      const entry = sourceCache.get(k);
      return !entry || (nowMs - entry.checkedAt) >= MIN_CAPTURE_INTERVAL_MS;
    });

    if (!anyDue) {
      const workers = emptyWorkersMap();
      for (const def of FOUNDRY_WORKER_DEFS) {
        workers[def.id] = sourceCache.get(def.id)?.frame || null;
      }
      return {
        available: true,
        active: true,
        blockedReason: null,
        sampledAt: nowMs,
        damar: sourceCache.get('damar')?.frame || null,
        workers,
      };
    }

    if (inFlight) return inFlight;

    inFlight = (async () => {
      const capturedAt = now();
      let sources;
      try {
        sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: DAMAR_MAX_WIDTH, height: DAMAR_MAX_WIDTH },
          fetchWindowIcons: false,
        });
      } catch (err) {
        return {
          available: false,
          active: true,
          blockedReason: String(err?.message || err || 'DESKTOP_CAPTURER_DENIED'),
          sampledAt: capturedAt,
          damar: null,
          workers: emptyWorkersMap(),
        };
      }

      const list = Array.isArray(sources) ? sources : [];
      const screenSources = list.filter(s => s && String(s.id || '').startsWith('screen:'));
      const windowSources = list.filter(s => s && String(s.id || '').startsWith('window:'));

      const damarPrev = sourceCache.get('damar');
      const damarDue = !damarPrev || (capturedAt - damarPrev.checkedAt) >= MIN_CAPTURE_INTERVAL_MS;
      const dueWorkerIds = FOUNDRY_WORKER_DEFS.map(d => d.id).filter(id => {
        const prev = sourceCache.get(id);
        return !prev || (capturedAt - prev.checkedAt) >= MIN_CAPTURE_INTERVAL_MS;
      });

      const needWindowMeta = (damarDue || dueWorkerIds.length > 0) && windowSources.length > 0;
      const hwnds = needWindowMeta ? windowSources.map(s => parseWindowHwnd(s.id)).filter(Boolean) : [];
      const windowMeta = hwnds.length > 0
        ? await Promise.resolve(probeWindowMeta(hwnds, capturedAt)).catch(() => ({ hwndPids: {}, procs: [] }))
        : { hwndPids: {}, procs: [] };
      const excludeSet = new Set((getExcludeSourceIds() || []).filter(Boolean).map(String));

      // 1. Update 'damar' monitor source if due (>= 4s)
      // Honest priority order (Temuan 2): (1) Presence window -> (2) Full Desktop screen -> (3) null (Terminal fallback)
      if (damarDue) {
        let damarFrame = null;
        const presenceInfo = typeof getPresenceWindowInfo === 'function' ? getPresenceWindowInfo() : null;
        const dropOnlyExclude = new Set([...excludeSet].filter(id => !presenceInfo?.sourceId || id !== String(presenceInfo.sourceId)));
        const matchedPresence = matchPresenceWindow(windowSources, windowMeta, presenceInfo, dropOnlyExclude);

        if (matchedPresence && matchedPresence.src.thumbnail) {
          const encoded = encodeThumbnailJpeg(matchedPresence.src.thumbnail, DAMAR_MAX_WIDTH);
          if (encoded) {
            const winTitle = clipLabel(matchedPresence.title || presenceInfo?.title || 'DAMAR Presence', 42);
            damarFrame = {
              sourceId: 'damar',
              sourceKind: 'presence',
              sourceType: 'window',
              matchedBy: matchedPresence.matchedBy,
              label: `Presence · ${winTitle}`,
              windowTitle: winTitle,
              dataUrl: encoded.dataUrl,
              width: encoded.width,
              height: encoded.height,
              capturedAt,
            };
          }
        }

        // Layered transparent BrowserWindow support on Windows when desktopCapturer omits/blanks WS_EX_LAYERED alpha
        if (!damarFrame && typeof capturePresenceWindow === 'function') {
          const directImg = await Promise.resolve(capturePresenceWindow()).catch(() => null);
          const directEncoded = directImg ? encodeThumbnailJpeg(directImg, DAMAR_MAX_WIDTH) : null;
          if (directEncoded) {
            const winTitle = clipLabel(presenceInfo?.title || matchedPresence?.title || 'DAMAR Presence', 42);
            damarFrame = {
              sourceId: 'damar',
              sourceKind: 'presence',
              sourceType: 'window',
              matchedBy: 'browser-window',
              label: `Presence · ${winTitle}`,
              windowTitle: winTitle,
              dataUrl: directEncoded.dataUrl,
              width: directEncoded.width,
              height: directEncoded.height,
              capturedAt,
            };
          }
        }

        // Fallback (2): Full Desktop screen capture if Presence window genuinely could not be captured
        if (!damarFrame) {
          const wantDisplayId = getTargetDisplayId();
          const pickedScreen = (wantDisplayId != null
            ? screenSources.find(s => String(s.display_id || '') === String(wantDisplayId))
            : null) || screenSources[0] || null;
          if (pickedScreen && pickedScreen.thumbnail) {
            const encoded = encodeThumbnailJpeg(pickedScreen.thumbnail, DAMAR_MAX_WIDTH);
            if (encoded) {
              const rawScreenName = clipLabel(pickedScreen.name || 'Layar Utama', 42);
              damarFrame = {
                sourceId: 'damar',
                sourceKind: 'desktop',
                sourceType: 'screen',
                matchedBy: 'display',
                label: `Desktop · ${rawScreenName}`,
                windowTitle: rawScreenName,
                dataUrl: encoded.dataUrl,
                width: encoded.width,
                height: encoded.height,
                capturedAt,
              };
            }
          }
        }

        sourceCache.set('damar', { checkedAt: capturedAt, frame: damarFrame });
      }

      // 2. Update worker window sources if any worker key is due (>= 4s) — Presence remains strictly excluded!
      if (dueWorkerIds.length > 0) {
        const mcpSessions = getMcpSessions() || [];
        const assigned = matchWorkerCandidates(windowSources, windowMeta, excludeSet, mcpSessions);

        for (const workerId of dueWorkerIds) {
          const hit = assigned.get(workerId) || null;
          let workerFrame = null;
          if (hit && hit.cand.src.thumbnail) {
            const encoded = encodeThumbnailJpeg(hit.cand.src.thumbnail, WORKER_MAX_WIDTH);
            if (encoded) {
              workerFrame = {
                sourceId: workerId,
                sourceType: 'window',
                label: hit.label,
                windowTitle: clipLabel(hit.cand.title || workerId, 60),
                appName: hit.cand.tree?.processName || null,
                matchedBy: hit.matchedBy,
                dataUrl: encoded.dataUrl,
                width: encoded.width,
                height: encoded.height,
                capturedAt,
              };
            }
          }
          sourceCache.set(workerId, { checkedAt: capturedAt, frame: workerFrame });
        }
      }

      const workers = emptyWorkersMap();
      for (const def of FOUNDRY_WORKER_DEFS) {
        workers[def.id] = sourceCache.get(def.id)?.frame || null;
      }

      return {
        available: true,
        active: true,
        blockedReason: null,
        sampledAt: capturedAt,
        damar: sourceCache.get('damar')?.frame || null,
        workers,
      };
    })().finally(() => {
      inFlight = null;
    });

    return inFlight;
  }

  return Object.freeze({
    capture,
    clearCache,
    MIN_CAPTURE_INTERVAL_MS,
    DAMAR_MAX_WIDTH,
    WORKER_MAX_WIDTH,
  });
}

module.exports = {
  createFoundryScreenCapturer,
  matchPresenceWindow,
  matchWorkerCandidates,
  encodeThumbnailJpeg,
  MIN_CAPTURE_INTERVAL_MS,
  DAMAR_MAX_WIDTH,
  WORKER_MAX_WIDTH,
};
