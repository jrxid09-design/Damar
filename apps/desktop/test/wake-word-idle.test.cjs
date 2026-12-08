'use strict';
// TDD suite for BRIEF-VOICE:
// 1. Wake word matching ("Damar", "halo Damar", "Dam", "Mar") + negative ordinary speech rejection.
// 2. Slap 2x (double clap/slap) amplitude pattern detection + rejection of normal sustained speech.
// 3. Pre-rolled adaptive wake VAD segmenter (preserves initial consonants for short "Dam"/"Mar", discardCurrent on slap 2x).
// 4. Core STT status probe (/api/r9/voice/status & transcribeVoice({ probe: true })) + warm server support & prompt forwarding.
// 5. Renderer idle orb wake-word lifecycle: auto-listen in idle orb, wake -> auto-record -> auto-send without clicks,
//    re-arm after turn, manual click/right-click preserved as fallback, honest visual state indicators (wake-listening vs recording vs unavailable),
//    and zero regression on ORB2 orb design or voiceApproval/speaker verification.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const capture = require('../src/presence/renderer/presence-voice-capture.js');
const { createVoiceStt } = require('../src/core-host/voice-stt.cjs');
const { createCorePresence } = require('../src/presence/core-presence.cjs');

test('BRIEF-VOICE 1: matchWakePhrase menerima "Damar", "halo Damar", "Dam", "Mar" dan menolak percakapan biasa', () => {
  assert.equal(typeof capture.matchWakePhrase, 'function', 'matchWakePhrase must be exported');

  // Positive wake phrases (standalone calls)
  for (const [input, expectedWake] of [
    ['Damar', 'damar'],
    ['Damar.', 'damar'],
    ['damar!', 'damar'],
    ['Halo Damar', 'halo damar'],
    ['halo, damar.', 'halo damar'],
    ['Hello Damar!', 'halo damar'],
    ['Dam', 'dam'],
    ['Dam.', 'dam'],
    ['Halo Dam', 'dam'],
    ['Mar', 'mar'],
    ['Mar?', 'mar'],
    ['Halo Mar!', 'mar'],
  ]) {
    const r = capture.matchWakePhrase(input);
    assert.equal(r.detected, true, `expected "${input}" to trigger wake word`);
    assert.equal(r.wakeWord, expectedWake, `expected "${input}" wakeWord="${expectedWake}", got "${r.wakeWord}"`);
    assert.equal(r.inlineCommand, '', `standalone "${input}" should have empty inlineCommand`);
  }

  // Positive wake phrases with inline command in one breath
  const inline1 = capture.matchWakePhrase('Halo Damar, sebutkan tanggal hari ini singkat saja.');
  assert.equal(inline1.detected, true);
  assert.equal(inline1.wakeWord, 'halo damar');
  assert.equal(inline1.inlineCommand, 'sebutkan tanggal hari ini singkat saja.');

  const inline2 = capture.matchWakePhrase('Dam, jam berapa sekarang?');
  assert.equal(inline2.detected, true);
  assert.equal(inline2.wakeWord, 'dam');
  assert.equal(inline2.inlineCommand, 'jam berapa sekarang?');

  const inline3 = capture.matchWakePhrase('Mar, cek status sistem sekarang');
  assert.equal(inline3.detected, true);
  assert.equal(inline3.wakeWord, 'mar');
  assert.equal(inline3.inlineCommand, 'cek status sistem sekarang');

  // Negative cases: ordinary Indonesian conversation without wake words (including words containing dam/mar substrings)
  for (const ordinary of [
    '',
    '   ',
    'Besok pagi kita rapat jam sembilan di ruang utama.',
    'Mari kita makan siang di kantin bersama teman kantor.',
    'Lampu di kamar belakang sudah padam sejak kemarin malam.',
    'Bulan Maret nanti dampak cuaca cukup terasa di pasar.',
    'Pak Adam dan Bu Sari sedang merapikan lemari dokumen.',
    'Kita beli kopi dan roti bakar dulu sebelum pulang.',
    'Tolong kirim berkas laporan keuangan minggu ini.',
  ]) {
    const r = capture.matchWakePhrase(ordinary);
    assert.equal(r.detected, false, `ordinary speech must NOT trigger wake word: "${ordinary}" -> ${JSON.stringify(r)}`);
  }
});

