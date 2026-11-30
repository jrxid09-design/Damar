'use strict';
/* DAMAR Presence product port of C/scripts/preview-adapters/damar-island.js
 * (sha256 399c148c771a47fb9524714430baae31771fd977ffba81bdd2cfaea57dc3d2a7).
 * Product deltas only: demo-route fallbacks removed; Core-owned config (presence.idleToNotchMs, morphMs,
 * notchEnabled) applied live via configure(); voice conversation yields the notch to the orb; the orb stays hidden
 * while the notch is pointer-hidden after the first morph (Owner directive 2); status line from Core counts.
 * DAMAR-only Electron adaptation of Coucou's generic Island lifecycle.
 * Owner directives (pre-production):
 * 1. Notch = iPhone 12 Pro Max style: flush to the top edge, center-top,
 *    zero gap, rounded lower corners only, never a floating pill.
 * 2. The standby orb morphs into the notch and they are never visible
 *    together; after the morph the orb never returns.
 * 3. The notch reacts to mouse activity ONLY: expand on pointer entry,
 *    hide on pointer exit / outside click. No inactivity timers, no
 *    user interval settings. */
(() => {
  if (window.__DAMAR_ISLAND__) return;
  const fsm = new window.DamarIslandFSM();

  const style = document.createElement('style');
  style.textContent = `
    /* SIZE pass (Owner 2026-11-25 13:49 WIB: "ukuran notchnya samain Coucou
       aja, bener-bener copas, cuma karakternya aja yang diganti"): the island
       box now carries Coucou's exact layout numbers (windows/src/core/
       layout.ts). Hidden retracts into the top edge as the 184x0 notch core
       (NOTCH_W x 0); morph is that same 184 core at bar height; compact is
       the 288x32 bar (184 + 104, radius 14); expanded is 640 wide, radius
       22, with per-view heights (greeting 150, everything else 160 - the
       inside layout puts body content beside the stage, so Damar needs
       none of Coucou's taller view heights; see the mapping note at
       expandedView()). The character lives INSIDE the island in every
       state (Owner correction 13:56 WIB - the PERCH apron is superseded).
       NOCHAR pass (Owner 2026-11-25 14:49 WIB: "Hapus aja karakternya"):
       the character is REMOVED from the island - nothing is rendered for
       it and no character factory is auto-attached. EMPTY-SLOT correction
       (Owner 17:13/17:14 WIB: "Cuma bedanya ini karakternya kosong"): the
       layout keeps Coucou's character zones exactly - the in-bar mini
       position, the expanded left stage column, the greeting center
       stage - as a BLANK drop-in slot (see DamarNotchSlot below): no
       placeholder, no substitute graphic; the Owner's own character,
       which he is building himself, mounts there later through the slot
       contract without any layout rework.
       Coucou's fixed 720x320 panel
       is their window frame; Damar's window is the fullscreen Presence
       surface, and every island footprint here fits inside that same
       720x320 top-center region. The width/height CSS transition below
       animates every resize, so state and view changes never jump. */
    #damarIsland { position:fixed; z-index:2147483000; top:0; left:50%; transform:translateX(-50%) translateY(0); width:184px; height:0; overflow:hidden; border:0; border-radius:0 0 14px 14px; background:#08080c; color:#f5f6f8; box-shadow:0 10px 34px rgba(0,0,0,.5); font:500 13px/1.35 'Segoe UI',sans-serif; transition:width .26s cubic-bezier(.16,1,.3,1),height .26s cubic-bezier(.16,1,.3,1),border-radius .26s ease,transform .3s cubic-bezier(.16,1,.3,1),opacity .22s ease; opacity:0; pointer-events:none; }
    #damarIsland[data-state="hidden"] { width:184px; height:0; opacity:0; pointer-events:none; }
    #damarIsland[data-state="orb"] { width:184px; height:0; opacity:0; pointer-events:none; }
    #damarIsland[data-state="morph"] { width:184px; height:32px; border-radius:0 0 14px 14px; opacity:.92; pointer-events:auto; }
    #damarIsland[data-state="compact"] { width:288px; height:32px; border-radius:0 0 14px 14px; opacity:1; pointer-events:auto; }
    #damarIsland[data-state="expanded"] { width:min(640px,calc(100vw - 24px)); height:160px; border-radius:0 0 22px 22px; opacity:1; pointer-events:auto; }
    #damarIsland[data-state="expanded"][data-view="greeting"] { height:150px; }
    #damarIsland .di-head { height:32px; display:flex; align-items:center; justify-content:center; gap:6px; cursor:pointer; }
    /* EMPTY-SLOT layout (Owner 2026-11-25 17:13 WIB): expanded keeps
       Coucou's two zones - the character's stage zone overlaid at the
       card's left (their expanded botX 52-76 analog: a 108 px zone whose
       center, x=64, sits in that range) and the card content indented
       past it. The stage zone is the drop-in slot: present in the
       geometry, rendered EMPTY while no character is registered; card
       content never reflows into it. The head row carries the mini slot
       at Coucou's compact mini position (slot center at (40,16) in
       morph/compact: the head is left-aligned with padding-left:26px
       around the 28x28 slot); in expanded the stage zone is the mount,
       so the head slot retires (visibility:hidden - both mounts live
       would duplicate it). */
    #damarIsland .di-head { grid-area:head; }
    #damarIsland .di-stage { grid-area:stage; }
    #damarIsland .di-body { grid-area:body; }
    #damarIsland .di-stage { display:none; }
    #damarIsland .di-slot { display:block; position:relative; }
    #damarIsland .di-stage .di-slot { position:absolute; inset:0; }
    #damarIsland .di-head .di-slot { width:52px; height:32px; flex:none; }
    #damarIsland[data-state="expanded"] .di-head .di-slot { visibility:hidden; }
    #damarIsland[data-state="morph"] .di-head, #damarIsland[data-state="compact"] .di-head { justify-content:flex-start; padding-left:26px; }
    #damarIsland[data-state="morph"] .di-head .di-slot, #damarIsland[data-state="compact"] .di-head .di-slot { width:28px; height:28px; }
    /* CLONE layout anatomy (Coucou botPosition, Owner 2026-11-25 14:57 WIB
       - the notch is a for-now clone of Coucou's system, named Damar
       Notch): 8 px top inset + 34 px header row, so body content starts
       at y=42.
       CSS-FIDELITY pass (Owner 2026-11-25 18:52 WIB - "isi dan css beda
       banget sama coucou, buat persis mirip"): the expanded layout now
       carries Coucou's actual CSS system (windows/src/style.css). Shell
       padding 8px 10px 10px; THE CARD fills the whole content area below
       the header (background #141518, border-radius 20px, border 1px
       solid rgba(255,255,255,.035), height 100%); the character stage is
       an overlay zone ON the card at Coucou's bot placement (left = the
       10 px shell pad, top 42 = 8 + 34 header, width 108, bottom = the
       10 px shell pad); card content pads left 108px past that zone and
       runs to the card's right edge - no dead black half, no content
       rendered directly on the island black anymore. */
    /* Expanded layout (Coucou parity pass, Owner 2026-11-30): ALL expanded
       views collapse the 34px head row so content fills the card from top=8px
       to bottom=8px without a dead black bar at the top, and session pills
       (.di-pills) live in compact state only (in expanded they read as
       duplicate navigation). */
    #damarIsland[data-state="expanded"] { display:grid; box-sizing:border-box; padding:8px 10px 10px; grid-template-rows:0 1fr; grid-template-columns:1fr; grid-template-areas:"head" "body"; align-content:start; height:128px; }
    #damarIsland[data-state="expanded"] .di-head { height:0; overflow:hidden; }
    #damarIsland[data-state="expanded"] .di-stage { display:block; position:absolute; z-index:2; left:10px; top:8px; bottom:8px; width:108px; }
    #damarIsland .di-body { display:none; }
    #damarIsland[data-state="expanded"] .di-body { position:relative; z-index:1; height:100%; box-sizing:border-box; display:flex; flex-direction:column; justify-content:center; gap:6px; background:#141518; border:1px solid rgba(255,255,255,.045); border-radius:20px; padding:8px 16px 8px 112px; overflow:hidden; }
    #damarIsland[data-state="expanded"] .di-pills { display:none; }
    #damarIsland[data-state="expanded"][data-view="permission"] { height:146px; }
    #damarIsland[data-state="expanded"][data-view="greeting"] { height:124px; }
    /* Greeting view: the stage zone centers ON the card and the card shows
       its greeting status line centered at the bottom while the greeting holds. */
    #damarIsland[data-state="expanded"][data-view="greeting"] .di-stage { left:50%; transform:translateX(-50%); width:220px; top:4px; bottom:18px; }
    #damarIsland[data-state="expanded"][data-view="greeting"] .di-body { justify-content:flex-end; align-items:center; padding-left:16px; }
    #damarIsland[data-state="expanded"][data-view="greeting"] .di-pills, #damarIsland[data-state="expanded"][data-view="greeting"] .di-media, #damarIsland[data-state="expanded"][data-view="greeting"] .di-controls, #damarIsland[data-state="expanded"][data-view="greeting"] .di-workers, #damarIsland[data-state="expanded"][data-view="greeting"] .di-dropped { display:none; }
    #damarIsland .di-status { margin:0; color:#f5f6f8; font-size:13px; font-weight:500; line-height:19px; min-height:19px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-home-header { display:none; flex-direction:column; gap:2px; min-width:0; }
    #damarIsland .di-home-title { font-family:'Cinzel',serif; font-size:13.5px; font-weight:700; letter-spacing:.08em; color:#fbeecb; line-height:17px; }
    #damarIsland .di-home-sub { font-size:12px; font-weight:400; color:#9398a1; line-height:15px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland[data-state="expanded"][data-view="default"] .di-home-header { display:flex; }
    #damarIsland[data-attention="permission"] .di-status { font-size:13.5px; font-weight:600; color:#fbeecb; white-space:normal; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; line-height:17px; max-height:34px; text-align:left; }
    /* Owner 2026-11-27 & 2026-11-30 (OE-17 safety): generic status ("Core READY ...") is hidden in
       expanded default/media/workers/drop views, but in permission view (.di-status holds the exact
       permission question being approved/denied!) it MUST be prominently visible above the decision buttons. */
    #damarIsland[data-state="expanded"] .di-status { display:none; }
    #damarIsland[data-state="expanded"][data-view="permission"] .di-status { display:-webkit-box; }
    #damarIsland[data-state="expanded"][data-view="permission"] .di-media,
    #damarIsland[data-state="expanded"][data-view="permission"] .di-workers,
    #damarIsland[data-state="expanded"][data-view="permission"] .di-dropped { display:none; }
    #damarIsland[data-state="expanded"][data-view="permission"] .di-controls { justify-content:flex-start; }
    /* Default expanded view (Owner 2026-11-30, Coucou parity): compact home = character + clean header & one action row. */
    #damarIsland[data-state="expanded"][data-view="default"] { height:120px; }
    #damarIsland[data-state="expanded"][data-view="default"] .di-body { justify-content:space-between; padding:12px 18px 12px 116px; }
    #damarIsland[data-state="expanded"][data-view="default"] .di-controls { justify-content:flex-start; }
    /* Coucou pill system (style.css): activity pills are 28 px tall,
       radius 999, card-flat #0e0f11 with a rgba(255,255,255,.14) border;
       buttons are pill-shaped (500 12.5px, padding 7px 13px, radius
       999, action-row gap 8px) - primary #f5f6f8 on #0b0c0e, secondary
       rgba(255,255,255,.09) on #f1f2f4. Deny keeps the secondary surface
       with Coucou's red detail text #ff8d97. The [hidden] guards below
       are load-bearing: a display:flex row would otherwise override the
       hidden attribute (the old media-row bug). */
    #damarIsland .di-pills { display:flex; gap:6px; flex-wrap:nowrap; max-height:28px; overflow:hidden; justify-content:center; }
    #damarIsland .di-pills[hidden] { display:none; }
    #damarIsland .di-pill { height:28px; display:inline-flex; align-items:center; font-size:12px; font-weight:500; letter-spacing:.02em; color:#f5f6f8; background:#0e0f11; border:1px solid rgba(255,255,255,.14); border-radius:999px; padding:0 11px; white-space:nowrap; min-width:0; flex:0 1 auto; }
    #damarIsland .di-pill-label { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    #damarIsland .di-pill-more { flex:none; }
    #damarIsland .di-pill[data-state="WORKING"] { border-color:rgba(255,255,255,.38); }
    #damarIsland .di-pill[data-state="CLOSED"] { opacity:.45; }
    /* Dense stack: with a live media session AND session pills in the
       160 px default view, the Coucou-sized stack no longer fits; the
       pills (whose counts the status line already carries) yield until
       the media session clears. The 200 px permission view fits all. */
    #damarIsland[data-dense="media"] .di-pills { display:none; }
    /* Generic now-playing (Owner 2026-11-25 18:53 WIB): whatever the OS
       media session reports - title, subtitle (artist OR channel /
       uploader), source app, play state, the transport actions Core
       supports. No music-only fields or assumptions: a YouTube video
       renders exactly like a song. */
    #damarIsland .di-media { display:flex; flex-direction:column; gap:8px; }
    #damarIsland .di-media-main { display:flex; align-items:center; gap:12px; }
    #damarIsland .di-media[hidden] { display:none; }
    #damarIsland .di-media-info { display:flex; flex-direction:column; min-width:0; flex:1; }
    #damarIsland .di-media-title { font-size:15px; font-weight:600; letter-spacing:.01em; color:#f5f6f8; line-height:19px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; white-space:normal; overflow:hidden; max-height:38px; }
    #damarIsland .di-media-sub { font-size:13px; font-weight:400; color:#9398a1; line-height:16px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-media-actions { display:flex; gap:8px; flex:none; }
    /* Ambience (Owner 2026-11-27): the Notch borrows Idle Presence's gold-ember warmth. A soft ember wash
       on the media card and the expanded card, breathing very slowly, fully calm while media plays, and
       the surface stays semi-transparent: no opaque panel is added anywhere. */
    #damarIsland .di-media { background:linear-gradient(100deg, rgba(251,146,60,.17), rgba(251,146,60,.05) 62%, rgba(251,146,60,.02)); border:1px solid rgba(245,197,88,.24); border-radius:14px; padding:10px 12px; animation:diEmberPulse 7s ease-in-out infinite; }
    #damarIsland .di-media-title { color:#fbeecb; }
    #damarIsland[data-state="expanded"] .di-body { background:radial-gradient(130% 100% at 16% 0%, rgba(251,146,60,.13), rgba(20,21,24,0) 55%), #141518; }
    #damarIsland[data-state="compact"] { box-shadow:0 10px 34px rgba(0,0,0,.5), 0 4px 22px rgba(251,146,60,.10); }
    @keyframes diEmberPulse { 0%,100% { box-shadow:inset 0 1px 0 rgba(255,255,255,.06), inset 0 0 16px rgba(251,146,60,.07), 0 2px 14px rgba(0,0,0,.25); } 50% { box-shadow:inset 0 1px 0 rgba(255,255,255,.06), inset 0 0 26px rgba(251,146,60,.13), 0 2px 14px rgba(0,0,0,.25); } }
    #damarIsland[data-media="playing"] .di-media { animation:none; box-shadow:inset 0 1px 0 rgba(255,255,255,.06), inset 0 0 18px rgba(251,146,60,.09), 0 2px 14px rgba(0,0,0,.25); }
    /* Media cover (Owner 2026-11-28): the Core media feed carries no artwork
       (title/artist/source only), so the card gives the track a designed
       ember cover tile: a vinyl-toned disc keyed to the source app's initial,
       with a tiny ember equalizer that only moves while playback is live.
       Compact and restrained; no extra render loop (pure CSS). */
    #damarIsland .di-media-cover { position:relative; flex:none; width:52px; height:52px; border-radius:12px; overflow:hidden; background:radial-gradient(circle at 50% 50%, rgba(251,146,60,.32) 0 24%, rgba(16,17,20,.94) 25% 45%, rgba(251,146,60,.15) 46% 61%, rgba(16,17,20,.95) 62%); border:1px solid rgba(245,197,88,.38); box-shadow:inset 0 0 14px rgba(251,146,60,.22), 0 2px 10px rgba(0,0,0,.35); display:flex; align-items:center; justify-content:center; }
    #damarIsland .di-media-art { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
    /* Player finish (Owner 2026-11-28): real SMTC artwork when the session
       provides it, timeline progress from the session, round SVG transport
       controls, and a dedicated media view height in the per-view system. */
    #damarIsland .di-media-progress { display:flex; flex-direction:column; gap:4px; }
    #damarIsland .di-media-bar { height:3px; border-radius:2px; background:rgba(245,197,88,.18); overflow:hidden; }
    #damarIsland .di-media[data-timeline="none"] .di-media-bar { display:none; }
    #damarIsland .di-media-fill { height:100%; width:0%; border-radius:2px; background:linear-gradient(90deg, rgba(251,146,60,.75), rgba(245,197,88,.95)); transition:width .6s linear; }
    #damarIsland .di-media-times { display:flex; justify-content:space-between; font-size:10.5px; color:rgba(245,238,203,.55); font-variant-numeric:tabular-nums; }
    #damarIsland .di-media-actions button { width:32px; height:32px; padding:0; display:inline-flex; align-items:center; justify-content:center; border-radius:50%; }
    #damarIsland .di-media-actions svg { width:15px; height:15px; }
    #damarIsland .di-media .di-ic-pause { display:none; }
    #damarIsland .di-media[data-playing="true"] .di-ic-pause { display:block; }
    #damarIsland .di-media[data-playing="true"] .di-ic-play { display:none; }
    #damarIsland[data-state="expanded"][data-view="media"] { height:156px; }
    #damarIsland[data-state="expanded"][data-view="media"] .di-media { padding:8px 11px; gap:6px; }
    #damarIsland[data-state="expanded"][data-view="media"] .di-media-cover { width:44px; height:44px; border-radius:10px; }
    #damarIsland[data-state="expanded"][data-view="media"] .di-media-title { font-size:13.5px; line-height:17px; max-height:34px; }
    #damarIsland[data-state="expanded"][data-view="media"] .di-media-sub { font-size:12px; line-height:15px; }
    #damarIsland[data-state="expanded"][data-view="media"] .di-controls { justify-content:flex-end; gap:6px; }
    #damarIsland[data-state="expanded"][data-view="media"] .di-controls button { padding:4px 10px; font-size:11.5px; }
    #damarIsland .di-media-cover-letter { font-family:'Cinzel',serif; font-size:19px; font-weight:700; color:#fbeecb; text-shadow:0 0 10px rgba(251,146,60,.55); }
    #damarIsland .di-media-eq { position:absolute; right:5px; bottom:5px; display:none; align-items:flex-end; gap:2px; height:10px; }
    #damarIsland[data-media="playing"] .di-media-eq { display:flex; }
    #damarIsland .di-media-eq i { width:3px; height:10px; border-radius:2px; background:rgba(251,190,90,.92); transform-origin:bottom; animation:diEq 1.15s ease-in-out infinite alternate; }
    #damarIsland .di-media-eq i:nth-child(2) { animation-delay:.28s; }
    #damarIsland .di-media-eq i:nth-child(3) { animation-delay:.57s; }
    @keyframes diEq { from { transform:scaleY(.3); } to { transform:scaleY(1); } }
    #damarIsland .di-media button:hover { border-color:rgba(245,197,88,.45); color:#fbeecb; }
    #damarIsland .di-media button { padding:7px 10px; }
    #damarIsland .di-controls { display:flex; gap:8px; align-items:center; flex-wrap:wrap; justify-content:center; }
    /* Worker rows + compact minis + drop view (Coucou agent/drop parity,
       Owner 2026-11-28). Same card language as the rest of the island:
       #141518 stage, gold-ember accents, no new animation variables - the
       only keyframe is the running dot's state pulse, like diEq/diEmberPulse. */
    #damarIsland .di-head { position:relative; }
    #damarIsland .di-minis { display:none; position:absolute; right:16px; top:50%; transform:translateY(-50%); gap:5px; align-items:center; }
    #damarIsland[data-state="compact"] .di-minis, #damarIsland[data-state="morph"] .di-minis { display:flex; }
    #damarIsland .di-mini { width:8px; height:8px; border-radius:50%; background:#8a8f98; flex:none; }
    #damarIsland .di-mini[data-state="running"] { background:#f5c558; box-shadow:0 0 8px rgba(245,197,88,.8); animation:diDotPulse 1.6s ease-in-out infinite; }
    #damarIsland .di-mini[data-state="waiting"], #damarIsland .di-worker-dot[data-state="waiting"] { background:#d9a441; }
    #damarIsland .di-mini[data-state="done"], #damarIsland .di-worker-dot[data-state="done"] { background:#7bc47f; }
    #damarIsland .di-mini[data-state="failed"], #damarIsland .di-worker-dot[data-state="failed"] { background:#ff8d97; }
    #damarIsland .di-mini[data-state="connected"], #damarIsland .di-worker-dot[data-state="connected"] { background:#9db4c8; }
    #damarIsland .di-workers { display:flex; flex-direction:column; gap:5px; }
    #damarIsland .di-workers[hidden] { display:none; }
    #damarIsland .di-worker { display:flex; align-items:center; gap:8px; font-size:12.5px; color:#e8e9ec; min-width:0; }
    #damarIsland .di-worker-dot { width:8px; height:8px; border-radius:50%; flex:none; background:#8a8f98; }
    #damarIsland .di-worker-dot[data-state="running"] { background:#f5c558; box-shadow:0 0 8px rgba(245,197,88,.8); animation:diDotPulse 1.6s ease-in-out infinite; }
    #damarIsland .di-worker-name { font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-worker-state { color:#9398a1; font-size:11.5px; white-space:nowrap; }
    #damarIsland .di-worker-detail { color:#6f747e; font-size:11px; margin-left:auto; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:150px; }
    @keyframes diDotPulse { 0%,100% { opacity:1; } 50% { opacity:.45; } }
    #damarIsland[data-state="expanded"][data-view="workers"] { height:152px; }
    #damarIsland[data-state="expanded"][data-view="workers"] .di-controls { justify-content:flex-end; gap:6px; }
    #damarIsland[data-state="expanded"][data-view="workers"] .di-controls button { padding:4px 10px; font-size:11.5px; }
    #damarIsland[data-view="workers"] .di-pills, #damarIsland[data-view="workers"] .di-status { display:none; }
    #damarIsland[data-dense="media"] .di-workers { display:none; }
    #damarIsland[data-state="expanded"][data-view="drop"] { height:136px; }
    #damarIsland .di-drop { display:none; border:1.5px dashed rgba(245,197,88,.55); border-radius:14px; padding:18px 12px; text-align:center; color:#fbeecb; font-size:13px; background:rgba(251,146,60,.07); }
    #damarIsland[data-view="drop"] .di-drop { display:block; }
    #damarIsland[data-view="drop"] .di-pills, #damarIsland[data-view="drop"] .di-media, #damarIsland[data-view="drop"] .di-controls, #damarIsland[data-view="drop"] .di-workers, #damarIsland[data-view="drop"] .di-status, #damarIsland[data-view="drop"] .di-dropped { display:none; }
    #damarIsland .di-dropped { margin:0; font-size:12px; color:#f5c558; text-align:center; }
    #damarIsland .di-dropped[hidden] { display:none; }
    #damarIsland button { border:1px solid transparent; border-radius:999px; padding:7px 13px; background:rgba(255,255,255,.09); color:#f1f2f4; font:500 12.5px/1.25 'Segoe UI',sans-serif; cursor:pointer; }
    #damarIsland button[data-action="allow-once"], #damarIsland button[data-action="presence"] { background:#f5f6f8; color:#0b0c0e; }
    #damarIsland button[data-action="deny"] { color:#ff8d97; }
    #damarIsland button:focus-visible { outline:2px solid #f5f6f8; outline-offset:2px; }
    #damarIslandWake { position:fixed; z-index:2147482999; top:0; left:50%; transform:translateX(-50%); width:240px; height:6px; pointer-events:none; }
    /* Owner directive: saat notch aktif (morph/compact/expanded), orb standby
       di bawah ikut morph-out — tidak ada state final maupun frame transisi dengan keduanya tampil (OE-16). */
    body.siri-dock-active #siriOrbDock { transition: top .5s cubic-bezier(.16,1,.3,1), width .4s ease, height .4s ease, transform .5s cubic-bezier(.16,1,.3,1), opacity .4s ease; }
    body.siri-dock-active[data-island-notch="morph"] #siriOrbDock,
    body.siri-dock-active[data-island-notch="compact"] #siriOrbDock,
    body.siri-dock-active[data-island-notch="expanded"] #siriOrbDock,
    body.siri-dock-active[data-island-notch="hidden"] #siriOrbDock {
      top: 14px !important;
      transform: translate(-50%, -50%) scale(.34) !important;
      opacity: 0 !important;
      transition: none !important;
      pointer-events: none !important;
      filter: none !important;
    }
  `;
  document.head.appendChild(style);
  const wake = document.createElement('div'); wake.id = 'damarIslandWake'; wake.setAttribute('aria-hidden','true');
  const island = document.createElement('section');
  island.id = 'damarIsland'; island.dataset.state = 'hidden'; island.setAttribute('aria-label','Damar Notch');
  island.innerHTML = `<div class="di-head" role="button" tabindex="0" aria-label="Damar Notch"><div class="di-slot" data-slot="mini" aria-hidden="true"></div><div class="di-minis" aria-hidden="true"></div></div><div class="di-stage"><div class="di-slot" data-slot="stage" aria-hidden="true"></div></div><div class="di-body"><div class="di-home-header"><span class="di-home-title">DAMAR NOTCH</span><span class="di-home-sub">Super AI Agent · Siaga</span></div><p class="di-status" role="status" aria-live="polite">DAMAR Core not connected</p><div class="di-pills" hidden></div><div class="di-media" hidden><div class="di-media-main"><div class="di-media-cover" aria-hidden="true"><img class="di-media-art" alt="" hidden><span class="di-media-cover-letter"></span><span class="di-media-eq"><i></i><i></i><i></i></span></div><div class="di-media-info"><span class="di-media-title"></span><span class="di-media-sub"></span></div><div class="di-media-actions"><button type="button" data-media="previous" aria-label="Sebelumnya"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9.5 12z"/></svg></button><button type="button" data-media="toggle" aria-label="Putar atau jeda"><svg class="di-ic-play" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><svg class="di-ic-pause" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg></button><button type="button" data-media="next" aria-label="Berikutnya"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/></svg></button></div></div><div class="di-media-progress"><div class="di-media-bar"><div class="di-media-fill"></div></div><div class="di-media-times"><span class="di-media-pos">0:00</span><span class="di-media-dur">0:00</span></div></div></div><div class="di-workers" hidden></div><div class="di-drop"><span data-t="dropHint">Lepaskan berkas di sini</span></div><p class="di-dropped" hidden></p><div class="di-controls"><button type="button" data-action="presence" data-t="returnPresence">Return to Presence</button><button type="button" data-action="dashboard" data-t="dashboard">Control</button><button type="button" data-action="allow-once" data-t="allowOnce" hidden>Allow once</button><button type="button" data-action="allow-session" data-t="allowSession" hidden>Allow for session</button><button type="button" data-action="deny" data-t="deny" hidden>Deny</button></div></div>`;
  document.body.append(wake, island);
  const head = island.querySelector('.di-head');

  const desktop = () => window.damarDesktop;
  let pointerInside = false;

  const NOTCH_STATES = new Set(['morph', 'compact', 'expanded']);
  // Owner rule: setelah orb pernah morph menjadi notch, jangan pernah kembali
  // ke orb kecil lagi. Orb hanya untuk standby awal sebelum notch pertama.
  let orbPhaseDone = false;
  function syncOrbMorph(state) {
    if (state === 'morph') orbPhaseDone = true;
    if (NOTCH_STATES.has(state)) document.body.dataset.islandNotch = state;
    // Owner directive 2: after the morph the orb never returns (except voice, below), also while the notch is hidden.
    else if (state === 'hidden' && orbPhaseDone && !voiceActive) document.body.dataset.islandNotch = 'hidden';
    else delete document.body.dataset.islandNotch;
  }
  let voiceActive = false, notchEnabled = true;
  // Voice conversation uses the orb: the notch yields, the orb stays (no morph) while voice runs, then the normal
  // orb window (idleToNotchMs) runs again and morphs back to the notch.
  function voiceStart() {
    if (voiceActive || !document.body.classList.contains('siri-dock-active')) return;
    voiceActive = true;
    if (fsm.state !== 'orb') { fsm.hide(); fsm.enterOrb(); }
    fsm.cancelTimers();
  }
  function voiceEnd() {
    if (!voiceActive) return;
    voiceActive = false;
    if (fsm.state === 'orb' && notchEnabled) fsm.scheduleOrbMorph();
  }
  let configKey = '';
  function configure({ orbToNotchSec, notchHideSec, idleToNotchMs, morphMs, notchEnabled: enabled, characterSoundEnabled, characterSoundVolume } = {}) {
    // Core settings arrive in SECONDS (store rule); the FSM runs on ms - the conversion lives at this boundary.
    // idleToNotchMs is still accepted for older callers, seconds win when both are present.
    const orbMs = Number.isFinite(orbToNotchSec) ? orbToNotchSec * 1000 : idleToNotchMs;
    const hideMs = Number.isFinite(notchHideSec) ? notchHideSec * 1000 : undefined;
    const key = JSON.stringify([orbMs, hideMs, morphMs, enabled, characterSoundEnabled, characterSoundVolume]);
    if (key === configKey) return; // identical pushes (every Core state change carries the config) change nothing
    configKey = key;
    if (typeof enabled === 'boolean') notchEnabled = enabled;
    // Only a real change reschedules the running orb window (repeated identical config must not reset it).
    if ((Number.isFinite(orbMs) && orbMs !== fsm.orbMorphAfterMs) || (Number.isFinite(morphMs) && morphMs !== fsm.morphMs) || (Number.isFinite(hideMs) && hideMs !== fsm.notchHideAfterMs))
      fsm.setIntervals({ orbMorphAfterMs: orbMs, morphMs, notchHideAfterMs: hideMs });
    // Character sound: Core-owned mute + volume (the character gates itself further on media playback).
    if (typeof characterSoundEnabled === 'boolean') slot.invoke('setSfxEnabled', characterSoundEnabled);
    if (Number.isFinite(characterSoundVolume)) slot.invoke('setSoundVolume', Math.max(0, Math.min(100, characterSoundVolume)) / 100);
    if (voiceActive && fsm.state === 'orb') fsm.cancelTimers();
    else if (!notchEnabled) {
      fsm.cancelTimers();
      if (NOTCH_STATES.has(fsm.state) || fsm.state === 'hidden') { fsm.hide(); if (document.body.classList.contains('siri-dock-active')) { orbPhaseDone = false; fsm.enterOrb(); fsm.cancelTimers(); } }
    } else if (fsm.state === 'orb' && !voiceActive) fsm.scheduleOrbMorph();
  }
  const enterOrbBase = fsm.enterOrb.bind(fsm);
  fsm.enterOrb = () => { enterOrbBase(); if (!notchEnabled || voiceActive) fsm.cancelTimers(); };
  const revealBase = fsm.reveal.bind(fsm);
  fsm.reveal = () => { if (notchEnabled && !voiceActive) revealBase(); };
  const orbActivityBase = fsm.orbActivity.bind(fsm);
  fsm.orbActivity = () => { if (notchEnabled && !voiceActive) orbActivityBase(); };
  function orbVisible() {
    const orb = document.getElementById('siriOrbDock');
    if (!orb) return false;
    const cs = getComputedStyle(orb);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const rect = orb.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    return Number(cs.opacity) > 0.05;
  }
  function assertNoCoexistence(state) {
    // Invariant Owner: notch aktif => orb standby tidak terlihat.
    if (NOTCH_STATES.has(state) && document.body.classList.contains('siri-dock-active') && orbVisible()) {
      document.body.dataset.islandNotchViolation = 'orb-visible-during-notch';
    } else {
      delete document.body.dataset.islandNotchViolation;
    }
  }
  function setClickThrough(ignore) {
    const api = desktop();
    if (api?.setIgnoreMouse) api.setIgnoreMouse(Boolean(ignore));
  }
  function setStandbyMode(standby) {
    desktop()?.setStandbyMode?.(Boolean(standby));
    setClickThrough(Boolean(standby));
    assertNoCoexistence(fsm.state);
  }
  // Expanded per-view sizing (SIZE pass + CLONE mapping, Owner 2026-11-25
  // 14:57 WIB): the box height follows Coucou's per-view heights, mapped
  // to Damar's own content types. The greeting view (640x150) holds
  // briefly after the expanded entry; default content (status, session
  // pills, media card, activity, error/finished status) is the standard
  // 640x160; a pending permission/question - the view that presents
  // option rows (Allow once / Allow for session / Deny) - takes Coucou's
  // QUESTION_PICKER_H, 640x200. Coucou's chat/prompt growth (240 + 40 per
  // row, capped 300) has no Damar island analog yet; this per-view hook
  // is where it slots in. The drop view takes Coucou's upload height,
  // 640x176; Coucou's remaining taller heights (184/240/248) belong to
  // views Damar does not have (mail, recap, whatsNew). Reads state only,
  // so it is safe to call from any handler.
  let greetingViewUntil = 0, viewTimer = 0;
  // Intro gating (Owner 2026-11-28): the greeting/intro view belongs ONLY to
  // the orb -> Notch arrival (orb -> morph -> expand with intro -> settle to
  // compact standby). Expanding from standby at any other time shows content
  // immediately, no intro.
  let orbArrivalPending = false, orbIntro = false;
  function expandedView() {
    if (fsm.state !== 'expanded') return 'default';
    if (dropActive) return 'drop';
    if (Date.now() < greetingViewUntil) return 'greeting';
    if (permission) return 'permission';
    if (mediaPresent) return 'media';
    if (workers.length) return 'workers';
    return 'default';
  }
  function syncIslandView() { island.dataset.view = expandedView(); }
  function render(from, to) {
    island.dataset.state = to;
    island.setAttribute('aria-expanded', String(to === 'expanded'));
    syncOrbMorph(to);
    assertNoCoexistence(to);
    if (to === 'morph') orbArrivalPending = true;
    if (to === 'hidden') { orbArrivalPending = false; orbIntro = false; }
    if (to === 'compact' && orbArrivalPending) {
      orbArrivalPending = false; orbIntro = true;
      setTimeout(() => { if (fsm.state === 'compact' && orbIntro) fsm.transition('expanded'); }, 40);
    }
    if (to === 'expanded') {
      setClickThrough(false);
      if (orbIntro) {
        orbIntro = false;
        greetingViewUntil = Date.now() + 2100; // the greeting view holds ~2 s
        clearTimeout(viewTimer);
        viewTimer = setTimeout(() => { syncIslandView(); if (fsm.state === 'expanded' && !pointerInside) fsm.transition('compact'); }, 2150);
      } else greetingViewUntil = 0;
    }
    syncIslandView();
    if (to === 'hidden' || to === 'compact') updateHitTest();
    window.dispatchEvent(new CustomEvent('damar-island-state', { detail: { from, to } }));
  }
  function updateHitTest(event) {
    const standbyMode = document.body.classList.contains('siri-dock-active');
    if (!standbyMode) { return; } // Di luar standby, click-through dashboard milik mesin transparan idle_present.html; memaksa false di sini menimpanya tiap mousemove.
    const x = event?.clientX, y = event?.clientY;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const islandRect = island.getBoundingClientRect();
      const orb = document.getElementById('siriOrbDock');
      const orbRect = orb?.getBoundingClientRect();
      const within = (r) => r && x >= r.left - 10 && x <= r.right + 10 && y >= r.top - 10 && y <= r.bottom + 10;
      pointerInside = within(islandRect);
      const notchActive = NOTCH_STATES.has(fsm.state);
      const standbyInteractive = !notchActive && !orbPhaseDone && within(orbRect);
      setClickThrough(!(pointerInside || standbyInteractive));
      // Aktivitas pointer di area orb/notch memperpanjang jendela Owner:
      // orb -> 10 detik (menuju morph). Notch TIDAK pakai timer.
      if (standbyInteractive && fsm.state === 'orb') fsm.orbActivity();
      // Hover wake: pointer ke strip bangun Coucou (240x6 di tepi atas) saat
      // hidden (auto-hidden) -> compact lagi. Beri masa tenggang singkat (OE-18)
      // agar mouseenter otomatis saat elemen 288x32 muncul di bawah kursor y<=6
      // tidak langsung melompat ke expanded, melainkan berhenti di compact peek dulu.
      if (island.dataset.state === 'hidden' && y <= 6 && Math.abs(x - innerWidth / 2) <= 120) {
        wakeHoldUntil = Date.now() + 260;
        fsm.reveal();
        return; // jangan jalankan compact-check dengan rect/pointerInside lama pada event yang sama
      }
      if (wakeHoldUntil && fsm.state === 'compact' && y > 6 && within(islandRect) && Date.now() >= wakeHoldUntil) {
        wakeHoldUntil = 0;
        fsm.pointerEntered();
      }
    }
  }
  let transitionSeq = 0, wakeHoldUntil = 0;
  fsm.onTransition = (from, to) => { transitionSeq++; render(from, to); };
  setClickThrough(false);
  document.addEventListener('mousemove', updateHitTest, { passive: true });
  // Mouse-only lifecycle: pointer masuk/keluar mengendalikan notch penuh.
  island.addEventListener('mouseenter', e => {
    if (Date.now() < wakeHoldUntil && (e?.clientY ?? 0) <= 6) return;
    wakeHoldUntil = 0;
    fsm.pointerEntered();
  });
  island.addEventListener('mouseleave', () => { wakeHoldUntil = 0; fsm.pointerLeft(); });
  // Klik di luar notch menutupnya (tanpa timer). Klik pada orb standby dikecualikan:
  // itu pemicu morph orb -> notch.
  document.addEventListener('click', event => {
    if (event.target.closest('#siriOrbDock')) return;
    if (!island.contains(event.target)) fsm.dismiss();
  }, true);
  // Klik orb standby TIDAK lagi memicu morph: peta gestur orb (Owner
  // 2026-11-28) hidup di halaman: kiri = suara, kanan 1x = Presence,
  // kanan 2x = Notch (reveal lewat __DAMAR_ISLAND__).
  const activate = () => { if (fsm.state === 'hidden' || fsm.state === 'orb') fsm.reveal(); else fsm.toggle(); };
  head.addEventListener('click', activate);
  head.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } });
  island.addEventListener('click', async event => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'dashboard') {
      fsm.hide();
      // Opens DAMAR Control (the single configuration surface) in the Owner's browser; never a demo route.
      await desktop()?.navigateSurface?.('dashboard');
    } else if (['allow-once', 'allow-session', 'deny'].includes(action) && permission) {
      // Owner decision from the notch: main process authenticates it; the renderer only names the pending request.
      const decision = action === 'deny' ? 'deny' : action === 'allow-session' ? 'session' : 'once';
      // The mounted character stamps the decision (its DISETUJUI / DITOLAK
      // seal states) at click time; the decision itself still round-trips
      // through decidePermission, unchanged.
      slot.invoke('reactDecision', action === 'deny' ? 'deny' : 'approve');
      const res = await desktop()?.decidePermission?.({ permissionId: permission.permissionId, decision });
      // A failed delivery must not look like a decision: say so on the status
      // line; the next Core snapshot re-renders the still-pending request.
      if (res && res.ok === false) { const el = island.querySelector('.di-status'); if (el) el.textContent = 'Keputusan gagal terkirim. Coba lagi.'; }
    } else if (action === 'presence') {
      fsm.hide();
      if (typeof window.wakeFromMiniOrb === 'function') window.wakeFromMiniOrb();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (fsm.state === 'expanded' || fsm.state === 'compact')) { fsm.dismiss(); event.preventDefault(); }
    if (event.altKey && event.key.toLowerCase() === 'd') fsm.toggle();
  });
  desktop()?.on?.('toggle-standby-orb', activate);
  desktop()?.on?.('window-restored', () => { setClickThrough(false); updateHitTest(); });
  // Blur bukan pointer pergi: jendela bisa kehilangan fokus sementara pointer
  // tetap di atas notch (klik aplikasi lain, notifikasi sistem, Alt-Tab).
  // Menyusutkan notch yang sedang diperluas dalam keadaan itu memanggil
  // bentuk compact tanpa pemicu pointer apa pun, dan hover tidak bisa
  // mengembangkannya lagi karena tidak ada mouseenter baru selama pointer
  // tidak pernah keluar. Susutkan hanya bila pointer memang sudah di luar.
  window.addEventListener('blur', () => { if (fsm.state === 'expanded' && !pointerInside) fsm.pointerLeft(); });
  window.addEventListener('beforeunload', () => { fsm.cancelTimers(); setClickThrough(false); });
  const standbyObserver = new MutationObserver(() => {
    const standby = document.body.classList.contains('siri-dock-active');
    setStandbyMode(standby);
    // Alur Owner final: Idle Presence penuh -> (idle pemicu prototipe) -> orb;
    // FSM memegang timer 10s orb->morph; notch tidak punya timer (pointer/klik
    // luar yang menutup). Setelah notch, TIDAK kembali ke orb; hover area notch
    // memunculkan kembali.
    if (standby && fsm.state === 'hidden' && !orbPhaseDone) fsm.enterOrb();
    else if (!standby && (fsm.state === 'orb' || fsm.state === 'compact' || fsm.state === 'expanded')) fsm.hide();
    if (!standby && fsm.state === 'hidden') { orbPhaseDone = false; delete document.body.dataset.islandNotch; } // fase orb di-reset hanya dari Idle Presence penuh
    assertNoCoexistence(fsm.state);
  });
  standbyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  setStandbyMode(document.body.classList.contains('siri-dock-active'));
  if (document.body.classList.contains('siri-dock-active') && fsm.state === 'hidden') fsm.enterOrb();
  window.addEventListener('pagehide', () => { standbyObserver.disconnect(); setStandbyMode(false); }, { once: true });

  // ===== Orb standby drawing (Idle Presence) =====
  // The standby orb is drawn by the Argon engine (argon-character-engine.js,
  // design/prototype/notch-buddy.html lineage) on its own canvas below.
  // NOCHAR (Owner 2026-11-25 14:49 WIB): the notch island itself ships
  // with NO character - nothing is auto-attached; the character lives
  // only through the drop-in slot defined further below.
  const orbCanvas = document.getElementById('siriGlCanvas');
  let argonRaf = 0, argonStart = performance.now();
  function emoteForState(state) {
    if (state === 'orb') return 'orbStandby';
    if (state === 'morph') return 'siaga';
    if (state === 'expanded') return 'senang';
    return 'siaga';
  }
  function argonFrame(now) {
    const t = (now - argonStart) / 1000;
    try {
      if (typeof window.drawDamarNotch60fps === 'function') {
        if (fsm.state === 'orb' && orbCanvas) {
          const octx = orbCanvas.getContext('2d');
          octx.save();
          octx.clearRect(0, 0, orbCanvas.width, orbCanvas.height);
          octx.translate(orbCanvas.width / 2, orbCanvas.height / 2);
          window.drawOrbStandby60fps(octx, t);
          octx.restore();
        }
        // The layered character renders itself from its own loop; only the
        // orb standby (separate WebGL-style canvas) is drawn here.
      }
    } catch {}
    argonRaf = requestAnimationFrame(argonFrame);
  }
  if (typeof window.drawDamarNotch60fps === 'function') {
    argonRaf = requestAnimationFrame(argonFrame);
    window.addEventListener('pagehide', () => cancelAnimationFrame(argonRaf), { once: true });
  }

  // ===== Damar Notch character slot (drop-in mount) =====
  // EMPTY-SLOT contract (Owner 2026-11-25 17:13/17:14 WIB): the island
  // ships with NO character. The two slot containers in the island DOM
  // are the mount points at Coucou's character placement - "mini" in the
  // bar head (morph/compact) and "stage" in the expanded left column /
  // greeting center zone. A character module drops in by calling
  // window.DamarNotchSlot.register(factory), where factory follows the
  // repo's character factory pattern: factory.create({ isVisible,
  // reducedMotion }) returns an instance with attach(el) (called once
  // per slot container), start(), optional destroy(), and the emote /
  // gesture API (setEmote, setGesture, setSpeaking, setSpeechLevel,
  // setCostume, celebrate, poke, setGaze, setHover, playIntro, playGreet,
  // reactQuestion, reactError, setMediaPlaying). Every character-facing
  // call in this file routes through slot.invoke(...), which no-ops
  // safely while no character is registered; unregister() empties the
  // containers again. The legacy character modules in this directory are
  // NEVER auto-attached - registration is the only way in.
  const slotContainers = { mini: island.querySelector('[data-slot="mini"]'), stage: island.querySelector('[data-slot="stage"]') };
  let slotCharacter = null;
  const slot = {
    register(factory) {
      if (!factory || typeof factory.create !== 'function') return false;
      slot.unregister();
      let inst = null;
      try {
        inst = factory.create({
          isVisible: () => fsm.state === 'compact' || fsm.state === 'morph' || fsm.state === 'expanded',
          reducedMotion: () => document.body.classList.contains('degraded') || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches),
        });
      } catch { return false; }
      if (!inst) return false;
      slotCharacter = inst;
      try {
        if (typeof inst.attach === 'function') { inst.attach(slotContainers.mini); inst.attach(slotContainers.stage); }
        if (typeof inst.start === 'function') inst.start();
        if (typeof inst.greet === 'function') inst.greet();
      } catch {}
      island.dataset.character = 'mounted';
      return true;
    },
    unregister() {
      if (!slotCharacter) return;
      try { slotCharacter.destroy?.(); } catch {}
      slotCharacter = null;
      slotContainers.mini.innerHTML = '';
      slotContainers.stage.innerHTML = '';
      delete island.dataset.character;
    },
    invoke(method, ...args) {
      const c = slotCharacter;
      if (c && typeof c[method] === 'function') { try { c[method](...args); } catch {} }
    },
    isMounted: () => !!slotCharacter,
  };
  window.DamarNotchSlot = Object.freeze({
    register: factory => slot.register(factory),
    unregister: () => slot.unregister(),
    isMounted: () => slot.isMounted(),
    containers: slotContainers,
  });
  // Character attention wiring (Coucou parity): gaze follows the pointer
  // over the head and across the window, hover/poke land on the head and
  // the stage zone, and island state changes fire the intro/greet hooks.
  // All of it routes through the slot - with no character mounted these
  // listeners are inert.
  head.addEventListener('pointermove', e => { const r = head.getBoundingClientRect(); slot.invoke('setGaze', (e.clientX - (r.left + r.width / 2)) / Math.max(1, r.width / 2), (e.clientY - (r.top + r.height / 2)) / Math.max(1, r.height / 2)); });
  head.addEventListener('pointerenter', () => slot.invoke('setHover', true));
  head.addEventListener('pointerleave', () => { slot.invoke('setHover', false); slot.invoke('setGaze', 0, 0); });
  head.addEventListener('pointerdown', () => slot.invoke('poke'));
  document.addEventListener('mousemove', e => {
    if (!slot.isMounted()) return;
    if (e.target && e.target.closest && e.target.closest('.di-head')) return;
    const r = island.getBoundingClientRect();
    slot.invoke('setGaze', (e.clientX - (r.left + r.width / 2)) / 340, (e.clientY - (r.top + r.height / 2)) / 260);
  }, { passive: true });
  const stageEl = island.querySelector('.di-stage');
  if (stageEl) {
    stageEl.addEventListener('pointerenter', () => slot.invoke('setHover', true));
    stageEl.addEventListener('pointerleave', () => slot.invoke('setHover', false));
    stageEl.addEventListener('pointerdown', () => slot.invoke('poke'));
  }
  window.addEventListener('damar-island-state', e => {
    const { from, to } = e.detail || {};
    if ((to === 'morph' || to === 'compact') && !NOTCH_STATES.has(from)) slot.invoke('playIntro');
    else if (to === 'expanded' && from !== 'expanded') slot.invoke('playGreet');
  });
  // Signal memory feeding the behavior engine (below): Core-event state
  // the engine folds every 1.2 s. It exists independently of the slot;
  // with no character mounted it simply accumulates, unused.
  const sig = { pending: 0, lastFinalAt: 0, lastFailAt: 0, workUntil: 0, alertUntil: 0, matadewaUntil: 0, mediaPlaying: false, sessionsWorking: 0, workersWorking: 0, pc: null };
  let behaviorPrev = null;

  // Coucou-parity attention: a new pending permission peeks the notch out (compact; never auto-expands, no timer).
  // Allow is offered only when Core says the request is fully shown here (file write/edit with name + diff counts);
  // anything else is Deny or "Answer in CLI". Decisions go through main (Owner credential), never from this page.
  let lastPending = 0, permission = null, statusText = '';
  const T = (k, ...a) => window.DAMAR_I18N?.t(k, ...a) ?? k;
  const btn = a => island.querySelector(`[data-action="${a}"]`);
  function renderLabels() { island.querySelectorAll('[data-t]').forEach(b => { b.textContent = T(b.dataset.t); }); }
  function renderStatus() {
    const el = island.querySelector('.di-status');
    const homeSub = island.querySelector('.di-home-sub');
    if (homeSub) homeSub.textContent = statusText || 'Super AI Agent · Siaga';
    if (!permission) { el.textContent = statusText; return; }
    const p = permission;
    el.textContent = (p.file && (p.tool === 'workspace_write' || p.tool === 'workspace_edit'))
      ? (p.tool === 'workspace_edit' ? T('permEdit', p.file, p.added, p.removed) : T('permWrite', p.file, p.added, p.removed))
      : (p.detail ? T('permAsk', T('tool', p.tool), p.detail) : T('permOther', T('tool', p.tool)));
  }
  window.addEventListener('damar-presence-attention', e => {
    const pending = Number(e.detail?.pendingPermissions) || 0;
    permission = e.detail?.permission || null;
    btn('allow-once').hidden = btn('allow-session').hidden = !(permission && permission.allowable);
    btn('deny').hidden = !permission;
    // While a request waits, the row is the decision (Deny always; Allow only when fully shown). The CLI that owns
    // the turn still shows its own card; the first answer from either surface wins.
    btn('presence').hidden = btn('dashboard').hidden = !!permission;
    island.dataset.attention = pending > 0 ? 'permission' : '';
    if (typeof notchPhysics !== 'undefined' && pending > 0) notchPhysics.emote = 'siaga';
    sig.pending = pending;
    // Coucou alert parity: an unanswered request pins the island open -
    // the hide timer must not take it away before the Owner decides.
    fsm.setPinned(pending > 0);
    if (pending > 0) slot.invoke('setEmote', 'siaga');
    // A NEW waiting request gets the question reaction (blink + head tilt on a mounted character).
    if (pending > lastPending) slot.invoke('reactQuestion');
    // A new request presents itself: a compact notch expands into the
    // permission view (context + full decision set), never a lone button
    // leaked under another view (Owner 2026-11-28).
    if (pending > lastPending && fsm.state === 'compact') fsm.transition('expanded');
    if (pending > lastPending && fsm.state === 'hidden' && orbPhaseDone && notchEnabled && !voiceActive) fsm.reveal();
    lastPending = pending; renderStatus(); syncDense(); syncIslandView();
  });
  // Live activity ticker (Core GET /api/r9/activity, redacted) + finished-turn emote.
  window.addEventListener('damar-presence-activity', e => {
    const a = e.detail; if (!a) return;
    if (typeof notchPhysics !== 'undefined') {
      if (a.kind === 'final' && a.status === 'COMPLETED') { notchPhysics.emote = 'senang'; notchPhysics.isDancing = true; setTimeout(() => { notchPhysics.isDancing = false; }, 1600); }
      else if (a.kind === 'final') notchPhysics.emote = 'pulih';
      else if (['read', 'edit', 'run', 'shell'].includes(a.kind) || (a.kind === 'discussion' && a.state === 'RUNNING')) notchPhysics.emote = 'berpikir';
      else if (a.kind === 'discussion') notchPhysics.emote = a.state === 'COMPLETED' ? 'senang' : 'pulih';
      else if (a.kind === 'alert') notchPhysics.emote = 'siaga';
    }
    if (a.kind === 'final' && a.status === 'COMPLETED') sig.lastFinalAt = Date.now();
    else if (a.kind === 'final') sig.lastFailAt = Date.now();
    else if (['read', 'edit', 'run', 'shell'].includes(a.kind) || a.kind === 'discussion') sig.workUntil = Date.now() + 6000;
    if (a.kind === 'alert') { sig.alertUntil = Date.now() + 8000; if (a.source === 'mata-dewa') sig.matadewaUntil = Date.now() + 90000; }
    if (a.kind === 'final' && a.status === 'COMPLETED') { slot.invoke('setEmote', 'senang'); slot.invoke('celebrate'); }
    else if (a.kind === 'final') { slot.invoke('setEmote', 'pulih'); slot.invoke('reactError'); }
    else if (['read', 'edit', 'run', 'shell'].includes(a.kind) || (a.kind === 'discussion' && a.state === 'RUNNING')) slot.invoke('setEmote', 'berpikir');
    else if (a.kind === 'discussion') slot.invoke('setEmote', a.state === 'COMPLETED' ? 'senang' : 'pulih');
    else if (a.kind === 'alert') slot.invoke('setEmote', 'siaga');
    // A watchlist alert peeks the notch out like a permission request (compact only; never auto-expands, no timer).
    if (a.kind === 'alert' && fsm.state === 'hidden' && orbPhaseDone && notchEnabled && !voiceActive) fsm.reveal();
    // A finished turn peeks out the same way (Coucou finished parity): the
    // Owner sees work land in compact without opening anything.
    if (a.kind === 'final' && fsm.state === 'hidden' && orbPhaseDone && notchEnabled && !voiceActive) fsm.reveal();
    window.dispatchEvent(new CustomEvent('damar-presence-motion-pulse'));
  });
  // Session pills + now-playing (Fase 3 last mile): rendered from the Core
  // projection the adapter forwards - Core session registry and the SMTC
  // sense, never surface-local state, so CLI/headless work appears here.
  const pillsEl = island.querySelector('.di-pills');
  window.addEventListener('damar-presence-sessions', e => {
    const pills = Array.isArray(e.detail) ? e.detail : [];
    sig.sessionsWorking = pills.filter(p => p.state === 'WORKING').length;
    pillCount = pills.length;
    pillsEl.hidden = pills.length === 0;
    const shownPills = pills.slice(0, 4);
    pillsEl.innerHTML = shownPills.map(p => '<span class="di-pill" data-state="' + p.state + '"><span class="di-pill-label">' + String(p.label || 'CLI session').replace(/[<>&"]/g, '') + '</span>' + (p.openOperations ? ' - ' + p.openOperations : '') + '</span>').join('') + (pills.length > shownPills.length ? '<span class="di-pill di-pill-more">+' + (pills.length - shownPills.length) + '</span>' : '');
    syncDense();
    syncIslandView();
  });
  // Worker connections (Coucou agent parity, Owner 2026-11-28): rows and
  // compact minis projected in main from Core's own registries (Pandawa
  // runs + DAMAR gateway connections) - the island renders, never invents.
  // Expanded shows the rows with running/waiting/done states; compact
  // shows Coucou's mini dots in the head's right ear.
  const workersEl = island.querySelector('.di-workers');
  const minisEl = island.querySelector('.di-minis');
  const escHtml = s => String(s ?? '').replace(/[<>&"]/g, '');
  const WORKER_LABEL = { running: 'wRunning', waiting: 'wWaiting', done: 'wDone', failed: 'wFailed', connected: 'wConnected' };
  let workers = [];
  function renderWorkers() {
    sig.workersWorking = workers.filter(w => w.state === 'running').length;
    workersEl.hidden = workers.length === 0;
    workersEl.innerHTML = workers.slice(0, 5).map(w => '<div class="di-worker"><span class="di-worker-dot" data-state="' + w.state + '"></span><span class="di-worker-name">' + escHtml(w.name) + '</span><span class="di-worker-state">' + T(WORKER_LABEL[w.state] || 'wConnected') + '</span>' + (w.detail ? '<span class="di-worker-detail">' + escHtml(w.detail) + '</span>' : '') + '</div>').join('');
    minisEl.innerHTML = workers.slice(0, 4).map(w => '<span class="di-mini" data-state="' + w.state + '" title="' + escHtml(w.name + ' · ' + T(WORKER_LABEL[w.state] || 'wConnected')) + '"></span>').join('');
    syncIslandView();
  }
  window.addEventListener('damar-presence-workers', e => { workers = Array.isArray(e.detail) ? e.detail : []; renderWorkers(); });
  // File drop (Coucou drop parity, Owner 2026-11-28): dragging files over
  // the standby surface wakes the notch into its drop view; dropping hands
  // the files to main, which stores them in Core as task attachments; the
  // next Presence chat turn carries them as context. Standby only - the
  // full Presence page keeps its own surface. Exclusivity holds: the drop
  // view only ever switches the expanded view flag or reveals from hidden
  // through the normal path, exactly like an alert.
  let dropActive = false, dragDepth = 0, dropNoteTimer = 0;
  const droppedEl = island.querySelector('.di-dropped');
  function setDropActive(v) { if (dropActive === v) return; dropActive = v; syncIslandView(); }
  function dragHasFiles(e) { return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')); }
  document.addEventListener('dragenter', e => {
    if (!dragHasFiles(e) || !document.body.classList.contains('siri-dock-active')) return;
    e.preventDefault(); dragDepth++;
    if (fsm.state === 'hidden' && orbPhaseDone && notchEnabled && !voiceActive) fsm.reveal();
    if (fsm.state === 'compact') fsm.transition('expanded');
    if (fsm.state === 'expanded') setDropActive(true);
  });
  document.addEventListener('dragover', e => { if (dragHasFiles(e)) e.preventDefault(); });
  document.addEventListener('dragleave', () => { if (dragDepth > 0) dragDepth--; if (dragDepth === 0) setDropActive(false); });
  document.addEventListener('drop', e => {
    if (!dragHasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; setDropActive(false);
    const files = e.dataTransfer?.files;
    if (!files || !files.length) return;
    const pending = desktop()?.dropFiles?.(files);
    if (!pending || typeof pending.then !== 'function') return;
    pending.then(res => {
      const saved = res?.saved || [];
      droppedEl.hidden = false;
      droppedEl.textContent = res?.ok ? (saved.length > 1 ? T('dropReceivedMany', saved.length) : T('dropReceived', saved[0]?.name || '')) : T('dropFailed');
      if (res?.ok) { slot.invoke('setEmote', 'senang'); slot.invoke('celebrate'); }
      clearTimeout(dropNoteTimer);
      dropNoteTimer = setTimeout(() => { droppedEl.hidden = true; if (fsm.state === 'expanded' && !pointerInside) fsm.transition('compact'); }, 2600);
      syncIslandView();
    }).catch(() => { droppedEl.hidden = false; droppedEl.textContent = T('dropFailed'); });
  });
  const mediaEl = island.querySelector('.di-media');
  const mediaCoverLetter = island.querySelector('.di-media-cover-letter');
  const mediaArt = island.querySelector('.di-media-art');
  const mediaFill = island.querySelector('.di-media-fill');
  const mediaPosEl = island.querySelector('.di-media-pos');
  const mediaDurEl = island.querySelector('.di-media-dur');
  const mediaProg = { pos: 0, dur: 0, at: 0, playing: false };
  const fmtMediaTime = sec => { const t = Math.max(0, Math.floor(Number(sec) || 0)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
  function drawMediaProgress(pos) {
    const dur = mediaProg.dur;
    mediaEl.dataset.timeline = dur > 0 ? 'bar' : 'none';
    if (mediaFill) mediaFill.style.width = dur > 0 ? Math.min(100, (pos / dur) * 100) + '%' : '0%';
    if (mediaPosEl) mediaPosEl.textContent = fmtMediaTime(pos);
    if (mediaDurEl) mediaDurEl.textContent = dur > 0 ? fmtMediaTime(dur) : '';
  }
  setInterval(() => {
    if (mediaPresent && mediaProg.playing && mediaProg.dur > 0) {
      drawMediaProgress(Math.min(mediaProg.dur, mediaProg.pos + (Date.now() - mediaProg.at) / 1000));
    }
  }, 1000);
  const mediaTitle = island.querySelector('.di-media-title');
  const mediaSub = island.querySelector('.di-media-sub');
  const mediaToggle = island.querySelector('[data-media="toggle"]');
  let pillCount = 0;
  let mediaPresent = false;
  function syncDense() { island.dataset.dense = (!permission && mediaPresent && pillCount > 0) ? 'media' : ''; }
  window.addEventListener('damar-presence-media', e => {
    const m = e.detail;
    mediaPresent = !!m;
    island.dataset.media = m ? (m.playing ? 'playing' : 'paused') : 'none';
    sig.mediaPlaying = !!(m && m.playing);
    // A mounted character bounces along while the widget plays (real SMTC signal, via the slot).
    slot.invoke('setMediaPlaying', sig.mediaPlaying);
    mediaEl.hidden = !m;
    if (m) {
      // Generic now-playing (Owner 2026-11-25 18:53 WIB): the projection
      // already forwards the full SMTC shape - title, artist (a song's
      // artist OR a video's channel/uploader), sourceApp, status. Render
      // exactly that; the source app label only loses its .exe suffix.
      mediaTitle.textContent = m.title || 'Unknown';
      const app = String(m.sourceApp || '').replace(/\.exe$/i, '');
      if (mediaCoverLetter) mediaCoverLetter.textContent = (app || m.title || 'D').trim().charAt(0).toUpperCase();
      // Real artwork only when the projection sends it (track change); an
      // omitted field means "unchanged", an empty string means "none".
      if (m.artwork !== undefined && mediaArt) {
        if (m.artwork) { mediaArt.src = m.artwork; mediaArt.hidden = false; if (mediaCoverLetter) mediaCoverLetter.style.display = 'none'; }
        else { mediaArt.hidden = true; mediaArt.removeAttribute('src'); if (mediaCoverLetter) mediaCoverLetter.style.display = ''; }
      }
      mediaProg.pos = Number(m.positionSec) || 0;
      mediaProg.dur = Number(m.durationSec) || 0;
      mediaProg.at = Date.now();
      mediaProg.playing = !!m.playing;
      drawMediaProgress(mediaProg.pos);
      mediaSub.textContent = [m.artist, app].filter(Boolean).join(' · ');
      mediaEl.dataset.playing = m.playing ? 'true' : 'false';
      mediaToggle.dataset.action2 = m.playing ? 'pause' : 'play';
    }
    syncDense();
    syncIslandView();
  });
  mediaEl.addEventListener('click', e => {
    const b = e.target.closest('[data-media]'); if (!b) return;
    const action = b.dataset.media === 'toggle' ? (b.dataset.action2 || 'play') : b.dataset.media;
    window.damarDesktop?.mediaControl?.(action);
  });
  // Behavior engine driver (Fase 2 v3): every 1.2 s the island folds its
  // Core-event signal memory + PC activity into signals and lets the
  // engine pick the character's emote/costume. EMPTY-SLOT: the driver and
  // the 90 ms lip-sync fast path route every character call through the
  // slot; with no character registered the tick exits immediately and
  // every invoke no-ops, so the empty notch costs nothing. The event
  // handlers above keep their island duties regardless: peek reveals,
  // session pills, the media widget and the permission state.
  const coreSpeaking = () => { try { return typeof damarIsSpeaking !== 'undefined' && !!damarIsSpeaking; } catch { return false; } };
  setInterval(() => {
    if (!slot.isMounted() || typeof window.DamarNotchBehavior === 'undefined') return;
    const now = Date.now();
    const d = window.DamarNotchBehavior.decideBehavior({
      pendingPermissions: sig.pending,
      alertActive: now < sig.alertUntil,
      mataDewaActive: now < sig.matadewaUntil,
      speaking: coreSpeaking(),
      mediaPlaying: sig.mediaPlaying,
      working: now < sig.workUntil || sig.sessionsWorking > 0 || sig.workersWorking > 0,
      justFinished: now - sig.lastFinalAt < 9000,
      justFailed: now - sig.lastFailAt < 9000,
      pc: sig.pc,
    }, behaviorPrev, now);
    slot.invoke('setGesture', d.gesture || null);
    slot.invoke('setSpeaking', !!d.talk);
    if (d.changed) {
      behaviorPrev = { emote: d.emote, costume: d.costume, since: now };
      if (d.celebrate) slot.invoke('celebrate');
      slot.invoke('setEmote', d.emote);
      slot.invoke('setCostume', d.costume);
    }
  }, 1200);
  // Lip-sync fast path: while Damar speaks, the mouth follows the LIVE
  // speech state (page-global damarIsSpeaking) + voice amplitude at 90 ms
  // - the 1.2 s behavior tick is too coarse for mouth flaps. Attention and
  // a waiting approval suppress the talk pose. Slot-routed like the rest.
  setInterval(() => {
    if (!slot.isMounted()) return;
    const now = Date.now();
    const talkNow = coreSpeaking() && !(now < sig.alertUntil) && !(sig.pending > 0);
    slot.invoke('setSpeaking', talkNow);
    if (talkNow) { try { if (typeof voiceAmp === 'number' && Number.isFinite(voiceAmp)) slot.invoke('setSpeechLevel', Math.max(0, Math.min(1, voiceAmp))); } catch {} }
  }, 90);
  window.addEventListener('damar-presence-behavior', e => { sig.pc = e.detail?.pcActivity || null; });
  window.addEventListener('damar-presence-mic', e => { island.dataset.mic = e.detail ? 'on' : 'off'; });
  window.addEventListener('damar-presence-lang', () => { renderLabels(); renderStatus(); renderWorkers(); });
  renderLabels();
  window.addEventListener('damar-presence-status', e => { if (typeof e.detail === 'string') { statusText = e.detail; renderStatus(); } });
  window.__DAMAR_ISLAND__ = Object.freeze({
    fsm, configure, voiceStart, voiceEnd, isVoiceActive: () => voiceActive, reveal: () => fsm.reveal(), hide: () => fsm.hide(), getState: () => fsm.state,
    enterOrb: () => fsm.enterOrb(), wakeFromOrb: () => fsm.wakeFromOrb(), dismiss: () => fsm.dismiss(),
    slot: window.DamarNotchSlot
  });
})();
