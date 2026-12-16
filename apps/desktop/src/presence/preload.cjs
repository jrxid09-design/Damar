'use strict';
// Sandboxed preload (prototype preload.js shape). Only fixed channels; no Node, no Core URL, no credential.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = new Set(['play-outro-before-close', 'window-restored', 'toggle-standby-orb', 'enter-standby', 'request-window-state-sync']);
const ALLOWED_SURFACE_MODES = new Set(['full', 'collapsed-orb', 'standby-orb', 'notch']);
contextBridge.exposeInMainWorld('damarDesktop', Object.freeze({
  setIgnoreMouse: ignore => ipcRenderer.send('set-ignore-mouse', Boolean(ignore)),
  setStandbyMode: standby => ipcRenderer.send('set-standby-mode', Boolean(standby)),
  setWindowState: state => {
    const mode = typeof state === 'string' ? state : String(state?.mode || '');
    if (!ALLOWED_SURFACE_MODES.has(mode)) return;
    ipcRenderer.send('sync-window-state', {
      mode,
      notchState: typeof state?.notchState === 'string' ? state.notchState.slice(0, 24) : undefined,
      focusHeld: Boolean(state?.focusHeld),
    });
  },
  setFocusable: focusable => ipcRenderer.send('set-focusable', Boolean(focusable)),
  logModeTransition: entry => {
    if (!entry || typeof entry !== 'object') return;
    ipcRenderer.send('log-mode-transition', {
      ok: Boolean(entry.ok),
      action: typeof entry.action === 'string' ? entry.action.slice(0, 48) : 'unknown',
      from: typeof entry.from === 'string' ? entry.from.slice(0, 32) : null,
      to: typeof entry.to === 'string' ? entry.to.slice(0, 32) : null,
      reason: typeof entry.reason === 'string' ? entry.reason.slice(0, 96) : null,
      source: typeof entry.source === 'string' ? entry.source.slice(0, 64) : null,
      detail: typeof entry.detail === 'string' ? entry.detail.slice(0, 240) : null,
      voiceActive: typeof entry.voiceActive === 'boolean' ? entry.voiceActive : undefined,
      notchEnabled: typeof entry.notchEnabled === 'boolean' ? entry.notchEnabled : undefined,
      orbPhaseDone: typeof entry.orbPhaseDone === 'boolean' ? entry.orbPhaseDone : undefined,
    });
  },
  windowControl: action => ipcRenderer.send('window-control', String(action)),
  navigateSurface: surface => ipcRenderer.invoke('damar-navigate-surface', String(surface)),
  launchCli: () => ipcRenderer.invoke('launch-damar-cli'),
  // The body is allowlisted like every other channel: only the conversation
  // fields the main broker accepts may cross (the read-only era forwarded no
  // body at all, which silently starved Presence chat of its text).
  runtimeRequest: request => {
    const path = String(request?.path || '');
    let body;
    if (request?.body && typeof request.body === 'object') {
      if (path === '/api/ui/presence/cyber-actions') {
        try {
          const serialized = JSON.stringify(request.body);
          body = serialized.length <= 240000 ? JSON.parse(serialized) : undefined;
        } catch { body = undefined; }
      } else {
        body = {
          text: typeof request.body.text === 'string' ? request.body.text.slice(0, 8000) : undefined,
          channel: typeof request.body.channel === 'string' ? request.body.channel.slice(0, 40) : undefined,
        };
      }
    }
    return ipcRenderer.invoke('damar-runtime-request', {
      path, method: String(request?.method || 'GET'), body,
    });
  },
  getPresence: () => ipcRenderer.invoke('damar-presence-get'),
  // Ask main to ensure DAMAR Core is running via the supervisor when Presence cannot reconnect.
  ensureCore: () => ipcRenderer.invoke('damar-ensure-core'),
  // The Notch 3D stage's model bytes: one fixed asset read in main; the renderer cannot fetch (by design).
  getNotchModel: () => ipcRenderer.invoke('damar-notch-model'),
  // Names the currently pending permission + a decision; main validates it and authenticates as Owner.
  decidePermission: request => ipcRenderer.invoke('permission-decision', { permissionId: String(request?.permissionId || ''), decision: String(request?.decision || '') }),
  // Pandawa Council actions (start discussion, case trigger, proposal/project ACC) & native folder picker.
  councilAction: request => ipcRenderer.invoke('damar-council-action', {
    action: String(request?.action || '').slice(0, 64),
    payload: request?.payload && typeof request.payload === 'object' ? request.payload : {},
  }),
  pickFolder: opts => ipcRenderer.invoke('damar-pick-folder', {
    title: typeof opts?.title === 'string' ? opts.title.slice(0, 120) : undefined,
  }),
  // Now-playing controls from the notch media pill; main validates the action against the SMTC allowlist.
  mediaControl: action => ipcRenderer.invoke('damar-media-control', { action: String(action || '') }),
  // Local Supertonic TTS synthesis through Core (Owner-authenticated in main; BRIEF-VOICE3 per-turn M1..M5 audit & recovery).
  synthesizeVoice: request => ipcRenderer.invoke('damar-voice-synthesize', {
    text: typeof request === 'string' ? request.slice(0, 2000) : String(request?.text || '').slice(0, 2000),
    voice: typeof request?.voice === 'string' ? request.voice.slice(0, 32) : undefined,
    pitchSemitones: typeof request?.pitchSemitones === 'number' ? request.pitchSemitones : undefined,
    style: typeof request?.style === 'string' ? request.style.slice(0, 16) : undefined,
    steps: Number.isInteger(request?.steps) && request.steps >= 3 && request.steps <= 8 ? request.steps : undefined,
    turnId: typeof request?.turnId === 'string' && request.turnId.trim() ? request.turnId.trim().slice(0, 80) : undefined,
    chunkIndex: Number.isInteger(request?.chunkIndex) && request.chunkIndex >= 0 ? request.chunkIndex : undefined,
    recover: request?.recover === true ? true : undefined,
    surface: typeof request?.surface === 'string' && request.surface.trim() ? request.surface.trim().slice(0, 32) : undefined,
  }),
  // Local whisper.cpp STT through Core (OE-19 & BRIEF-VOICE): base64 PCM16 WAV + language/prompt or probe flag.
  transcribeVoice: request => ipcRenderer.invoke('damar-voice-transcribe', request?.probe === true
    ? { probe: true }
    : {
      wavBase64: typeof request?.wavBase64 === 'string' ? request.wavBase64.slice(0, 8 * 1024 * 1024) : '',
      language: ['id', 'en', 'auto'].includes(request?.language) ? request.language : 'id',
      prompt: typeof request?.prompt === 'string' && request.prompt.trim() ? request.prompt.trim().slice(0, 240) : undefined,
    }),
  // Notch file drop: resolves the page's File objects to real paths here
  // (the documented Electron pattern); main validates and reads them.
  dropFiles: files => {
    const out = [];
    for (const f of Array.from(files || []).slice(0, 5)) {
      try { const p = webUtils.getPathForFile(f); if (p) out.push({ path: p, name: String(f.name || ''), size: Number(f.size) || 0 }); } catch {}
    }
    return ipcRenderer.invoke('damar-drop-files', out);
  },
  // Dedicated drop window (standby / orb): the island arms it, then main
  // forwards its hover state and the processed drop result back here.
  setDropArm: armed => ipcRenderer.send('set-drop-arm', Boolean(armed)),
  onDropHover: listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, on) => listener(Boolean(on));
    ipcRenderer.on('damar-drop-hover', wrapped);
    return () => ipcRenderer.removeListener('damar-drop-hover', wrapped);
  },
  onDropResult: listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, res) => listener(res);
    ipcRenderer.on('damar-drop-result', wrapped);
    return () => ipcRenderer.removeListener('damar-drop-result', wrapped);
  },
  onDropMove: listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, pos) => listener(pos);
    ipcRenderer.on('damar-drop-move', wrapped);
    return () => ipcRenderer.removeListener('damar-drop-move', wrapped);
  },
  onDropClick: listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, pos) => listener(pos);
    ipcRenderer.on('damar-drop-click', wrapped);
    return () => ipcRenderer.removeListener('damar-drop-click', wrapped);
  },
  // First-run onboarding: only the allowlisted answer fields cross the bridge (the completion flag never does).
  saveOnboarding: values => {
    const out = {};
    if (typeof values?.displayName === 'string') out.displayName = values.displayName;
    if (typeof values?.salutation === 'string') out.salutation = values.salutation;
    if (typeof values?.voiceEnabled === 'boolean') out.voiceEnabled = values.voiceEnabled;
    if (['id', 'en'].includes(values?.language)) out.language = values.language;
    return ipcRenderer.invoke('damar-onboarding-save', out);
  },
  // Step 0 provider connect: provider id + endpoint + key go to main (and on to Core's secret store); nothing comes back but status.
  connectProvider: request => ipcRenderer.invoke('damar-onboarding-connect', { provider: String(request?.provider || 'custom'), baseUrl: String(request?.baseUrl || ''), apiKey: String(request?.apiKey || '') }),
  // Step 0 provider picker: Core's preset list, live connections and OAuth status (no secrets cross).
  providerPicker: () => ipcRenderer.invoke('damar-onboarding-picker'),
  // Step 0 OAuth (OpenRouter PKCE): main opens the authorize URL in the Owner's browser, then waits for Core to report the login.
  oauthStart: () => ipcRenderer.invoke('damar-onboarding-oauth-start'),
  oauthWait: () => ipcRenderer.invoke('damar-onboarding-oauth-wait'),
  // Branch A interview: only user/assistant turns cross; Core owns the system prompt and the model.
  onboardingChat: messages => ipcRenderer.invoke('damar-onboarding-chat', { messages: (Array.isArray(messages) ? messages : []).slice(-16).map(m => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', content: String(m?.content ?? '').slice(0, 2000) })) }),
  onPresence: listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, message) => listener(message);
    ipcRenderer.on('damar-presence', wrapped);
    return () => ipcRenderer.removeListener('damar-presence', wrapped);
  },
  on: (event, listener) => {
    if (!EVENTS.has(event) || typeof listener !== 'function') return () => {};
    const wrapped = () => listener();
    ipcRenderer.on(event, wrapped);
    return () => ipcRenderer.removeListener(event, wrapped);
  },
}));

// File objects lose their paths when they cross the context bridge, so
// the page's drop handler can never resolve them. This listener runs in
// the preload's own world on the same document, where the drop event
// carries the genuine File objects; it resolves their paths, hands the
// entries to main, and returns the processed result to the page as a
// 'damar-drop-resolved' event the island consumes.
document.addEventListener('drop', e => {
  const dt = e && e.dataTransfer;
  if (!dt || !Array.from(dt.types || []).includes('Files')) return;
  const out = [];
  for (const f of Array.from(dt.files || []).slice(0, 5)) {
    try { const p = webUtils.getPathForFile(f); if (p) out.push({ path: p, name: String(f.name || ''), size: Number(f.size) || 0 }); } catch {}
  }
  ipcRenderer.invoke('damar-drop-files', out)
    .then(res => { document.dispatchEvent(new CustomEvent('damar-drop-resolved', { detail: res })); })
    .catch(() => { document.dispatchEvent(new CustomEvent('damar-drop-resolved', { detail: { ok: false, error: 'INVOKE_FAILED' } })); });
});
