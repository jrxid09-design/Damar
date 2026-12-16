'use strict';
// TDD suite for BRIEF-WAKETEST:
// 1. Strict wake-word matching ("Dam", "Damar", "Halo Damar", "Mar" only at leading vocative position) +
//    rejection of Indonesian/English lookalikes, compound names ("Damarwulan", "Damaris"), noun phrases
//    ("Dam bendungan...", "Getah pohon damar..."), non-approved greetings, and wake-prompt bias removal.
// 2. Calibrated Slap 2x detector over 48 kHz 2048-sample chunks: 100% detection across fast/medium/relaxed
//    double claps despite room ambient ripples, and 0 false triggers on plosive-vowel speech, 1x clap,
//    3x claps, hard keyboard typing, desk knocks, and door slams.
// 3. Turn endpointer: preserves ~1 s mid-sentence thinking pauses & multi-sentence pauses without premature
//    cut-off, stops promptly after final phoneme on short/long/abruptly-stopped utterances, and never hangs
//    when ambient room noise rises after speech ends.
// 4. Multi-second hang elimination: Whisper warm server anti-repetition loop parameters, non-blocking async
//    skill catalog warm-up, automatic Core session rebind on damar-voice-transcribe, and non-blocking wake re-arm.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const capture = require('../src/presence/renderer/presence-voice-capture.js');
const { createSkillCatalog } = require('../src/core-host/skill-catalog.cjs');
const { createCorePresence } = require('../src/presence/core-presence.cjs');
const { createVoiceStt } = require('../src/core-host/voice-stt.cjs');

test('WAKETEST 1: WAKE_PROMPT memakai kosakata kontras berimbang (tanpa bias sepihak "Dam") dan matchWakePhrase hanya menerima panggilan sah ("Dam", "Damar", "Halo Damar", "Mar") serta menolak semua kemiripan/konteks bukan panggilan', () => {
  // 1. WAKE_PROMPT must NOT bias standalone 3-letter "Dam" (which caused "Dumb" -> "Dam") and must balance "Damar" with contrastive lookalikes ("gemar", "Damarwulan", "dumb")
  const wp = String(capture.WAKE_PROMPT || '');
  assert.ok(!/(?:^|[\s,])dam(?:$|[\s,.])/i.test(wp), `WAKE_PROMPT must not bias standalone 3-letter "Dam", got: ${JSON.stringify(wp)}`);
  assert.ok(/(?:^|[\s,])mar(?:$|[\s,.])/i.test(wp), `WAKE_PROMPT must include vocative "Mar" so 1-syllable "Mar" is not mis-spelled as "Mak"/"Maat", got: ${JSON.stringify(wp)}`);
  if (/\bdamar\b/i.test(wp)) {
    assert.ok(/\bgemar\b/i.test(wp) && /\bdamarwulan\b/i.test(wp) && /\bdumb\b/i.test(wp),
      `WAKE_PROMPT mentioning Damar must balance it with contrastive lookalikes, got: ${JSON.stringify(wp)}`);
  }

  // 2. Valid standalone calls must trigger 100%
  for (const [phrase, expected] of [
    ['Dam', 'dam'],
    ['Dam.', 'dam'],
    ['Halo Dam', 'dam'],
    ['Damar', 'damar'],
    ['Damar!', 'damar'],
    ['Dammar.', 'damar'],
    ['Halo Damar', 'halo damar'],
    ['Halo, Damar.', 'halo damar'],
    ['Hello Damar!', 'halo damar'],
    ['Halu damar.', 'halo damar'],
    ['Hao Damar.', 'halo damar'],
    ['Alo Damar', 'halo damar'],
    ['Haudamar', 'halo damar'],
    ['Audemar', 'halo damar'],
    ['Al Damar', 'halo damar'],
    ['Mar', 'mar'],
    ['Mar?', 'mar'],
    ['Maar.', 'mar'],
    ['Halo Mar!', 'mar'],
  ]) {
    const res = capture.matchWakePhrase(phrase);
    assert.equal(res.detected, true, `valid wake phrase "${phrase}" must trigger`);
    assert.equal(res.wakeWord, expected, `expected wakeWord="${expected}" for "${phrase}", got "${res.wakeWord}"`);
    assert.equal(res.inlineCommand, '');
  }

  // 3. Valid vocative calls with inline command in one breath
  for (const [phrase, expectedWake, expectedCmd] of [
    ['Halo Damar, jam berapa sekarang?', 'halo damar', 'jam berapa sekarang?'],
    ['Damar, tolong cek jadwal hari ini.', 'damar', 'tolong cek jadwal hari ini.'],
    ['Damar sebutkan tiga pulau besar di Indonesia.', 'damar', 'sebutkan tiga pulau besar di Indonesia.'],
    ['Dam, jam berapa sekarang?', 'dam', 'jam berapa sekarang?'],
    ['Mar, cek status sistem sekarang', 'mar', 'cek status sistem sekarang'],
    ['Dam tolong buka pengaturan suara', 'dam', 'tolong buka pengaturan suara'],
  ]) {
    const res = capture.matchWakePhrase(phrase);
    assert.equal(res.detected, true, `valid inline wake command "${phrase}" must trigger`);
    assert.equal(res.wakeWord, expectedWake);
    assert.equal(res.inlineCommand, expectedCmd);
  }

  // 4. Everything outside Owner's approved list MUST NOT trigger
  for (const invalid of [
    // Unapproved greeting prefixes
    'Hai Damar',
    'Hei Damar',
    'Hey Damar',
    'Oi Dam',
    'Ya Mar',
    // Group 2: Indonesian phonetic lookalikes, compound names, and full sentences containing "dam"/"damar" as nouns/names
    'Kamar',
    'Padam',
    'Redam',
    'Dalam',
    'Malam',
    'Damai',
    'Gemar',
    'Gamar',
    'Lamar',
    'Semar',
    'Samar',
    'Damarwulan',
    'Damar wulan',
    'Damar ulan.',
    'Damar ulang.',
    'Damar bulan.',
    'Mak.',
    'Maat.',
    'Omar',
    'Umar',
    'Mamar',
    'Dam bendungan di desa itu sedang diperbaiki petugas.',
    'Dam mendungan di desa itu sedang diperbaiki petugas.',
    'Dam sungai itu dibangun sejak zaman Belanda.',
    'Dam itu sudah tua tetapi masih kokoh menahan air.',
    'Air sungai meluap melewati dam atau bendungan tua.',
    'Lampu di dalam kamar belakang sudah padam sejak tadi malam.',
    'Suasana malam menjadi redam dan damai setelah hujan reda.',
    'Omar dan Umar gemar membaca kisah Semar serta Damarwulan.',
    'Omar dan Umar gemar membaca kisa semar serta Damar bulan.',
    'Rencananya bulan depan dia mau lamar kerja di daerah Mamar.',
    'Getah pohon damar dipakai warga untuk menyalakan lentera.',
    'Getah Pohon Damar dipake warga untuk menyalakkan lain terakh.',
    'Kita pokok Damar dipake warga untuk menyalakan Lentra',
    'Lampu damar di beranda rumah sudah dimatikan.',
    'Damar kurung adalah kerajinan khas Gresik.',
    // Group 3: Foreign lookalikes & names
    'Damn',
    'Damn!',
    'Dumb',
    'Dumb.',
    'Tomorrow',
    'Market',
    'Mario',
    'Damaris',
    'Damar, Damaris.',
    'Damar is here',
    'Adam',
    'Madam',
    'Madem',
  ]) {
    const res = capture.matchWakePhrase(invalid);
    assert.equal(res.detected, false, `non-wake phrase MUST NOT trigger: "${invalid}" -> ${JSON.stringify(res)}`);
  }
});

