'use strict';
// Pure (Electron-free) host policy for DAMAR Presence, so the security flags and the IPC allowlist are testable.
const path = require('node:path');

// Window: transparent, frameless, isolated renderer. Full/home Presence is a normal window
// (alwaysOnTop: false); alwaysOnTop is enabled only while in Orb/Notch standby mode (WS6).
function alwaysOnTopForStandby(standby) {
  return Boolean(standby);
}

// Window geometry & z-order state machine synchronization (BRIEF-NOTCH5 Bagian C):
//   - 'full': full workArea, alwaysOnTop: false (full Presence MUST NEVER be always-on-top)
//   - 'collapsed-orb': shrunk center-orb window (never full-screen 2560x1392), alwaysOnTop: false
//   - 'standby-orb': shrunk bottom-center Siri standby orb + toast footprint, alwaysOnTop: true
//   - 'notch': shrunk top-center Notch + shadow + wake-strip footprint, alwaysOnTop: true
const SURFACE_MODES = Object.freeze(['full', 'collapsed-orb', 'standby-orb', 'notch']);
function computeWindowGeometryForSurface({ mode, workArea }) {
  const m = SURFACE_MODES.includes(mode) ? mode : 'full';
  const wa = workArea && Number.isFinite(workArea.width) && Number.isFinite(workArea.height)
    ? { x: Math.round(workArea.x || 0), y: Math.round(workArea.y || 0), width: Math.max(320, Math.round(workArea.width)), height: Math.max(240, Math.round(workArea.height)) }
    : { x: 0, y: 0, width: 1280, height: 800 };
  if (m === 'notch') {
    const width = Math.min(wa.width, 700);
    const height = Math.min(wa.height, 340);
    const x = Math.round(wa.x + (wa.width - width) / 2);
    const y = wa.y;
    return { mode: m, bounds: { x, y, width, height }, alwaysOnTop: true, standby: true, focusable: false };
  }
  if (m === 'standby-orb') {
    const width = Math.min(wa.width, 480);
    const height = Math.min(wa.height, 180);
    const x = Math.round(wa.x + (wa.width - width) / 2);
    const y = Math.round(wa.y + wa.height - height);
    return { mode: m, bounds: { x, y, width, height }, alwaysOnTop: true, standby: true, focusable: false };
  }
  if (m === 'collapsed-orb') {
    const width = Math.min(wa.width, 640);
    const height = Math.min(wa.height, 420);
    const x = Math.round(wa.x + (wa.width - width) / 2);
    const y = Math.round(wa.y + (wa.height - height) / 2);
    return { mode: m, bounds: { x, y, width, height }, alwaysOnTop: false, standby: false, focusable: true };
  }
  return { mode: 'full', bounds: { x: wa.x, y: wa.y, width: wa.width, height: wa.height }, alwaysOnTop: false, standby: false, focusable: true };
}

// Click-through safety (BRIEF-NOTCH5 Bagian A): when the renderer asks for click-through (Notch hidden /
// standby empty space), the main process MUST NOT silently un-ignore the window on normal pointer hover or
// on a click initiated inside the top-center zone (e.g. clicking another window's maximize button underneath).
// Only an external drag gesture that began outside the top zone and enters it with the mouse button held down
// may un-ignore / arm drop reception.
function shouldUnignoreForFileDrag({ rendererIgnore, inTopZone, mouseButtonDown, dragStartedOutsideTopZone }) {
  return Boolean(rendererIgnore && inTopZone && mouseButtonDown && dragStartedOutsideTopZone);
}

function windowOptions({ bounds, icon, show = true }) {
  return {
    ...bounds, show, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: true, minimizable: true, maximizable: true, alwaysOnTop: false, skipTaskbar: false,
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false,
      navigateOnDragDrop: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      // The hidden self-test window must not get Chromium's background timer throttling (it would stretch the
      // 620 ms morph to seconds); the shown product window is never throttled while visible anyway.
      ...(show ? {} : { backgroundThrottling: false }),
    },
  };
}

// Renderer -> main IPC channels (everything else is ignored). Preload exposes exactly these.
const CHANNELS = Object.freeze({
  invoke: ['damar-runtime-request', 'damar-navigate-surface', 'launch-damar-cli', 'damar-presence-get', 'damar-ensure-core', 'permission-decision', 'damar-onboarding-save', 'damar-onboarding-connect', 'damar-onboarding-chat', 'damar-voice-synthesize', 'damar-voice-transcribe', 'damar-council-action', 'damar-pick-folder'],
  send: ['set-ignore-mouse', 'set-standby-mode', 'sync-window-state', 'window-control', 'log-mode-transition'],
  // main -> renderer
  events: ['play-outro-before-close', 'window-restored', 'toggle-standby-orb', 'enter-standby', 'request-window-state-sync', 'damar-presence'],
});

// The Owner page's read models (prototype main.js:39-43 allowlist), now answered from the cached Core projection.
// Conversation is brokered separately by main.cjs to Core's agent turns; every other mutation the page could
// ask for is refused: notifications have no Core dismiss route, and permission decisions need Owner auth in
// CLI/Control. Presence never approves anything.
const UI_READS = Object.freeze({ '/api/ui/presence/state': 'presence', '/api/ui/approvals': 'approvals', '/api/ui/missions': 'missions', '/api/ui/notifications': 'notifications', '/api/ui/presence/providers': 'providers', '/api/ui/presence/matadewa': 'matadewa', '/api/ui/presence/cyber': 'cyber', '/api/ui/presence/otomasi': 'otomasi', '/api/ui/presence/missions': 'missionsLive' });
function uiResponse(request, projection) {
  const method = String(request?.method || 'GET').toUpperCase(), route = String(request?.path || '');
  const fail = (kind, status, message) => ({ ok: false, error: { kind, status, message } });
  if (method !== 'GET' || !Object.hasOwn(UI_READS, route)) {
    // Conversation routes never reach this policy: main.cjs brokers them to Core's agent turns
    // (core-presence.chat) before uiResponse is consulted.
    if (method === 'POST' && /^\/api\/ui\/notifications\/[A-Za-z0-9_-]+\/dismiss$/.test(route)) return fail('NOT_AVAILABLE', 409, 'Dismiss notifications in DAMAR Control.');
    return fail('NOT_ALLOWED', 403, 'Runtime operation is not allowed.');
  }
  if (!projection || projection.status === 'NOT_CONNECTED') return fail('UNAVAILABLE', 503, projection?.reason || 'DAMAR Core is not reachable.');
  // UNKNOWN (data late / not yet checked) is served honestly with null fields;
  // it must never be flattened into an offline failure.
  return { ok: true, status: 200, data: { success: true, data: projection[UI_READS[route]] ?? null,
    coreState: projection.coreState || (projection.status === 'CONNECTED' ? 'online' : 'unknown'),
    checkedAt: projection.checkedAt || null, sourceMeta: projection.sourceMeta || null } };
}

// Microphone gate: only the presence window, only 'media' with audio-only types, only when the Owner opted in via
// Core (presence.voiceEnabled === true). Everything else (camera, screen, notifications, geolocation...) is denied.
function micAllowed({ voiceEnabled, permission, mediaTypes, ownWindow }) {
  return voiceEnabled === true && ownWindow === true && permission === 'media' && Array.isArray(mediaTypes) && mediaTypes.length > 0 && mediaTypes.every(t => t === 'audio');
}

module.exports = { windowOptions, alwaysOnTopForStandby, computeWindowGeometryForSurface, shouldUnignoreForFileDrag, SURFACE_MODES, CHANNELS, UI_READS, uiResponse, micAllowed };
