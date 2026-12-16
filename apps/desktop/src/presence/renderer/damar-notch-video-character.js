'use strict';
/* Damar Notch video character: the Owner's own character (chibi, navy hood,
 * gold flame emblem, amber eyes), delivered 2026-12-01 and installed
 * 2026-12-02 as the slot's character, replacing the interim Moci 2D.
 *
 * Slot contract (see damar-island.js, DamarNotchSlot): this module loads
 * after damar-notch-moci.js, so its registration wins the slot. The island
 * calls create(ctx) once, attach(mini) + attach(stage), start(), greet(),
 * then drives the character through invoke(): playIntro, playGreet,
 * setEmote ('siaga' | 'senang' | 'pulih' | 'berpikir' from the behavior
 * engine), celebrate, reactError, reactQuestion, reactDecision, poke,
 * setGesture, setMediaPlaying, setSpeaking, setGaze, setHover.
 *
 * Rendering: animated WebP clips in <img> elements, keyed from the Owner's
 * own videos (10 expression clips + the peek-a-boo intro) and served from
 * /notch-char/ by the renderer allowlist. Costume clips (chef, hacker,
 * matadewa, detective) come from the Owner's chroma-screen videos sent the
 * same day; setCostume() plays them as the loop while the behavior engine
 * dresses the character for the work on screen. <video> cannot be used here: the
 * damar-presence:// scheme handler does not serve media Chromium accepts
 * (MEDIA_ERR_SRC_NOT_SUPPORTED, verified live 2026-12-02), while images
 * load fine. Expression clips are encoded ping-pong so loops have no seam.
 * No audio: the spoken voice pipeline is a separate path, untouched here.
 */