test('BRIEF-VOICE 2: createSlap2xDetector mendeteksi pola 2 tepukan tangan beruntun dan menolak ucapan percakapan biasa', () => {
  assert.equal(typeof capture.createSlap2xDetector, 'function', 'createSlap2xDetector must be exported');

  const sr = 16000;
  const makeChunk = (ms, amp, freq = 950) => {
    const n = Math.round((sr * ms) / 1000);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // Broadband-like multi-tone impulse / speech envelope
      const env = amp > 0.01 ? Math.exp(-i / Math.max(1, n * 0.45)) : 1;
      const wave = 0.6 * Math.sin((2 * Math.PI * freq * i) / sr) + 0.4 * Math.sin((2 * Math.PI * (freq * 2.37) * i) / sr);
      out[i] = amp * (amp > 0.05 ? (0.45 + 0.55 * env) : 1) * wave;
    }
    return out;
  };

  // 1) Genuine slap 2x: quiet ambient -> 45ms clap -> 220ms quiet -> 45ms clap -> 140ms quiet
  const det = capture.createSlap2xDetector();
  let now = 1000;
  const feed = (ms, amp) => {
    const chunk = makeChunk(ms, amp);
    const res = det.feedSamples(chunk, sr, now);
    now += ms;
    return res;
  };

  assert.equal(feed(300, 0.0015), null, 'ambient silence must not trigger');
  assert.equal(feed(45, 0.42), null, 'first slap alone must not trigger');
  assert.equal(feed(220, 0.0015), null, 'gap after first slap must not trigger yet');
  const during2 = feed(45, 0.38);
  const after2 = during2 || feed(150, 0.0015);
  assert.ok(after2 && after2.detected === true, 'two consecutive slaps must trigger slap-2x');
  assert.ok(after2.gapMs >= 100 && after2.gapMs <= 850, `expected valid slap gapMs, got ${after2?.gapMs}`);

  // 2) Single slap only -> must NOT trigger
  const detSingle = capture.createSlap2xDetector();
  now = 5000;
  const feedSingle = (ms, amp) => { const r = detSingle.feedSamples(makeChunk(ms, amp), sr, now); now += ms; return r; };
  assert.equal(feedSingle(300, 0.0015), null);
  assert.equal(feedSingle(50, 0.45), null);
  assert.equal(feedSingle(1100, 0.0015), null, 'single slap followed by silence must not trigger');

  // 3) Ordinary multi-syllable speech (sustained 240-420ms words separated by pauses) -> must NOT trigger slap 2x
  const detSpeech = capture.createSlap2xDetector();
  now = 10000;
  const feedSpeech = (ms, amp) => {
    // Sustained flat-envelope voiced syllable (no impulse decay)
    const n = Math.round((sr * ms) / 1000);
    const buf = new Float32Array(n);
    for (let i = 0; i < n; i++) buf[i] = amp * Math.sin((2 * Math.PI * 210 * i) / sr);
    const r = detSpeech.feedSamples(buf, sr, now);
    now += ms;
    return r;
  };
  assert.equal(feedSpeech(300, 0.0015), null);
  assert.equal(feedSpeech(320, 0.28), null, 'sustained spoken word 1 must not count as slap');
  assert.equal(feedSpeech(180, 0.002), null);
  assert.equal(feedSpeech(340, 0.26), null, 'sustained spoken word 2 must not trigger slap-2x');
  assert.equal(feedSpeech(300, 0.0015), null, 'post-speech silence must not trigger slap-2x');
});

test('BRIEF-VOICE 3: createWakeSegmenter menyertakan pre-roll untuk kata pendek ("Dam"/"Mar") dan bisa dibatalkan saat slap 2x', () => {
  assert.equal(typeof capture.createWakeSegmenter, 'function', 'createWakeSegmenter must be exported');

  const seg = capture.createWakeSegmenter({ sampleRate: 16000, preRollMs: 250, silenceMs: 400, minSpeechMs: 160, threshold: 0.015 });
  const frame = (ms, amp) => {
    const n = Math.round((16000 * ms) / 1000);
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = amp * Math.sin((2 * Math.PI * 320 * i) / 16000);
    return f;
  };

  // Feed 300ms quiet pre-roll, 200ms short speech ("Dam"), 450ms quiet tail
  assert.equal(seg.push(frame(150, 0.001)), null);
  assert.equal(seg.push(frame(150, 0.001)), null);
  assert.equal(seg.push(frame(200, 0.14)), null);
  assert.equal(seg.push(frame(200, 0.001)), null);
  const out = seg.push(frame(250, 0.001));
  assert.ok(out && out.wavBase64, 'expected completed WAV segment for short 200ms wake word');
  assert.ok(out.durationMs >= 600, `expected pre-roll + speech + tail >= 600ms, got ${out.durationMs}ms`);

  // discardCurrent clears any partial clap audio so it never goes to Whisper
  assert.equal(seg.push(frame(100, 0.35)), null);
  seg.discardCurrent();
  assert.equal(seg.push(frame(500, 0.001)), null, 'discarded segment must not emit after silence');
});

