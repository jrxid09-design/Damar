// Presence voice capture (OE-19): real microphone input for #micBtn, the Standby Orb and Notch dictation.
//
// Records the Owner's microphone through Chromium getUserMedia (the only sanctioned mic path in Presence:
// host-policy.micAllowed grants media/audio to the own window only when presence.voiceEnabled is on),
// downsamples to 16 kHz mono, encodes PCM16 WAV and hands it to Core over the allowlisted bridge
// (damarDesktop.transcribeVoice -> main -> POST /api/r9/voice/transcribe -> whisper.cpp). Nothing here
// simulates a result: every outcome is a real status code from the mic, the bridge or Core.
//
// Pure helpers (downsample, WAV encode, end-of-speech detector, base64) are exported for node tests.
(function (root) {
  'use strict';
  const TARGET_RATE = 16000;

  function downsample(input, inRate, outRate = TARGET_RATE) {
    if (!input || !input.length) return new Float32Array(0);
    if (inRate === outRate) return Float32Array.from(input);
    if (inRate < outRate) throw new Error('VOICE_RATE_UNSUPPORTED');
    const ratio = inRate / outRate, outLen = Math.floor(input.length / ratio), out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      // Box filter over the source window: cheap anti-aliasing adequate for speech recognition.
      const start = Math.floor(i * ratio), end = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0; for (let j = start; j < end; j++) sum += input[j];
      out[i] = end > start ? sum / (end - start) : input[start] || 0;
    }
    return out;
  }

  function encodeWav(samples, sampleRate = TARGET_RATE) {
    const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    return new Uint8Array(buf);
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined' && !root.btoa) return Buffer.from(bytes).toString('base64');
    let bin = ''; const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return root.btoa(bin);
  }

  function rms(frame) { let s = 0; for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i]; return Math.sqrt(s / Math.max(1, frame.length)); }

  // End-of-speech detector over per-frame RMS: adaptive noise floor, speech once a frame is clearly above it,
  // end after `silenceMs` of quiet following speech, give up after `noSpeechMs` without speech, hard cap `maxMs`.
  function createEndpointer({ silenceMs = 1200, noSpeechMs = 7000, maxMs = 15000, minSpeechMs = 250, threshold = 0.012 } = {}) {
    let elapsed = 0, speechMs = 0, quietMs = 0, floor = null, heard = false;
    return {
      push(level, frameMs) {
        elapsed += frameMs;
        floor = floor == null ? level : (level < floor ? level : floor * 0.995 + level * 0.005);
        const loud = level > Math.max(threshold, (floor || 0) * 3);
        if (loud) { speechMs += frameMs; quietMs = 0; if (speechMs >= minSpeechMs) heard = true; } else quietMs += frameMs;
        if (heard && quietMs >= silenceMs) return 'end';
        if (!heard && elapsed >= noSpeechMs) return 'no-speech';
        if (elapsed >= maxMs) return heard ? 'end' : 'no-speech';
        return null;
      },
      get heard() { return heard; },
      get elapsed() { return elapsed; },
    };
  }

  // Browser-only: open the mic and record until stop()/endpointer. Resolves the stream errors as real codes.
  async function startCapture({ onLevel, onAuto, endpointer } = {}) {
    const md = root.navigator && root.navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== 'function') throw Object.assign(new Error('MIC_API_MISSING'), { code: 'MIC_API_MISSING' });
    let stream;
    try { stream = await md.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
    catch (e) {
      const code = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'MIC_PERMISSION_DENIED' : e && e.name === 'NotFoundError' ? 'MIC_NOT_FOUND' : 'MIC_OPEN_FAILED';
      throw Object.assign(new Error(code), { code, detail: e && e.name });
    }
    const AC = root.AudioContext || root.webkitAudioContext;
    const ctx = new AC();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const sink = ctx.createGain(); sink.gain.value = 0;
    const chunks = []; let stopped = false, autoFired = false;
    const ep = endpointer || createEndpointer();
    proc.onaudioprocess = ev => {
      if (stopped) return;
      const data = ev.inputBuffer.getChannelData(0), copy = new Float32Array(data);
      chunks.push(copy);
      const level = rms(copy);
      try { onLevel && onLevel(Math.min(1, level * 8)); } catch {}
      const verdict = ep.push(level, (copy.length / ctx.sampleRate) * 1000);
      if (verdict && !autoFired) { autoFired = true; try { onAuto && onAuto(verdict); } catch {} }
    };
    src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
    const release = () => {
      stopped = true;
      try { proc.disconnect(); src.disconnect(); sink.disconnect(); } catch {}
      try { stream.getTracks().forEach(t => t.stop()); } catch {}
      try { ctx.close(); } catch {}
    };
    return {
      stream, context: ctx,
      get heard() { return ep.heard; },
      cancel: release,
      stop() {
        const rate = ctx.sampleRate;
        release();
        let total = 0; for (const c of chunks) total += c.length;
        const all = new Float32Array(total); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
        const pcm = downsample(all, rate, TARGET_RATE);
        const wav = encodeWav(pcm, TARGET_RATE);
        return { wav, wavBase64: bytesToBase64(wav), durationMs: Math.round(pcm.length / TARGET_RATE * 1000), inputRate: rate, heard: ep.heard };
      },
    };
  }

  const api = { TARGET_RATE, downsample, encodeWav, bytesToBase64, rms, createEndpointer, startCapture };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DamarVoiceCapture = api;
})(typeof window !== 'undefined' ? window : globalThis);