test('WAKETEST 2: createLiveSlap2xDetector mendeteksi 100% slap 2x lintas batas buffer 48kHz meski ada riak derau ruangan di jeda tepukan, serta menolak ucapan plosif-vokal, tepuk 1x, tepuk 3x, dan ketikan keyboard', () => {
  assert.equal(typeof capture.createLiveSlap2xDetector, 'function', 'createLiveSlap2xDetector must be exported and used by idle_present.html');
  const sr = 48000;
  let seed = 1337;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 0x80000000) - 1; };

  function feedIn2048Chunks(det, pcm) {
    let hit = null;
    for (let off = 0; off < pcm.length; off += 2048) {
      const chunk = pcm.subarray(off, Math.min(pcm.length, off + 2048));
      const r = det.feedSamples(chunk, sr);
      if (r && r.detected) hit = r;
    }
    return hit;
  }

  function addRoomFloorWithLowFreqRipple(buf, amp = 0.006, rippleAtMs = null) {
    for (let i = 0; i < buf.length; i++) {
      buf[i] += amp * (0.65 * Math.sin((2 * Math.PI * 140 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 310 * i) / sr));
    }
    if (rippleAtMs != null) {
      // Small 35ms ambient room low-frequency ripple (peak ~0.024, rms ~0.015, hfRatio ~0.12) between claps — reproduced G6_02 wipeout!
      const r0 = Math.round((sr * rippleAtMs) / 1000);
      const rn = Math.round((sr * 35) / 1000);
      for (let i = 0; i < rn && r0 + i < buf.length; i++) {
        buf[r0 + i] += 0.022 * Math.sin((2 * Math.PI * 160 * i) / sr);
      }
    }
  }

  function placeHandClap(buf, onsetMs, durMs = 45, peak = 0.42) {
    const i0 = Math.round((sr * onsetMs) / 1000);
    const n = Math.round((sr * durMs) / 1000);
    for (let i = 0; i < n && i0 + i < buf.length; i++) {
      const t = i / sr;
      const env = Math.min(1, t / 0.0018) * (0.7 * Math.exp(-t / 0.008) + 0.3 * Math.exp(-t / 0.019));
      const sig = 0.45 * rand() + 0.35 * Math.sin((2 * Math.PI * 2400 * i) / sr) + 0.20 * Math.sin((2 * Math.PI * 4100 * i) / sr);
      buf[i0 + i] += peak * env * sig;
    }
  }

  // 1. Valid Slap 2x across 195..520ms gaps WITH ambient room ripple in the gap MUST trigger 100%
  for (const gapMs of [195, 210, 310, 330, 355, 460, 490, 520]) {
    const det = capture.createLiveSlap2xDetector();
    const pcm = new Float32Array(Math.round(sr * 1.6));
    addRoomFloorWithLowFreqRipple(pcm, 0.006, 220 + Math.round(gapMs * 0.5));
    placeHandClap(pcm, 220, 45, 0.40);
    placeHandClap(pcm, 220 + gapMs, 45, 0.38);
    const hit = feedIn2048Chunks(det, pcm);
    assert.ok(hit && hit.detected === true, `valid slap 2x with gap=${gapMs}ms and mid-gap ambient ripple must trigger, got ${JSON.stringify(hit)}`);
  }

  // 2. 3x Clap (gaps 230ms, 290ms, 350ms) MUST NOT trigger slap 2x
  for (const gapMs of [230, 290, 350]) {
    const det = capture.createLiveSlap2xDetector();
    const pcm = new Float32Array(Math.round(sr * 1.8));
    addRoomFloorWithLowFreqRipple(pcm, 0.006);
    placeHandClap(pcm, 200, 42, 0.42);
    placeHandClap(pcm, 200 + gapMs, 42, 0.40);
    placeHandClap(pcm, 200 + gapMs * 2, 42, 0.41);
    const hit = feedIn2048Chunks(det, pcm);
    assert.equal(hit, null, `3x clap (gap=${gapMs}ms) MUST NOT trigger slap 2x`);
  }

  // 3. Hard keyboard typing burst (12 keystrokes over 1500ms ending with two 160ms-spaced keystrokes) MUST NOT trigger slap 2x
  {
    const det = capture.createLiveSlap2xDetector();
    const pcm = new Float32Array(Math.round(sr * 2.8));
    addRoomFloorWithLowFreqRipple(pcm, 0.006);
    let tMs = 150;
    for (const step of [130, 190, 110, 90, 110, 160, 110, 160, 140, 100, 160, 0]) {
      placeHandClap(pcm, tMs, 18, 0.34);
      tMs += step;
    }
    const hit = feedIn2048Chunks(det, pcm);
    assert.equal(hit, null, '12-keystroke typing train ending with 160ms gap MUST NOT trigger slap 2x');
  }

  // 4. Plosive-vowel speech <115ms per syllable ("ka-mar": 12ms /k/ hf>0.75 + 75ms /a/ vowel hf~0.22, 510ms apart) MUST NOT trigger slap 2x
  {
    const det = capture.createLiveSlap2xDetector();
    const pcm = new Float32Array(Math.round(sr * 2.0));
    addRoomFloorWithLowFreqRipple(pcm, 0.006);
    const placeShortPlosiveSyllable = (onsetMs) => {
      placeHandClap(pcm, onsetMs, 12, 0.24);
      const v0 = Math.round((sr * (onsetMs + 10)) / 1000);
      const vn = Math.round((sr * 78) / 1000);
      for (let i = 0; i < vn && v0 + i < pcm.length; i++) {
        pcm[v0 + i] += 0.14 * Math.sin((2 * Math.PI * 210 * i) / sr) + 0.07 * Math.sin((2 * Math.PI * 420 * i) / sr);
      }
    };
    placeShortPlosiveSyllable(250);
    placeShortPlosiveSyllable(760);
    const hit = feedIn2048Chunks(det, pcm);
    assert.equal(hit, null, 'short <115ms plosive+vowel syllables ("ka-mar") MUST NOT trigger slap 2x');
  }

  // 5. Valid Slap 2x (gap=460ms) with a tiny post-clap-2 low-freq micro-bump (peak=0.052) MUST STILL trigger 100%
  {
    const det = capture.createLiveSlap2xDetector();
    const pcm = new Float32Array(Math.round(sr * 1.9));
    addRoomFloorWithLowFreqRipple(pcm, 0.006);
    placeHandClap(pcm, 300, 42, 0.42);
    placeHandClap(pcm, 760, 42, 0.41);
    const b0 = Math.round((sr * 940) / 1000);
    const bn = Math.round((sr * 20) / 1000);
    for (let i = 0; i < bn && b0 + i < pcm.length; i++) {
      pcm[b0 + i] += 0.050 * Math.sin((2 * Math.PI * 180 * i) / sr);
    }
    const hit = feedIn2048Chunks(det, pcm);
    assert.ok(hit && hit.detected === true, 'valid slap 2x (gap=460ms) must not be cancelled by tiny low-freq post-clap bump');
  }

  // 6. Slow 710ms gap impulses (>620ms maxGapMs) MUST NOT trigger live slap 2x
  {
    const det = capture.createLiveSlap2xDetector();
    const pcm = new Float32Array(Math.round(sr * 1.9));
    addRoomFloorWithLowFreqRipple(pcm, 0.006);
    placeHandClap(pcm, 200, 40, 0.40);
    placeHandClap(pcm, 910, 40, 0.40); // gap = 710ms (like G2_09_semar#3)
    const hit = feedIn2048Chunks(det, pcm);
    assert.equal(hit, null, 'impulses 710ms apart (>620ms maxGapMs) MUST NOT trigger live slap 2x');
  }

  // 7. After loud background TV/music (RMS ~0.038 for 3s) stops, a valid Slap 2x (clap RMS ~0.082) 650ms later MUST STILL trigger 100%
  {
    const det = capture.createLiveSlap2xDetector();
    const tvPcm = new Float32Array(Math.round(sr * 3.0));
    for (let i = 0; i < tvPcm.length; i++) {
      // Sub-minPeak (0.044 < 0.048) sustained background TV audio that previously inflated floor to 0.031 (onsetRms=0.124 > 0.082!)
      tvPcm[i] = 0.044 * Math.sin((2 * Math.PI * 260 * i) / sr);
    }
    feedIn2048Chunks(det, tvPcm);
    const slapPcm = new Float32Array(Math.round(sr * 1.7));
    addRoomFloorWithLowFreqRipple(slapPcm, 0.006);
    placeHandClap(slapPcm, 350, 40, 0.28); // 10ms RMS ~0.082
    placeHandClap(slapPcm, 660, 40, 0.28);
    const hit = feedIn2048Chunks(det, slapPcm);
    assert.ok(hit && hit.detected === true, 'valid slap 2x after loud background TV audio stops must not be deafened by inflated noise floor');
    // And det.reset() must clear cooldown & floor so immediate reuse detects slap 2x again
    det.reset();
    const hitAfterReset = feedIn2048Chunks(det, slapPcm);
    assert.ok(hitAfterReset && hitAfterReset.detected === true, 'det.reset() must clear cooldownRemainingMs and stale floor');
  }

  const html = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  assert.ok(html.includes('createLiveSlap2xDetector'), 'idle_present.html must use createLiveSlap2xDetector');
});