(function () {
  var BASE = '/notch-char/';
  // Emote and reaction names -> clip stem. The behavior engine only emits
  // siaga/senang/pulih/berpikir; the rest are aliases for island invokes.
  var EMOTE_CLIP = {
    idle: 'intro', tenang: 'intro', pulih: 'intro', // owner 2026-12-02: notch idle pakai video intro kiriman owner
    senang: 'expr-01', ketawa: 'expr-01', ceria: 'expr-01',
    siaga: 'expr-04', keren: 'expr-04', bangga: 'expr-04',
    berpikir: 'expr-08', mikir: 'expr-08', cemas: 'expr-08',
    cinta: 'intro', sayang: 'intro', kagum: 'intro', // owner 2026-12-02: ekspresi love dicabut, kembali ke intro tenang
    pesta: 'expr-05', rayakan: 'expr-05',
    marah: 'expr-06', error: 'expr-06', ngambek: 'expr-06',
    kaget: 'expr-07', padam: 'expr-07',
    ngantuk: 'expr-09', tidur: 'expr-09',
    sakit: 'expr-10', pusing: 'expr-10'
  };
  // Behavior costume name -> clip stem (Owner's chroma-screen costume
  // videos, delivered and installed 2026-12-02). 'artist' and 'engineer'
  // have no Owner video yet: those costumes fall back to the plain
  // expression clips until he sends them.
  var COSTUME_CLIP = {
    chef: 'costume-chef', hacker: 'costume-hacker',
    matadewa: 'costume-matadewa', detective: 'costume-detective'
  };
  // Original character voice (Owner, 2026-12-02): the audio tracks of the
  // Owner's own character videos, cut from the same windows as the clips
  // and served next to them as <stem>.mp3. The character voices itself
  // with these; Damar's TTS voice is a separate path and is never mixed:
  // while Damar is speaking, character voice clips stay silent.
  var CLIP_AUDIO = {
    intro: 1, 'expr-01': 1, 'expr-02': 1, 'expr-03': 1, 'expr-04': 1,
    'expr-05': 1, 'expr-06': 1, 'expr-07': 1, 'expr-08': 1, 'expr-09': 1,
    'expr-10': 1, 'costume-chef': 1, 'costume-hacker': 1,
    'costume-matadewa': 1, 'costume-detective': 1
  };
  var DUR = { intro: 3000 }; // owner 2026-12-02: durasi putar intro 3 detik (klip sumber tetap utuh 10 dtk) // owner 2026-12-02: intro = video peek-a-boo utuh 10 dtk dari owner // ms; expression clips are 46 frames @ 24fps
  var EXPR_DUR = 1950;
  var POKE_REACTIONS = ['expr-01', 'expr-05', 'expr-07', 'expr-09', 'expr-02']; // owner 2026-12-02: klik karakter = reaksi bergiliran (love dicabut)
  var pokeIdx = -1;
  function clipUrl(stem) { return BASE + stem + '.webp'; }

  function createPlayer(ctx) {
    var views = []; // {wrap, img, kind}
    var emote = 'idle';
    var mediaOn = false;
    var costume = null;
    var seq = 0; // bumped on every show(); stale one-shot timers check it
    var onceUntil = 0; // a one-shot is playing until this timestamp
    var timer = null;
    var destroyed = false;
    var suspended = false;
    var sfxOn = true;
    var sfxVol = 1;
    var audioEl = null;
    var lastVoiceStem = null;
    // Voice stays silent until the Owner first interacts with the
    // Presence (Owner, 2026-12-02: a laughing voice out of nowhere on
    // app open is creepy). The boot greet is visual only; from the
    // first click or keypress on, the voice follows the situation.
    var voiceArmed = false;
    var islandState = '';
    window.addEventListener('pointerdown', function () { voiceArmed = true; }, true);
    window.addEventListener('keydown', function () { voiceArmed = true; }, true);
    // Leaving the orb is also an owner summon (click or wake word), so
    // the wake intro is voiced even when no pointer event reached the
    // page first. Cold boot never leaves the orb on its own before the
    // greet, so the boot stays silent.
    window.addEventListener('damar-island-state', function (e) {
      if (e && e.detail && e.detail.from === 'orb') voiceArmed = true;
      if (e && e.detail && e.detail.to) islandState = e.detail.to;
    }, true);

    // Character voice: play the original audio of the clip's source
    // video. Only one-shots and the intro voice; loops never voice, so
    // emote or costume changes stay quiet (owner). Never over Damar's
    // TTS: while Damar is speaking (for example the wake greeting
    // overlaps the intro), the character line waits and plays after.
    var voiceRetry = null;
    // The custom scheme cannot answer media range requests, so <audio>
    // rejects the longer clips (intro, costumes) when loaded by file
    // URL; the same MP3s ride along as base64 in /notch-char-audio.js
    // and play from in-memory blob URLs instead.
    var audioUrls = null;
    var audioDataRequested = false;
    function buildAudioUrls() {
      var b64 = window.__DNVC_AUDIO_B64__;
      if (!b64) return false;
      audioUrls = {};
      for (var k in b64) {
        try {
          var bin = atob(b64[k]);
          var bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          audioUrls[k] = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
        } catch (e) {}
      }
      return true;
    }
    function ensureAudioData() {
      if (audioUrls || buildAudioUrls()) return;
      if (audioDataRequested) return;
      audioDataRequested = true;
      try {
        var s = document.createElement('script');
        s.src = '/notch-char-audio.js';
        s.onload = function () { buildAudioUrls(); };
        document.head.appendChild(s);
      } catch (e) {}
    }

    function playClipAudio(stem, force, deadline) {
      if (!sfxOn || !CLIP_AUDIO[stem]) return;
      if (!voiceArmed) return;
      if (!force && stem === lastVoiceStem) return;
      try {
        if (window.damarIsSpeaking) {
          var dl = deadline || (Date.now() + 5000);
          if (Date.now() < dl) {
            clearTimeout(voiceRetry);
            voiceRetry = setTimeout(function () { playClipAudio(stem, force, dl); }, 350);
          }
          return;
        }
      } catch (e) {}
      lastVoiceStem = stem;
      try {
        ensureAudioData();
        if (!audioEl) audioEl = new Audio();
        var src = (audioUrls && audioUrls[stem]) || (BASE + stem + '.mp3');
        audioEl.src = src;
        audioEl.volume = sfxVol;
        audioEl.onplaying = function () { window.__DNVC_AUDIO_PLAYING__ = { stem: stem, at: Date.now() }; };
        var p = audioEl.play();
        if (p && typeof p.catch === 'function') p.catch(function () {});
        window.__DNVC_AUDIO_LAST__ = { stem: stem, at: Date.now(), src: src.indexOf('blob:') === 0 ? 'blob' : 'file' };
      } catch (e) {}
    }
    function stopClipAudio() {
      lastVoiceStem = null;
      if (audioEl) { try { audioEl.pause(); } catch (e) {} }
    }

    function makeView(container) {
      var wrap = document.createElement('div');
      wrap.className = 'dnvc-wrap';
      wrap.style.cssText = 'position:relative;width:100%;height:100%;display:flex;align-items:flex-end;justify-content:center;overflow:visible;pointer-events:none;';
      var img = document.createElement('img');
      img.className = 'dnvc-img';
      img.alt = '';
      img.draggable = false;
      img.style.cssText = 'height:100%;width:auto;max-width:100%;object-fit:contain;display:block;filter:drop-shadow(0 2px 6px rgba(0,0,0,.45));';
      img.addEventListener('error', function () { img.src = BASE + 'poster.png'; });
      wrap.appendChild(img);
      container.appendChild(wrap);
      var view = { wrap: wrap, img: img, kind: container.getAttribute('data-slot') || '', url: '', fadeSeq: 0 };
      views.push(view);
      return view;
    }

    function currentLoopStem() {
      if (costume && COSTUME_CLIP[costume]) return COSTUME_CLIP[costume];
      // Idle notch stays on the calm intro loop (owner): no laughing or
      // loving loops while compact or docked in the orb. Full expressions
      // return when the island expands; costumes still override.
      if (islandState === 'compact' || islandState === 'orb') return 'intro';
      // Media playing no longer touches the loop (owner: the love face
      // that used to follow media is removed entirely).
      return EMOTE_CLIP[emote] || 'expr-02';
    }

    // Dip transition (owner 2026-12-02): clip changes fade out briefly,
    // swap, then fade in, instead of a hard cut. A crossfade between
    // clips of different canvas sizes would ghost, so a short dip is
    // the neat option. Superseded swaps are dropped by the url check.
    var FADE_OUT_MS = 90, FADE_IN_MS = 160;
    function setAll(url) {
      for (var i = 0; i < views.length; i++) {
        (function (view) {
          if (view.url === url) return;
          view.url = url;
          var img = view.img;
          var my = ++view.fadeSeq;
          img.style.transition = 'opacity ' + FADE_OUT_MS + 'ms ease';
          img.style.opacity = '0';
          setTimeout(function () {
            if (destroyed || view.fadeSeq !== my || view.url !== url) return;
            img.src = url;
            img.style.transition = 'opacity ' + FADE_IN_MS + 'ms ease';
            img.style.opacity = '1';
          }, FADE_OUT_MS);
        })(views[i]);
      }
    }

    function playLoop() {
      // Do not cut a one-shot short: emote changes land when it ends.
      // Loops stay silent (owner): the voice belongs to one-shots and
      // the intro only, so state changes never chatter.
      if (Date.now() < onceUntil) return;
      seq++;
      setAll(clipUrl(currentLoopStem()));
    }

    function playOnce(stem, voiced) {
      var my = ++seq;
      var dur = DUR[stem] || EXPR_DUR;
      onceUntil = Date.now() + dur;
      // Owner: the character voices only when it is clicked (poke) and
      // at the intro. Every other one-shot stays mute.
      if (voiced) playClipAudio(stem, true);
      // A fragment-busted URL gives the one-shot a fresh animation timeline;
      // the scheme resolver ignores fragments, so the file still serves.
      setAll(clipUrl(stem) + '#r' + my);
      setTimeout(function () {
        if (!destroyed && seq === my) { onceUntil = 0; playLoop(); }
      }, dur);
    }

    var api = {
      attach: function (container) {
        if (!container) return;
        var view = makeView(container);
        view.url = ctx.reducedMotion() ? BASE + 'poster.png' : clipUrl(currentLoopStem());
        view.img.src = view.url;
      },
      start: function () {
        ensureAudioData();
        if (ctx.reducedMotion()) { setAll(BASE + 'poster.png'); return; }
        playLoop();
        // Preload the intro so playIntro does not pop in late.
        var pre = new Image(); pre.src = clipUrl('intro');
        // Preload the costume clips too: a costume switch is a calm
        // context change and should not wait on a cold cache.
        for (var ck in COSTUME_CLIP) { var ci = new Image(); ci.src = clipUrl(COSTUME_CLIP[ck]); }
        timer = setInterval(function () {
          if (destroyed) return;
          var vis = true;
          try { vis = ctx.isVisible(); } catch (e) {}
          if (!vis && !suspended) {
            suspended = true;
            setAll(BASE + 'poster.png');
          } else if (vis && suspended) {
            suspended = false;
            playLoop();
          }
        }, 700);
      },
      greet: function () { playOnce('expr-01'); },
      playIntro: function (voiced) { playOnce('intro', voiced === true); },
      playGreet: function () { playOnce('expr-01'); },
      setEmote: function (name) {
        if (!name || !EMOTE_CLIP[name]) return;
        emote = name;
        playLoop();
      },
      celebrate: function () { playOnce('expr-05'); },
      reactError: function () { playOnce('expr-06'); },
      reactQuestion: function () { playOnce('expr-07'); },
      reactDecision: function () { playOnce('expr-04'); },
      poke: function () { pokeIdx = (pokeIdx + 1) % POKE_REACTIONS.length; playOnce(POKE_REACTIONS[pokeIdx], true); },
      setGesture: function (g) {
        if (g === 'wave') playOnce('expr-02');
        else if (g === 'point') playOnce('expr-04');
      },
      setMediaPlaying: function (on) {
        mediaOn = !!on;
        playLoop();
      },
      setSpeaking: function (on) {
        for (var i = 0; i < views.length; i++) {
          views[i].wrap.style.transform = on ? 'scale(1.03)' : '';
          views[i].wrap.style.transition = 'transform .25s ease';
        }
      },
      setGaze: function (x, y) {
        for (var i = 0; i < views.length; i++) {
          if (views[i].kind !== 'stage') continue;
          var dx = Math.max(-1, Math.min(1, x || 0)) * 4;
          var dy = Math.max(-1, Math.min(1, y || 0)) * 2;
          views[i].img.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)';
        }
      },
      setHover: function (on) {
        for (var i = 0; i < views.length; i++) {
          if (views[i].kind !== 'stage') continue;
          views[i].img.style.scale = on ? '1.05' : '';
          views[i].img.style.transition = 'scale .25s ease, transform .2s ease';
        }
      },
      setCostume: function (name) {
        costume = (name && COSTUME_CLIP[name]) ? name : null;
        playLoop();
      },
      setSfxEnabled: function (on) {
        sfxOn = on !== false;
        if (!sfxOn) stopClipAudio();
      },
      setSoundVolume: function (v) {
        var n = Number(v);
        if (!Number.isFinite(n)) return;
        sfxVol = Math.max(0, Math.min(1, n > 1 ? n / 100 : n));
        if (audioEl) audioEl.volume = sfxVol;
      },
      setSpeechLevel: function () {},
      destroy: function () {
        destroyed = true;
        stopClipAudio();
        if (timer) clearInterval(timer);
        for (var i = 0; i < views.length; i++) {
          if (views[i].wrap.parentNode) views[i].wrap.parentNode.removeChild(views[i].wrap);
        }
        views = [];
      }
    };
    return api;
  }

  var factory = { create: createPlayer };
  if (window.DamarNotchSlot && typeof window.DamarNotchSlot.register === 'function') {
    window.DamarNotchSlot.register(factory);
  }
})();