test('BRIEF-VOICE 4: Core STT meneruskan prompt opsional dan menyediakan probe status kesiapan STT', async t => {
  let receivedOpts = null;
  const stt = createVoiceStt({
    engines: {
      whisperBin: () => 'C:/fake/whisper-cli.exe',
      resolveWhisperModel: m => (m === 'base' ? 'C:/fake/ggml-base.bin' : null),
      transcribeWav: async (_wav, opts) => { receivedOpts = opts; return { text: 'Halo Damar', ms: 95 }; },
    },
    log: () => {},
    useWarmServer: false,
  });

  const samples = new Float32Array(16000 * 0.5);
  for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / 16000);
  const wav = capture.encodeWav(samples, 16000);
  const wavBase64 = capture.bytesToBase64(wav);

  const res = await stt.transcribe({ wavBase64, language: 'id', prompt: 'Damar, halo Damar, Dam, Mar.' });
  assert.equal(res.text, 'Halo Damar');
  assert.equal(receivedOpts.prompt, 'Damar, halo Damar, Dam, Mar.');

  // core-presence probe: transcribeVoice({ probe: true }) calls GET /api/r9/voice/status
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-voice-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ owner: 'owner-tok', requester: 'req-tok' }));

  const seenUrls = [];
  const client = createCorePresence({
    sessionDirectory: dir,
    endpoint: 'http://127.0.0.1:29623',
    transport: async (url, opts) => {
      seenUrls.push({ url, method: opts.method });
      return new Response(JSON.stringify({
        success: true,
        data: { stt: { engine: 'whisper.cpp', ready: true, bin: true, model: 'base', mode: 'local' } },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const probeRes = await client.transcribeVoice({ probe: true });
  assert.equal(probeRes.ok, true);
  assert.equal(probeRes.data?.stt?.ready, true);
  assert.equal(seenUrls[0].url, 'http://127.0.0.1:29623/api/r9/voice/status');
  assert.equal(seenUrls[0].method, 'GET');
});

test('BRIEF-VOICE 5: Renderer idle_present.html menghubungkan wake word & slap 2x ke giliran suara otomatis, indikator jujur, cadangan klik, tanpa merusak desain ORB2', () => {
  const htmlPath = path.resolve(__dirname, '../src/presence/renderer/idle_present.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  // 1) Wake word trigger must enter live voice listening / send instruction, NEVER call dead startComputerUseMode stub
  const wakeFnMatch = html.match(/function\s+triggerWakeWordResponse\s*\([\s\S]*?\n    \}/);
  assert.ok(wakeFnMatch, 'triggerWakeWordResponse must exist in idle_present.html');
  assert.ok(!wakeFnMatch[0].includes('startComputerUseMode'), 'triggerWakeWordResponse must NOT route wake commands to dead startComputerUseMode stub');

  // 2) Uses matchWakePhrase, createSlap2xDetector, and createWakeSegmenter
  assert.ok(html.includes('matchWakePhrase'), 'idle_present.html must use matchWakePhrase');
  assert.ok(html.includes('createSlap2xDetector'), 'idle_present.html must use createSlap2xDetector');
  assert.ok(html.includes('createWakeSegmenter'), 'idle_present.html must use createWakeSegmenter');

  // 3) Honest visual state indicators in idle orb (wake-listening vs recording vs unavailable)
  assert.ok(html.includes('id="idleVoiceIndicator"'), 'idle_present.html must render #idleVoiceIndicator for idle orb');
  assert.ok(html.includes('wake-listening') && html.includes('recording') && html.includes('unavailable'),
    'idle_present.html must distinguish wake-listening, recording, and unavailable voice states');

  // 4) Manual click / right-click fallback preserved intact
  assert.ok(html.includes("siriOrbDock.addEventListener('click'") && html.includes("siriOrbDock.addEventListener('contextmenu'"),
    'existing click and right-click handlers on #siriOrbDock must remain intact');

  // 5) Inline script compiles cleanly without syntax errors
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scriptMatches.length >= 1);
  for (const m of scriptMatches) {
    assert.doesNotThrow(() => new Function(m[1]), 'inline script in idle_present.html must compile cleanly');
  }
});