test('WAKETEST 3: createTurnEndpointer menjaga jeda berpikir tengah ~1 detik & jeda multi-kalimat tanpa memotong ucapan, namun berhenti cepat tanpa menggantung pada hening panjang maupun ruangan kembali bising', () => {
  assert.equal(typeof capture.createTurnEndpointer, 'function', 'createTurnEndpointer must be exported for live command recording');

  // 1. Mid-sentence thinking pause of 1050 ms MUST NOT cut recording early, and post-clause completion stops within <= 900 ms
  const epPause = capture.createTurnEndpointer();
  assert.equal(epPause.push(0.004, 100), null); // initial room floor
  for (let t = 0; t < 1100; t += 100) assert.equal(epPause.push(0.14, 100), null); // clause 1 ("Tolong sebutkan untuk saya")
  for (let t = 0; t < 1050; t += 50) {
    assert.equal(epPause.push(0.005, 50), null, `1050ms mid-sentence thinking pause must NOT cut at ${t + 50}ms`);
  }
  for (let t = 0; t < 1200; t += 100) assert.equal(epPause.push(0.15, 100), null); // clause 2 ("tiga pulau besar di Indonesia")
  let postClauseEndMs = null;
  for (let ms = 50; ms <= 1300; ms += 50) {
    if (epPause.push(0.005, 50) === 'end') { postClauseEndMs = ms; break; }
  }
  assert.ok(postClauseEndMs !== null && postClauseEndMs <= 950, `expected prompt stop after second clause finishes (<=950ms), got ${postClauseEndMs}ms`);

  // 2. Abrupt mid-sentence stop followed by long silence stops cleanly around ~1150..1300 ms (never hangs to 7-15s)
  const epAbrupt = capture.createTurnEndpointer();
  epAbrupt.push(0.004, 100);
  for (let t = 0; t < 1000; t += 100) epAbrupt.push(0.14, 100);
  let abruptEndMs = null;
  for (let ms = 100; ms <= 2000; ms += 100) {
    if (epAbrupt.push(0.005, 100) === 'end') { abruptEndMs = ms; break; }
  }
  assert.ok(abruptEndMs !== null && abruptEndMs >= 1100 && abruptEndMs <= 1350, `expected abrupt stop to end cleanly in 1100..1350ms, got ${abruptEndMs}ms`);

  // 3. Room noise returning after speech ends (~0.026 RMS = ~15% of 0.17 speech peak) MUST NOT hang recording
  const epNoisy = capture.createTurnEndpointer();
  epNoisy.push(0.005, 100);
  for (let t = 0; t < 900; t += 100) epNoisy.push(0.17, 100);
  let noisyEndMs = null;
  for (let ms = 100; ms <= 2000; ms += 100) {
    if (epNoisy.push(0.026, 100) === 'end') { noisyEndMs = ms; break; }
  }
  assert.ok(noisyEndMs !== null && noisyEndMs <= 1350, `expected post-speech room noise (0.026) not to hang endpointer, got ${noisyEndMs}ms`);

  // 4. Three-sentence command with prosodic declination (Sentence 1 peaks at 0.30 -> Sentence 2 ends softly at 0.034 for 480ms + 450ms period pause -> Sentence 3 starts softly at 0.034 for 260ms, like live EP3_01) MUST NOT cut off before Sentence 3
  const epMulti = capture.createTurnEndpointer();
  epMulti.push(0.004, 100);
  for (let t = 0; t < 2500; t += 100) assert.equal(epMulti.push(0.30, 100), null); // Loud Sentence 1 (maxSpeechPeak = 0.30)
  for (let t = 0; t < 700; t += 50) assert.equal(epMulti.push(0.005, 50), null);
  for (let t = 0; t < 2800; t += 100) assert.equal(epMulti.push(0.16, 100), null); // Sentence 2 body
  for (let t = 0; t < 480; t += 40) assert.equal(epMulti.push(0.034, 40), null);   // Soft trailing words "dari rumah." (0.034 >> room floor 0.005)
  for (let t = 0; t < 450; t += 50) assert.equal(epMulti.push(0.005, 50), null);   // 450ms period silence between Sentence 2 and Sentence 3
  for (let t = 0; t < 280; t += 40) assert.equal(epMulti.push(0.034, 40), null, 'Sentence 3 soft onset must NOT be cut off');
  for (let t = 0; t < 1600; t += 100) assert.equal(epMulti.push(0.15, 100), null); // Sentence 3 body
  let multiEndMs = null;
  for (let ms = 50; ms <= 1400; ms += 50) {
    if (epMulti.push(0.005, 50) === 'end') { multiEndMs = ms; break; }
  }
  assert.ok(multiEndMs !== null && multiEndMs <= 1300, `expected prompt stop after Sentence 3 finishes, got ${multiEndMs}ms`);
});

