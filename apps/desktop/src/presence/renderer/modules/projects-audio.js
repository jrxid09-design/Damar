'use strict';
// Offline native WebAudio Pelog-Orchestral adapter compatible with the Tone subset used in damar_project_3d.html
// (zero external CDN requests, zero AudioWorklet, CSP connect-src 'none' safe).
(function (root) {
  const NOTE_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  function noteToFreq(note) {
    if (typeof note === 'number') return note;
    const m = /^([A-G])(#|b)?(\d)$/.exec(String(note || '').trim());
    if (!m) return 220;
    let semi = NOTE_SEMI[m[1]];
    if (m[2] === '#') semi += 1;
    else if (m[2] === 'b') semi -= 1;
    const oct = Number(m[3]);
    const midi = (oct + 1) * 12 + semi;
    return 440 * Math.pow(2, (midi - 69) / 12);
  }
  function durToSec(dur, bpm) {
    const beat = 60 / (bpm || 88);
    if (typeof dur === 'number') return dur;
    const s = String(dur || '8n');
    if (s === '1m') return beat * 4;
    if (s === '1n') return beat * 4;
    if (s === '2n') return beat * 2;
    if (s === '4n') return beat;
    if (s === '8n.') return beat * 0.75;
    if (s === '8n') return beat * 0.5;
    if (s === '16n') return beat * 0.25;
    return beat * 0.5;
  }
  function dbToGain(db) {
    return Math.pow(10, (Number(db) || 0) / 20);
  }

  let ac = null;
  let masterBus = null;
  let noiseBuffer = null;
  const activeVoices = new Set();
  const delays = new Set();

  function ensureCtx() {
    if (!ac || ac.state === 'closed') {
      const Ctx = root.AudioContext || root.webkitAudioContext;
      ac = new Ctx();
      masterBus = ac.createGain();
      masterBus.gain.value = 1;
      masterBus.connect(ac.destination);
      const buf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
      noiseBuffer = buf;
    }
    if (!masterBus) {
      masterBus = ac.createGain();
      masterBus.gain.value = 1;
      masterBus.connect(ac.destination);
    }
    return ac;
  }

  function trackVoice(sourceNode, gainNode, owner, extraNodes = []) {
    const entry = { sourceNode, gainNode, owner, extraNodes };
    activeVoices.add(entry);
    sourceNode.onended = () => {
      activeVoices.delete(entry);
    };
    return entry;
  }

  function stopVoiceEntry(entry) {
    activeVoices.delete(entry);
    try {
      if (entry.gainNode?.gain) {
        if (typeof entry.gainNode.gain.cancelScheduledValues === 'function' && ac) {
          entry.gainNode.gain.cancelScheduledValues(ac.currentTime);
        }
        entry.gainNode.gain.value = 0;
      }
    } catch {}
    try { entry.sourceNode.onended = null; } catch {}
    try { entry.sourceNode.stop(); } catch {}
    try { entry.sourceNode.disconnect(); } catch {}
    try { entry.gainNode?.disconnect(); } catch {}
    if (Array.isArray(entry.extraNodes)) {
      for (const n of entry.extraNodes) {
        try { if (typeof n.stop === 'function') n.stop(); } catch {}
        try { n.disconnect(); } catch {}
      }
    }
  }

  class FeedbackDelay {
    constructor(delayTime, feedback) {
      const ctx = ensureCtx();
      this.input = ctx.createGain();
      this.output = ctx.createGain();
      const delay = ctx.createDelay(2.0);
      delay.delayTime.value = Math.min(1.5, durToSec(delayTime, Transport.bpm.value));
      const fb = ctx.createGain();
      const fbVal = Math.min(0.75, Math.max(0, Number(feedback) || 0.35));
      fb.gain.value = fbVal;
      const wet = ctx.createGain();
      const wetVal = 0.35;
      wet.gain.value = wetVal;
      this.input.connect(this.output);
      this.input.connect(delay);
      delay.connect(fb);
      fb.connect(delay);
      delay.connect(wet);
      wet.connect(this.output);
      delays.add({ fb, fbVal, wet, wetVal });
    }
    toDestination() {
      ensureCtx();
      this.output.connect(masterBus);
      return this;
    }
    connect(dest) {
      this.output.connect(dest?.input || dest);
      return this;
    }
  }

  class Filter {
    constructor(freq, type) {
      const ctx = ensureCtx();
      this.node = ctx.createBiquadFilter();
      this.node.type = type || 'lowpass';
      this.node.frequency.value = Number(freq) || 1000;
      this.input = this.node;
    }
    connect(dest) {
      this.node.connect(dest?.input || dest);
      return this;
    }
  }

  class Synth {}

  class PolySynth {
    constructor(_voice, opts = {}) {
      const ctx = ensureCtx();
      this.opts = opts;
      this.out = ctx.createGain();
      this.volume = {
        _v: 0,
        set value(db) { this._v = db; },
        get value() { return this._v; },
      };
    }
    connect(dest) {
      this.out.connect(dest?.input || dest);
      return this;
    }
    triggerAttackRelease(notes, dur, time) {
      const ctx = ensureCtx();
      const list = Array.isArray(notes) ? notes : [notes];
      const t0 = Math.max(ctx.currentTime, Number(time) || ctx.currentTime);
      const d = durToSec(dur, Transport.bpm.value);
      const env = this.opts.envelope || { attack: 1.0, release: 2.0 };
      const peak = dbToGain(this.volume.value) * 0.14;
      for (const n of list) {
        const osc = ctx.createOscillator();
        osc.type = this.opts.oscillator?.type || 'sawtooth';
        osc.frequency.setValueAtTime(noteToFreq(n), t0);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(peak, t0 + (env.attack || 0.5));
        g.gain.setValueAtTime(peak * (env.sustain ?? 0.7), t0 + d);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + (env.release || 1.2));
        osc.connect(g);
        g.connect(this.out);
        trackVoice(osc, g, this);
        osc.start(t0);
        osc.stop(t0 + d + (env.release || 1.2) + 0.05);
      }
    }
    releaseAll() {
      for (const entry of Array.from(activeVoices)) {
        if (entry.owner === this) stopVoiceEntry(entry);
      }
    }
  }

  class FMSynth {
    constructor(opts = {}) {
      const ctx = ensureCtx();
      this.opts = opts;
      this.out = ctx.createGain();
      this.volume = { _v: 0, set value(db) { this._v = db; }, get value() { return this._v; } };
    }
    connect(dest) { this.out.connect(dest?.input || dest); return this; }
    triggerAttackRelease(note, dur, time) {
      const ctx = ensureCtx();
      const t0 = Math.max(ctx.currentTime, Number(time) || ctx.currentTime);
      const d = durToSec(dur, Transport.bpm.value);
      const f0 = noteToFreq(note);
      const car = ctx.createOscillator();
      const mod = ctx.createOscillator();
      const modGain = ctx.createGain();
      car.type = this.opts.oscillator?.type || 'sine';
      mod.type = this.opts.modulation?.type || 'triangle';
      car.frequency.setValueAtTime(f0, t0);
      mod.frequency.setValueAtTime(f0 * (this.opts.harmonicity || 3.01), t0);
      modGain.gain.setValueAtTime(f0 * (this.opts.modulationIndex || 4), t0);
      modGain.gain.exponentialRampToValueAtTime(1, t0 + 0.3);
      mod.connect(modGain);
      modGain.connect(car.frequency);
      const g = ctx.createGain();
      const peak = dbToGain(this.volume.value) * 0.22;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.9);
      car.connect(g);
      g.connect(this.out);
      trackVoice(car, g, this, [mod, modGain]);
      mod.start(t0);
      car.start(t0);
      mod.stop(t0 + d + 1.0);
      car.stop(t0 + d + 1.0);
    }
  }

  class MembraneSynth {
    constructor(opts = {}) {
      const ctx = ensureCtx();
      this.opts = opts;
      this.out = ctx.createGain();
      this.volume = { _v: 0, set value(db) { this._v = db; }, get value() { return this._v; } };
    }
    connect(dest) { this.out.connect(dest?.input || dest); return this; }
    triggerAttackRelease(note, dur, time) {
      const ctx = ensureCtx();
      const t0 = Math.max(ctx.currentTime, Number(time) || ctx.currentTime);
      const d = durToSec(dur, Transport.bpm.value);
      const f0 = noteToFreq(note);
      const oct = this.opts.octaves || 3;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f0 * Math.pow(2, oct * 0.5), t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(24, f0), t0 + (this.opts.pitchDecay || 0.15));
      const g = ctx.createGain();
      const peak = dbToGain(this.volume.value) * 0.35;
      const rel = this.opts.envelope?.release || 1.0;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + rel * 0.5);
      osc.connect(g);
      g.connect(this.out);
      trackVoice(osc, g, this);
      osc.start(t0);
      osc.stop(t0 + d + rel * 0.5 + 0.05);
    }
  }

  class NoiseSynth {
    constructor(opts = {}) {
      const ctx = ensureCtx();
      this.opts = opts;
      this.out = ctx.createGain();
      this.volume = { _v: 0, set value(db) { this._v = db; }, get value() { return this._v; } };
    }
    connect(dest) { this.out.connect(dest?.input || dest); return this; }
    triggerAttackRelease(dur, time) {
      const ctx = ensureCtx();
      if (!noiseBuffer) return;
      const t0 = Math.max(ctx.currentTime, Number(time) || ctx.currentTime);
      const d = Math.min(0.4, durToSec(dur, Transport.bpm.value));
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      const g = ctx.createGain();
      const peak = dbToGain(this.volume.value) * 0.18;
      g.gain.setValueAtTime(peak, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.12);
      src.connect(g);
      g.connect(this.out);
      trackVoice(src, g, this);
      src.start(t0);
      src.stop(t0 + d + 0.15);
    }
  }

  const loops = new Set();
  let transportTimer = null;
  const Transport = {
    bpm: { value: 88 },
    start() {
      if (transportTimer) return;
      const ctx = ensureCtx();
      let nextAt = ctx.currentTime + 0.05;
      transportTimer = setInterval(() => {
        if (!ac || ac.state !== 'running') return;
        const stepSec = durToSec('8n', Transport.bpm.value);
        while (nextAt < ac.currentTime + 0.2) {
          for (const lp of loops) {
            if (lp._running) {
              try { lp.cb(nextAt); } catch {}
            }
          }
          nextAt += stepSec;
        }
      }, 80);
      if (transportTimer && typeof transportTimer.unref === 'function') transportTimer.unref();
    },
    pause() {
      if (transportTimer) { clearInterval(transportTimer); transportTimer = null; }
    },
  };

  class Loop {
    constructor(cb, interval) {
      this.cb = cb;
      this.interval = interval || '8n';
      this._running = false;
      loops.add(this);
    }
    start() { this._running = true; return this; }
    stop() { this._running = false; return this; }
  }

  async function stopAll({ close = false } = {}) {
    Transport.pause();
    for (const lp of loops) lp._running = false;
    for (const entry of Array.from(activeVoices)) {
      stopVoiceEntry(entry);
    }
    activeVoices.clear();
    if (masterBus?.gain) {
      try {
        if (typeof masterBus.gain.cancelScheduledValues === 'function' && ac) {
          masterBus.gain.cancelScheduledValues(ac.currentTime);
        }
        masterBus.gain.value = 0;
      } catch {}
    }
    for (const dl of delays) {
      try {
        dl.fb.gain.value = 0;
        dl.wet.gain.value = 0;
      } catch {}
    }
    if (ac) {
      if (close) {
        const closing = ac;
        ac = null;
        masterBus = null;
        noiseBuffer = null;
        delays.clear();
        loops.clear();
        try { if (closing.state !== 'closed') await closing.close(); } catch {}
      } else {
        try { if (ac.state === 'running') await ac.suspend(); } catch {}
      }
    }
  }

  function getAudioDiagnostics() {
    return {
      ctxState: ac ? ac.state : 'closed',
      transportRunning: Boolean(transportTimer),
      activeLoopsCount: Array.from(loops).filter((lp) => lp._running).length,
      activeVoicesCount: activeVoices.size,
    };
  }

  root.Tone = {
    context: { lookAhead: 0.1 },
    async start() {
      const ctx = ensureCtx();
      if (masterBus?.gain) {
        try { masterBus.gain.value = 1; } catch {}
      }
      for (const dl of delays) {
        try {
          dl.fb.gain.value = dl.fbVal;
          dl.wet.gain.value = dl.wetVal;
        } catch {}
      }
      if (ctx.state !== 'running' && ctx.state !== 'closed') await ctx.resume();
    },
    now() {
      return ensureCtx().currentTime;
    },
    stopAll,
    getAudioDiagnostics,
    FeedbackDelay,
    Filter,
    Synth,
    PolySynth,
    FMSynth,
    MembraneSynth,
    NoiseSynth,
    Loop,
    Transport,
  };
})(typeof window !== 'undefined' ? window : globalThis);
