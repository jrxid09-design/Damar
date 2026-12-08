'use strict';
/* DAMAR Notch - 1:1 Coucou Island clone (IslandRootView.swift + IslandTypes.swift + IslandViewContent.swift).
 * Only differences permitted by Owner directive (ADDENDUM-5):
 *   (1) Character: Damar's own character via DamarNotchSlot (Moci 2D interim drop-in),
 *   (2) Voice: Damar's voice / SFX settings from Core,
 *   (3) Identity labels: Damar labels in place of Coucou's own labels, in Bahasa Indonesia (no em-dash, no decorative emoji).
 * Zero invented elements: exact Coucou dimensions, 34px IslandHeader (4 left capsule tabs + 3 right icons),
 * Overview 2-card split (322px focused card + 288px 2-column AgentPillsView), EmptyStateView, ApprovalView
 * (amber radial wash + AgentWho + monospace CodeBlock + Deny/Allow/Always), UploadView/ChooseView (176px),
 * PromptView (240..300px live Core chat), LaunchView, SettingsIslandView, GreetingView (150px), CompactMiniGrid (2x2).
 */
(() => {
  if (window.__DAMAR_ISLAND__) return;
  const fsm = new window.DamarIslandFSM();

  const style = document.createElement('style');
  style.textContent = `
    #damarIsland { position:fixed; z-index:2147483000; top:0; left:50%; transform:translateX(-50%) translateY(0); width:184px; height:0; overflow:hidden; display:grid; grid-template-rows:34px 1fr; grid-template-columns:1fr; grid-template-areas:"head" "body"; align-content:start; border:0; border-radius:0 0 14px 14px; background:#08080c; color:#f5f6f8; box-shadow:0 10px 34px rgba(0,0,0,.5); font:500 13px/1.35 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; transition:width .38s cubic-bezier(.22,1.12,.36,1),height .38s cubic-bezier(.22,1.12,.36,1),border-radius .28s ease,padding .38s cubic-bezier(.22,1.12,.36,1),transform .3s cubic-bezier(.16,1,.3,1),opacity .22s ease; opacity:0; pointer-events:none; user-select:none; }
    #damarIsland[data-shrinking="true"] { transition:width .34s cubic-bezier(.45,0,.2,1),height .34s cubic-bezier(.45,0,.2,1),border-radius .28s cubic-bezier(.45,0,.2,1),padding .34s cubic-bezier(.45,0,.2,1),opacity .22s ease; }
    /* Owner 2026-12-02: the notch morph stays smooth even under reduced motion; the blanket calm rule in presence-adapter.js must not flatten the island geometry or the stage glide. */
    html.damar-reduced-motion #damarIsland { transition:width .45s cubic-bezier(.22,1.12,.36,1),height .45s cubic-bezier(.22,1.12,.36,1),border-radius .3s ease,padding .45s cubic-bezier(.22,1.12,.36,1),transform .3s cubic-bezier(.16,1,.3,1),opacity .22s ease !important; }
    html.damar-reduced-motion #damarIsland[data-shrinking="true"] { transition:width .36s cubic-bezier(.45,0,.2,1),height .36s cubic-bezier(.45,0,.2,1),border-radius .28s cubic-bezier(.45,0,.2,1),padding .36s cubic-bezier(.45,0,.2,1),opacity .22s ease !important; }
    html.damar-reduced-motion #damarIsland .di-stage { transition:left .36s cubic-bezier(.22,1.12,.36,1),top .36s cubic-bezier(.22,1.12,.36,1),width .36s cubic-bezier(.22,1.12,.36,1) !important; }
    #damarIsland[data-state="hidden"] { width:184px; height:0; opacity:0; pointer-events:none; }
    #damarIsland[data-state="orb"] { width:184px; height:0; opacity:0; pointer-events:none; }
    #damarIsland[data-state="morph"] { width:184px; height:32px; border-radius:0 0 14px 14px; opacity:.96; pointer-events:auto; }
    #damarIsland[data-state="compact"] { width:288px; height:32px; border-radius:0 0 14px 14px; opacity:1; pointer-events:auto; }
    #damarIsland[data-state="expanded"] { box-sizing:border-box; width:min(640px,calc(100vw - 24px)); height:160px; border-radius:0 0 22px 22px; padding:8px 10px 10px; grid-template-rows:34px 1fr; grid-template-columns:1fr; grid-template-areas:"head" "body"; align-content:start; opacity:1; pointer-events:auto; }
    #damarIsland[data-state="expanded"][data-view="greeting"] { height:150px; grid-template-rows:0 1fr; }
    #damarIsland[data-state="expanded"][data-view="drop"] { height:176px; }
    #damarIsland[data-state="expanded"][data-view="prompt"] { height:240px; }
    #damarIsland[data-state="expanded"][data-view="question"] { height:200px; }

    /* Head row: compact resting strip vs expanded 34px IslandHeader */
    #damarIsland .di-head { grid-area:head; position:relative; height:32px; display:flex; align-items:center; justify-content:center; gap:6px; cursor:pointer; }
    #damarIsland[data-state="morph"] .di-head, #damarIsland[data-state="compact"] .di-head { justify-content:flex-start; padding-left:26px; }
    #damarIsland[data-state="expanded"] .di-head { height:34px; justify-content:space-between; padding:0; cursor:default; }
    #damarIsland[data-state="expanded"][data-view="greeting"] .di-head { height:0; overflow:hidden; opacity:0; pointer-events:none; }
    #damarIsland .di-slot { display:block; position:relative; }
    #damarIsland .di-head .di-slot { width:52px; height:32px; flex:none; }
    #damarIsland[data-state="morph"] .di-head .di-slot, #damarIsland[data-state="compact"] .di-head .di-slot { width:28px; height:28px; }
    #damarIsland[data-state="expanded"] .di-head .di-slot { display:none; }
    #damarIsland .di-compact-step { display:none; flex:1 1 auto; min-width:0; max-width:168px; font:500 11px/16px 'Segoe UI',system-ui,sans-serif; color:#d7dbe2; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; padding:0 6px 0 4px; pointer-events:none; }
    #damarIsland[data-state="compact"] .di-compact-step:not([hidden]) { display:block; }

    /* CompactMiniGrid: 2x2 at x = islandW - 40 (right:26px, 28x28) */
    #damarIsland .di-minis { display:none; position:absolute; right:26px; top:50%; transform:translateY(-50%); width:28px; height:28px; grid-template-columns:repeat(2,12px); grid-auto-rows:12px; gap:4px; align-items:center; justify-items:center; }
    #damarIsland[data-state="compact"] .di-minis, #damarIsland[data-state="morph"] .di-minis { display:grid; }
    #damarIsland .di-mini { width:8px; height:8px; border-radius:50%; background:#6b7079; flex:none; }
    #damarIsland .di-mini[data-state="running"], #damarIsland .di-mini[data-state="working"] { background:#60a5fa; box-shadow:0 0 6px rgba(96,165,250,.65); animation:diDotPulse 1.6s ease-in-out infinite; }
    #damarIsland .di-mini[data-state="waiting"], #damarIsland .di-mini[data-state="approval"] { background:#f59e0b; }
    #damarIsland .di-mini[data-state="done"], #damarIsland .di-mini[data-state="finished"] { background:#4ade80; }
    #damarIsland .di-mini[data-state="failed"], #damarIsland .di-mini[data-state="error"] { background:#f87171; }
    #damarIsland .di-mini[data-state="media"] { background:#fa2d48; }
    #damarIsland .di-mini[data-state="connected"] { background:#60a5fa; }
    #damarIsland .di-mini-more { font-size:7px; font-weight:700; color:#f5f6f8; line-height:12px; text-align:center; width:12px; height:12px; }
    @keyframes diDotPulse { 0%,100% { opacity:1; } 50% { opacity:.45; } }

    /* IslandHeader (Coucou IslandRootView.swift:686-802): left tab capsules + right plain icons */
    #damarIsland .di-hbar { display:none; width:100%; height:34px; align-items:center; justify-content:space-between; box-sizing:border-box; padding:0 6px 0 4px; }
    #damarIsland[data-state="expanded"] .di-hbar { display:flex; }
    #damarIsland .di-htabs { display:flex; align-items:center; gap:5px; }
    #damarIsland button.di-tab { width:30px; height:22px; padding:0; border:0; border-radius:999px; background:transparent; color:#8e939c; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; transition:background .16s ease,color .16s ease; }
    #damarIsland button.di-tab:hover { background:rgba(255,255,255,.07); color:#b0b5be; }
    #damarIsland button.di-tab[data-active="true"] { background:#1d1f23; color:#f5f6f8; }
    #damarIsland button.di-tab svg { width:13px; height:13px; display:block; }
    #damarIsland .di-hicons { display:flex; align-items:center; gap:14px; padding-right:2px; }
    #damarIsland button.di-hicon { width:20px; height:20px; padding:0; border:0; border-radius:999px; background:transparent; color:#8e939c; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; transition:color .15s ease; }
    #damarIsland button.di-hicon:hover, #damarIsland button.di-hicon[data-active="true"] { color:#f5f6f8; }
    #damarIsland button.di-hicon[hidden], #damarIsland svg[hidden] { display:none !important; }
    #damarIsland button.di-hicon svg { width:14px; height:14px; display:block; }

    /* Character stage overlay (BotPlacement in IslandRootView.swift:395-547) */
    #damarIsland .di-stage { grid-area:stage; display:none; pointer-events:auto; }
    #damarIsland .di-stage .di-slot { position:absolute; inset:0; }
    #damarIsland .di-bot-glow { position:absolute; left:50%; top:54%; width:116px; height:116px; transform:translate(-50%,-50%); border-radius:50%; background:radial-gradient(circle, var(--di-glow, rgba(255,255,255,.15)) 0%, transparent 64%); filter:blur(6px); pointer-events:none; transition:background .35s ease,opacity .35s ease; }
    #damarIsland[data-state="expanded"] .di-stage { display:block; position:absolute; z-index:3; left:10px; top:42px; bottom:10px; width:108px; transition:left .36s cubic-bezier(.22,1.12,.36,1),top .36s cubic-bezier(.22,1.12,.36,1),width .36s cubic-bezier(.22,1.12,.36,1); }
    #damarIsland[data-state="expanded"][data-view="prompt"] .di-stage,
    #damarIsland[data-state="expanded"][data-view="settings"] .di-stage { left:10px; top:44px; bottom:12px; width:82px; }
    #damarIsland[data-state="expanded"][data-view="drop"][data-drop-phase="upload"] .di-stage { left:86px; top:48px; bottom:16px; width:108px; }
    #damarIsland[data-state="expanded"][data-view="drop"][data-drop-phase="choose"] .di-stage { left:10px; top:48px; bottom:16px; width:92px; }
    #damarIsland[data-state="expanded"][data-view="greeting"] .di-stage { left:50%; transform:translateX(-50%); top:14px; bottom:22px; width:176px; }

    /* Body container (IslandContentView ZStack below 34px header) */
    #damarIsland .di-body { grid-area:body; display:none; position:relative; z-index:1; height:100%; min-height:0; box-sizing:border-box; }
    #damarIsland[data-state="expanded"] .di-body { display:block; }

    /* CardBackground (IslandViewContent.swift:4985-5065): #141518, radius 20px, 1px rgba(255,255,255,.035), bottom radial wash */
    #damarIsland .di-card { position:relative; box-sizing:border-box; background:#141518; border:1px solid rgba(255,255,255,.035); border-radius:20px; overflow:hidden; }
    #damarIsland .di-card-pad { padding:6px 16px 6px 108px; }
    #damarIsland .di-card[data-wash="amber"] { background:radial-gradient(280px circle at 50% 130%, rgba(245,165,36,.42) 0%, rgba(20,21,24,0) 70%), #141518; }
    #damarIsland .di-card[data-wash="red"] { background:radial-gradient(280px circle at 50% 130%, rgba(244,80,94,.55) 0%, rgba(20,21,24,0) 70%), #141518; }
    #damarIsland .di-card[data-wash="green"] { background:radial-gradient(280px circle at 50% 130%, rgba(52,211,153,.50) 0%, rgba(20,21,24,0) 70%), #141518; }
    #damarIsland .di-card[data-wash="cyan"] { background:radial-gradient(280px circle at 50% 130%, rgba(34,211,238,.38) 0%, rgba(20,21,24,0) 70%), #141518; }
    #damarIsland .di-card[data-wash="indigo"] { background:radial-gradient(280px circle at 50% 130%, rgba(99,102,241,.38) 0%, rgba(20,21,24,0) 70%), #141518; }

    /* Views visibility */
    #damarIsland .di-view { display:none; width:100%; height:100%; box-sizing:border-box; }
    #damarIsland[data-state="expanded"][data-view="default"] .di-view-overview,
    #damarIsland[data-state="expanded"][data-view="media"] .di-view-overview,
    #damarIsland[data-state="expanded"][data-view="workers"] .di-view-overview { display:flex; }
    #damarIsland[data-state="expanded"][data-view="empty"] .di-view-empty { display:flex; }
    #damarIsland[data-state="expanded"][data-view="permission"] .di-view-approval,
    #damarIsland[data-state="expanded"][data-view="question"] .di-view-approval { display:flex; }
    #damarIsland[data-state="expanded"][data-view="drop"] .di-view-drop { display:flex; }
    #damarIsland[data-state="expanded"][data-view="prompt"] .di-view-prompt { display:flex; }
    #damarIsland[data-state="expanded"][data-view="launch"] .di-view-launch { display:flex; }
    #damarIsland[data-state="expanded"][data-view="settings"] .di-view-settings { display:flex; }
    #damarIsland[data-state="expanded"][data-view="greeting"] .di-view-greeting { display:flex; }
    #damarIsland[data-state="expanded"][data-view="finished"] .di-view-notice,
    #damarIsland[data-state="expanded"][data-view="error"] .di-view-notice { display:flex; }

    /* Shared Coucou Buttons (PrimaryButton & SecondaryButton: IslandViewContent.swift:5200-5270) */
    #damarIsland button.di-btn-pri, #damarIsland button.di-btn-sec { border:0; border-radius:999px; padding:7px 13px; font:500 12.5px/1.2 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; cursor:pointer; display:inline-flex; align-items:center; gap:7px; white-space:nowrap; transition:transform .12s ease,opacity .15s ease,background .15s ease; }
    #damarIsland button.di-btn-pri { background:#f5f6f8; color:#0b0c0e; }
    #damarIsland button.di-btn-pri:hover { background:#ffffff; }
    #damarIsland button.di-btn-sec { background:rgba(255,255,255,.09); color:#f1f2f4; }
    #damarIsland button.di-btn-sec:hover { background:rgba(255,255,255,.14); }
    #damarIsland button.di-btn-pri:active, #damarIsland button.di-btn-sec:active { transform:scale(.96); }
    #damarIsland button[hidden] { display:none !important; }
    #damarIsland button:focus-visible { outline:2px solid #f5f6f8; outline-offset:2px; }

    /* OverviewView (IslandViewContent.swift:72-244): 322px left card + 10px gap + right AgentPillsView card */
    #damarIsland .di-view-overview { gap:10px; align-items:stretch; }
    #damarIsland .di-ov-left { width:322px; flex:none; height:100%; padding:10px 12px 8px 108px; display:flex; flex-direction:column; justify-content:flex-start; gap:5px; }
    #damarIsland .di-ov-right { flex:1; min-width:0; height:100%; display:flex; align-items:center; justify-content:center; padding:0 8px; }
    #damarIsland button.di-jump { position:absolute; top:8px; right:10px; width:16px; height:16px; padding:0; border:0; border-radius:50%; background:rgba(255,255,255,.07); color:#5f646d; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; }
    #damarIsland button.di-jump:hover { background:rgba(255,255,255,.14); color:#f5f6f8; }
    #damarIsland button.di-jump svg { width:9px; height:9px; }
    #damarIsland .di-ov-head { display:flex; align-items:center; gap:6px; padding-right:24px; min-width:0; }
    #damarIsland .di-dot7 { width:7px; height:7px; border-radius:50%; flex:none; background:#22c55e; }
    #damarIsland .di-ov-title { font-size:12px; font-weight:600; color:#f5f6f8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-ov-src { font-size:11px; font-weight:400; color:#8e939c; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-ov-stepcnt { margin-left:auto; font-size:11px; color:#6b7079; font-variant-numeric:tabular-nums; flex:none; }

    /* TickerView / SessionLines (IslandViewContent.swift:3981-4240) */
    #damarIsland .di-ticker { display:flex; flex-direction:column; gap:3px; height:44px; justify-content:center; overflow:hidden; }
    #damarIsland .di-ticker-row { display:flex; align-items:center; gap:6px; height:20px; min-width:0; }
    #damarIsland .di-ticker-ic { width:12px; height:12px; color:#8e939c; display:inline-flex; align-items:center; justify-content:center; flex:none; }
    #damarIsland .di-ticker-ic svg { width:9px; height:9px; display:block; }
    #damarIsland .di-ticker-row.is-done { transform:scale(.885); transform-origin:left center; }
    #damarIsland .di-ticker-row.is-done .di-ticker-ic { color:#454850; }
    #damarIsland .di-ticker-txt { font-size:13px; font-weight:500; color:#c9cdd4; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-ticker-row.is-done .di-ticker-txt { color:#6b7079; }
    #damarIsland .di-ticker-row.is-working .di-ticker-txt { background:linear-gradient(90deg,#7c818a 0%,#f2f3f5 45%,#7c818a 80%); background-size:200% 100%; -webkit-background-clip:text; -webkit-text-fill-color:transparent; animation:diShimmer 2.2s linear infinite; }
    @keyframes diShimmer { from { background-position:120% 0; } to { background-position:-80% 0; } }

    /* CountdownBar (Coucou IslandRootView.swift:566-622) */
    #damarIsland .di-countdown { position:absolute; left:50%; bottom:2px; transform:translateX(-50%); width:0; height:2px; border-radius:2px; background:rgba(255,255,255,.35); pointer-events:none; z-index:4; transition:width .1s linear,opacity .2s ease; opacity:0; }
    #damarIsland[data-state="expanded"] .di-countdown[data-active="true"] { opacity:1; }

    /* MusicCardView inside Overview left card (IslandViewContent.swift:4562-4650) */
    #damarIsland .di-media { display:flex; flex-direction:column; gap:4px; min-width:0; }
    #damarIsland .di-media[hidden] { display:none; }
    #damarIsland .di-media-sub { font-size:11px; color:#8e939c; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-media-actions { display:flex; align-items:center; gap:10px; padding-top:4px; }
    #damarIsland .di-media-actions button { width:22px; height:22px; padding:0; border:0; border-radius:50%; background:transparent; color:#8e939c; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; }
    #damarIsland .di-media-actions button:hover { color:#f5f6f8; background:rgba(255,255,255,.07); }
    #damarIsland .di-media-actions button[data-media="toggle"] { color:#fa2d48; }
    #damarIsland .di-media-actions svg { width:11px; height:11px; }
    #damarIsland .di-media .di-ic-pause { display:none; }
    #damarIsland .di-media[data-playing="true"] .di-ic-pause { display:block; }
    #damarIsland .di-media[data-playing="true"] .di-ic-play { display:none; }
    #damarIsland .di-media-time { margin-left:auto; font-size:10px; color:#6b7079; font-variant-numeric:tabular-nums; }

    /* AgentPillsView (IslandViewContent.swift:4269-4448): 2-column grid of 28px #0E0F11 capsules */
    #damarIsland .di-pills { width:100%; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:4px; }
    #damarIsland .di-pills[hidden] { display:none; }
    #damarIsland button.di-pill { position:relative; height:28px; width:100%; box-sizing:border-box; padding:0 10px 0 26px; border-radius:999px; background:#0e0f11; border:1px solid rgba(255,255,255,.14); color:#6b7079; font:600 10px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; transition:transform .16s cubic-bezier(.22,1.12,.36,1),background .16s ease,border-color .16s ease,color .16s ease,box-shadow .16s ease; min-width:0; }
    #damarIsland button.di-pill:hover, #damarIsland button.di-pill[data-focused="true"] { transform:scale(1.03); background:var(--pill-bg, rgba(96,165,250,.18)); border-color:var(--pill-bd, rgba(96,165,250,.55)); color:var(--pill-fg, #bfdbfe); box-shadow:0 2px 10px var(--pill-sh, rgba(96,165,250,.25)); }
    #damarIsland .di-pill-dot { position:absolute; left:9px; top:50%; transform:translateY(-50%); width:9px; height:9px; border-radius:50%; background:var(--pill-c, #60a5fa); }
    #damarIsland .di-pill-label { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    #damarIsland .di-pill-media { position:relative; }
    #damarIsland .di-pill-media:hover { padding-right:48px; }
    #damarIsland .di-pill-mctrls { position:absolute; right:4px; top:50%; transform:translateY(-50%) scale(.85); display:flex; align-items:center; gap:2px; opacity:0; pointer-events:none; transition:opacity .16s ease,transform .16s cubic-bezier(.22,1.12,.36,1); }
    #damarIsland .di-pill-media:hover .di-pill-mctrls { opacity:1; pointer-events:auto; transform:translateY(-50%) scale(1); }
    #damarIsland .di-pill-mbtn { width:20px; height:20px; padding:0; border-radius:50%; background:#0e0f11; border:1px solid rgba(250,45,72,.35); color:#fda4af; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; transition:background .15s ease,transform .12s ease; }
    #damarIsland .di-pill-mbtn:hover { background:rgba(250,45,72,.28); border-color:rgba(250,45,72,.65); color:#fff; transform:scale(1.08); }
    #damarIsland .di-pill-mbtn svg { width:8px; height:8px; display:block; }
    #damarIsland .di-int-status { display:flex; align-items:center; gap:5px; font-size:11px; color:#6b7079; padding-top:2px; }
    #damarIsland .di-int-status i { width:5px; height:5px; border-radius:50%; background:#22c55e; display:block; flex:none; }
    #damarIsland .di-pill-badge { position:absolute; right:-3px; top:-3px; width:14px; height:14px; border-radius:50%; background:#0b0c0e; display:flex; align-items:center; justify-content:center; pointer-events:none; }
    #damarIsland .di-pill-badge-in { width:12px; height:12px; border-radius:50%; background:var(--badge-c, #f5a524); color:#000; display:flex; align-items:center; justify-content:center; box-shadow:0 0 4px var(--badge-sh, rgba(245,165,36,.6)); }
    #damarIsland .di-pill-badge-in svg { width:7px; height:7px; display:block; }
    #damarIsland button.di-pill-wait { padding:0 10px; background:#0e0f11; border:1px solid rgba(245,158,11,.32); color:#c9a35a; gap:4px; }
    #damarIsland button.di-pill-wait svg { width:9px; height:9px; display:block; flex:none; }
    #damarIsland button.di-pill-wait:hover { background:rgba(245,158,11,.18); border-color:rgba(245,158,11,.55); color:#fcd34d; }

    /* EmptyStateView (IslandViewContent.swift:382-405) */
    #damarIsland .di-view-empty .di-card { width:100%; height:100%; padding:6px 18px 6px 118px; display:flex; align-items:center; justify-content:space-between; gap:16px; }
    #damarIsland .di-empty-copy { display:flex; flex-direction:column; gap:5px; min-width:0; }
    #damarIsland .di-empty-title { font-size:15px; font-weight:600; color:#f5f6f8; line-height:19px; }
    #damarIsland .di-empty-sub { font-size:13px; color:#9398a1; line-height:16px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

    /* ApprovalView (IslandViewContent.swift:409-486) */
    #damarIsland .di-view-approval .di-card { width:100%; height:100%; padding:6px 16px 6px 116px; display:flex; flex-direction:column; justify-content:center; gap:5px; }
    #damarIsland .di-who { display:flex; align-items:center; gap:7px; font-size:12px; color:#8e939c; }
    #damarIsland .di-who-dot { width:8px; height:8px; border-radius:50%; background:#f5a524; flex:none; }
    #damarIsland .di-who-name { font-weight:600; color:#f5f6f8; }
    #damarIsland .di-who-qcnt { font-weight:600; color:#8e939c; font-variant-numeric:tabular-nums; }
    #damarIsland .di-status { margin:0; font:500 12px/16px Consolas,'SF Mono','Cascadia Mono',monospace; padding:5px 10px; background:rgba(255,255,255,.07); border:1px solid rgba(255,255,255,.06); border-radius:10px; color:#e8e9ec; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-controls { display:flex; align-items:center; gap:8px; }
    #damarIsland .di-controls button { padding:5px 12px; font-size:12px; }

    /* UploadView & ChooseView (IslandViewContent.swift:1032-1205) */
    #damarIsland .di-view-drop .di-drop-upload { position:relative; width:100%; height:100%; border-radius:20px; background:#0e0f11; box-sizing:border-box; padding:0 18px 0 196px; display:flex; flex-direction:column; justify-content:center; gap:8px; transition:background .2s ease; }
    #damarIsland .di-drop-border { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; overflow:visible; }
    #damarIsland .di-drop-border rect { fill:none; stroke:rgba(255,255,255,.15); stroke-width:1.5; stroke-dasharray:6 5; stroke-dashoffset:0; }
    #damarIsland[data-state="expanded"][data-view="drop"] .di-drop-border rect { animation:diDashMarch .55s linear infinite, diDashBreathe 7s ease-in-out infinite; }
    #damarIsland[data-dragover="true"] .di-drop-border rect { stroke:rgba(34,197,94,.65); animation:diDashMarch .55s linear infinite; }
    @keyframes diDashMarch { from { stroke-dashoffset:0; } to { stroke-dashoffset:-11; } }
    @keyframes diDashBreathe { 0%,100% { stroke-opacity:.74; } 50% { stroke-opacity:1; } }
    #damarIsland[data-dragover="true"] .di-view-drop .di-drop-upload { background:radial-gradient(200px circle at 50% 100%, rgba(34,197,94,.14), transparent 75%), #0e0f11; }
    #damarIsland .di-drop-title { font-size:13px; font-weight:500; color:#d5d7db; }
    #damarIsland[data-dragover="true"] .di-drop-title { color:#34d399; }
    #damarIsland .di-drop-chips { display:flex; gap:6px; flex-wrap:wrap; }
    #damarIsland .di-drop-chip { font-size:11px; padding:3px 8px; border-radius:999px; background:rgba(255,255,255,.07); color:#b9bdc4; }
    #damarIsland .di-view-drop .di-drop-choose { display:none; width:100%; height:100%; padding:8px 18px 8px 98px; flex-direction:column; justify-content:center; gap:7px; }
    #damarIsland[data-drop-phase="choose"] .di-view-drop .di-drop-upload { display:none; }
    #damarIsland[data-drop-phase="choose"] .di-view-drop .di-drop-choose { display:flex; }
    #damarIsland .di-dropped { margin:0; font-size:14px; font-weight:600; color:#f5f6f8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-drop-sub { font-size:12.5px; color:#9398a1; }

    /* PromptView (IslandViewContent.swift:1462-1600): live Core chat inside Notch */
    #damarIsland .di-view-prompt .di-card { width:100%; height:100%; padding:10px 16px 10px 84px; display:flex; flex-direction:column; justify-content:flex-end; gap:6px; }
    #damarIsland .di-ctx-chip { display:none; align-items:center; gap:5px; align-self:flex-start; max-width:100%; padding:3px 8px; border-radius:999px; background:rgba(255,255,255,.07); border:1px solid rgba(255,255,255,.08); color:#c5c8cd; font-size:11px; }
    #damarIsland .di-ctx-chip[data-show="true"] { display:inline-flex; }
    #damarIsland .di-ctx-chip svg { width:10px; height:10px; flex:none; color:#8e939c; }
    #damarIsland .di-ctx-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:260px; }
    #damarIsland button.di-ctx-x { width:14px; height:14px; padding:0; border:0; border-radius:50%; background:transparent; color:#8e939c; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; }
    #damarIsland button.di-ctx-x:hover { color:#f5f6f8; background:rgba(255,255,255,.12); }
    #damarIsland .di-chat-log { flex:1; min-height:0; overflow-y:auto; display:flex; flex-direction:column; gap:6px; scrollbar-width:none; }
    #damarIsland .di-chat-log::-webkit-scrollbar { display:none; }
    #damarIsland .di-chat-msg { max-width:88%; font-size:12.5px; line-height:1.38; padding:6px 10px; word-break:break-word; user-select:text; }
    #damarIsland .di-chat-msg[data-role="user"] { align-self:flex-end; background:rgba(255,255,255,.13); color:#f1f2f4; border-radius:12px; }
    #damarIsland .di-chat-msg[data-role="assistant"] { align-self:flex-start; background:rgba(255,255,255,.05); color:#b0b5be; border-radius:8px; }
    #damarIsland .di-typing { display:inline-flex; align-items:center; gap:4px; padding:4px 2px; }
    #damarIsland .di-typing i { width:5px; height:5px; border-radius:50%; background:#8e939c; display:block; animation:diTypeDot 1.1s ease-in-out infinite; }
    #damarIsland .di-typing i:nth-child(2) { animation-delay:.18s; }
    #damarIsland .di-typing i:nth-child(3) { animation-delay:.36s; }
    @keyframes diTypeDot { 0%,80%,100% { opacity:.3; transform:scale(.85); } 40% { opacity:1; transform:scale(1.1); } }
    #damarIsland .di-chat-meta { display:flex; justify-content:flex-end; padding:0 4px; }
    #damarIsland .di-chat-chip { display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border-radius:999px; background:rgba(255,255,255,.06); color:#7b8089; font-size:10.5px; font-weight:500; }
    #damarIsland .di-chat-chip i { width:6px; height:6px; border-radius:50%; background:#e07950; display:block; }
    #damarIsland .di-chat-bar { display:flex; align-items:center; gap:8px; padding:5px 8px 5px 10px; background:rgba(255,255,255,.07); border-radius:12px; }
    #damarIsland .di-chat-input { flex:1; min-width:0; border:0; outline:0; background:transparent; color:#f5f6f8; font:400 13px/1.3 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; }
    #damarIsland .di-chat-input::placeholder { color:#6b7079; }
    #damarIsland button.di-chat-mic { width:20px; height:20px; padding:0; border:0; border-radius:50%; background:transparent; color:#8e939c; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; flex:none; transition:color .15s ease; }
    #damarIsland button.di-chat-mic:hover { color:#f5f6f8; }
    #damarIsland button.di-chat-mic[data-recording="true"] { color:#f4505e; }
    #damarIsland button.di-chat-mic svg { width:12px; height:12px; display:block; }
    #damarIsland button.di-chat-send { width:26px; height:26px; padding:0; border:0; border-radius:50%; background:#f5f6f8; color:#0b0c0e; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; flex:none; }
    #damarIsland button.di-chat-send:disabled { opacity:.35; cursor:default; }
    #damarIsland button.di-chat-send svg { width:11px; height:11px; }

    /* LaunchView & NoticeView (FinishedView / ErrorView: IslandViewContent.swift:733-864) */
    #damarIsland .di-view-launch .di-card, #damarIsland .di-view-notice .di-card { width:100%; height:100%; padding:6px 16px 6px 116px; display:flex; flex-direction:column; justify-content:center; gap:6px; }
    #damarIsland .di-card-h { font-size:14.5px; font-weight:600; color:#f5f6f8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    #damarIsland .di-card-sub { font-size:12px; color:#9398a1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

    /* SettingsIslandView (IslandViewContent.swift:5294-5398) */
    #damarIsland .di-view-settings .di-card { width:100%; height:100%; padding:10px 16px 10px 98px; display:flex; flex-direction:column; justify-content:space-between; }
    #damarIsland .di-set-row { display:flex; align-items:center; gap:10px; font-size:12px; color:#c5c8cd; }
    #damarIsland button.di-switch { position:relative; width:32px; height:18px; padding:0; border:0; border-radius:999px; background:rgba(255,255,255,.16); cursor:pointer; transition:background .16s ease; flex:none; }
    #damarIsland button.di-switch[aria-checked="true"] { background:#22c55e; }
    #damarIsland button.di-switch i { position:absolute; top:2px; left:2px; width:14px; height:14px; border-radius:50%; background:#fff; transition:transform .16s ease; }
    #damarIsland button.di-switch[aria-checked="true"] i { transform:translateX(14px); }
    #damarIsland input.di-vol { width:72px; accent-color:#f5f6f8; cursor:pointer; }
    #damarIsland .di-set-pills { margin-left:auto; display:flex; gap:5px; }
    #damarIsland button.di-chip-btn { border:0; border-radius:999px; padding:3px 9px; background:#252830; color:#f5f6f8; font-size:11px; cursor:pointer; }
    #damarIsland button.di-chip-btn:hover { background:#323641; }
    #damarIsland .di-badge { display:inline-flex; align-items:center; gap:5px; font-size:11px; color:#8e939c; }
    #damarIsland .di-badge i { width:6px; height:6px; border-radius:50%; background:#22c55e; display:block; }
    #damarIsland .di-badge[data-ok="false"] i { background:#f4505e; }
    #damarIsland button.di-link-btn { margin-left:auto; border:0; padding:0; background:transparent; color:#8e939c; font-size:11.5px; cursor:pointer; }
    #damarIsland button.di-link-btn:hover { color:#f5f6f8; }

    /* GreetingView (IslandRootView.swift:127-135 + COUCOU-STUDY.md:12-22) */
    #damarIsland .di-view-greeting .di-card { width:100%; height:100%; align-items:flex-end; justify-content:center; display:flex; padding-bottom:10px; background:radial-gradient(160px circle at 50% 55%, rgba(255,255,255,.07), transparent 72%), #141518; }
    #damarIsland .di-greet-badge { font-size:11.5px; font-weight:500; color:#9398a1; padding:3px 10px; border-radius:999px; background:rgba(255,255,255,.06); }

    /* Hidden legacy workers container kept synced for projection diagnostics */
    #damarIsland .di-workers { display:none; }
    #damarIslandWake { position:fixed; z-index:2147482999; top:0; left:50%; transform:translateX(-50%); width:240px; height:6px; pointer-events:none; }
    /* Prompt view polish (Owner 2026-12-02, chat harus rapi): the stage is a
       small avatar dock above the chat bar instead of a full-height rail, the
       empty log shows a quiet hint, and the chat bar gets a hairline frame. */
    #damarIsland[data-state="expanded"][data-view="prompt"] .di-stage,
    #damarIsland[data-state="expanded"][data-view="settings"] .di-stage { top:auto; bottom:60px; height:104px; width:76px; overflow:hidden; }
    #damarIsland .di-chat-log:empty::after { content:'Tanyakan apa saja ke Damar'; margin:auto; align-self:center; color:#5f6570; font-size:12.5px; font-weight:500; }
    #damarIsland .di-chat-bar { border:1px solid rgba(255,255,255,.09); }
    #damarIsland[data-state="expanded"][data-view="prompt"] .di-bot-glow,
    #damarIsland[data-state="expanded"][data-view="settings"] .di-bot-glow { display:none; }

    /* Standby orb exclusivity (OE-16): zero coexistence even on frame 0 */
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

  const wake = document.createElement('div');
  wake.id = 'damarIslandWake';
  wake.setAttribute('aria-hidden', 'true');

  const island = document.createElement('section');
  island.id = 'damarIsland';
  island.dataset.state = 'hidden';
  island.dataset.dropPhase = 'upload';
  island.setAttribute('aria-label', 'Damar Notch');
  island.innerHTML = `
    <div class="di-head" role="toolbar" aria-label="Damar Notch">
      <div class="di-slot" data-slot="mini" aria-hidden="true"></div>
      <span class="di-compact-step" hidden></span>
      <div class="di-minis" aria-hidden="true"></div>
      <div class="di-hbar">
        <div class="di-htabs">
          <button type="button" class="di-tab" data-tab="overview" data-active="true" aria-label="Beranda">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.2 3 10.6v9.2a1.2 1.2 0 0 0 1.2 1.2h5.3v-6.2h5v6.2h5.3a1.2 1.2 0 0 0 1.2-1.2v-9.2L12 3.2z"/></svg>
          </button>
          <button type="button" class="di-tab" data-tab="prompt" aria-label="Percakapan">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.5 4h15A2.5 2.5 0 0 1 22 6.5v8A2.5 2.5 0 0 1 19.5 17H9.2l-4.5 3.6A.7.7 0 0 1 3.5 20v-3.2A2.5 2.5 0 0 1 2 14.5v-8A2.5 2.5 0 0 1 4.5 4z"/></svg>
          </button>
          <button type="button" class="di-tab" data-tab="upload" aria-label="Lepas berkas">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
          </button>
          <button type="button" class="di-tab" data-tab="launch" aria-label="Sesi Damar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7.5 9.5 3 2.5-3 2.5M12.5 14.5h4"/></svg>
          </button>
        </div>
        <div class="di-hicons">
          <button type="button" class="di-hicon" data-tab="settings" aria-label="Pengaturan">
            <svg class="di-ic-gear-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            <svg class="di-ic-gear-on" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" hidden><path fill-rule="evenodd" clip-rule="evenodd" d="M10.1 2.4a1.9 1.9 0 0 1 3.8 0v.3c0 .8.6 1.5 1.4 1.6.5.1 1 .3 1.4.6.7.4 1.6.3 2.2-.3l.2-.2a1.9 1.9 0 1 1 2.7 2.7l-.2.2c-.6.6-.7 1.5-.3 2.2.3.4.5.9.6 1.4.1.8.8 1.4 1.6 1.4h.3a1.9 1.9 0 1 1 0 3.8h-.3c-.8 0-1.5.6-1.6 1.4-.1.5-.3 1-.6 1.4-.4.7-.3 1.6.3 2.2l.2.2a1.9 1.9 0 1 1-2.7 2.7l-.2-.2c-.6-.6-1.5-.7-2.2-.3-.4.3-.9.5-1.4.6-.8.1-1.4.8-1.4 1.6v.3a1.9 1.9 0 1 1-3.8 0v-.3c0-.8-.6-1.5-1.4-1.6-.5-.1-1-.3-1.4-.6-.7-.4-1.6-.3-2.2.3l-.2.2a1.9 1.9 0 1 1-2.7-2.7l.2-.2c.6-.6.7-1.5.3-2.2-.3-.4-.5-.9-.6-1.4-.1-.8-.8-1.4-1.6-1.4H2.4a1.9 1.9 0 1 1 0-3.8h.3c.8 0 1.5-.6 1.6-1.4.1-.5.3-1 .6-1.4.4-.7.3-1.6-.3-2.2l-.2-.2a1.9 1.9 0 1 1 2.7-2.7l.2.2c.6.6 1.5.7 2.2.3.4-.3.9-.5 1.4-.6.8-.1 1.4-.8 1.4-1.6v-.3zM12 8.7a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6z"/></svg>
          </button>
          <button type="button" class="di-hicon" data-action="toggle-sound" aria-label="Suara karakter">
            <svg class="di-ic-snd-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.8 5.8a9 9 0 0 1 0 12.4"/></svg>
            <svg class="di-ic-snd-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>
          </button>
          <button type="button" class="di-hicon" data-action="collapse" aria-label="Lipat">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
          </button>
        </div>
      </div>
    </div>
    <div class="di-stage"><div class="di-bot-glow" aria-hidden="true"></div><div class="di-slot" data-slot="stage" aria-hidden="true"></div></div>
    <div class="di-body">
      <!-- OverviewView: 322px focused card + 288px AgentPillsView -->
      <div class="di-view di-view-overview">
        <div class="di-card di-ov-left">
          <button type="button" class="di-jump" data-action="jump" aria-label="Buka permukaan">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>
          </button>
          <div class="di-ov-head">
            <span class="di-dot7"></span>
            <span class="di-ov-title">Damar Presence</span>
            <span class="di-ov-src">Damar</span>
            <span class="di-ov-stepcnt"></span>
          </div>
          <div class="di-ticker"></div>
          <div class="di-media" hidden>
            <div class="di-media-sub"></div>
            <div class="di-media-actions">
              <button type="button" data-media="previous" aria-label="Sebelumnya"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9.5 12z"/></svg></button>
              <button type="button" data-media="toggle" aria-label="Putar atau jeda"><svg class="di-ic-play" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><svg class="di-ic-pause" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg></button>
              <button type="button" data-media="next" aria-label="Berikutnya"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/></svg></button>
              <span class="di-media-time"></span>
            </div>
          </div>
        </div>
        <div class="di-card di-ov-right">
          <div class="di-pills"></div>
        </div>
      </div>

      <!-- EmptyStateView -->
      <div class="di-view di-view-empty">
        <div class="di-card">
          <div class="di-empty-copy">
            <span class="di-empty-title" data-t="emptyTitle">Belum ada yang berjalan.</span>
            <span class="di-empty-sub" data-t="emptySub">Lepaskan berkas, atau tanyakan apa saja.</span>
          </div>
          <button type="button" class="di-btn-pri" data-action="open-prompt" data-t="askDamar">Tanya Damar</button>
        </div>
      </div>

      <!-- ApprovalView -->
      <div class="di-view di-view-approval">
        <div class="di-card" data-wash="amber">
          <div class="di-who">
            <span class="di-who-dot"></span>
            <span class="di-who-name">Damar</span>
            <span class="di-who-label" data-t="needsPerm">meminta izin</span>
            <span class="di-who-qcnt"></span>
          </div>
          <p class="di-status" role="status" aria-live="polite">DAMAR Core tidak terhubung</p>
          <div class="di-controls">
            <button type="button" class="di-btn-sec" data-action="deny" data-t="deny" hidden>Tolak</button>
            <button type="button" class="di-btn-pri" data-action="allow-once" data-t="allowOnce" hidden>Izinkan</button>
            <button type="button" class="di-btn-sec" data-action="allow-session" data-t="allowSession" hidden>Selalu</button>
            <button type="button" class="di-btn-sec" data-action="presence" data-t="returnPresence" hidden>Buka Presence</button>
          </div>
        </div>
      </div>

      <!-- UploadView & ChooseView -->
      <div class="di-view di-view-drop">
        <div class="di-drop-upload">
          <svg class="di-drop-border" viewBox="0 0 620 124" preserveAspectRatio="none" aria-hidden="true"><rect x="1" y="1" width="618" height="122" rx="19" ry="19"/></svg>
          <span class="di-drop-title" data-t="dropHint">Lepaskan berkas di sini</span>
          <div class="di-drop-chips">
            <span class="di-drop-chip">PDF</span>
            <span class="di-drop-chip">Gambar</span>
            <span class="di-drop-chip">Kode</span>
            <span class="di-drop-chip">Dokumen</span>
          </div>
        </div>
        <div class="di-card di-drop-choose">
          <p class="di-dropped"></p>
          <span class="di-drop-sub" data-t="dropSub">Apa yang ingin kamu lakukan?</span>
          <div class="di-controls">
            <button type="button" class="di-btn-pri" data-action="open-prompt" data-t="askFile">Tanyakan sesuatu</button>
            <button type="button" class="di-btn-sec" data-action="drop-done" data-t="doneBtn">Selesai</button>
          </div>
        </div>
      </div>

      <!-- PromptView: live Core chat -->
      <div class="di-view di-view-prompt">
        <div class="di-card" data-wash="indigo">
          <div class="di-ctx-chip" data-show="false">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 1.5H4a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 1.5z"/><path d="M9.5 1.5v4h4M5.5 8.5h5M5.5 11h3.5"/></svg>
            <span class="di-ctx-name"></span>
            <button type="button" class="di-ctx-x" data-action="clear-ctx" aria-label="Hapus konteks"><svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" width="8" height="8" aria-hidden="true"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5"/></svg></button>
          </div>
          <div class="di-chat-log"></div>
          <div class="di-chat-meta"><span class="di-chat-chip"><i></i><span class="di-chat-chip-lbl">Damar Core</span><svg viewBox="0 0 12 12" fill="none" stroke="#5c6370" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" width="9" height="9" aria-hidden="true"><path d="M3.5 4.5 6 2l2.5 2.5M3.5 7.5 6 10l2.5-2.5"/></svg></span></div>
          <div class="di-chat-bar">
            <input type="text" class="di-chat-input" placeholder="Tanyakan apa saja..." autocomplete="off" spellcheck="false">
            <button type="button" class="di-chat-mic" data-recording="false" aria-label="Dikte suara">
              <svg class="di-ic-mic-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8"/></svg>
              <svg class="di-ic-mic-on" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" hidden><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            </button>
            <button type="button" class="di-chat-send" aria-label="Kirim" disabled>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>
            </button>
          </div>
        </div>
      </div>

      <!-- LaunchView -->
      <div class="di-view di-view-launch">
        <div class="di-card">
          <span class="di-card-h" data-t="launchTitle">Buka sesi Damar</span>
          <span class="di-card-sub" data-t="launchSub">Lanjutkan di permukaan Presence atau terminal CLI.</span>
          <div class="di-controls">
            <button type="button" class="di-btn-pri" data-action="presence" data-t="returnPresence">Buka Presence</button>
            <button type="button" class="di-btn-sec" data-action="cli" data-t="openCli">Buka CLI</button>
          </div>
        </div>
      </div>

      <!-- SettingsIslandView -->
      <div class="di-view di-view-settings">
        <div class="di-card">
          <div class="di-set-row">
            <button type="button" class="di-switch" data-action="toggle-sound" role="switch" aria-checked="true"><i></i></button>
            <span data-t="soundLabel">Suara</span>
            <input type="range" class="di-vol" min="0" max="100" value="30" aria-label="Volume suara karakter">
          </div>
          <div class="di-set-row">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#8e939c" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9.5 2h5"/></svg>
            <span class="di-set-timer">Standby · 120d / 1800d</span>
          </div>
          <div class="di-set-row">
            <span class="di-badge" data-badge="core" data-ok="true"><i></i><span>Damar Core</span></span>
            <span class="di-badge" data-badge="cli" data-ok="true"><i></i><span>API</span></span>
            <button type="button" class="di-link-btn" data-action="dashboard" data-t="dashboard">Pengaturan...</button>
          </div>
        </div>
      </div>

      <!-- NoticeView (FinishedView / ErrorView) -->
      <div class="di-view di-view-notice">
        <div class="di-card" data-wash="green">
          <div class="di-who"><span class="di-who-dot"></span><span class="di-who-name">Damar</span><span class="di-notice-kind">selesai</span></div>
          <span class="di-card-h di-notice-line">Sesi selesai</span>
          <div class="di-controls">
            <button type="button" class="di-btn-pri" data-action="presence" data-t="returnPresence">Buka Presence</button>
            <button type="button" class="di-btn-sec" data-action="collapse" data-t="okBtn">OK</button>
          </div>
        </div>
      </div>

      <!-- GreetingView -->
      <div class="di-view di-view-greeting">
        <div class="di-card"><span class="di-greet-badge">Damar</span></div>
      </div>

      <div class="di-workers" hidden></div>
    </div>
    <div class="di-countdown" aria-hidden="true"></div>
  `;
  document.body.append(wake, island);
  const head = island.querySelector('.di-head');

  const desktop = () => window.damarDesktop;
  const escHtml = s => String(s ?? '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const T = (k, ...a) => window.DAMAR_I18N?.t(k, ...a) ?? k;
  let pointerInside = false;

  const NOTCH_STATES = new Set(['morph', 'compact', 'expanded']);
  const STATE_RANK = { hidden: 0, orb: 0, morph: 1, compact: 1, expanded: 2 };
  let orbPhaseDone = false;
  function syncOrbMorph(state) {
    if (NOTCH_STATES.has(state)) orbPhaseDone = true;
    if (NOTCH_STATES.has(state)) document.body.dataset.islandNotch = state;
    else if (state === 'hidden' && orbPhaseDone && !voiceActive) document.body.dataset.islandNotch = 'hidden';
    else delete document.body.dataset.islandNotch;
  }

  let voiceActive = false, notchEnabled = true, soundEnabled = true, soundVol = 30;
  let cfgOrbSec = 120, cfgHideSec = 1800;
  function getDiagnostics() {
    return {
      state: fsm.state,
      voiceActive,
      notchEnabled,
      orbPhaseDone,
      timers: fsm.timers ? [...fsm.timers.keys()] : [],
      orbMorphAfterMs: fsm.orbMorphAfterMs,
      morphMs: fsm.morphMs,
      orbIntroMs: fsm.orbIntroMs,
      notchHideAfterMs: fsm.notchHideAfterMs,
      pinned: Boolean(fsm.pinned),
      standbyActive: document.body.classList.contains('siri-dock-active'),
      islandNotchAttr: document.body.dataset.islandNotch || null,
    };
  }
  function recordModeTransition({ ok = false, action = 'unknown', from = fsm.state, to = null, reason = null, source = null, detail = null } = {}) {
    const diag = getDiagnostics();
    const entry = {
      at: new Date().toISOString(),
      atMs: Date.now(),
      ok: Boolean(ok),
      action: String(action || 'unknown'),
      from: from ?? diag.state,
      to: to ?? null,
      reason: reason ? String(reason) : null,
      source: source ? String(source) : null,
      detail: detail ? String(detail) : null,
      state: diag.state,
      voiceActive: diag.voiceActive,
      notchEnabled: diag.notchEnabled,
      orbPhaseDone: diag.orbPhaseDone,
      timers: diag.timers,
    };
    try {
      const buf = (window.__DAMAR_MODE_TRANSITION_LOG__ = window.__DAMAR_MODE_TRANSITION_LOG__ || []);
      buf.push(entry);
      if (buf.length > 120) buf.splice(0, buf.length - 120);
    } catch {}
    if (!entry.ok) {
      try { console.warn('[DAMAR_MODE_TRANSITION_FAILED]', JSON.stringify(entry)); } catch {}
      try { desktop()?.logModeTransition?.(entry); } catch {}
      try { window.dispatchEvent(new CustomEvent('damar-mode-transition-failed', { detail: entry })); } catch {}
    }
    return entry;
  }
  function syncSoundUi() {
    const onIc = island.querySelector('.di-ic-snd-on'), offIc = island.querySelector('.di-ic-snd-off');
    if (onIc) onIc.hidden = !soundEnabled;
    if (offIc) offIc.hidden = soundEnabled;
    const sw = island.querySelector('.di-switch');
    if (sw) sw.setAttribute('aria-checked', String(soundEnabled));
    const vol = island.querySelector('.di-vol');
    if (vol) { vol.value = String(soundVol); vol.style.opacity = soundEnabled ? '1' : '0.4'; }
  }
  function voiceStart() {
    if (!document.body.classList.contains('siri-dock-active')) {
      return { ok: false, skipped: 'NOT_IN_STANDBY', state: fsm.state, voiceActive };
    }
    if (voiceActive) {
      fsm.cancelTimers();
      return { ok: true, alreadyActive: true, state: fsm.state, voiceActive };
    }
    voiceActive = true;
    if (fsm.state !== 'orb') { orbPhaseDone = false; fsm.hide(); fsm.enterOrb({ source: 'voice-yield-to-orb' }); }
    fsm.cancelTimers();
    return { ok: true, state: fsm.state, voiceActive };
  }
  function voiceEnd() {
    if (!voiceActive) return { ok: true, noop: true, state: fsm.state, voiceActive };
    voiceActive = false;
    if (fsm.state === 'orb' && notchEnabled) fsm.scheduleOrbMorph();
    else if (!document.body.classList.contains('siri-dock-active') && fsm.state === 'hidden') {
      orbPhaseDone = false;
      delete document.body.dataset.islandNotch;
    }
    syncWindowState();
    return { ok: true, state: fsm.state, voiceActive };
  }

  let configKey = '';
  function configure({ orbToNotchSec, notchHideSec, idleToNotchMs, morphMs, orbIntroMs, notchEnabled: enabled, characterSoundEnabled, characterSoundVolume } = {}) {
    const orbMs = Number.isFinite(orbToNotchSec) ? orbToNotchSec * 1000 : idleToNotchMs;
    const hideMs = Number.isFinite(notchHideSec) ? notchHideSec * 1000 : undefined;
    if (Number.isFinite(orbToNotchSec)) cfgOrbSec = orbToNotchSec;
    if (Number.isFinite(notchHideSec)) cfgHideSec = notchHideSec;
    const timerEl = island.querySelector('.di-set-timer');
    if (timerEl) timerEl.textContent = `Standby · ${cfgOrbSec}d / ${cfgHideSec}d`;
    const key = JSON.stringify([orbMs, hideMs, morphMs, orbIntroMs, enabled, characterSoundEnabled, characterSoundVolume]);
    if (key === configKey) return;
    configKey = key;
    const prevNotchEnabled = notchEnabled;
    const prevOrbMs = fsm.orbMorphAfterMs;
    const orbChanged = Number.isFinite(orbMs) && orbMs !== prevOrbMs;
    const morphChanged = Number.isFinite(morphMs) && morphMs !== fsm.morphMs;
    const introChanged = Number.isFinite(orbIntroMs) && orbIntroMs !== fsm.orbIntroMs;
    const hideChanged = Number.isFinite(hideMs) && hideMs !== fsm.notchHideAfterMs;
    if (typeof enabled === 'boolean') notchEnabled = enabled;
    if (orbChanged || morphChanged || introChanged || hideChanged)
      fsm.setIntervals({
        orbMorphAfterMs: orbChanged ? orbMs : undefined,
        morphMs: morphChanged ? morphMs : undefined,
        orbIntroMs: introChanged ? orbIntroMs : undefined,
        notchHideAfterMs: hideChanged ? hideMs : undefined,
      });
    if (typeof characterSoundEnabled === 'boolean') { soundEnabled = characterSoundEnabled; slot.invoke('setSfxEnabled', soundEnabled); }
    if (Number.isFinite(characterSoundVolume)) { soundVol = Math.max(0, Math.min(100, characterSoundVolume)); slot.invoke('setSoundVolume', soundVol / 100); }
    syncSoundUi();
    if (voiceActive && fsm.state === 'orb') fsm.cancelTimers();
    else if (!notchEnabled) {
      fsm.cancelTimers();
      if (NOTCH_STATES.has(fsm.state) || fsm.state === 'hidden') { fsm.hide(); if (document.body.classList.contains('siri-dock-active')) { orbPhaseDone = false; fsm.enterOrb({ source: 'configure-notch-disabled' }); fsm.cancelTimers(); } }
    } else if (fsm.state === 'orb' && !voiceActive && (orbChanged || !prevNotchEnabled || !fsm.timers.has('orbMorph'))) {
      fsm.scheduleOrbMorph();
    }
  }

  const enterOrbBase = fsm.enterOrb.bind(fsm);
  fsm.enterOrb = (meta = {}) => {
    const from = fsm.state;
    if (from !== 'hidden') {
      if (from === 'orb') return { ok: true, alreadyInOrb: true, from, to: 'orb', state: fsm.state };
      return recordModeTransition({ ok: false, action: 'enterOrb', from, to: 'orb', reason: 'INVALID_SOURCE_STATE', source: meta?.source });
    }
    enterOrbBase();
    if (!notchEnabled || voiceActive) fsm.cancelTimers();
    return { ok: true, from, to: fsm.state, state: fsm.state };
  };
  const wakeFromOrbBase = fsm.wakeFromOrb.bind(fsm);
  fsm.wakeFromOrb = (meta = {}) => {
    const from = fsm.state;
    if (!notchEnabled) {
      return recordModeTransition({ ok: false, action: 'wakeFromOrb', from, to: 'expanded', reason: 'NOTCH_DISABLED', source: meta?.source });
    }
    if (voiceActive) {
      return recordModeTransition({ ok: false, action: 'wakeFromOrb', from, to: 'expanded', reason: 'VOICE_INTERACTION_ACTIVE', source: meta?.source });
    }
    if (from !== 'orb') {
      return recordModeTransition({ ok: false, action: 'wakeFromOrb', from, to: 'expanded', reason: 'INVALID_SOURCE_STATE', source: meta?.source });
    }
    wakeFromOrbBase();
    return { ok: true, from, to: fsm.state, state: fsm.state };
  };
  const revealBase = fsm.reveal.bind(fsm);
  fsm.reveal = (meta = {}) => {
    const from = fsm.state;
    if (!notchEnabled) {
      return recordModeTransition({ ok: false, action: 'reveal', from, to: 'notch', reason: 'NOTCH_DISABLED', source: meta?.source });
    }
    if (voiceActive) {
      return recordModeTransition({ ok: false, action: 'reveal', from, to: 'notch', reason: 'VOICE_INTERACTION_ACTIVE', source: meta?.source });
    }
    if (NOTCH_STATES.has(from)) {
      return { ok: true, alreadyInNotch: true, from, to: from, state: fsm.state };
    }
    if (from !== 'orb' && from !== 'hidden') {
      return recordModeTransition({ ok: false, action: 'reveal', from, to: 'notch', reason: 'INVALID_SOURCE_STATE', source: meta?.source });
    }
    revealBase();
    return { ok: true, from, to: fsm.state, state: fsm.state };
  };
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
    if (NOTCH_STATES.has(state) && document.body.classList.contains('siri-dock-active') && orbVisible()) {
      document.body.dataset.islandNotchViolation = 'orb-visible-during-notch';
    } else {
      delete document.body.dataset.islandNotchViolation;
    }
  }
  function computeSurfaceWindowMode() {
    const body = document.body;
    if (
      body.dataset.presenceTransition === 'active' ||
      body.classList.contains('startup-pending') ||
      (body.dataset.startupState && body.dataset.startupState !== 'DASHBOARD')
    ) {
      return 'full';
    }
    const standby = body.classList.contains('siri-dock-active');
    if (standby) {
      if (NOTCH_STATES.has(fsm.state) || (fsm.state === 'hidden' && orbPhaseDone && !voiceActive)) return 'notch';
      return 'standby-orb';
    }
    if (NOTCH_STATES.has(fsm.state)) return 'notch';
    const onboardingEl = document.getElementById('damarOnboarding');
    const onboardingOpen = Boolean(onboardingEl && !onboardingEl.hidden);
    if (body.classList.contains('orb-shell-collapsed') && !onboardingOpen) return 'collapsed-orb';
    return 'full';
  }
  function syncWindowState() {
    const mode = computeSurfaceWindowMode();
    desktop()?.setWindowState?.({
      mode,
      notchState: fsm.state,
      focusHeld: Boolean(promptFocusHeld),
    });
  }
  function setClickThrough(ignore) { desktop()?.setIgnoreMouse?.(Boolean(ignore)); }
  function setStandbyMode(standby) {
    desktop()?.setStandbyMode?.(Boolean(standby));
    syncWindowState();
    setClickThrough(Boolean(standby));
    assertNoCoexistence(fsm.state);
  }

  // View routing (Coucou IslandViewContent + IslandHeader tabs)
  let activeTab = 'overview'; // 'overview' | 'prompt' | 'upload' | 'launch' | 'settings'
  let focusedItemId = null;
  let greetingViewUntil = 0, viewTimer = 0, orbArrivalPending = false, orbIntro = false;
  let dropActive = false, dropChosenFile = '', dropChosenFileName = '', promptContextFile = '', dragDepth = 0, dropNoteTimer = 0;
  let permission = null, lastPending = 0, statusText = '';
  let mediaData = null, mediaPresent = false, providerInfo = null;
  let sessions = [], workers = [], tickerHistory = [];
  let chatMessages = [], chatStreaming = false;
  let noticeView = null, noticeTimer = 0;

  const HARNESS_PALETTE = [
    { re: /claude/i, color: '#E07950', bg: 'rgba(224,121,80,.18)', bd: 'rgba(224,121,80,.55)', fg: '#fed7aa', sh: 'rgba(224,121,80,.28)', src: 'Claude Code' },
    { re: /codex/i, color: '#10A37F', bg: 'rgba(16,163,127,.18)', bd: 'rgba(16,163,127,.55)', fg: '#a7f3d0', sh: 'rgba(16,163,127,.28)', src: 'Codex' },
    { re: /antigravity|agy/i, color: '#4285F4', bg: 'rgba(66,133,244,.18)', bd: 'rgba(66,133,244,.55)', fg: '#bfdbfe', sh: 'rgba(66,133,244,.28)', src: 'Antigravity' },
    { re: /cursor/i, color: '#A1A1AA', bg: 'rgba(161,161,170,.18)', bd: 'rgba(161,161,170,.55)', fg: '#e4e4e7', sh: 'rgba(161,161,170,.24)', src: 'Cursor' },
    { re: /opencode/i, color: '#F59E0B', bg: 'rgba(245,158,11,.18)', bd: 'rgba(245,158,11,.55)', fg: '#fde68a', sh: 'rgba(245,158,11,.26)', src: 'OpenCode' },
    { re: /hermes/i, color: '#A78BFA', bg: 'rgba(167,139,250,.18)', bd: 'rgba(167,139,250,.55)', fg: '#ddd6fe', sh: 'rgba(167,139,250,.26)', src: 'Hermes' },
    { re: /deepseek/i, color: '#5B8FF9', bg: 'rgba(91,143,249,.18)', bd: 'rgba(91,143,249,.55)', fg: '#bfdbfe', sh: 'rgba(91,143,249,.26)', src: 'DeepSeek' },
    { re: /kimi/i, color: '#7C5CFC', bg: 'rgba(124,92,252,.18)', bd: 'rgba(124,92,252,.55)', fg: '#ddd6fe', sh: 'rgba(124,92,252,.26)', src: 'Kimi Code' },
    { re: /zcode/i, color: '#2EC4A0', bg: 'rgba(46,196,160,.18)', bd: 'rgba(46,196,160,.55)', fg: '#a7f3d0', sh: 'rgba(46,196,160,.26)', src: 'ZCode' },
    { re: /\bdot\b/i, color: '#EC4899', bg: 'rgba(236,72,153,.18)', bd: 'rgba(236,72,153,.55)', fg: '#fbcfe8', sh: 'rgba(236,72,153,.26)', src: 'Dot' },
    { re: /\bmuse\b/i, color: '#38BDF8', bg: 'rgba(56,189,248,.18)', bd: 'rgba(56,189,248,.55)', fg: '#bae6fd', sh: 'rgba(56,189,248,.26)', src: 'Muse' },
  ];
  function harnessStyleFor(w) {
    const hay = `${w.harness || ''} ${w.name || ''} ${w.source || ''} ${w.id || ''}`;
    for (const h of HARNESS_PALETTE) if (h.re.test(hay)) return h;
    return null;
  }

  function buildOverviewItems() {
    const items = [];
    if (mediaPresent && mediaData) {
      items.push({
        id: 'media:smtc',
        kind: 'media',
        name: mediaData.title || 'Media',
        source: String(mediaData.sourceApp || 'Media').replace(/\.exe$/i, ''),
        color: '#FA2D48',
        bg: 'rgba(250,45,72,.18)', bd: 'rgba(250,45,72,.55)', fg: '#fda4af', sh: 'rgba(250,45,72,.28)',
        miniState: 'media',
        playing: !!mediaData.playing,
        artist: mediaData.artist || '',
      });
    }
    for (let i = 0; i < workers.length; i++) {
      const w = workers[i];
      const st = String(w.state || 'connected');
      const hs = harnessStyleFor(w);
      const stateColor = st === 'running' ? '#3B9EFF' : st === 'waiting' ? '#F5A524' : st === 'done' ? '#22C55E' : st === 'failed' ? '#F4505E' : '#60A5FA';
      const color = hs ? hs.color : stateColor;
      const defaultSrc = w.kind === 'mcp' ? 'MCP' : w.kind === 'gateway' ? 'Gateway' : w.kind === 'pandawa' ? 'Pandawa' : (hs ? hs.src : 'Worker');
      const isIdleConn = st === 'connected' && (!Array.isArray(w.steps) || !w.steps.length);
      items.push({
        id: 'worker:' + (w.id || w.name || i),
        kind: 'worker',
        workerKind: w.kind || 'worker',
        name: w.name || 'Worker',
        source: w.source || defaultSrc,
        color,
        bg: hs ? hs.bg : (st === 'running' ? 'rgba(59,158,255,.18)' : 'rgba(96,165,250,.16)'),
        bd: hs ? hs.bd : (st === 'running' ? 'rgba(59,158,255,.55)' : 'rgba(96,165,250,.48)'),
        fg: hs ? hs.fg : '#dbeafe',
        sh: hs ? hs.sh : 'rgba(59,158,255,.24)',
        miniState: st,
        working: st === 'running',
        idleConnected: isIdleConn,
        detail: w.detail || '',
        badgeKind: st === 'waiting' ? 'approval' : st === 'failed' ? 'error' : st === 'done' ? 'finished' : '',
        steps: Array.isArray(w.steps) && w.steps.length ? w.steps : [w.detail || T({ running: 'wRunning', waiting: 'wWaiting', done: 'wDone', failed: 'wFailed', connected: 'wConnected' }[st] || 'wConnected')].filter(Boolean),
        target: 'dashboard',
      });
    }
    for (let i = 0; i < sessions.length; i++) {
      const s = sessions[i];
      const label = String(s.label || 'Damar');
      const isControl = /control/i.test(label);
      const isPresence = /presence/i.test(label);
      const working = s.state === 'WORKING' || (Number(s.openOperations) > 0);
      const color = isPresence ? '#E07950' : isControl ? '#2EC4A0' : '#60A5FA';
      const steps = isPresence && tickerHistory.length
        ? tickerHistory.slice(-2)
        : [working ? T('turnsRunning', s.openOperations || 1) : (statusText || 'Core READY · ' + T('idle'))];
      items.push({
        id: 'session:' + (s.sessionId || label || i),
        kind: 'session',
        name: label,
        source: isPresence ? 'Presence' : isControl ? 'Control' : 'CLI',
        color,
        bg: isPresence ? 'rgba(224,121,80,.18)' : 'rgba(46,196,160,.18)',
        bd: isPresence ? 'rgba(224,121,80,.55)' : 'rgba(46,196,160,.55)',
        fg: isPresence ? '#fed7aa' : '#a7f3d0',
        sh: isPresence ? 'rgba(224,121,80,.25)' : 'rgba(46,196,160,.25)',
        miniState: working ? 'working' : 'connected',
        working,
        steps,
        target: isPresence ? 'presence' : isControl ? 'dashboard' : 'cli',
      });
    }
    return items;
  }

  function expandedView() {
    if (fsm.state !== 'expanded') return 'default';
    if (Date.now() < greetingViewUntil) return 'greeting';
    if (permission) return 'permission';
    if (dropActive || activeTab === 'upload') return 'drop';
    if (activeTab === 'prompt') return 'prompt';
    if (activeTab === 'launch') return 'launch';
    if (activeTab === 'settings') return 'settings';
    if (noticeView) return noticeView.kind;
    const items = buildOverviewItems();
    if (!items.length) return 'empty';
    const focused = items.find(it => it.id === focusedItemId) || items[0];
    if (focused.kind === 'media') return 'media';
    if (focused.kind === 'worker') return 'workers';
    return 'default';
  }

  function syncPromptHeight() {
    if (fsm.state === 'expanded' && expandedView() === 'prompt') {
      const h = Math.min(300, 240 + chatMessages.length * 28);
      island.style.height = h + 'px';
    } else {
      island.style.height = '';
    }
  }

  function syncHeaderTabs(v) {
    island.querySelectorAll('.di-tab').forEach(b => {
      const t = b.dataset.tab;
      const on = t === 'overview' ? ['default', 'empty', 'media', 'workers'].includes(v) : t === activeTab && v === (t === 'upload' ? 'drop' : t);
      b.dataset.active = String(on);
    });
    const gear = island.querySelector('.di-hicon[data-tab="settings"]');
    if (gear) {
      const on = v === 'settings';
      gear.dataset.active = String(on);
      const gOff = gear.querySelector('.di-ic-gear-off'), gOn = gear.querySelector('.di-ic-gear-on');
      if (gOff) gOff.hidden = on;
      if (gOn) gOn.hidden = !on;
    }
    const closeBtn = island.querySelector('.di-hicon[data-action="collapse"]');
    if (closeBtn) closeBtn.hidden = !!permission;
  }

  function syncBotGlow(v) {
    const glow = island.querySelector('.di-bot-glow');
    if (!glow) return;
    let c = 'rgba(255,255,255,.15)';
    if (v === 'permission') c = 'rgba(245,165,36,.58)';
    else if (v === 'error') c = 'rgba(244,80,94,.58)';
    else if (v === 'finished') c = 'rgba(52,211,153,.55)';
    else if (v === 'prompt' || chatStreaming) c = 'rgba(167,139,250,.55)';
    else if (sig.sessionsWorking > 0 || sig.workersWorking > 0) c = 'rgba(59,158,255,.55)';
    glow.style.setProperty('--di-glow', c);
  }

  function renderCompactMinis(items) {
    const minisEl = island.querySelector('.di-minis');
    if (!minisEl) return;
    const list = items.length ? items : [];
    if (!list.length) { minisEl.innerHTML = ''; return; }
    const show = list.length <= 4 ? list : list.slice(0, 3);
    let html = show.map(it => `<span class="di-mini" data-state="${escHtml(it.miniState)}" style="background:${escHtml(it.color || '#60a5fa')}" title="${escHtml(it.name)}"></span>`).join('');
    if (list.length > 4) html += `<span class="di-mini-more">+${list.length - 3}</span>`;
    minisEl.innerHTML = html;
  }

  const mediaProg = { pos: 0, dur: 0, at: 0, playing: false };
  const fmtMediaTime = sec => { const t = Math.max(0, Math.floor(Number(sec) || 0)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };

  let turnRunningState = { running: false, step: '' };
  function renderCompactStep() {
    const el = island.querySelector('.di-compact-step');
    if (!el) return;
    const active = Boolean(turnRunningState.running || sig.sessionsWorking > 0 || sig.workersWorking > 0 || chatStreaming);
    const step = active ? (turnRunningState.step || (tickerHistory.length ? tickerHistory[tickerHistory.length - 1] : '')) : '';
    if (active && step) {
      el.textContent = step;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }
  window.addEventListener('damar-presence-turn-running', e => {
    turnRunningState = {
      running: Boolean(e.detail?.running),
      step: typeof e.detail?.step === 'string' ? e.detail.step : '',
    };
    renderCompactStep();
  });

  function renderOverview() {
    const items = buildOverviewItems();
    renderCompactMinis(items);
    renderCompactStep();
    const pillsEl = island.querySelector('.di-pills');
    if (!items.length) {
      if (pillsEl) { pillsEl.hidden = true; pillsEl.innerHTML = ''; }
      return;
    }
    if (!focusedItemId || !items.some(it => it.id === focusedItemId)) {
      focusedItemId = items[0].id;
    }
    const focused = items.find(it => it.id === focusedItemId) || items[0];

    // Left Card
    const dot = island.querySelector('.di-ov-left .di-dot7');
    const titleEl = island.querySelector('.di-ov-title');
    const srcEl = island.querySelector('.di-ov-src');
    const stepCntEl = island.querySelector('.di-ov-stepcnt');
    const tickerEl = island.querySelector('.di-ticker');
    const mediaEl = island.querySelector('.di-media');
    const jumpBtn = island.querySelector('.di-jump');

    if (dot) dot.style.background = focused.color;
    if (titleEl) titleEl.textContent = focused.name;
    if (srcEl) srcEl.textContent = focused.kind === 'media' ? '' : focused.source;
    if (jumpBtn) jumpBtn.hidden = focused.kind === 'media';

    if (focused.kind === 'media' && mediaData) {
      if (stepCntEl) stepCntEl.textContent = '';
      if (tickerEl) tickerEl.style.display = 'none';
      if (mediaEl) {
        mediaEl.hidden = false;
        mediaEl.dataset.playing = mediaData.playing ? 'true' : 'false';
        const sub = mediaEl.querySelector('.di-media-sub');
        if (sub) sub.textContent = [mediaData.artist, focused.source].filter(Boolean).join(' · ') || focused.source;
        const toggle = mediaEl.querySelector('[data-media="toggle"]');
        if (toggle) toggle.dataset.action2 = mediaData.playing ? 'pause' : 'play';
        const tm = mediaEl.querySelector('.di-media-time');
        if (tm) tm.textContent = mediaProg.dur > 0 ? `${fmtMediaTime(mediaProg.pos)} / ${fmtMediaTime(mediaProg.dur)}` : '';
      }
    } else {
      if (mediaEl) mediaEl.hidden = true;
      if (tickerEl) {
        tickerEl.style.display = 'flex';
        if (focused.idleConnected) {
          if (stepCntEl) stepCntEl.textContent = '';
          const connLabel = focused.detail ? `${T('wConnected')} · ${focused.detail}` : T('wConnected');
          tickerEl.innerHTML = `<div class="di-int-status"><i></i><span>${escHtml(connLabel)}</span></div>`;
        } else {
          const steps = Array.isArray(focused.steps) && focused.steps.length ? focused.steps : ['Siaga'];
          if (stepCntEl) stepCntEl.textContent = steps.length > 1 ? `${steps.length}/${steps.length}` : '';
          const prev = steps.length > 1 ? steps[steps.length - 2] : '';
          const curr = steps[steps.length - 1];
          const svgCheck = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 6.2 4.8 8.8 9.8 3.4"/></svg>';
          const svgChev = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 2.4 7.8 6 4.2 9.6"/></svg>';
          tickerEl.innerHTML = (prev ? `<div class="di-ticker-row is-done"><span class="di-ticker-ic">${svgCheck}</span><span class="di-ticker-txt">${escHtml(prev)}</span></div>` : '')
            + `<div class="di-ticker-row ${focused.working ? 'is-working' : ''}"><span class="di-ticker-ic">${focused.working ? svgChev : svgCheck}</span><span class="di-ticker-txt">${escHtml(curr)}</span></div>`;
        }
      }
    }

    // Right Card: AgentPillsView (2-column grid, max 4 slots with +N overflow stack + MusicPill hover controls)
    if (pillsEl) {
      pillsEl.hidden = false;
      const slots = items.length <= 4 ? items : items.slice(0, 3);
      const badgeSvg = kind => {
        if (kind === 'approval') return { c: '#f5a524', sh: 'rgba(245,165,36,.6)', ic: '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 2.2v3.3M5 7.7h.01"/></svg>' };
        if (kind === 'error') return { c: '#f4505e', sh: 'rgba(244,80,94,.6)', ic: '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M2.8 2.8l4.4 4.4M7.2 2.8 2.8 7.2"/></svg>' };
        return { c: '#22c55e', sh: 'rgba(34,197,94,.6)', ic: '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 5.2 4.2 7.2 7.8 3.2"/></svg>' };
      };
      const hourglassSvg = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 1.8h6M3 10.2h6M3.6 1.8v1.8c0 1.2 2.4 1.8 2.4 2.4s-2.4 1.2-2.4 2.4v1.8M8.4 1.8v1.8c0 1.2-2.4 1.8-2.4 2.4s2.4 1.2 2.4 2.4v1.8"/></svg>';
      const mPlaySvg = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
      const mPauseSvg = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';
      const mNextSvg = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/></svg>';
      let html = slots.map(it => {
        const isFoc = it.id === focused.id;
        const b = it.badgeKind ? badgeSvg(it.badgeKind) : null;
        if (it.kind === 'media') {
          const toggleAct = it.playing ? 'pause' : 'play';
          return `<div class="di-pill-wrap" style="position:relative;min-width:0"><button type="button" class="di-pill di-pill-media" data-pill-id="${escHtml(it.id)}" data-focused="${isFoc}" style="--pill-c:${it.color};--pill-bg:${it.bg};--pill-bd:${it.bd};--pill-fg:${it.fg};--pill-sh:${it.sh}"><span class="di-pill-dot"></span><span class="di-pill-label">${escHtml(it.name)}</span><span class="di-pill-mctrls"><span role="button" tabindex="0" class="di-pill-mbtn" data-pill-media="${toggleAct}" aria-label="Putar atau jeda">${it.playing ? mPauseSvg : mPlaySvg}</span><span role="button" tabindex="0" class="di-pill-mbtn" data-pill-media="next" aria-label="Berikutnya">${mNextSvg}</span></span></button></div>`;
        }
        return `<button type="button" class="di-pill" data-pill-id="${escHtml(it.id)}" data-focused="${isFoc}" style="--pill-c:${it.color};--pill-bg:${it.bg};--pill-bd:${it.bd};--pill-fg:${it.fg};--pill-sh:${it.sh}"><span class="di-pill-dot"></span><span class="di-pill-label">${escHtml(it.name)}</span>${b ? `<span class="di-pill-badge"><span class="di-pill-badge-in" style="--badge-c:${b.c};--badge-sh:${b.sh}">${b.ic}</span></span>` : ''}</button>`;
      }).join('');
      if (items.length > 4) {
        const nextOverflow = items.slice(3).find(it => it.id !== focused.id) || items[3];
        html += `<button type="button" class="di-pill di-pill-wait" data-pill-id="${escHtml(nextOverflow.id)}">${hourglassSvg}<span>+${items.length - 3}</span></button>`;
      }
      pillsEl.innerHTML = html;
    }
  }

  let promptFocusHeld = false;
  function syncIslandView() {
    const v = expandedView();
    island.dataset.view = v;
    syncHeaderTabs(v);
    syncBotGlow(v);
    syncPromptHeight();
    syncDropArm();
    // Owner 2026-12-02: the notch chat must accept typing. In standby the
    // window is non-focusable (it must not steal focus), so while the
    // prompt view is open the island borrows focusability, then returns it.
    const wantFocus = v === 'prompt' && fsm.state === 'expanded';
    if (wantFocus && !promptFocusHeld) { promptFocusHeld = true; desktop()?.setFocusable?.(true); }
    if (!wantFocus && promptFocusHeld) {
      promptFocusHeld = false;
      if (document.body.classList.contains('siri-dock-active')) desktop()?.setFocusable?.(false);
    }
  }

  const countdownEl = island.querySelector('.di-countdown');
  let countdownTimer = 0, expandedAt = 0;
  function stopCountdown() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = 0; }
    if (countdownEl) { countdownEl.style.width = '0px'; countdownEl.dataset.active = 'false'; }
  }
  function updateCountdown() {
    if (!countdownEl || fsm.state !== 'expanded' || fsm.pinned || pointerInside || activeTab === 'prompt') {
      if (countdownEl) { countdownEl.style.width = '0px'; countdownEl.dataset.active = 'false'; }
      return;
    }
    const autoClose = Math.max(5, Math.min(30, cfgHideSec || 15));
    const win = Math.min(10, autoClose * 0.6);
    const rem = autoClose - (Date.now() - expandedAt) / 1000;
    const w = rem < win ? Math.max(0, (rem / win) * 160) : 0;
    countdownEl.style.width = w.toFixed(1) + 'px';
    countdownEl.dataset.active = String(w > 0.5);
  }

  function render(from, to) {
    island.dataset.shrinking = String((STATE_RANK[to] ?? 0) < (STATE_RANK[from] ?? 0));
    island.dataset.state = to;
    island.setAttribute('aria-expanded', String(to === 'expanded'));
    syncOrbMorph(to);
    assertNoCoexistence(to);
    if (to !== 'expanded') { clearTimeout(viewTimer); viewTimer = 0; greetingViewUntil = 0; stopCountdown(); }
    if (to === 'hidden') {
      orbArrivalPending = false; orbIntro = false; hoverExpanded = false; notchRightClickAt = 0; wakeHoldUntil = 0;
      activeTab = 'overview'; dropActive = false; island.dataset.dropPhase = 'upload';
      pointerInside = false;
      if (document.body.classList.contains('siri-dock-active')) setClickThrough(true);
    }
    if (to === 'compact') hoverExpanded = false;
    if (to === 'compact' && from === 'expanded' && !chatStreaming) { activeTab = 'overview'; dropActive = false; }
    if (to === 'expanded') {
      setClickThrough(false);
      expandedAt = Date.now();
      if (!countdownTimer) countdownTimer = setInterval(updateCountdown, 100);
      if (from === 'orb' || from === 'morph' || orbIntro) {
        orbArrivalPending = false;
        orbIntro = false;
        hoverExpanded = false;
        const introDur = Number.isFinite(fsm.orbIntroMs) && fsm.orbIntroMs > 0 ? fsm.orbIntroMs : 3000;
        greetingViewUntil = Date.now() + introDur;
        clearTimeout(viewTimer);
        viewTimer = 0;
      } else {
        clearTimeout(viewTimer);
        viewTimer = 0;
        greetingViewUntil = 0;
      }
      renderOverview();
    }
    syncIslandView();
    syncWindowState();
    if (to === 'hidden' || to === 'compact') updateHitTest();
    window.dispatchEvent(new CustomEvent('damar-island-state', { detail: { from, to } }));
  }

  function updateHitTest(event) {
    const standbyMode = document.body.classList.contains('siri-dock-active');
    if (!standbyMode) return;
    const notchActive = NOTCH_STATES.has(fsm.state);
    const x = event?.clientX, y = event?.clientY;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const islandRect = notchActive ? island.getBoundingClientRect() : null;
      const orb = document.getElementById('siriOrbDock');
      const orbRect = (!notchActive && orbVisible()) ? orb?.getBoundingClientRect() : null;
      const within = r => r && r.width > 0 && r.height > 0 && x >= r.left - 10 && x <= r.right + 10 && y >= r.top - 10 && y <= r.bottom + 10;
      const wasPointerInside = pointerInside;
      pointerInside = Boolean(notchActive && within(islandRect));
      const standbyInteractive = !notchActive && Boolean(within(orbRect));
      setClickThrough(!(pointerInside || standbyInteractive));
      if (standbyInteractive && fsm.state === 'orb') fsm.orbActivity();
      if (island.dataset.state === 'hidden' && y <= 6 && Math.abs(x - window.innerWidth / 2) <= 120) {
        wakeHoldUntil = Date.now() + 260;
        fsm.reveal();
        return;
      }
      if (fsm.state === 'compact' && pointerInside) {
        if (!wakeHoldUntil || (y > 6 && Date.now() >= wakeHoldUntil)) {
          wakeHoldUntil = 0;
          hoverExpanded = true;
          fsm.pointerEntered();
        }
      } else if (fsm.state === 'expanded' && wasPointerInside && !pointerInside) {
        wakeHoldUntil = 0;
        notchRightClickAt = 0;
        if (!(activeTab === 'prompt' && document.activeElement === island.querySelector('.di-chat-input'))) {
          fsm.pointerLeft();
        }
      }
    } else if (!notchActive) {
      pointerInside = false;
      if (fsm.state === 'hidden') setClickThrough(true);
    }
  }

  let transitionSeq = 0, wakeHoldUntil = 0, hoverExpanded = false, notchRightClickAt = 0;
  function isNotchIdleForAutoHide() {
    if (fsm.state !== 'expanded' || !hoverExpanded) return false;
    if (fsm.pinned || permission || sig.pending > 0) return false;
    if (dropActive || chatStreaming || notchRecording) return false;
    if (turnRunningState.running || sig.sessionsWorking > 0 || sig.workersWorking > 0) return false;
    if (Date.now() < greetingViewUntil) return false;
    const now = Date.now();
    if (now < sig.workUntil || now < sig.alertUntil) return false;
    try { if (typeof damarIsSpeaking !== 'undefined' && damarIsSpeaking) return false; } catch {}
    return true;
  }
  fsm.canCollapseOrbIntro = () => !pointerInside && !fsm.pinned;
  fsm.onOrbIntroComplete = () => { greetingViewUntil = 0; syncIslandView(); };
  fsm.onTransition = (from, to) => { transitionSeq++; render(from, to); };
  setClickThrough(false);
  document.addEventListener('mousemove', updateHitTest, { passive: true });
  island.addEventListener('mouseenter', e => {
    if (Date.now() < wakeHoldUntil && (e?.clientY ?? 0) <= 6) return;
    wakeHoldUntil = 0;
    if (fsm.state === 'compact' || fsm.state === 'hidden') hoverExpanded = true;
    fsm.pointerEntered();
  });
  island.addEventListener('mouseleave', () => {
    wakeHoldUntil = 0;
    notchRightClickAt = 0;
    if (activeTab === 'prompt' && document.activeElement === island.querySelector('.di-chat-input')) return;
    fsm.pointerLeft();
  });
  // BRIEF-NOTCH5 Bagian B (fitur owner 2026-12-06 21:58): double right-click on
  // a hover-expanded idle Notch triggers auto-hide; single right-click preserves
  // existing behavior without hiding the Notch.
  island.addEventListener('contextmenu', event => {
    const tgt = event.target;
    if (tgt && tgt.tagName === 'INPUT') { notchRightClickAt = 0; return; }
    event.preventDefault();
    if (!isNotchIdleForAutoHide()) { notchRightClickAt = 0; return; }
    const now = Date.now();
    if (notchRightClickAt > 0 && now - notchRightClickAt <= 420) {
      notchRightClickAt = 0;
      event.stopPropagation?.();
      fsm.hide();
      return;
    }
    notchRightClickAt = now;
  });
  document.addEventListener('click', event => {
    if (event.target.closest('#siriOrbDock')) return;
    if (!island.contains(event.target)) fsm.dismiss();
  }, true);

  const activate = () => { if (fsm.state === 'hidden' || fsm.state === 'orb') fsm.reveal(); else fsm.toggle(); };
  head.addEventListener('click', e => {
    if (e.target.closest('button')) return;
    if (fsm.state !== 'expanded') activate();
  });

  // Tab, Pill, & Action clicks inside the Island
  island.addEventListener('click', async event => {
    const tabBtn = event.target.closest('[data-tab]');
    if (tabBtn) {
      const t = tabBtn.dataset.tab;
      noticeView = null;
      if (t === 'settings' && activeTab === 'settings') activeTab = 'overview';
      else activeTab = t;
      if (t === 'upload') { dropActive = false; island.dataset.dropPhase = dropChosenFile ? 'choose' : 'upload'; }
      syncIslandView();
      if (activeTab === 'prompt') setTimeout(() => island.querySelector('.di-chat-input')?.focus(), 40);
      return;
    }
    const pillMediaBtn = event.target.closest('[data-pill-media]');
    if (pillMediaBtn) {
      event.stopPropagation();
      const act = pillMediaBtn.dataset.pillMedia;
      if (act) window.damarDesktop?.mediaControl?.(act);
      return;
    }
    const pillBtn = event.target.closest('[data-pill-id]');
    if (pillBtn) {
      focusedItemId = pillBtn.dataset.pillId;
      renderOverview();
      syncIslandView();
      return;
    }
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'collapse') {
      noticeView = null;
      activeTab = 'overview';
      fsm.pointerLeft();
    } else if (action === 'toggle-sound') {
      soundEnabled = !soundEnabled;
      slot.invoke('setSfxEnabled', soundEnabled);
      syncSoundUi();
    } else if (action === 'open-prompt') {
      if (dropChosenFile) {
        promptContextFile = dropChosenFileName || dropChosenFile;
        syncContextChip();
      }
      dropActive = false;
      activeTab = 'prompt';
      syncIslandView();
      setTimeout(() => island.querySelector('.di-chat-input')?.focus(), 40);
    } else if (action === 'clear-ctx') {
      promptContextFile = '';
      syncContextChip();
    } else if (action === 'drop-done') {
      dropChosenFile = '';
      dropChosenFileName = '';
      dropActive = false;
      island.dataset.dropPhase = 'upload';
      activeTab = 'overview';
      syncIslandView();
    } else if (action === 'jump') {
      const items = buildOverviewItems();
      const focused = items.find(it => it.id === focusedItemId) || items[0];
      const tgt = focused?.target || 'presence';
      fsm.hide();
      if (tgt === 'dashboard') await desktop()?.navigateSurface?.('dashboard');
      else if (tgt === 'cli') await desktop()?.launchCli?.();
      else if (typeof window.wakeFromMiniOrb === 'function') window.wakeFromMiniOrb();
    } else if (action === 'dashboard') {
      fsm.hide();
      await desktop()?.navigateSurface?.('dashboard');
    } else if (action === 'cli') {
      fsm.hide();
      await desktop()?.launchCli?.();
    } else if (action === 'presence') {
      fsm.hide();
      if (typeof window.wakeFromMiniOrb === 'function') window.wakeFromMiniOrb();
    } else if (['allow-once', 'allow-session', 'deny'].includes(action) && permission) {
      const decision = action === 'deny' ? 'deny' : action === 'allow-session' ? 'session' : 'once';
      slot.invoke('reactDecision', action === 'deny' ? 'deny' : 'approve');
      const res = await desktop()?.decidePermission?.({ permissionId: permission.permissionId, decision });
      if (res && res.ok === false) {
        const el = island.querySelector('.di-status');
        if (el) el.textContent = 'Keputusan gagal terkirim. Coba lagi.';
      }
    }
  });

  // Volume slider in SettingsIslandView
  const volInput = island.querySelector('.di-vol');
  if (volInput) {
    volInput.addEventListener('input', () => {
      soundVol = Math.max(0, Math.min(100, Number(volInput.value) || 0));
      slot.invoke('setSoundVolume', soundVol / 100);
    });
  }

  // PromptView live chat wired to Core's canonical conversation + dictation + ContextChip
  const chatInput = island.querySelector('.di-chat-input');
  const chatSend = island.querySelector('.di-chat-send');
  const chatMic = island.querySelector('.di-chat-mic');
  const chatLog = island.querySelector('.di-chat-log');
  const ctxChip = island.querySelector('.di-ctx-chip');
  const ctxName = island.querySelector('.di-ctx-name');
  function syncContextChip() {
    if (!ctxChip) return;
    ctxChip.dataset.show = String(Boolean(promptContextFile));
    if (ctxName) ctxName.textContent = promptContextFile || '';
  }
  let notchCapture = null, notchRecording = false;
  function setNotchRecording(on) {
    notchRecording = !!on;
    if (!chatMic) return;
    chatMic.dataset.recording = String(notchRecording);
    const offIc = chatMic.querySelector('.di-ic-mic-off'), onIc = chatMic.querySelector('.di-ic-mic-on');
    if (offIc) offIc.hidden = notchRecording;
    if (onIc) onIc.hidden = !notchRecording;
  }
  async function finishNotchDictation() {
    const cap = notchCapture;
    notchCapture = null;
    setNotchRecording(false);
    if (!cap) return;
    let recorded;
    try { recorded = cap.stop(); } catch { recorded = null; }
    if (!recorded || !recorded.wavBase64 || recorded.durationMs < 250) {
      if (chatInput) chatInput.placeholder = 'Rekaman terlalu singkat.';
      return;
    }
    if (chatInput) chatInput.placeholder = 'Memproses suara...';
    try {
      const lang = window.DAMAR_I18N?.lang() === 'en' ? 'en' : 'id';
      const res = await window.damarDesktop?.transcribeVoice?.({ wavBase64: recorded.wavBase64, language: lang });
      const tr = String(res?.data?.text || '').trim();
      if (res?.ok && tr && chatInput) {
        const base = chatInput.value.trim();
        chatInput.value = base ? `${base} ${tr}` : tr;
        if (chatSend) chatSend.disabled = !chatInput.value.trim() || chatStreaming;
        chatInput.focus();
      } else if (chatInput) {
        chatInput.placeholder = res?.ok ? 'Tidak ada ucapan dikenali.' : `Transkripsi gagal (${res?.error || 'STT_FAILED'}).`;
      }
    } catch {
      if (chatInput) chatInput.placeholder = 'Transkripsi suara gagal.';
    }
  }
  async function toggleNotchDictation() {
    if (notchRecording) {
      await finishNotchDictation();
      return;
    }
    const captureMod = window.DamarVoiceCapture;
    if (!captureMod || typeof captureMod.startCapture !== 'function' || typeof window.damarDesktop?.transcribeVoice !== 'function') {
      if (chatInput) { chatInput.placeholder = 'Jalur suara lokal belum siap.'; chatInput.focus(); }
      return;
    }
    try {
      notchCapture = await captureMod.startCapture({
        onAuto(verdict) {
          if (!notchRecording) return;
          if (verdict === 'end') finishNotchDictation();
          else {
            try { notchCapture?.cancel(); } catch {}
            notchCapture = null;
            setNotchRecording(false);
            if (chatInput) chatInput.placeholder = 'Tidak ada suara terdeteksi.';
          }
        },
      });
      setNotchRecording(true);
      if (chatInput) chatInput.placeholder = 'Mendengarkan... klik mikrofon lagi untuk kirim.';
    } catch (e) {
      notchCapture = null;
      setNotchRecording(false);
      if (chatInput) {
        chatInput.placeholder = e?.code === 'MIC_PERMISSION_DENIED'
          ? 'Izin mikrofon belum aktif (Control > Pengaturan).'
          : 'Mikrofon gagal dibuka.';
        chatInput.focus();
      }
    }
  }
  if (chatMic) chatMic.addEventListener('click', toggleNotchDictation);

  function renderChatLog() {
    if (!chatLog) return;
    chatLog.innerHTML = chatMessages.map(m => {
      if (m.role === 'assistant' && m.content === '...' && chatStreaming) {
        return '<div class="di-chat-msg" data-role="assistant"><span class="di-typing" aria-label="Mengetik"><i></i><i></i><i></i></span></div>';
      }
      return `<div class="di-chat-msg" data-role="${escHtml(m.role)}">${escHtml(m.content)}</div>`;
    }).join('');
    chatLog.scrollTop = chatLog.scrollHeight;
    if (chatInput) chatInput.placeholder = chatMessages.length ? T('continuePlaceholder') : T('askPlaceholder');
    syncPromptHeight();
    // Owner 2026-12-02: the notch chat must accept typing. In standby the
    // window is non-focusable (it must not steal focus), so while the
    // prompt view is open the island borrows focusability, then returns it.
    const v = expandedView();
    const wantFocus = v === 'prompt' && fsm.state === 'expanded';
    if (wantFocus && !promptFocusHeld) { promptFocusHeld = true; desktop()?.setFocusable?.(true); }
    if (!wantFocus && promptFocusHeld) {
      promptFocusHeld = false;
      if (document.body.classList.contains('siri-dock-active')) desktop()?.setFocusable?.(false);
    }
  }
  async function sendNotchChat(autoText) {
    if (!chatInput || chatStreaming) return;
    if (notchRecording) { try { notchCapture?.cancel(); } catch {} notchCapture = null; setNotchRecording(false); }
    const rawText = typeof autoText === 'string' && autoText ? autoText : chatInput.value.trim();
    if (!rawText) return;
    const text = promptContextFile ? `[Berkas: ${promptContextFile}] ${rawText}` : rawText;
    if (typeof autoText !== 'string') chatInput.value = '';
    if (chatSend) chatSend.disabled = true;
    chatMessages.push({ role: 'user', content: rawText });
    chatMessages.push({ role: 'assistant', content: '...' });
    chatStreaming = true;
    renderChatLog();
    syncBotGlow('prompt');
    try {
      const res = await desktop()?.runtimeRequest?.({ path: '/api/ui/conversations/messages', method: 'POST', body: { text, channel: 'notch' } });
      const ans = res?.data?.data?.answer || res?.error?.message || T('notConnected');
      const turnId = res?.data?.data?.turnId || null;
      const msgEntry = chatMessages[chatMessages.length - 1];
      msgEntry.content = ans;
      if (typeof window.speakWithOrbReactivity === 'function' && !res?.data?.data?.turnFailed) {
        try {
          Promise.resolve(window.speakWithOrbReactivity(ans, false, { turnId, surface: 'notch' })).then(ttsSnap => {
            if (ttsSnap?.speechHeld) {
              msgEntry.content = ans + `\n[Ucapan ditahan: sintesis ${ttsSnap.synthesisSource || 'Supertonic'} gagal (${ttsSnap.error || 'SUPERTONIC_UNAVAILABLE'}). Rincian di Control -> Diagnostik.]`;
              renderChatLog();
            }
          }).catch(() => {});
        } catch {}
      }
    } catch {
      chatMessages[chatMessages.length - 1].content = T('notConnected');
    } finally {
      chatStreaming = false;
      renderChatLog();
      syncBotGlow(expandedView());
    }
  }
  if (chatInput && chatSend) {
    chatInput.addEventListener('input', () => { chatSend.disabled = !chatInput.value.trim() || chatStreaming; });
    chatInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); sendNotchChat(); }
      if (e.key === 'Escape') { e.stopPropagation(); chatInput.blur(); activeTab = 'overview'; syncIslandView(); }
    });
    chatSend.addEventListener('click', sendNotchChat);
  }
  window.addEventListener('damar-chat-delta', e => {
    if (!chatStreaming || !chatMessages.length) return;
    const d = typeof e.detail === 'string' ? e.detail : '';
    if (!d) return;
    const last = chatMessages[chatMessages.length - 1];
    if (last.role === 'assistant') {
      last.content = d;
      renderChatLog();
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (fsm.state === 'expanded' || fsm.state === 'compact')) {
      if (activeTab !== 'overview') { activeTab = 'overview'; syncIslandView(); event.preventDefault(); return; }
      fsm.dismiss(); event.preventDefault();
    }
    if (event.altKey && event.key.toLowerCase() === 'd') fsm.toggle();
  });
  desktop()?.on?.('request-window-state-sync', () => {
    syncWindowState();
    syncDropArm();
    if (document.body.classList.contains('siri-dock-active') && !NOTCH_STATES.has(fsm.state) && fsm.state !== 'orb') setClickThrough(true);
    else updateHitTest();
  });
  desktop()?.on?.('window-restored', () => {
    if (fsm.state === 'hidden' && document.body.classList.contains('siri-dock-active')) fsm.reveal();
    syncWindowState();
    setClickThrough(false); updateHitTest();
  });
  window.addEventListener('damar-core-reconnected', () => {
    syncWindowState();
    syncDropArm();
    if (document.body.classList.contains('siri-dock-active') && fsm.state === 'hidden') setClickThrough(true);
    else updateHitTest();
  });
  window.addEventListener('blur', () => { if (fsm.state === 'expanded' && !pointerInside) fsm.pointerLeft(); });
  window.addEventListener('beforeunload', () => { fsm.cancelTimers(); setClickThrough(false); });

  let lastStandby = document.body.classList.contains('siri-dock-active');
  const standbyObserver = new MutationObserver(() => {
    const standby = document.body.classList.contains('siri-dock-active');
    const standbyChanged = standby !== lastStandby; lastStandby = standby;
    if (standbyChanged) setStandbyMode(standby);
    if (standby && fsm.state === 'hidden' && !orbPhaseDone) fsm.enterOrb();
    // Owner: waking from the orb goes to the EXPANDED intro, never to
    // hiding or straight to the idle bar (orb -> morph -> expanded).
    else if (!standby && standbyChanged && fsm.state === 'orb') fsm.wakeFromOrb();
    else if (!standby && (fsm.state === 'compact' || fsm.state === 'expanded' || fsm.state === 'morph')) fsm.hide();
    if (!standby && fsm.state === 'hidden') { orbPhaseDone = false; delete document.body.dataset.islandNotch; }
    syncWindowState();
    assertNoCoexistence(fsm.state);
    syncDropArm();
  });
  standbyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  setStandbyMode(document.body.classList.contains('siri-dock-active'));
  if (document.body.classList.contains('siri-dock-active') && fsm.state === 'hidden') fsm.enterOrb();
  window.addEventListener('pagehide', () => { standbyObserver.disconnect(); setStandbyMode(false); }, { once: true });

  // Orb standby drawing
  const orbCanvas = document.getElementById('siriGlCanvas');
  let argonRaf = 0, argonStart = performance.now();
  function argonFrame(now) {
    const t = (now - argonStart) / 1000;
    try {
      if (typeof window.drawDamarNotch60fps === 'function' && fsm.state === 'orb' && orbCanvas) {
        const octx = orbCanvas.getContext('2d');
        octx.save();
        octx.clearRect(0, 0, orbCanvas.width, orbCanvas.height);
        octx.translate(orbCanvas.width / 2, orbCanvas.height / 2);
        window.drawOrbStandby60fps(octx, t);
        octx.restore();
      }
    } catch {}
    argonRaf = requestAnimationFrame(argonFrame);
  }
  if (typeof window.drawDamarNotch60fps === 'function') {
    argonRaf = requestAnimationFrame(argonFrame);
    window.addEventListener('pagehide', () => cancelAnimationFrame(argonRaf), { once: true });
  }

  // ===== Damar Notch character slot (drop-in mount) =====
  const slotContainers = { mini: island.querySelector('[data-slot="mini"]'), stage: island.querySelector('[data-slot="stage"]') };
  let slotCharacter = null;
  const slot = {
    register(factory) {
      if (!factory || typeof factory.create !== 'function') return false;
      slot.unregister();
      let inst = null;
      try {
        inst = factory.create({
          isVisible: () => fsm.state === 'compact' || fsm.state === 'morph' || fsm.state === 'expanded' || fsm.state === 'orb',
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

  head.addEventListener('pointermove', e => { const r = head.getBoundingClientRect(); slot.invoke('setGaze', (e.clientX - (r.left + r.width / 2)) / Math.max(1, r.width / 2), (e.clientY - (r.top + r.height / 2)) / Math.max(1, r.height / 2)); });
  head.addEventListener('pointerenter', () => slot.invoke('setHover', true));
  head.addEventListener('pointerleave', () => { slot.invoke('setHover', false); slot.invoke('setGaze', 0, 0); });
  head.addEventListener('pointerdown', e => { if (!e.target.closest('button')) slot.invoke('poke'); });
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
    if (((to === 'morph' || to === 'compact') && !NOTCH_STATES.has(from) && from !== 'orb') || (to === 'orb' && from === 'hidden')) slot.invoke('playIntro');
    else if (to === 'expanded' && from !== 'expanded') slot.invoke('playIntro', from === 'orb' || from === 'morph'); // owner 2026-12-02 & 2026-12-08: suara intro hanya pada kedatangan expand langsung dari orb; transisi lain bisu
  });

  const sig = { pending: 0, lastFinalAt: 0, lastFailAt: 0, workUntil: 0, alertUntil: 0, matadewaUntil: 0, searchUntil: 0, mediaPlaying: false, sessionsWorking: 0, workersWorking: 0, pc: null };
  let behaviorPrev = null;

  const btn = a => island.querySelector(`.di-view-approval [data-action="${a}"]`);
  function renderLabels() {
    island.querySelectorAll('[data-t]').forEach(b => { b.textContent = T(b.dataset.t); });
    if (chatInput) chatInput.placeholder = chatMessages.length ? T('continuePlaceholder') : T('askPlaceholder');
  }
  function renderProviderStatus() {
    const coreOk = !/tidak terhubung|not connected/i.test(statusText || '');
    const apiBadge = island.querySelector('[data-badge="cli"]');
    if (apiBadge) apiBadge.dataset.ok = String(Boolean(coreOk && providerInfo?.connected));
    const chipLbl = island.querySelector('.di-chat-chip-lbl');
    if (chipLbl) chipLbl.textContent = (providerInfo && (providerInfo.model || providerInfo.label)) ? String(providerInfo.model || providerInfo.label).slice(0, 28) : 'Damar Core';
  }
  function renderStatus() {
    const el = island.querySelector('.di-status');
    const coreBadge = island.querySelector('[data-badge="core"]');
    if (coreBadge) coreBadge.dataset.ok = String(!/tidak terhubung|not connected/i.test(statusText || ''));
    renderProviderStatus();
    if (!permission) {
      if (el) el.textContent = statusText;
      renderOverview();
      return;
    }
    const p = permission;
    const qcnt = island.querySelector('.di-who-qcnt');
    if (qcnt) qcnt.textContent = sig.pending > 1 ? `1/${sig.pending}` : '';
    if (el) {
      el.textContent = (p.file && (p.tool === 'workspace_write' || p.tool === 'workspace_edit'))
        ? (p.tool === 'workspace_edit' ? T('permEdit', p.file, p.added, p.removed) : T('permWrite', p.file, p.added, p.removed))
        : (p.detail ? T('permAsk', T('tool', p.tool), p.detail) : T('permOther', T('tool', p.tool)));
    }
  }

  window.addEventListener('damar-presence-attention', e => {
    const pending = Number(e.detail?.pendingPermissions) || 0;
    permission = e.detail?.permission || null;
    sig.pending = pending;
    const bAllowOnce = btn('allow-once'), bAllowSess = btn('allow-session'), bDeny = btn('deny'), bPres = btn('presence');
    if (bAllowOnce) bAllowOnce.hidden = !(permission && permission.allowable);
    if (bAllowSess) bAllowSess.hidden = !(permission && permission.allowable);
    if (bDeny) bDeny.hidden = !permission;
    if (bPres) bPres.hidden = !(permission && !permission.allowable);
    island.dataset.attention = pending > 0 ? 'permission' : '';
    fsm.setPinned(pending > 0);
    if (pending > 0) { slot.invoke('setEmote', 'siaga'); behaviorPrev = { emote: 'siaga', costume: behaviorPrev?.costume ?? null, since: Date.now() }; behaviorPrev = { emote: 'siaga', costume: behaviorPrev?.costume ?? null, since: Date.now() }; }
    if (pending > lastPending) slot.invoke('reactQuestion');
    if (pending > lastPending && fsm.state === 'compact') fsm.transition('expanded');
    if (pending > lastPending && fsm.state === 'hidden' && orbPhaseDone && notchEnabled && !voiceActive) fsm.reveal();
    lastPending = pending;
    renderStatus();
    syncIslandView();
  });

  window.addEventListener('damar-presence-activity', e => {
    const a = e.detail; if (!a) return;
    let stepText = '';
    if (a.kind === 'read') stepText = T('read', a.file);
    else if (a.kind === 'edit') stepText = T('edit', a.file, a.added, a.removed);
    else if (a.kind === 'run') stepText = T('run');
    else if (a.kind === 'shell') stepText = T('shell');
    else if (a.kind === 'alert') stepText = a.label ? T('alert', a.label) : T('alertCount', 1);
    else if (a.kind === 'final') stepText = a.status === 'COMPLETED' ? T('done') : T('failed') + a.status;
    if (stepText) {
      tickerHistory.push(stepText);
      if (tickerHistory.length > 12) tickerHistory.shift();
    }
    if (a.kind === 'final' && a.status === 'COMPLETED') {
      sig.lastFinalAt = Date.now();
      slot.invoke('setEmote', 'senang'); behaviorPrev = { emote: 'senang', costume: behaviorPrev?.costume ?? null, since: Date.now() }; slot.invoke('celebrate');
    } else if (a.kind === 'final') {
      sig.lastFailAt = Date.now();
      slot.invoke('setEmote', 'pulih'); behaviorPrev = { emote: 'pulih', costume: behaviorPrev?.costume ?? null, since: Date.now() }; slot.invoke('reactError');
      const card = island.querySelector('.di-view-notice .di-card');
      const dot = island.querySelector('.di-view-notice .di-who-dot');
      const kindEl = island.querySelector('.di-notice-kind');
      const lineEl = island.querySelector('.di-notice-line');
      if (card) card.dataset.wash = 'red';
      if (dot) dot.style.background = '#F4505E';
      if (kindEl) kindEl.textContent = T('wFailed');
      if (lineEl) lineEl.textContent = stepText || T('turnErrTitle');
      noticeView = { kind: 'error' };
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => { noticeView = null; syncIslandView(); }, 5000);
    } else if (['read', 'edit', 'run', 'shell'].includes(a.kind) || (a.kind === 'discussion' && a.state === 'RUNNING')) {
      sig.workUntil = Date.now() + 6000;
      slot.invoke('setEmote', 'berpikir'); behaviorPrev = { emote: 'berpikir', costume: behaviorPrev?.costume ?? null, since: Date.now() };
    } else if (a.kind === 'alert') {
      sig.alertUntil = Date.now() + 8000;
      if (a.source === 'mata-dewa') sig.matadewaUntil = Date.now() + 90000;
      slot.invoke('setEmote', 'siaga'); behaviorPrev = { emote: 'siaga', costume: behaviorPrev?.costume ?? null, since: Date.now() };
    }
    if ((a.kind === 'alert' || a.kind === 'final') && fsm.state === 'hidden' && orbPhaseDone && notchEnabled && !voiceActive) fsm.reveal();
    renderOverview();
    syncIslandView();
    window.dispatchEvent(new CustomEvent('damar-presence-motion-pulse'));
  });

  window.addEventListener('damar-presence-sessions', e => {
    sessions = Array.isArray(e.detail) ? e.detail : [];
    sig.sessionsWorking = sessions.filter(p => p.state === 'WORKING').length;
    renderOverview();
    syncIslandView();
  });

  const workersEl = island.querySelector('.di-workers');
  const WORKER_LABEL = { running: 'wRunning', waiting: 'wWaiting', done: 'wDone', failed: 'wFailed', connected: 'wConnected' };
  function renderWorkers() {
    sig.workersWorking = workers.filter(w => w.state === 'running').length;
    if (workersEl) {
      workersEl.hidden = workers.length === 0;
      workersEl.innerHTML = workers.slice(0, 5).map(w => `<div class="di-worker" data-state="${escHtml(w.state)}">${escHtml(w.name)} · ${escHtml(T(WORKER_LABEL[w.state] || 'wConnected'))}</div>`).join('');
    }
    if (workers.length && (!focusedItemId || !focusedItemId.startsWith('worker:'))) {
      focusedItemId = 'worker:' + (workers[0].id || workers[0].name || 0);
    }
    renderOverview();
    syncIslandView();
  }
  window.addEventListener('damar-presence-workers', e => { workers = Array.isArray(e.detail) ? e.detail : []; renderWorkers(); });

  // Council pending proposal notifications (Owner decision 2026-12-04 23:17):
  // Consumes the existing /api/ui/notifications surface (dispatched by canonicalAdapter.refresh()).
  // Only surfaces in Notch when the user is outside Presence (standby / notch active).
  const seenCouncilProposalNotifs = new Set();
  window.addEventListener('damar-presence-notifications', e => {
    const list = Array.isArray(e.detail) ? e.detail : [];
    const councilNotifs = list.filter(n => n && n.source_ref?.entity_type === 'council_proposal');
    if (!councilNotifs.length) return;
    const fresh = councilNotifs.find(n => !seenCouncilProposalNotifs.has(String(n.source_ref?.entity_id || n.summary || '')));
    if (!fresh) return;
    const key = String(fresh.source_ref?.entity_id || fresh.summary || '');
    seenCouncilProposalNotifs.add(key);
    const outsidePresence = document.body.classList.contains('siri-dock-active')
      || fsm.state === 'compact' || fsm.state === 'expanded' || (fsm.state === 'hidden' && orbPhaseDone);
    if (!outsidePresence || !notchEnabled || voiceActive) return;
    const card = island.querySelector('.di-view-notice .di-card');
    const dot = island.querySelector('.di-view-notice .di-who-dot');
    const kindEl = island.querySelector('.di-notice-kind');
    const lineEl = island.querySelector('.di-notice-line');
    if (card) card.dataset.wash = 'amber';
    if (dot) dot.style.background = '#F5A524';
    if (kindEl) kindEl.textContent = 'PENGAJUAN DAMAR';
    if (lineEl) lineEl.textContent = String(fresh.summary || 'Pengajuan Damar siap ditinjau di Pandawa Council.');
    noticeView = { kind: 'council_proposal', id: key };
    slot.invoke('setEmote', 'siaga');
    slot.invoke('reactQuestion');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { noticeView = null; syncIslandView(); }, 9000);
    if (fsm.state === 'hidden') fsm.reveal();
    if (fsm.state === 'compact') fsm.transition('expanded');
    syncIslandView();
    window.dispatchEvent(new CustomEvent('damar-presence-motion-pulse'));
  });

  // Drag & Drop (Coucou UploadView -> ChooseView)
  const droppedEl = island.querySelector('.di-dropped');
  function setDropActive(v) {
    if (dropActive === v) return;
    dropActive = v;
    island.dataset.dragover = String(v);
    if (v) island.dataset.dropPhase = 'upload';
    syncIslandView();
  }
  function dragHasFiles(e) { return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')); }
  const dragLog = (m) => { try { (window.__DRAG_LOG__ = window.__DRAG_LOG__ || []).push(new Date().toISOString() + ' ' + m); if (window.__DRAG_LOG__.length > 60) window.__DRAG_LOG__.shift(); } catch (err) {} };
  document.addEventListener('dragenter', e => {
    dragLog('enter files=' + dragHasFiles(e) + ' state=' + fsm.state + ' dock=' + document.body.classList.contains('siri-dock-active'));
    if (!dragHasFiles(e) || !(document.body.classList.contains('siri-dock-active') || NOTCH_STATES.has(fsm.state) || fsm.state === 'hidden')) { dragLog('enter gated'); return; }
    e.preventDefault(); dragDepth++;
    if (fsm.state === 'hidden') fsm.transition('expanded');
    if (fsm.state === 'orb') fsm.wakeFromOrb();
    if (fsm.state === 'compact') fsm.transition('expanded');
    setDropActive(true);
  });
  document.addEventListener('dragover', e => { if (dragHasFiles(e)) e.preventDefault(); });
  document.addEventListener('dragleave', () => { if (dragDepth > 0) dragDepth--; if (dragDepth === 0) setDropActive(false); });
  function handleDropResult(res) {
    const saved = res?.saved || [];
    dropChosenFileName = saved.length > 1 ? `${saved.length} berkas` : (saved[0]?.name || 'Berkas');
    dropChosenFile = res?.ok ? (saved.length > 1 ? T('dropReceivedMany', saved.length) : T('dropReceived', saved[0]?.name || 'Berkas')) : T('dropFailed');
    if (droppedEl) droppedEl.textContent = dropChosenFile;
    if (res?.ok) {
      // Owner 2026-12-03: a finished drop must be read and answered at
      // once, not parked behind a manual question. Switch to the prompt
      // view with the file as context and ask on the Owner's behalf; the
      // Core attaches the stored file to this very turn.
      slot.invoke('setEmote', 'senang'); behaviorPrev = { emote: 'senang', costume: behaviorPrev?.costume ?? null, since: Date.now() }; slot.invoke('celebrate');
      promptContextFile = dropChosenFileName;
      activeTab = 'prompt';
      dropActive = false;
      island.dataset.dropPhase = 'upload';
      syncIslandView();
      setTimeout(() => { sendNotchChat('Baca berkas ini dan tanggapi isinya.'); }, 400);
      return;
    }
    island.dataset.dropPhase = 'choose';
    activeTab = 'upload';
    dropActive = false;
    clearTimeout(dropNoteTimer);
    dropNoteTimer = setTimeout(() => {
      if (fsm.state === 'expanded' && !pointerInside && activeTab === 'upload') {
        activeTab = 'overview'; dropChosenFile = ''; island.dataset.dropPhase = 'upload'; fsm.transition('compact');
      }
    }, 6000);
    syncIslandView();
  }
  document.addEventListener('drop', e => {
    dragLog('drop files=' + (e.dataTransfer && e.dataTransfer.files ? e.dataTransfer.files.length : -1) + ' state=' + fsm.state);
    if (!dragHasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; island.dataset.dragover = 'false';
    const files = e.dataTransfer?.files;
    if (!files || !files.length) { setDropActive(false); return; }
    // The file paths are resolved by the preload from its own drop
    // listener (File objects lose their paths crossing the context
    // bridge); the processed result returns via 'damar-drop-resolved'.
  });
  document.addEventListener('damar-drop-resolved', e => {
    if (e && e.detail) handleDropResult(e.detail);
  });
  // Drops received by the dedicated drop window (standby / orb states):
  // main forwards its hover so the island opens the drop view, and the
  // processed result when the files land.
  desktop()?.onDropHover?.(on => {
    if (on) {
      if (fsm.state === 'hidden') fsm.transition('expanded');
      if (fsm.state === 'orb') fsm.wakeFromOrb();
      if (fsm.state === 'compact') fsm.transition('expanded');
      setDropActive(true);
    } else if (dropActive) setDropActive(false);
  });
  desktop()?.onDropResult?.(res => { handleDropResult(res); });
  // While armed, the drop window covers the orb strip and swallows the
  // mouse; it forwards moves and clicks, replayed here as page input so
  // hover reveal and the orb click keep working as if native.
  desktop()?.onDropMove?.(pos => {
    const x = (Number(pos?.x) || 0) - window.screenX, y = (Number(pos?.y) || 0) - window.screenY;
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true }));
  });
  desktop()?.onDropClick?.(pos => {
    const x = (Number(pos?.x) || 0) - window.screenX, y = (Number(pos?.y) || 0) - window.screenY;
    const el = document.elementFromPoint(x, y) || document;
    el.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }));
  });
  function syncDropArm() {
    const armed = document.body.classList.contains('siri-dock-active') || fsm.state === 'orb';
    desktop()?.setDropArm?.(armed);
  }

  // Media SMTC updates (MusicCardView inside Overview)
  setInterval(() => {
    if (mediaPresent && mediaProg.playing && mediaProg.dur > 0) {
      const cur = Math.min(mediaProg.dur, mediaProg.pos + (Date.now() - mediaProg.at) / 1000);
      const tm = island.querySelector('.di-media-time');
      if (tm) tm.textContent = `${fmtMediaTime(cur)} / ${fmtMediaTime(mediaProg.dur)}`;
    }
  }, 1000);

  window.addEventListener('damar-presence-media', e => {
    const m = e.detail;
    const wasPresent = mediaPresent;
    mediaData = m || null;
    mediaPresent = !!m;
    island.dataset.media = m ? (m.playing ? 'playing' : 'paused') : 'none';
    sig.mediaPlaying = !!(m && m.playing);
    slot.invoke('setMediaPlaying', sig.mediaPlaying);
    if (m) {
      mediaProg.pos = Number(m.positionSec) || 0;
      mediaProg.dur = Number(m.durationSec) || 0;
      mediaProg.at = Date.now();
      mediaProg.playing = !!m.playing;
      if (!wasPresent) focusedItemId = 'media:smtc';
    } else if (focusedItemId === 'media:smtc') {
      focusedItemId = null;
    }
    renderOverview();
    syncIslandView();
  });

  const mediaActionsEl = island.querySelector('.di-media-actions');
  if (mediaActionsEl) {
    mediaActionsEl.addEventListener('click', e => {
      const b = e.target.closest('[data-media]'); if (!b) return;
      const action = b.dataset.media === 'toggle' ? (b.dataset.action2 || 'play') : b.dataset.media;
      window.damarDesktop?.mediaControl?.(action);
    });
  }

  // Character behavior & 90ms lip-sync
  const coreSpeaking = () => { try { return typeof damarIsSpeaking !== 'undefined' && !!damarIsSpeaking; } catch { return false; } };
  setInterval(() => {
    if (!slot.isMounted() || typeof window.DamarNotchBehavior === 'undefined') return;
    const now = Date.now();
    const d = window.DamarNotchBehavior.decideBehavior({
      pendingApprovals: sig.pending,
      alertActive: now < sig.alertUntil,
      matadewaMode: now < sig.matadewaUntil,
      searching: now < sig.searchUntil,
      speaking: coreSpeaking(),
      mediaPlaying: sig.mediaPlaying,
      missionActive: now < sig.workUntil || sig.sessionsWorking > 0 || sig.workersWorking > 0 || chatStreaming,
      recentCompletion: now - sig.lastFinalAt < 9000,
      recentFailure: now - sig.lastFailAt < 9000,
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
  setInterval(() => {
    if (!slot.isMounted()) return;
    const now = Date.now();
    const talkNow = coreSpeaking() && !(now < sig.alertUntil) && !(sig.pending > 0);
    slot.invoke('setSpeaking', talkNow);
    if (talkNow) { try { if (typeof voiceAmp === 'number' && Number.isFinite(voiceAmp)) slot.invoke('setSpeechLevel', Math.max(0, Math.min(1, voiceAmp))); } catch {} }
  }, 90);

  window.addEventListener('damar-presence-behavior', e => { sig.pc = e.detail?.pcActivity || null; });
  // Detective trigger (Owner, 2026-12-02): while a chat turn is doing
  // search work (web search, file search, any search step), the character
  // wears the detective costume for a short context window.
  window.addEventListener('damar-chat-step', e => {
    const d = e.detail || {};
    const s = String(d.step || '') + ' ' + String(d.key || '');
    if (/search|grep|glob|find|web|cari|telusur/i.test(s)) sig.searchUntil = Date.now() + 25000;
  });
  window.addEventListener('damar-presence-provider', e => { providerInfo = e.detail || null; renderProviderStatus(); });
  window.addEventListener('damar-presence-mic', e => { island.setAttribute('data-mic', e.detail ? 'on' : 'off'); });
  window.addEventListener('damar-presence-lang', () => { renderLabels(); renderStatus(); renderWorkers(); });
  window.addEventListener('damar-presence-status', e => { if (typeof e.detail === 'string') { statusText = e.detail; renderStatus(); } });
  renderLabels();
  syncSoundUi();
  renderOverview();

  window.__DAMAR_ISLAND__ = Object.freeze({
    fsm,
    configure,
    voiceStart,
    voiceEnd,
    isVoiceActive: () => voiceActive,
    reveal: meta => fsm.reveal(meta),
    hide: () => { const from = fsm.state; fsm.hide(); return { ok: true, from, to: fsm.state, state: fsm.state }; },
    getState: () => fsm.state,
    enterOrb: meta => fsm.enterOrb(meta),
    wakeFromOrb: meta => fsm.wakeFromOrb(meta),
    dismiss: () => { const from = fsm.state; fsm.dismiss(); return { ok: true, from, to: fsm.state, state: fsm.state }; },
    syncWindowState: () => { syncWindowState(); return { ok: true, state: fsm.state }; },
    getDiagnostics,
    logTransitionFailure: entry => recordModeTransition({ ok: false, ...entry }),
    slot: window.DamarNotchSlot,
  });
})();