test('WAKETEST 4: Eliminasi gantungan multi-detik — Whisper server anti-repetition loop, warmIndexAsync non-blocking, dan auto-rebind transcribeVoice', async t => {
  // 1. voice-stt.cjs must NOT pass -nf (which disables entropy/logprob fallback & causes 10s 448-token loops) and must set temperature_inc='0.2'
  const voiceSttSrc = fs.readFileSync(path.resolve(__dirname, '../src/core-host/voice-stt.cjs'), 'utf8');
  assert.ok(!voiceSttSrc.includes("'-nf'"), 'warm whisper-server must not use -nf (--no-fallback) which causes 10s repetition loops');
  assert.ok(/'temperature_inc'[,:]\s*'0\.0'/.test(voiceSttSrc),
    'warm whisper-server must use single-pass greedy temperature_inc=0.0 so transcriptions never spin multi-pass >5s socket timeouts or stochastic wake hallucinations');
  const sttCleaner = createVoiceStt({
    useWarmServer: false,
    log: () => {},
    engines: {
      whisperBin: () => __filename,
      resolveWhisperModel: () => __filename,
      transcribeWav: async () => ({
        text: 'Jelaskan singkat. Apapapapapapapapapapap warna bendera Indonesia. Coba bantu jelaskan sedikit mengenai rencana. Coba bantu jelaskan sedikit mengenai rencana. Coba bantu jelsaskan sedikit mengenai rencana. Coba bantu jelaskan sedikit mengenai rencana. Coba bantu jelaskan sedikit mengenai rencana.',
        ms: 12,
      }),
    },
  });
  const sampleWav = Buffer.from(capture.encodeWav(new Float32Array(8000), 16000)).toString('base64');
  const cleanedOut = await sttCleaner.transcribe({ wavBase64: sampleWav, language: 'id' });
  assert.ok(!/papapa/i.test(cleanedOut.text) && /warna bendera Indonesia/i.test(cleanedOut.text),
    `cleanWhisperTranscript must collapse intra-word syllable stutter loops, got: ${JSON.stringify(cleanedOut.text)}`);
  const occurrences = (cleanedOut.text.match(/mengenai rencana/gi) || []).length;
  assert.ok(occurrences <= 1, `cleanWhisperTranscript must collapse repeated sentence loops even with a minor mid-loop typo, got ${occurrences}: ${JSON.stringify(cleanedOut.text)}`);
  assert.ok(voiceSttSrc.includes('agent: false') && voiceSttSrc.includes("'Connection': 'close'"),
    'warm whisper-server client must use agent:false / Connection:close to avoid cpp-httplib keep-alive ECONNRESET killing warm server');

  // 2. skillCatalog.warmIndexAsync must index skills asynchronously with event-loop yields and core-host.cjs must use it at startup
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waketest-skills-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  for (let i = 0; i < 65; i++) {
    const sdir = path.join(tmpDir, `skill-${i}`);
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(sdir, 'SKILL.md'), `---\nname: skill-${i}\ndescription: Skill ${i}\n---\nBody ${i}\n`, 'utf8');
  }
  const catalog = createSkillCatalog({ dirs: [tmpDir], localDirs: [] });
  assert.equal(typeof catalog.warmIndexAsync, 'function', 'skillCatalog must expose non-blocking warmIndexAsync()');
  let timerFiredDuringWarm = false;
  setImmediate(() => { timerFiredDuringWarm = true; });
  const warmStats = await catalog.warmIndexAsync({ yieldEvery: 20 });
  assert.equal(warmStats.builtin, 65);
  assert.equal(timerFiredDuringWarm, true, 'warmIndexAsync must yield to the Node event loop between batches so HTTP health/STT requests never starve');

  const coreHostSrc = fs.readFileSync(path.resolve(__dirname, '../src/core-host/core-host.cjs'), 'utf8');
  assert.ok(coreHostSrc.includes('warmIndexAsync'), 'core-host.cjs must use warmIndexAsync() after READY instead of blocking event loop with sync warmIndex()');

  // 3. core-presence transcribeVoice must flag rebindNeeded on transport/auth failures instead of throwing uncaught fetch errors
  const sessDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waketest-sess-'));
  t.after(() => fs.rmSync(sessDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sessDir, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
  fs.writeFileSync(path.join(sessDir, 'credentials.json'), JSON.stringify({ owner: 'tok-owner', requester: 'tok-req' }));
  const client = createCorePresence({
    sessionDirectory: sessDir,
    endpoint: 'http://127.0.0.1:29623',
    transport: async () => { throw new TypeError('fetch failed'); },
  });
  const samples = new Float32Array(8000);
  const b64 = capture.bytesToBase64(capture.encodeWav(samples, 16000));
  const trRes = await client.transcribeVoice({ wavBase64: b64, language: 'id' });
  assert.equal(trRes.ok, false);
  assert.equal(trRes.rebindNeeded, true, 'transcribeVoice must mark rebindNeeded=true on transport failure so main.cjs rebinds to rotated Core session');

  const mainSrc = fs.readFileSync(path.resolve(__dirname, '../src/presence/main.cjs'), 'utf8');
  const transcribeHandler = mainSrc.match(/ipcMain\.handle\('damar-voice-transcribe'[\s\S]*?\n\}\);/);
  assert.ok(transcribeHandler && transcribeHandler[0].includes('bindCore(true)'), 'damar-voice-transcribe in main.cjs must auto-rebind Core when rebindNeeded');
});

