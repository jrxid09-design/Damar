'use strict';
// DAMAR Presence product adapter (injected after the Owner page, like the prototype's preview adapter, but with no
// demo path). Receives Core-derived state, the redacted activity feed and Core-owned presence.* config from the
// Electron main process over the allowlisted bridge; it has no network access (CSP connect-src 'none') and no
// credential. Its only mutation is naming a pending permission + decision for main to authenticate.
(() => {
  const desktop = window.damarDesktop;
  if (!desktop?.getPresence) return;
  const island = () => window.__DAMAR_ISLAND__;
  const I18N = window.DAMAR_I18N, T = (k, ...a) => (I18N ? I18N.t(k, ...a) : k);
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  let config = null, lastSeq = -1, ticker = null;

  const style = document.createElement('style');
  style.textContent = `
    @font-face { font-family: 'Cinzel'; src: url('/fonts/Cinzel-VariableFont_wght.ttf') format('truetype'); font-weight: 400 900; font-display: swap; }
    @font-face { font-family: 'Cinzel Decorative'; src: url('/fonts/CinzelDecorative-Bold.ttf') format('truetype'); font-weight: 700; font-display: swap; }
    html.damar-reduced-motion *, html.damar-reduced-motion *::before, html.damar-reduced-motion *::after {
      animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; transition-delay: 0s !important; scroll-behavior: auto !important; }
    #settingsPopover { display: none !important; }`;
  document.head.appendChild(style);

  // Reduced motion also calms canvas/WebGL (orb, particles, character): animation frames are parked, and only a short
  // burst is let through when something changes (state, resize, new activity), so every canvas shows a current static
  // frame instead of continuous motion.
  const nativeRAF = window.requestAnimationFrame.bind(window), nativeCancel = window.cancelAnimationFrame.bind(window);
  const parked = new Map(); let parkedId = 0x40000000, burstUntil = 0, reduced = false;
  window.requestAnimationFrame = cb => {
    if (!reduced || performance.now() < burstUntil) return nativeRAF(cb);
    const id = ++parkedId; parked.set(id, cb); return id;
  };
  window.cancelAnimationFrame = id => { if (!parked.delete(id)) nativeCancel(id); };
  function pulse(ms = 160) {
    burstUntil = performance.now() + ms;
    const cbs = [...parked.values()]; parked.clear();
    for (const cb of cbs) nativeRAF(cb);
  }
  ['damar-island-state', 'resize', 'damar-presence-motion-pulse'].forEach(ev => window.addEventListener(ev, () => pulse()));
  function applyMotion() {
    const was = reduced;
    reduced = config?.reducedMotion === 'on' || (config?.reducedMotion !== 'off' && media.matches);
    document.documentElement.classList.toggle('damar-reduced-motion', reduced);
    if (was && !reduced) pulse(0);
    document.body.dataset.reducedMotion = String(reduced);
  }
  media.addEventListener?.('change', applyMotion);
  window.__DAMAR_MOTION__ = Object.freeze({ parkedCount: () => parked.size, reduced: () => reduced });

  function applyConfig(next) {
    if (!next) return;
    // Retain last valid Core settings across transient settings-poll timeouts so orbToNotchSec & voiceEnabled never flap.
    if (config?.source === 'core' && next.source === 'defaults-unavailable') return;
    config = next;
    island()?.configure({ orbToNotchSec: next.orbToNotchSec, notchHideSec: next.notchHideSec, morphMs: next.morphMs, notchEnabled: next.notchEnabled, characterSoundEnabled: next.characterSoundEnabled, characterSoundVolume: next.characterSoundVolume });
    // The page's own idle timer (Presence -> standby orb) reads the same Core setting, in seconds.
    window.dispatchEvent(new CustomEvent('damar-presence-idle', { detail: { idleToOrbSec: next.idleToOrbSec } }));
    applyMotion();
    window.dispatchEvent(new CustomEvent('damar-presence-mic', { detail: next.voiceEnabled === true }));
    renderGreeting();
    document.body.dataset.presenceConfigSource = next.source || 'unknown';
  }
  // Greeting: time of day + the configured address (Core presence.salutation, falling back to presence.displayName).
  function renderGreeting() {
    const el = document.getElementById('greetingTitle'); if (!el) return;
    const name = (typeof config?.salutation === 'string' && config.salutation.trim()) || (typeof config?.displayName === 'string' ? config.displayName.trim() : '');
    el.textContent = T('greeting', new Date().getHours(), name);
  }
  let activeStepText = '';
  function renderGreetingActivity(view) {
    const a = view?.activity || {};
    const running = Boolean((Number(a.activeTurns) || 0) > 0 || (Number(a.activePandawaRuns) || 0) > 0);
    if (!running) activeStepText = '';
    const step = running ? (activeStepText || (ticker?.text && !/selesai|done|gagal|failed/i.test(ticker.text) ? ticker.text : '')) : '';
    const sub = document.getElementById('greetingSub');
    if (sub) {
      if (running && step) {
        sub.textContent = step;
        sub.removeAttribute('aria-hidden');
        sub.dataset.activitySnippet = 'running';
      } else {
        sub.innerHTML = '&nbsp;';
        sub.setAttribute('aria-hidden', 'true');
        delete sub.dataset.activitySnippet;
      }
    }
    window.dispatchEvent(new CustomEvent('damar-presence-turn-running', { detail: { running, step } }));
  }
  window.addEventListener('damar-presence-lang', renderGreeting);
  setInterval(renderGreeting, 60000);
  function tickerText(a) {
    if (!a) return null;
    if (a.kind === 'turn_start') return T('thinking') || 'Memproses…';
    if (a.kind === 'read') return T('read', a.file || a.tool);
    if (a.kind === 'edit') return T('edit', a.file || a.tool, a.added, a.removed);
    if (a.kind === 'run') return a.tool ? (T('run') + ' · ' + a.tool) : T('run');
    if (a.kind === 'shell') return T('shell');
    if (a.kind === 'final') return a.status === 'COMPLETED' ? T('done') : T('failed') + a.status;
    if (a.kind === 'alert') return a.label ? T('alert', a.label) : T('alertCount', 1);
    if (a.kind === 'discussion') return a.state === 'RUNNING' ? T('discussing', a.round, a.of) : a.state === 'COMPLETED' ? T('discussionDone') : T('discussionEnded', a.state);
    return null;
  }
  function statusFor(view) {
    if (!view || view.status !== 'CONNECTED') return T('notConnected');
    const a = view.activity || {}, parts = ['Core ' + view.lifecycle];
    if (a.pendingPermissions) parts.push(T('permissionWaiting', a.pendingPermissions));
    if (a.activeTurns) parts.push(T('turnsRunning', a.activeTurns));
    if (a.activePandawaRuns) parts.push(T('pandawaRuns', a.activePandawaRuns));
    if (parts.length === 1) parts.push(T('idle'));
    const recent = ticker && Date.now() - ticker.shownAt < 15000 ? ticker.text : null;
    return recent ? recent + ' · ' + parts.join(' · ') : parts.join(' · ');
  }
  let lastView = null, disconnectedCount = 0, lastEnsureCoreAt = 0, disconnectWatchTimer = null;
  function maybeWakeCore() {
    if (typeof desktop.ensureCore !== 'function') return;
    const nowMs = Date.now();
    if (disconnectedCount >= 3 && nowMs - lastEnsureCoreAt >= 15000) {
      lastEnsureCoreAt = nowMs;
      desktop.ensureCore().catch(() => {});
    }
  }
  function syncDisconnectWatch(connected) {
    if (connected) {
      if (disconnectWatchTimer) { clearInterval(disconnectWatchTimer); disconnectWatchTimer = null; }
      return;
    }
    if (!disconnectWatchTimer) {
      disconnectWatchTimer = setInterval(() => {
        if (lastView?.status === 'CONNECTED') { syncDisconnectWatch(true); return; }
        disconnectedCount += 1;
        maybeWakeCore();
      }, 5000);
    }
  }
  function applyState(view) {
    if (!view) return;
    const wasDisconnected = lastView ? lastView.status !== 'CONNECTED' : disconnectedCount > 0;
    lastView = view;
    if (view.status !== 'CONNECTED') {
      disconnectedCount += 1;
      maybeWakeCore();
      syncDisconnectWatch(false);
    } else {
      disconnectedCount = 0;
      syncDisconnectWatch(true);
      if (wasDisconnected) window.dispatchEvent(new CustomEvent('damar-core-reconnected'));
    }
    for (const a of view.activity?.events || []) {
      if (a.seq <= lastSeq) continue;
      lastSeq = a.seq;
      const text = tickerText(a);
      if (text) {
        ticker = { text, shownAt: Date.now() };
        if (a.kind === 'final') activeStepText = '';
        else activeStepText = text;
      }
      window.dispatchEvent(new CustomEvent('damar-presence-activity', { detail: a }));
    }
    renderGreetingActivity(view);
    window.dispatchEvent(new CustomEvent('damar-presence-status', { detail: statusFor(view) }));
    window.dispatchEvent(new CustomEvent('damar-presence-attention', { detail: { pendingPermissions: view.activity?.pendingPermissions || 0, permission: view.permission || null, approvalHistory: view.approvalHistory || [] } }));
    window.dispatchEvent(new CustomEvent('damar-presence-sessions', { detail: view.sessionPills || [] }));
    window.dispatchEvent(new CustomEvent('damar-presence-workers', { detail: view.workers || [] }));
    window.dispatchEvent(new CustomEvent('damar-presence-media', { detail: view.media || null }));
    window.dispatchEvent(new CustomEvent('damar-presence-provider', { detail: view.provider || null }));
    window.dispatchEvent(new CustomEvent('damar-presence-behavior', { detail: { pcActivity: view.pcActivity || null } }));
    if (view.lang) I18N?.setLang(view.lang);
    try {
      if (typeof canonicalAdapter !== 'undefined') canonicalAdapter.refresh().then(() => {
        if (typeof currentWorkspace !== 'undefined' && currentWorkspace && typeof renderWorkspaceContent === 'function') renderWorkspaceContent(currentWorkspace);
      });
    } catch {}
    pulse();
  }
  window.addEventListener('damar-presence-lang', () => window.dispatchEvent(new CustomEvent('damar-presence-status', { detail: statusFor(lastView) })));

  // Owner: no settings UI in Presence/Notch, and (2026-11-27) no settings gear in the header either: it
  // duplicated the Control button (both opened the Dashboard). The gear element is removed from the page;
  // Control is the single configuration entry point. The prototype's settings panel stays in the DOM (the
  // page's own code references it) but hidden.

  // No simulated Computer Use in the product: the prototype's scripted walkthrough is replaced by a truthful notice.
  if (typeof window.startComputerUseMode === 'function') {
    window.startComputerUseMode = () => { try { presentTruthUnavailable(T('cuNotice')); } catch {} };
  }

  // Local Supertonic TTS playback via Core + WebAudio AnalyserNode orb reactivity + per-chunk streaming (OE-14, OE-20, BRIEF-VOICE3).
  // BRIEF-VOICE3: Windows speechSynthesis is STRICTLY FORBIDDEN from speaking in place of Damar.
  // If Supertonic synthesis fails, attempt Supertonic recovery once; if recovery still fails, withhold speech and report diagnostic cause honestly.
  let voiceRunSeq = 0, activeSession = null, activeSource = null, voiceAnalyser = null, voiceFreq = null, voiceTime = null, voiceRaf = 0;

  function translateSpeech(raw) {
    const s = String(raw ?? '');
    return I18N?.lang() === 'en' ? (I18N.PAGE_EN[s] || s) : s;
  }
  function normalizeSpeechText(raw, alreadyDisplay) {
    let s = translateSpeech(raw);
    if (!alreadyDisplay) {
      if (typeof window.capsuleDisplayText === 'function') s = window.capsuleDisplayText(s);
      s = s.replace(/\[.*?\]/g, ' ');
    }
    return s.replace(/[\u2022\u2260]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function fnv1aHex(bytes) {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }
  function base64ToWavBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function getAudioGraph() {
    const ctx = typeof ensureAudioCtx === 'function' ? ensureAudioCtx() : new (window.AudioContext || window.webkitAudioContext)();
    if (!voiceAnalyser || voiceAnalyser.context !== ctx) {
      voiceAnalyser = ctx.createAnalyser();
      voiceAnalyser.fftSize = 256;
      voiceAnalyser.smoothingTimeConstant = 0.62;
      voiceAnalyser.connect(ctx.destination);
      voiceFreq = new Uint8Array(voiceAnalyser.frequencyBinCount);
      voiceTime = new Uint8Array(voiceAnalyser.fftSize);
    }
    return { ctx, analyser: voiceAnalyser };
  }
  function clearVoiceOutputLevel() {
    window.__DAMAR_VOICE_OUTPUT_LEVEL__ = { active: false, amp: 0, bands: [0, 0, 0, 0], rms: 0, at: performance.now() };
  }
  clearVoiceOutputLevel();
  function stopVoiceLoop() {
    if (voiceRaf) { nativeCancel(voiceRaf); voiceRaf = 0; }
    clearVoiceOutputLevel();
  }
  function startVoiceLoop(session) {
    if (voiceRaf) { nativeCancel(voiceRaf); voiceRaf = 0; }
    const step = () => {
      if (!activeSession || activeSession.runId !== session.runId || !activeSource || !voiceAnalyser) { voiceRaf = 0; clearVoiceOutputLevel(); return; }
      try {
        voiceAnalyser.getByteTimeDomainData(voiceTime);
        voiceAnalyser.getByteFrequencyData(voiceFreq);
        let sq = 0;
        for (let i = 0; i < voiceTime.length; i++) { const d = (voiceTime[i] - 128) / 128; sq += d * d; }
        const rms = Math.sqrt(sq / voiceTime.length);
        const amp = Math.min(1.0, Math.max(0, (rms - 0.0022) * 4.5));
        const bands = amp > 0.004
          ? [(voiceFreq[2] || 0) / 255, (voiceFreq[6] || 0) / 255, (voiceFreq[12] || 0) / 255, (voiceFreq[20] || 0) / 255]
          : [0, 0, 0, 0];
        window.__DAMAR_VOICE_OUTPUT_LEVEL__ = {
          active: true,
          amp,
          bands,
          rms: Math.round(rms * 10000) / 10000,
          at: performance.now(),
        };
        session.peakAmp = Math.max(session.peakAmp, amp);
        if (amp > 0.004) session.nonZeroFrames++;
        if (!session.waveSamples) session.waveSamples = [];
        if (session.waveSamples.length < 64 && (session.nonZeroFrames % 2 === 1 || amp > 0.05)) {
          session.waveSamples.push(Math.round(amp * 1000) / 1000);
        }
        if (typeof voiceAmp !== 'undefined') voiceAmp = Math.max(voiceAmp * 0.6, amp);
        if (typeof targetVoiceAmp !== 'undefined') targetVoiceAmp = amp;
        if (amp > 0.26 && typeof pulseWave !== 'undefined' && pulseWave < 0.45) pulseWave = 0.85;
        if (typeof sBands !== 'undefined' && Array.isArray(sBands)) {
          sBands[0] = bands[0];
          sBands[1] = bands[1];
          sBands[2] = bands[2];
          sBands[3] = bands[3];
        }
        if (typeof targetSiriSpectrumAmp !== 'undefined') targetSiriSpectrumAmp = amp;
      } catch {}
      voiceRaf = nativeRAF(step);
    };
    voiceRaf = nativeRAF(step);
  }
  function stopCoreSpeech() {
    voiceRunSeq++;
    stopVoiceLoop();
    if (activeSource) {
      const s = activeSource; activeSource = null;
      try { s.onended = null; s.stop(0); } catch {}
      try { s.disconnect(); } catch {}
    }
    if (activeSession) {
      const prev = activeSession; activeSession = null;
      prev.cancelled = true;
      prev.endedAt = performance.now();
      prev.endedAtIso = new Date().toISOString();
      const snap = prev.telemetry();
      window.__DAMAR_VOICE_LAST__ = snap;
      prev.resolve?.(snap);
    }
    if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch {} }
    if (typeof damarIsSpeaking !== 'undefined') damarIsSpeaking = false;
    if (typeof targetVoiceAmp !== 'undefined') targetVoiceAmp = 0.0;
    if (typeof targetSiriSpectrumAmp !== 'undefined') targetSiriSpectrumAmp = 0.0;
    if (!(typeof turnInFlight !== 'undefined' && turnInFlight) && !window.__DAMAR_MIC_ACTIVE__ && !(typeof voiceTranscribing !== 'undefined' && voiceTranscribing)) {
      const isl = island();
      if (isl?.isVoiceActive?.()) {
        try { isl.voiceEnd({ source: 'stopCoreSpeech' }); } catch (err) {
          try { console.warn('[DAMAR_MODE_TRANSITION_FAILED]', JSON.stringify({ action: 'voiceEnd', reason: 'EXCEPTION', detail: String(err?.message || err), source: 'stopCoreSpeech' })); } catch {}
        }
      }
    }
  }

  function splitFinalChunks(text, unchunked) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    if (unchunked || clean.length <= 28) return [clean];
    const out = [];
    let rem = clean;
    while (rem.length > 0) {
      const isFirst = out.length === 0;
      const maxCap = isFirst ? 34 : 115;
      const minPunct = isFirst ? 8 : 28;
      const minComma = isFirst ? 14 : 42;
      if (rem.length <= maxCap + (isFirst ? 4 : 18)) {
        if (isFirst) {
          const earlySent = /[.!?;:\n]+\s+(?=\S)/.exec(rem);
          if (earlySent && (earlySent.index + earlySent[0].trimEnd().length) >= minPunct && (rem.length - (earlySent.index + earlySent[0].length)) >= 12) {
            const cutEnd = earlySent.index + earlySent[0].trimEnd().length;
            out.push(rem.slice(0, cutEnd).trim());
            rem = rem.slice(earlySent.index + earlySent[0].length).trim();
            continue;
          }
        }
        out.push(rem);
        break;
      }
      let cutIdx = -1, nextStart = -1;
      const sentRe = /[.!?;:\n]+\s+(?=\S)/g;
      let m;
      while ((m = sentRe.exec(rem)) !== null) {
        const endPos = m.index + m[0].trimEnd().length;
        if (endPos < minPunct) continue;
        if (endPos <= maxCap + (isFirst ? 8 : 20)) {
          cutIdx = endPos;
          nextStart = m.index + m[0].length;
          if (isFirst) break;
        } else {
          break;
        }
      }
      if (cutIdx < 0) {
        const commaRe = /,\s+(?=\S)/g;
        while ((m = commaRe.exec(rem)) !== null) {
          const endPos = m.index + 1;
          if (endPos < minComma) continue;
          if (endPos <= maxCap + 6) {
            cutIdx = endPos;
            nextStart = m.index + m[0].length;
            if (isFirst) break;
          } else {
            break;
          }
        }
      }
      if (cutIdx < 0) {
        const sp = rem.lastIndexOf(' ', maxCap);
        if (sp >= minPunct) {
          cutIdx = sp;
          nextStart = sp + 1;
        } else {
          const fwd = rem.indexOf(' ', maxCap);
          if (fwd > 0) { cutIdx = fwd; nextStart = fwd + 1; }
          else { out.push(rem); break; }
        }
      }
      const piece = rem.slice(0, cutIdx).trim();
      if (piece) out.push(piece);
      rem = rem.slice(nextStart).trim();
    }
    return out;
  }

  // Incremental sentence slicer on normalized streaming deltas: extracts completed sentences/clauses
  // followed by whitespace + next token, keeping Chunk 0 short (~8-40 chars) for sub-second first-audio start.
  function takeReadyStreamingSlices(fullNormalized, consumedChars, hasFirstChunk) {
    const rem = fullNormalized.slice(consumedChars);
    const minNeeded = hasFirstChunk ? 28 : 8;
    if (rem.length < minNeeded + 2) return { slices: [], nextConsumed: consumedChars };
    const slices = [];
    let offset = 0, firstDone = hasFirstChunk;
    while (offset < rem.length) {
      const sub = rem.slice(offset);
      const minCut = firstDone ? 28 : 8;
      if (sub.length < minCut + 2) break;
      let cut = -1;
      const sentRe = /[.!?;:\n]+\s+(?=\S)/g;
      let m;
      while ((m = sentRe.exec(sub)) !== null) {
        const endIdx = m.index + m[0].trimEnd().length;
        if (endIdx >= minCut) { cut = endIdx; break; }
      }
      if (cut < 0 && !firstDone) {
        const commaRe = /,\s+(?=\S)/g;
        while ((m = commaRe.exec(sub)) !== null) {
          const endIdx = m.index + 1;
          if (endIdx >= 14) { cut = endIdx; break; }
        }
      }
      const forceAt = firstDone ? 115 : 42;
      if (cut < 0 && sub.length >= forceAt) {
        const sp = sub.lastIndexOf(' ', forceAt - 4);
        if (sp >= minCut) cut = sp;
      }
      if (cut < 0) break;
      const chunkText = sub.slice(0, cut).trim();
      let wsAfter = cut;
      while (wsAfter < sub.length && /\s/.test(sub[wsAfter])) wsAfter++;
      if (!chunkText) break;
      slices.push(chunkText);
      firstDone = true;
      offset += wsAfter;
    }
    return { slices, nextConsumed: consumedChars + offset };
  }

  function createSpeechSession(opts = {}) {
    const runId = ++voiceRunSeq;
    let resolveDone;
    const donePromise = new Promise(res => { resolveDone = res; });
    const session = {
      runId,
      opts,
      t0: typeof opts.t0 === 'number' ? opts.t0 : performance.now(),
      t0At: opts.t0At || new Date().toISOString(),
      t1: typeof opts.t1 === 'number' ? opts.t1 : null,
      t2: typeof opts.t2 === 'number' ? opts.t2 : null,
      tTtsStart: null,
      ttsStartAt: null,
      t3: null,
      firstAudioAt: null,
      endedAt: null,
      endedAtIso: null,
      engine: 'pending',
      voice: null,
      synthesisSource: null,
      turnId: typeof opts.turnId === 'string' && opts.turnId.trim() ? opts.turnId.trim() : (window.__DAMAR_ACTIVE_TURN_ID__ || null),
      surface: typeof opts.surface === 'string' && opts.surface.trim() ? opts.surface.trim() : 'presence',
      pitchSemitones: null,
      style: null,
      error: null,
      peakAmp: 0,
      nonZeroFrames: 0,
      consumedChars: 0,
      spokenNormPrefix: '',
      queue: [],
      inFlightSynth: 0,
      playCursor: 0,
      playingNow: false,
      finalized: false,
      cancelled: false,
      fallbackUsed: false,
      speechHeld: false,
      recoveryAttempted: false,
      recovered: false,
      resolve: resolveDone,
      donePromise,
      telemetry() {
        return {
          runId: session.runId,
          turnId: session.turnId,
          surface: session.surface,
          engine: session.engine,
          voice: session.voice,
          synthesisSource: session.synthesisSource,
          pitchSemitones: session.pitchSemitones,
          style: session.style,
          error: session.error,
          cancelled: session.cancelled,
          speechHeld: session.speechHeld,
          fallbackUsed: false,
          recoveryAttempted: session.recoveryAttempted,
          recovered: session.recovered,
          chunkCount: session.queue.length,
          totalWavBytes: session.queue.reduce((n, c) => n + (c.wavBytes || 0), 0),
          firstWavHash: session.queue[0]?.wavHash || null,
          firstSynthMs: session.queue[0]?.synthMs ?? null,
          firstIpcMs: session.queue[0]?.ipcMs ?? null,
          peakAmp: Math.round(session.peakAmp * 1000) / 1000,
          nonZeroFrames: session.nonZeroFrames,
          t0: session.t0,
          t0At: session.t0At,
          t1: session.t1,
          t2: session.t2,
          tTtsStart: session.tTtsStart,
          ttsStartAt: session.ttsStartAt,
          t3: session.t3,
          firstAudioAt: session.firstAudioAt,
          endedAt: session.endedAt,
          endedAtIso: session.endedAtIso,
          t1_firstDeltaMs: session.t1 != null ? Math.round(session.t1 - session.t0) : null,
          t2_textDoneMs: session.t2 != null ? Math.round(session.t2 - session.t0) : null,
          ttsStartMs: session.tTtsStart != null ? Math.round(session.tTtsStart - session.t0) : null,
          t3_voiceStartMs: session.t3 != null ? Math.round(session.t3 - session.t0) : null,
          totalDoneMs: session.endedAt != null ? Math.round(session.endedAt - session.t0) : null,
          voiceAfterTextDoneMs: session.t3 != null && session.t2 != null ? Math.round(session.t3 - session.t2) : null,
          chunks: session.queue.map(c => ({ idx: c.idx, chars: c.text.length, steps: c.steps, retryCount: c.retryCount || 0, synthMs: c.synthMs, fxMs: c.fxMs, ipcMs: c.ipcMs, durationMs: c.durationMs, wavBytes: c.wavBytes, wavHash: c.wavHash })),
        };
      },
    };
    activeSession = session;
    try { const { ctx } = getAudioGraph(); if (ctx.state === 'suspended') ctx.resume().catch(() => {}); } catch {}
    window.__DAMAR_VOICE_LAST__ = session.telemetry();
    return session;
  }

  function finishSessionIfComplete(session) {
    if (session.cancelled || activeSession?.runId !== session.runId) return;
    if (!session.finalized || session.playingNow || session.playCursor < session.queue.length) return;
    stopVoiceLoop();
    session.endedAt = performance.now();
    session.endedAtIso = new Date().toISOString();
    if (typeof damarIsSpeaking !== 'undefined') damarIsSpeaking = false;
    if (typeof targetVoiceAmp !== 'undefined') targetVoiceAmp = 0.0;
    if (typeof targetSiriSpectrumAmp !== 'undefined') targetSiriSpectrumAmp = 0.0;
    if (typeof damarState !== 'undefined' && damarState === 'EXECUTING' && typeof setDamarState === 'function') setDamarState('IDLE');
    if (typeof resetIdleTimer === 'function') resetIdleTimer();
    if (!window.__DAMAR_MIC_ACTIVE__ && island()?.isVoiceActive?.()) {
      try { island().voiceEnd(); } catch {}
    }
    const snap = session.telemetry();
    window.__DAMAR_VOICE_LAST__ = snap;
    try {
      window.dispatchEvent(new CustomEvent('damar-voice-event', {
        detail: {
          kind: 'tts',
          ok: true,
          turnId: snap.turnId || null,
          engine: snap.engine || 'supertonic-3',
          preset: snap.voice || null,
          synthesisSource: snap.synthesisSource || null,
          speechHeld: false,
          fallbackUsed: false,
          recovered: snap.recovered === true,
          peakAmp: snap.peakAmp,
          durationMs: snap.totalDoneMs,
          waveform: Array.isArray(session.waveSamples) ? session.waveSamples.slice(0, 64) : [],
          at: Date.now(),
        },
      }));
    } catch {}
    activeSession = null;
    session.resolve?.(snap);
  }

  function formatSupertonicSource(voice) {
    const m = /^(?:supertonic-)?(M[1-5])$/i.exec(String(voice || '').trim());
    return m ? ('Supertonic ' + m[1].toUpperCase()) : null;
  }

  // BRIEF-VOICE3: Hold speech honestly when Supertonic cannot be recovered; NEVER speak with Windows speechSynthesis.
  function holdFailedSpeech(session, errCode) {
    if (session.cancelled || session.speechHeld || activeSession?.runId !== session.runId) return;
    stopVoiceLoop();
    if (activeSource) {
      const s = activeSource; activeSource = null;
      try { s.onended = null; s.stop(0); } catch {}
      try { s.disconnect(); } catch {}
    }
    if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch {} }
    session.speechHeld = true;
    session.fallbackUsed = false;
    session.engine = session.engine === 'pending' ? 'supertonic-3' : session.engine;
    session.error = String(errCode || 'SUPERTONIC_SYNTHESIS_FAILED');
    session.endedAt = performance.now();
    session.endedAtIso = new Date().toISOString();
    if (typeof damarIsSpeaking !== 'undefined') damarIsSpeaking = false;
    if (typeof targetVoiceAmp !== 'undefined') targetVoiceAmp = 0.0;
    if (typeof targetSiriSpectrumAmp !== 'undefined') targetSiriSpectrumAmp = 0.0;
    if (typeof damarState !== 'undefined' && damarState === 'EXECUTING' && typeof setDamarState === 'function') setDamarState('IDLE');
    if (typeof resetIdleTimer === 'function') resetIdleTimer();
    if (!window.__DAMAR_MIC_ACTIVE__ && island()?.isVoiceActive?.()) {
      try { island().voiceEnd(); } catch {}
    }
    const snap = session.telemetry();
    window.__DAMAR_VOICE_LAST__ = snap;
    const nowAt = Date.now();
    try {
      window.dispatchEvent(new CustomEvent('damar-tts-held', {
        detail: {
          turnId: snap.turnId || null,
          surface: snap.surface || 'presence',
          voice: snap.voice || null,
          synthesisSource: snap.synthesisSource || formatSupertonicSource(snap.voice) || 'Supertonic',
          error: snap.error,
          recoveryAttempted: snap.recoveryAttempted === true,
          at: nowAt,
        },
      }));
    } catch {}
    try {
      window.dispatchEvent(new CustomEvent('damar-voice-event', {
        detail: {
          kind: 'tts',
          ok: false,
          turnId: snap.turnId || null,
          engine: 'supertonic-3',
          preset: snap.voice || null,
          synthesisSource: snap.synthesisSource || formatSupertonicSource(snap.voice) || null,
          speechHeld: true,
          fallbackUsed: false,
          recoveryAttempted: snap.recoveryAttempted === true,
          errorReason: snap.error,
          peakAmp: null,
          durationMs: null,
          waveform: [],
          at: nowAt,
        },
      }));
    } catch {}
    activeSession = null;
    session.resolve?.(snap);
  }

  function pumpSynthesis(session) {
    if (session.cancelled || session.speechHeld || activeSession?.runId !== session.runId) return;
    if (typeof desktop.synthesizeVoice !== 'function') {
      holdFailedSpeech(session, 'BRIDGE_SYNTHESIZE_MISSING');
      return;
    }
    while (session.inFlightSynth < 1) {
      const next = session.queue.find(c => c.state === 'queued');
      if (!next) break;
      next.state = 'synthesizing';
      session.inFlightSynth++;
      const reqStart = performance.now();
      if (session.tTtsStart == null) {
        session.tTtsStart = reqStart;
        session.ttsStartAt = new Date().toISOString();
      }
      const isRecoveryAttempt = (next.retryCount || 0) > 0;
      if (isRecoveryAttempt) session.recoveryAttempted = true;
      desktop.synthesizeVoice({
        text: next.text,
        voice: session.opts.voice,
        pitchSemitones: session.opts.pitchSemitones,
        style: session.opts.style,
        steps: next.steps,
        turnId: session.turnId || window.__DAMAR_ACTIVE_TURN_ID__ || undefined,
        chunkIndex: next.idx,
        surface: session.surface,
        ...(isRecoveryAttempt ? { recover: true } : {}),
      }).then(async res => {
        session.inFlightSynth = Math.max(0, session.inFlightSynth - 1);
        if (session.cancelled || session.speechHeld || activeSession?.runId !== session.runId) return;
        if (res?.turnId && !session.turnId) session.turnId = res.turnId;
        if (res?.voice && !session.voice) session.voice = res.voice;
        if (res?.synthesisSource && !session.synthesisSource) session.synthesisSource = res.synthesisSource;
        if (!res?.ok || !res?.data?.wavBase64) {
          if ((next.retryCount || 0) < 1) {
            next.retryCount = (next.retryCount || 0) + 1;
            session.recoveryAttempted = true;
            next.state = 'queued';
            pumpSynthesis(session);
            return;
          }
          next.state = 'failed';
          holdFailedSpeech(session, res?.error || 'CORE_TTS_FAILED');
          return;
        }
        try {
          const wavBytes = base64ToWavBytes(res.data.wavBase64);
          next.ipcMs = Math.round(performance.now() - reqStart);
          next.wavBytes = wavBytes.byteLength;
          next.wavHash = fnv1aHex(wavBytes);
          next.synthMs = res.data.synthMs ?? null;
          next.fxMs = res.data.fxMs ?? 0;
          next.durationMs = res.data.durationMs ?? null;
          session.engine = res.data.engine || 'supertonic-3';
          session.voice = res.data.voice || session.voice;
          session.synthesisSource = res.data.synthesisSource || formatSupertonicSource(session.voice) || session.synthesisSource;
          if (res.data.turnId && !session.turnId) session.turnId = res.data.turnId;
          if (res.data.recovered || isRecoveryAttempt) session.recovered = true;
          session.pitchSemitones = res.data.pitchSemitones ?? session.pitchSemitones;
          session.style = res.data.style || session.style;
          const { ctx } = getAudioGraph();
          const copyBuf = wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength);
          next.audioBuffer = await ctx.decodeAudioData(copyBuf);
          next.state = 'ready';
          window.__DAMAR_VOICE_LAST__ = session.telemetry();
        } catch (decErr) {
          next.state = 'failed';
          holdFailedSpeech(session, decErr?.message || 'WAV_DECODE_FAILED');
          return;
        }
        pumpSynthesis(session);
        pumpPlayback(session);
      }).catch(err => {
        session.inFlightSynth = Math.max(0, session.inFlightSynth - 1);
        if (session.cancelled || session.speechHeld || activeSession?.runId !== session.runId) return;
        if ((next.retryCount || 0) < 1) {
          next.retryCount = (next.retryCount || 0) + 1;
          session.recoveryAttempted = true;
          next.state = 'queued';
          pumpSynthesis(session);
          return;
        }
        next.state = 'failed';
        holdFailedSpeech(session, err?.message || 'IPC_SYNTH_FAILED');
      });
    }
  }

  async function pumpPlayback(session) {
    if (session.cancelled || session.speechHeld || session.playingNow || activeSession?.runId !== session.runId) return;
    while (session.playCursor < session.queue.length && session.queue[session.playCursor].state === 'failed') {
      session.playCursor++;
    }
    if (session.playCursor >= session.queue.length) {
      finishSessionIfComplete(session);
      return;
    }
    const item = session.queue[session.playCursor];
    if (item.state !== 'ready' || !item.audioBuffer) return;
    session.playingNow = true;
    try {
      const { ctx, analyser } = getAudioGraph();
      if (ctx.state === 'suspended') { try { await ctx.resume(); } catch {} }
      if (session.cancelled || activeSession?.runId !== session.runId) { session.playingNow = false; return; }
      const src = ctx.createBufferSource();
      src.buffer = item.audioBuffer;
      src.connect(analyser);
      activeSource = src;
      if (session.t3 == null) {
        session.t3 = performance.now();
        session.firstAudioAt = new Date().toISOString();
        if (typeof damarIsSpeaking !== 'undefined') damarIsSpeaking = true;
        if (typeof damarState !== 'undefined' && damarState === 'IDLE' && typeof setDamarState === 'function') setDamarState('EXECUTING', 'Menjawab');
        if (typeof pulseWave !== 'undefined') pulseWave = Math.max(pulseWave, 0.9);
        pulse(320);
      }
      window.__DAMAR_VOICE_LAST__ = session.telemetry();
      startVoiceLoop(session);
      src.onended = () => {
        if (activeSource === src) activeSource = null;
        clearVoiceOutputLevel();
        try { src.disconnect(); } catch {}
        item.state = 'done';
        session.playingNow = false;
        session.playCursor++;
        window.__DAMAR_VOICE_LAST__ = session.telemetry();
        pumpPlayback(session);
      };
      src.start(0);
    } catch {
      item.state = 'failed';
      session.playingNow = false;
      session.playCursor++;
      pumpPlayback(session);
    }
  }

  function enqueueSpeechChunk(session, text, stepsOverride) {
    const trimmed = String(text || '').trim();
    if (!trimmed || session.cancelled || session.speechHeld) return;
    const idx = session.queue.length;
    const steps = Number.isInteger(stepsOverride) ? stepsOverride : (Number.isInteger(session.opts.steps) ? session.opts.steps : (idx === 0 ? 3 : 5));
    session.queue.push({ idx, text: trimmed, steps, retryCount: 0, state: 'queued', audioBuffer: null, wavBytes: 0, wavHash: null, synthMs: null, fxMs: 0, ipcMs: null, durationMs: null });
    pumpSynthesis(session);
  }

  let suppressDismissStop = false;
  // Menutup kapsul TIDAK menghentikan suara (owner 2026-12-05): TTS berhenti
  // hanya saat turn baru dimulai, stop eksplisit, atau selesai alami.
  if (typeof window.stopLiveVoicePresence === 'function') {
    const baseStopLive = window.stopLiveVoicePresence.bind(window);
    window.stopLiveVoicePresence = (...args) => { if (!suppressDismissStop) stopCoreSpeech(); return baseStopLive(...args); };
  }

  // Progressive streaming TTS hook on Presence voice-enabled turns (OE-20):
  // Slices completed sentences as damar-chat-delta arrives so Chunk 0 synthesizes & plays before the full turn finishes.
  let turnVoiceSession = null;
  window.addEventListener('damar-chat-delta', e => {
    if (!turnVoiceSession || turnVoiceSession.cancelled || turnVoiceSession.finalized) return;
    const rawDelta = typeof e.detail === 'string' ? e.detail : '';
    if (!rawDelta) return;
    if (turnVoiceSession.t1 == null) turnVoiceSession.t1 = performance.now();
    const norm = normalizeSpeechText(rawDelta, false);
    if (!norm) return;
    if (turnVoiceSession.spokenNormPrefix && !norm.startsWith(turnVoiceSession.spokenNormPrefix)) return;
    const { slices, nextConsumed } = takeReadyStreamingSlices(norm, turnVoiceSession.consumedChars, turnVoiceSession.queue.length > 0);
    if (slices.length) {
      turnVoiceSession.consumedChars = nextConsumed;
      turnVoiceSession.spokenNormPrefix = norm.slice(0, nextConsumed);
      for (const s of slices) enqueueSpeechChunk(turnVoiceSession, s);
    }
  });

  if (typeof window.sendCanonicalConversation === 'function') {
    const baseSendConv = window.sendCanonicalConversation.bind(window);
    window.sendCanonicalConversation = async function (text, viaVoice, opts) {
      stopCoreSpeech();
      window.__DAMAR_ACTIVE_TURN_ID__ = null;
      const t0 = performance.now();
      const surface = (typeof uiSurfaceMode !== 'undefined' && uiSurfaceMode === 'STANDBY_ORB') ? 'standby-orb' : 'dashboard';
      turnVoiceSession = viaVoice ? createSpeechSession({ t0, streamingTurn: true, surface }) : null;
      if (viaVoice && document.body.classList.contains('siri-dock-active')) {
        const isl = island();
        if (isl && typeof isl.voiceStart === 'function') isl.voiceStart({ source: 'sendCanonicalConversation' });
      }
      const mySession = turnVoiceSession;
      let pending;
      suppressDismissStop = true;
      try {
        pending = baseSendConv(text, viaVoice, opts);
      } finally {
        suppressDismissStop = false;
      }
      try {
        return await pending;
      } finally {
        if (turnVoiceSession === mySession) turnVoiceSession = null;
        if (mySession && !mySession.finalized && !mySession.cancelled) {
          if (mySession.queue.length === 0) stopCoreSpeech();
          else { mySession.finalized = true; finishSessionIfComplete(mySession); }
        }
        if (!activeSession && !turnVoiceSession && !window.__DAMAR_MIC_ACTIVE__ && !(typeof liveMicActive !== 'undefined' && liveMicActive) && !(typeof voiceTranscribing !== 'undefined' && voiceTranscribing) && !(typeof damarIsSpeaking !== 'undefined' && damarIsSpeaking)) {
          const isl = island();
          if (isl?.isVoiceActive?.()) {
            try { isl.voiceEnd({ source: 'sendCanonicalConversation-finally' }); } catch (err) {
              try { console.warn('[DAMAR_MODE_TRANSITION_FAILED]', JSON.stringify({ action: 'voiceEnd', reason: 'EXCEPTION', detail: String(err?.message || err), source: 'sendCanonicalConversation-finally' })); } catch {}
            }
          }
        }
      }
    };
  }

  window.speakWithOrbReactivity = (text, verbatim, opts = {}) => {
    const clean = normalizeSpeechText(text, verbatim === true);
    if (!clean) {
      if (!activeSession && !turnVoiceSession && !window.__DAMAR_MIC_ACTIVE__ && !(typeof liveMicActive !== 'undefined' && liveMicActive) && !(typeof voiceTranscribing !== 'undefined' && voiceTranscribing)) {
        const isl = island();
        if (isl?.isVoiceActive?.()) { try { isl.voiceEnd({ source: 'empty-speech-text' }); } catch {} }
      }
      return Promise.resolve(null);
    }
    if (document.body.classList.contains('siri-dock-active')) {
      try { island()?.voiceStart?.({ source: 'speakWithOrbReactivity' }); } catch {}
    }
    if (turnVoiceSession && !turnVoiceSession.cancelled && !turnVoiceSession.finalized && !opts?.voice && !opts?.unchunked) {
      const s = turnVoiceSession;
      turnVoiceSession = null;
      if (opts?.turnId && !s.turnId) s.turnId = opts.turnId;
      if (opts?.surface) s.surface = opts.surface;
      s.t2 = performance.now();
      if (s.spokenNormPrefix && clean.startsWith(s.spokenNormPrefix)) {
        const tail = clean.slice(s.consumedChars).trim();
        const tailChunks = splitFinalChunks(tail, false);
        for (const c of tailChunks) enqueueSpeechChunk(s, c);
        s.finalized = true;
        window.__DAMAR_VOICE_LAST__ = s.telemetry();
        finishSessionIfComplete(s);
        return s.donePromise;
      }
      if (s.queue.length > 0) {
        const prevT0 = s.t0, prevT1 = s.t1, prevT2 = s.t2;
        stopCoreSpeech();
        const fresh = createSpeechSession({ ...opts, t0: prevT0, t1: prevT1, t2: prevT2 });
        const chunks = splitFinalChunks(clean, false);
        for (const c of chunks) enqueueSpeechChunk(fresh, c);
        fresh.finalized = true;
        finishSessionIfComplete(fresh);
        return fresh.donePromise;
      }
      const chunks = splitFinalChunks(clean, false);
      for (let i = 0; i < chunks.length; i++) enqueueSpeechChunk(s, chunks[i], i === 0 ? 3 : 5);
      s.finalized = true;
      window.__DAMAR_VOICE_LAST__ = s.telemetry();
      finishSessionIfComplete(s);
      return s.donePromise;
    }
    stopCoreSpeech();
    const now = performance.now();
    const session = createSpeechSession({ ...opts, t0: now, t2: now });
    const chunks = splitFinalChunks(clean, opts?.unchunked === true);
    for (let i = 0; i < chunks.length; i++) {
      const steps = Number.isInteger(opts?.steps) ? opts.steps : (opts?.unchunked === true ? 5 : (i === 0 ? 3 : 5));
      enqueueSpeechChunk(session, chunks[i], steps);
    }
    session.finalized = true;
    finishSessionIfComplete(session);
    return session.donePromise;
  };
  window.__DAMAR_STOP_VOICE__ = stopCoreSpeech;
  window.__DAMAR_TTS_SESSION_ACTIVE__ = () => Boolean(activeSession);
  // Voice conversation yields the notch to the orb; it ends only after recording, transcribing, turn, and TTS synthesis + playback all finish.
  if (typeof window.triggerWakeWordResponse === 'function') {
    const base = window.triggerWakeWordResponse;
    window.triggerWakeWordResponse = (...args) => {
      const isl = island();
      if (isl && typeof isl.voiceStart === 'function') isl.voiceStart({ source: 'wake-trigger' });
      const startedAt = Date.now();
      const poll = setInterval(() => {
        const busy = Boolean(
          activeSession ||
          turnVoiceSession ||
          window.__DAMAR_TTS_SESSION_ACTIVE__?.() ||
          (typeof liveMicActive !== 'undefined' && liveMicActive) ||
          (typeof voiceTranscribing !== 'undefined' && voiceTranscribing) ||
          (typeof turnInFlight !== 'undefined' && turnInFlight) ||
          (typeof damarIsSpeaking !== 'undefined' && damarIsSpeaking) ||
          window.__DAMAR_MIC_ACTIVE__
        );
        if (!busy && Date.now() - startedAt > 1500) {
          clearInterval(poll);
          const curIsl = island();
          if (curIsl && typeof curIsl.voiceEnd === 'function') curIsl.voiceEnd({ source: 'wake-poll-idle' });
        }
      }, 250);
      return base(...args);
    };
  }

  desktop.onPresence(msg => {
    if (msg?.kind === 'chat-delta') {
      if (typeof msg.turnId === 'string' && msg.turnId) {
        window.__DAMAR_ACTIVE_TURN_ID__ = msg.turnId;
        if (turnVoiceSession && !turnVoiceSession.turnId) turnVoiceSession.turnId = msg.turnId;
      }
      window.dispatchEvent(new CustomEvent('damar-chat-delta', { detail: msg.text }));
      return;
    }
    if (msg?.kind === 'chat-phase') { window.dispatchEvent(new CustomEvent('damar-chat-phase', { detail: msg.phase })); return; }
    if (msg?.kind === 'chat-step') { window.dispatchEvent(new CustomEvent('damar-chat-step', { detail: { step: msg.step, key: msg.key || null } })); return; }
    if (msg?.kind === 'ui-action') { window.dispatchEvent(new CustomEvent('damar-ui-action', { detail: msg.action })); return; }
    if (msg?.config) applyConfig(msg.config);
    if (msg?.view) applyState(msg.view);
  });
  desktop.getPresence().then(msg => { applyConfig(msg?.config); applyState(msg?.view); }).catch(() => {});
})();