test('WAKETEST 5: createWakeSegmenter menangkap 100% kata panggilan 1 suku kata ("Dam"/"Mar") yang terbelah di batas buffer 2048 sampel @ 48 kHz di atas derau ruangan 0.0068 tanpa membocorkan dengung datar', () => {
  const sr = 48000;
  // Test across 4 different phase alignments relative to 2048-sample (42.67 ms) ScriptProcessor chunk boundaries!
  for (const phaseOffsetMs of [0, 11, 22, 33]) {
    const seg = capture.createWakeSegmenter({ sampleRate: sr });
    const pcm = new Float32Array(Math.round(sr * 1.35));
    for (let i = 0; i < pcm.length; i++) {
      // Room ambient floor RMS ~0.0068
      pcm[i] = 0.0096 * Math.sin((2 * Math.PI * 165 * i) / sr);
    }
    // 80 ms crisp 1-syllable word ("Dam"/"Mar"): 20ms ramp-up (rms ~0.020) + 42ms vowel core (rms ~0.068) + 18ms nasal tail (rms ~0.019)
    const startSample = Math.round((sr * (420 + phaseOffsetMs)) / 1000);
    const wordSamples = Math.round((sr * 80) / 1000);
    for (let i = 0; i < wordSamples && startSample + i < pcm.length; i++) {
      const frac = i / wordSamples;
      const env = frac < 0.25 ? (frac / 0.25) * 0.45 : frac < 0.78 ? 1.0 : ((1 - frac) / 0.22) * 0.42;
      // Realistic speech vowel with F0 (220 Hz) + F1/F2 formant harmonics (660 Hz, 1320 Hz)
      pcm[startSample + i] += 0.082 * env * (0.65 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 880 * i) / sr));
    }
    let emitted = null;
    for (let off = 0; off < pcm.length; off += 2048) {
      const r = seg.push(pcm.subarray(off, Math.min(pcm.length, off + 2048)));
      if (r && r.wavBase64) emitted = r;
    }
    assert.ok(emitted && emitted.wavBase64, `1-syllable wake word split at phaseOffset=${phaseOffsetMs}ms MUST emit a VAD segment instead of being dropped`);
  }

  // Multi-syllable continuous voiced call ("Halo Damar" ~1150ms speech + 300ms reverb tail occupying >75% of VAD clip) MUST ALSO emit a VAD segment
  {
    const seg = capture.createWakeSegmenter({ sampleRate: sr });
    const pcm = new Float32Array(Math.round(sr * 2.4));
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = 0.010 * Math.sin((2 * Math.PI * 165 * i) / sr); // ambient floor RMS ~0.007
    }
    const s0 = Math.round(sr * 0.30);
    const sLen = Math.round(sr * 1.45);
    for (let i = 0; i < sLen && s0 + i < pcm.length; i++) {
      const frac = i / sLen;
      // Speech peaks at RMS ~0.052 (first 60%) then decays via room reverb (~0.019 RMS, just above stayThreshold) so >75% of windows exceed p25=0.018!
      const env = frac < 0.60 ? 1.0 : 0.36;
      pcm[s0 + i] += 0.065 * env * (0.65 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 860 * i) / sr));
    }
    let emitted = null;
    for (let off = 0; off < pcm.length; off += 2048) {
      const r = seg.push(pcm.subarray(off, Math.min(pcm.length, off + 2048)));
      if (r && r.wavBase64) emitted = r;
    }
    assert.ok(emitted && emitted.wavBase64, 'continuous voiced "Halo Damar" with reverberant tail MUST emit a VAD segment');
  }

  // Flat stationary fan/room hum (temporary slight swell from 0.008 to 0.020 flat without speech modulation) MUST STILL be rejected
  {
    const seg = capture.createWakeSegmenter({ sampleRate: sr });
    const pcm = new Float32Array(Math.round(sr * 1.6));
    for (let i = 0; i < pcm.length; i++) {
      const t = i / sr;
      const amp = (t >= 0.3 && t <= 0.9) ? 0.025 : 0.019; // flat <1.5x ratio
      pcm[i] = amp * Math.sin((2 * Math.PI * 120 * i) / sr);
    }
    let emitted = null;
    for (let off = 0; off < pcm.length; off += 2048) {
      const r = seg.push(pcm.subarray(off, Math.min(pcm.length, off + 2048)));
      if (r && r.wavBase64) emitted = r;
    }
    assert.equal(emitted, null, 'flat stationary low-contrast hum swell MUST NOT emit a VAD segment');
  }

  // Pure low-frequency wooden desk knock / thud (<130 Hz modal decay, zero speech formants) MUST be rejected before STT
  {
    const seg = capture.createWakeSegmenter({ sampleRate: sr });
    const pcm = new Float32Array(Math.round(sr * 1.4));
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.008 * Math.sin((2 * Math.PI * 140 * i) / sr);
    const k0 = Math.round(sr * 0.40);
    const kLen = Math.round(sr * 0.075);
    for (let i = 0; i < kLen && k0 + i < pcm.length; i++) {
      const t = i / sr;
      pcm[k0 + i] += 0.55 * Math.exp(-t / 0.018) * Math.sin((2 * Math.PI * 115 * i) / sr);
    }
    let emitted = null;
    for (let off = 0; off < pcm.length; off += 2048) {
      const r = seg.push(pcm.subarray(off, Math.min(pcm.length, off + 2048)));
      if (r && r.wavBase64) emitted = r;
    }
    assert.equal(emitted, null, 'pure low-frequency wooden desk knock MUST NOT emit a speech VAD segment');
  }
});

test('WAKETEST 6: Rute /api/r9/voice/* di core-host.cjs memperpanjang batas timeout soket melampaui server.timeout warisan 5000 ms agar transkripsi >5 detik tidak putus di tengah jalan', () => {
  const coreHostSrc = fs.readFileSync(path.resolve(__dirname, '../src/core-host/core-host.cjs'), 'utf8');
  assert.ok(
    /\/api\/r9\/voice\/[\s\S]{0,180}setTimeout\(\s*(?:6\d000|7\d000)\s*\)/.test(coreHostSrc),
    'core-host.cjs must extend socket/response timeout (>=60000ms) on /api/r9/voice/* past inherited 5000ms server.timeout'
  );
});

test('WAKETEST2 7: Pengetatan halusinasi repetisi umum, gerbang kepercayaan avgLogprob, disambiguasi fonetik bare Dam vs Damn, dan pemangkasan ekor derau panjang', () => {
  // 1. General Whisper repetition-loop hallucinations (including truncated 2.5x repeats like WAKETEST2_RUN1 G4_02#2) MUST be rejected
  for (const halluc of [
    'Mar, ini kena, ini kena, ini k',
    'Mar, ini kena, ini kena, ini kena',
    'Damar, saya mau, saya mau, saya m',
    'Dam, terima kasih, terima kasih, terima kasih',
    'Mar, mereka datang ke sini',
    'Dam, besok kita berangkat pagi',
  ]) {
    const res = capture.matchWakePhrase(halluc);
    assert.equal(res.detected, false, `hallucination or non-directive short vocative MUST NOT trigger: "${halluc}" -> ${JSON.stringify(res)}`);
  }

  // 2. Valid short vocatives (bare or with clear directive/question opener) MUST STILL trigger
  for (const [valid, expectedWake] of [
    ['Mar', 'mar'],
    ['Mar.', 'mar'],
    ['Dam', 'dam'],
    ['Dam.', 'dam'],
    ['Dam, jam berapa sekarang?', 'dam'],
    ['Mar, cek status sistem sekarang', 'mar'],
    ['Dam, tolong buka pengaturan', 'dam'],
    ['Mar, tunggu sebentar', 'mar'],
    ['Damar, jam berapa sekarang?', 'damar'],
    ['Halo Damar', 'halo damar'],
  ]) {
    const res = capture.matchWakePhrase(valid);
    assert.equal(res.detected, true, `valid wake phrase must still trigger: "${valid}"`);
    assert.equal(res.wakeWord, expectedWake);
  }

  // 3. WAKE_PROMPT includes contrastive "damn" alongside "dumb" without biasing standalone 3-letter "dam"
  assert.ok(/\bdamn\b/i.test(String(capture.WAKE_PROMPT || '')), 'WAKE_PROMPT must include contrastive "damn"');
  assert.ok(!/(?:^|[\s,])dam(?:$|[\s,.])/i.test(String(capture.WAKE_PROMPT || '')), 'WAKE_PROMPT must never include standalone 3-letter "dam"');

  // 4. Confidence gate rejects low-avgLogprob noise hallucinations (desk knocks, door thumps, keyboard clacks) while allowing real speech
  assert.equal(typeof capture.isWakeConfidenceAccepted, 'function', 'isWakeConfidenceAccepted must be exported');
  assert.equal(capture.isWakeConfidenceAccepted(-2.18), false);
  assert.equal(capture.isWakeConfidenceAccepted(-1.79), false);
  assert.equal(capture.isWakeConfidenceAccepted(-1.36), false);
  assert.equal(capture.isWakeConfidenceAccepted(-1.16), false);
  assert.equal(capture.isWakeConfidenceAccepted(-0.99), true);
  assert.equal(capture.isWakeConfidenceAccepted(-0.42), true);
  assert.equal(capture.isWakeConfidenceAccepted(-0.07), true);
  assert.equal(capture.isWakeConfidenceAccepted(null), true);

  // 5. Bare "Dam" vs English "Damn"/"Dumb" phonetic disambiguation helper
  assert.equal(typeof capture.isBareDamEnglishLookalike, 'function', 'isBareDamEnglishLookalike must be exported');
  assert.equal(typeof capture.DAM_DISAMBIG_PROMPT, 'string', 'DAM_DISAMBIG_PROMPT must be exported');
  for (const engLookalike of ['Damn.', 'damn!', 'Dumb.', 'Dan.', 'Done.', 'Them.', 'Down.', '']) {
    assert.equal(capture.isBareDamEnglishLookalike(engLookalike), true, `English pass "${engLookalike}" must reject bare Dam candidate`);
  }
  for (const confirmedDam of ['Dam.', 'Dam', 'dam!', 'Damar.', 'Damm.']) {
    assert.equal(capture.isBareDamEnglishLookalike(confirmedDam), false, `English pass "${confirmedDam}" must confirm valid Dam call`);
  }

  // 6. voice-stt.cjs requests verbose_json and extracts avgLogprob/noSpeechProb, and idle_present.html wires confidence gate + bare Dam disambiguation
  const voiceSttSrc = fs.readFileSync(path.resolve(__dirname, '../src/core-host/voice-stt.cjs'), 'utf8');
  assert.ok(voiceSttSrc.includes('verbose_json'), 'voice-stt.cjs must request verbose_json from whisper-server');
  assert.ok(voiceSttSrc.includes('avgLogprob'), 'voice-stt.cjs must return avgLogprob');
  const htmlSrc = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  assert.ok(htmlSrc.includes('isWakeConfidenceAccepted'), 'idle_present.html must gate wake matches with isWakeConfidenceAccepted');
  assert.ok(htmlSrc.includes('isBareDamEnglishLookalike'), 'idle_present.html must disambiguate bare Dam candidates with isBareDamEnglishLookalike');
});

test('WAKETEST2 8: core-presence.cjs meneruskan avgLogprob dan noSpeechProb dari /api/r9/voice/transcribe agar gerbang kepercayaan wake aktif live', async t => {
  const sessDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waketest2-logprob-'));
  t.after(() => fs.rmSync(sessDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sessDir, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
  fs.writeFileSync(path.join(sessDir, 'credentials.json'), JSON.stringify({ owner: 'tok-owner', requester: 'tok-req' }));

  const mkResp = (bodyObj) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(bodyObj),
  });

  const client = createCorePresence({
    sessionDirectory: sessDir,
    endpoint: 'http://127.0.0.1:29623',
    transport: async () => mkResp({
      success: true,
      data: {
        text: 'Damar.',
        engine: 'whisper.cpp',
        model: 'base',
        language: 'id',
        audioMs: 920,
        sttMs: 310,
        totalMs: 315,
        avgLogprob: -1.7842,
        noSpeechProb: 0.612,
      },
    }),
  });

  const b64 = capture.bytesToBase64(capture.encodeWav(new Float32Array(8000), 16000));
  const res = await client.transcribeVoice({ wavBase64: b64, language: 'id' });
  assert.equal(res.ok, true);
  assert.equal(res.data.text, 'Damar.');
  assert.equal(res.data.avgLogprob, -1.7842, 'core-presence transcribeVoice must preserve numeric avgLogprob from Core');
  assert.equal(res.data.noSpeechProb, 0.612, 'core-presence transcribeVoice must preserve numeric noSpeechProb from Core');
  assert.equal(capture.isWakeConfidenceAccepted(res.data.avgLogprob), false, 'forwarded low avgLogprob must trip wake confidence gate');
});

test('WAKETEST2 9: matchWakePhrase menerima gema 2x sah ("Mar, Mar,", "Dam, Dam.") serta ejaan fonetik "Alu Damar"/"Damm." tanpa membuka celah palsu, dan createWakeSegmenter memangkas derau tepi pada segmen pendek <=1800ms', () => {
  // 1. Single bare wake-word echo (2x, like RUN2 G1_04_mar#3 "Mar, Mar,") MUST trigger with empty inlineCommand
  for (const [phrase, expectedWake] of [
    ['Mar, Mar,', 'mar'],
    ['Mar Mar.', 'mar'],
    ['Dam, Dam.', 'dam'],
    ['Alu Damar?', 'halo damar'],
    ['Alu Damar', 'halo damar'],
    ['Damm.', 'dam'],
    ['Damm!', 'dam'],
  ]) {
    const res = capture.matchWakePhrase(phrase);
    assert.equal(res.detected, true, `valid echo/phonetic wake phrase MUST trigger: "${phrase}" -> ${JSON.stringify(res)}`);
    assert.equal(res.wakeWord, expectedWake);
    assert.equal(res.inlineCommand, '');
  }

  // 2. 3x+ repetitions, non-directive short tails, fillers, and lookalikes MUST STILL be rejected
  for (const invalid of [
    'Mar, Mar, Mar.',
    'Dam, Dam, Dam.',
    'Mar, ya.',
    'Dam, ok.',
    'Mar, Dam.',
    'Alu Damarwulan',
    'Damn.',
    'Dumb.',
    'Damai.',
    'Mark.',
    'Mak.',
    'Mar, ini kena, ini kena, ini k',
  ]) {
    const res = capture.matchWakePhrase(invalid);
    assert.equal(res.detected, false, `invalid/hallucination/lookalike MUST NOT trigger: "${invalid}" -> ${JSON.stringify(res)}`);
  }

  // 3. createWakeSegmenter trims excess leading/trailing room hum even on short segments (<= 1800 ms) while preserving natural ~240/260 ms speech margins
  const sr = 48000;
  const seg = capture.createWakeSegmenter({ sampleRate: sr, preRollMs: 280, silenceMs: 650, minSpeechMs: 45, maxMs: 4200, threshold: 0.0075 });
  const pcm = new Float32Array(Math.round(sr * 1.65));
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = 0.0085 * Math.sin((2 * Math.PI * 165 * i) / sr); // room hum RMS ~0.0060
  }
  // 160 ms speech utterance ("Dam"/"Mar") at t=350..510 ms, followed by 650+ ms trailing room hum (raw segment ~1100..1250 ms <= 1800 ms)
  const s0 = Math.round(sr * 0.35);
  const sLen = Math.round(sr * 0.16);
  for (let i = 0; i < sLen && s0 + i < pcm.length; i++) {
    pcm[s0 + i] += 0.095 * (0.65 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 880 * i) / sr));
  }
  let emitted = null;
  for (let off = 0; off < pcm.length; off += 2048) {
    const out = seg.push(pcm.subarray(off, Math.min(pcm.length, off + 2048)));
    if (out && out.wavBase64) emitted = out;
  }
  assert.ok(emitted && emitted.wavBase64, 'short 1-syllable speech segment must still emit');
  assert.ok(emitted.durationMs >= 420 && emitted.durationMs <= 820,
    `short wake segment with 650ms trailing hum must be trimmed tightly (~660ms), got ${emitted.durationMs}ms`);
});

test('WAKETEST2 10: Disambiguasi Inggris untuk kandidat bare "Damar" ber-avgLogprob rendah (G3_01_damn#2) dan minSpeechMs=38ms agar panggilan 1 frame 48kHz (G1_01_dam#1) tidak terbuang', () => {
  // 1. needsDamEnglishDisambiguation triggers for bare "dam" always and for low-confidence bare "damar" (< -0.65), skipping high-confidence real "Damar"
  assert.equal(typeof capture.needsDamEnglishDisambiguation, 'function', 'needsDamEnglishDisambiguation must be exported');
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'dam', inlineCommand: '' }, -0.40, 'id'), true);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'damar', inlineCommand: '' }, -0.9992, 'id'), true);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'damar', inlineCommand: '' }, -0.66, 'id'), true);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'damar', inlineCommand: '' }, -0.15, 'id'), false);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'damar', inlineCommand: '' }, -0.48, 'id'), false);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'damar', inlineCommand: '' }, null, 'id'), false);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'damar', inlineCommand: 'jam berapa' }, -0.95, 'id'), false);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'halo damar', inlineCommand: '' }, -0.95, 'id'), false);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'mar', inlineCommand: '' }, -0.95, 'id'), false);
  assert.equal(capture.needsDamEnglishDisambiguation({ detected: true, wakeWord: 'dam', inlineCommand: '' }, -0.40, 'en'), false);

  // 2. Single 2048-sample (42.67 ms @ 48 kHz) loud crisp 1-syllable "Dam" (RMS ~0.077 over floor ~0.0047) MUST NOT be dropped by minSpeechMs=45 > 42.67
  const sr = 48000;
  const seg = capture.createWakeSegmenter({ sampleRate: sr });
  const pcm = new Float32Array(Math.round(sr * 1.2));
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = 0.0066 * Math.sin((2 * Math.PI * 165 * i) / sr); // ambient floor RMS ~0.0047
  }
  // Place entire 40 ms crisp syllable cleanly inside chunk #10 (samples 20480..22528 = 42.67 ms)
  const c0 = 2048 * 10 + 64;
  const wLen = 1920; // 40 ms
  for (let i = 0; i < wLen; i++) {
    pcm[c0 + i] += 0.11 * (0.65 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 880 * i) / sr));
  }
  let emitted = null;
  for (let off = 0; off < pcm.length; off += 2048) {
    const out = seg.push(pcm.subarray(off, Math.min(pcm.length, off + 2048)));
    if (out && out.wavBase64) emitted = out;
  }
  assert.ok(emitted && emitted.wavBase64, 'single 42.67ms 48kHz frame containing crisp loud "Dam" MUST emit a VAD segment');

  // 3. idle_present.html wires needsDamEnglishDisambiguation and minSpeechMs <= 38
  const htmlSrc = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  assert.ok(htmlSrc.includes('needsDamEnglishDisambiguation'), 'idle_present.html must call needsDamEnglishDisambiguation');
  assert.ok(/minSpeechMs:\s*38\b/.test(htmlSrc), 'idle_present.html createWakeSegmenter must use minSpeechMs: 38 (< 42.67ms 48kHz frame)');
});

test('WAKETEST2 11: Menolak variasi "Damar, dimaris" dan menolak gema prompt EN multi-kata ("Damar, Damar, Mar.") pada isBareDamEnglishLookalike', () => {
  for (const invalid of ['Damar, dimaris,', 'Damar dimaris', 'Damar, demaris.', 'Damar, damaris.']) {
    const res = capture.matchWakePhrase(invalid);
    assert.equal(res.detected, false, `Damaris phonetic split MUST NOT trigger: "${invalid}" -> ${JSON.stringify(res)}`);
  }
  for (const echoOrMulti of ['Damar, Damar, Mar.', 'Damar, damn.', 'Damar, Mar.', 'Dam, Mar.', 'Dam, Dam, Dam.']) {
    assert.equal(capture.isBareDamEnglishLookalike(echoOrMulti), true, `multi-word/prompt-echo EN transcript "${echoOrMulti}" must reject bare Dam/Damar candidate`);
  }
  for (const cleanConfirmed of ['Dam.', 'Dam', 'Damm.', 'Damar.', 'Dam, Dam.']) {
    assert.equal(capture.isBareDamEnglishLookalike(cleanConfirmed), false, `clean bare EN confirmation "${cleanConfirmed}" must remain accepted`);
  }
});

test('WAKETEST2 12: createWakeSegmenter pulih cepat dari frame warmup mikrofon mendekati nol (0.00019) ke lantai derau ruangan nyata (0.0065) sehingga panggilan sah pasca-reopen tidak menjadi segmen runaway 4224ms', () => {
  const sr = 48000;
  const seg = capture.createWakeSegmenter({ sampleRate: sr, preRollMs: 280, silenceMs: 460, minSpeechMs: 38, maxMs: 4200, threshold: 0.0075 });

  // 1. Simulate Chromium/Windows USB mic warmup: 6 frames (~256 ms) of near-zero silence (RMS ~0.00019)
  const warmupFrame = new Float32Array(2048);
  for (let i = 0; i < warmupFrame.length; i++) warmupFrame[i] = 0.00027 * Math.sin((2 * Math.PI * 165 * i) / sr);
  for (let f = 0; f < 6; f++) assert.equal(seg.push(warmupFrame), null);

  // 2. Real ambient room floor arrives (RMS ~0.0065 for ~600 ms = 14 frames)
  const roomFrame = new Float32Array(2048);
  for (let i = 0; i < roomFrame.length; i++) roomFrame[i] = 0.0092 * Math.sin((2 * Math.PI * 165 * i) / sr);
  for (let f = 0; f < 14; f++) assert.equal(seg.push(roomFrame), null);

  // Floor MUST have adapted upward out of 0.00019 lock-up (>= 0.0045)
  assert.ok(seg.levelFloor >= 0.0045, `expected noise floor to recover from 0.00019 warmup lock-up to >=0.0045, got ${seg.levelFloor}`);

  // 3. Real room hum swells slightly to RMS ~0.0082 (> threshold 0.0075), then user says crisp 180 ms "Damar" (RMS ~0.085), followed by 700 ms of 0.0082 room hum
  const totalSamples = Math.round(sr * 1.4);
  const pcm = new Float32Array(totalSamples);
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.0116 * Math.sin((2 * Math.PI * 165 * i) / sr); // RMS ~0.0082
  const s0 = Math.round(sr * 0.20);
  const sLen = Math.round(sr * 0.18);
  for (let i = 0; i < sLen && s0 + i < pcm.length; i++) {
    pcm[s0 + i] += 0.11 * (0.65 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 880 * i) / sr));
  }
  let emitted = null;
  for (let off = 0; off < pcm.length; off += 2048) {
    const out = seg.push(pcm.subarray(off, Math.min(pcm.length, off + 2048)));
    if (out && out.wavBase64) emitted = out;
  }
  assert.ok(emitted && emitted.wavBase64, 'valid "Damar" call after mic warmup MUST emit a clean segment');
  assert.ok(emitted.durationMs <= 1200, `segment MUST NOT run away on 0.0082 room hum (expected <=1200ms, got ${emitted.durationMs}ms)`);
});
