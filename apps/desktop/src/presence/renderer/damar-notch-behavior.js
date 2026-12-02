(function (root) {
  'use strict';
  // Damar Notch behavior engine (Fase 2): pure signal -> decision mapping.
  // The island folds real Core events (approvals, mission lifecycle, alerts,
  // Mata Dewa mode, media) and real PC activity (foreground app category,
  // idle time) into a signals object every 1.2 s; this module decides the
  // character's emote / costume / gesture. No timers, no randomness, no
  // hard-coded "tricks": the Owner's examples (pointing at an approval,
  // dressing for the work at hand, resting when the PC is idle) fall out of
  // the signal combinations and the priority order below.
  //
  // Priorities (highest first): alert > approval > failure > completion >
  // mission / searching / Mata Dewa mode > PC-idle rest > PC context
  // class > media > idle default. Urgent and event decisions preempt
  // immediately; calm context changes are held by a dwell window so the
  // character never flickers between costumes while signals jitter.
  //
  // Costume priority (Owner assignments, 2026-12-02): Mata Dewa mode
  // (matadewa, the binoculars) > searching (detective, the magnifier;
  // sig.searching from search chat-steps or a PC search app) > an active
  // Core mission (chef) > PC foreground-app class (security tools are
  // cyber work -> hacker; design -> artist; engineering -> engineer;
  // search apps -> detective). Rest yields to mission, searching and
  // Mata Dewa mode: the character only rests when nothing is working.
  //
  // Speaking is a PARALLEL channel, not an emote: while the Core voice is
  // active (sig.speaking, driven by real TTS/voice events) the decision
  // carries talk:true and the rig lip-syncs its jaw to the voice envelope.
  // Talk sits below alert/approval (an urgent face owns the mouth) and
  // parallel to mission/context. It is computed fresh on every call and is
  // never held by the dwell window: voice start/stop are events.

  const DWELL_MS = 2500;              // calm changes must wait out the dwell
  const PC_REST_IDLE_MS = 300000;     // 5 min of PC idle -> resting face

  // PC foreground-app category -> costume class (the character dresses for
  // the kind of work on screen, whether or not a Core mission is running).
  // 'security' is cyber work (Burp, Ghidra, Wireshark) -> hacker (Owner,
  // 2026-12-02). 'search' is a file-search app in front -> detective.
  const CATEGORY_COSTUME = {
    design: 'artist',
    engineering: 'engineer',
    security: 'hacker',
    search: 'detective',
  };

  function decideBehavior(sig, prev, now) {
    sig = sig || {};
    const pc = sig.pc || null;
    let emote = 'pulih', costume = null, gesture = null, celebrate = false, kind = 'context'; // owner 2026-12-02: default idle = wajah tenang (modul memetakan pulih ke video intro kiriman owner); senang hanya untuk penyelesaian segar

    if (sig.alertActive) {
      emote = 'siaga'; gesture = 'point'; kind = 'urgent';
      costume = sig.matadewaMode ? 'matadewa' : null;
    } else if (sig.pendingApprovals > 0) {
      emote = 'siaga'; gesture = 'point'; kind = 'urgent';
      costume = sig.matadewaMode ? 'matadewa' : null;
    } else if (sig.recentFailure) {
      emote = 'pulih'; kind = 'event';
    } else if (sig.recentCompletion) {
      emote = 'senang'; gesture = 'wave'; celebrate = true; kind = 'event';
    } else if (pc && pc.idleMs >= PC_REST_IDLE_MS && !sig.missionActive && !sig.searching && !sig.matadewaMode) {
      emote = 'pulih'; kind = 'context';
    } else {
      // Context layer: costume by the Owner's priority (Mata Dewa mode,
      // then searching, then an active mission, then the PC app class);
      // the face follows the mission / search / media / costume context.
      if (sig.matadewaMode) costume = 'matadewa';
      else if (sig.searching) costume = 'detective';
      else if (sig.missionActive) costume = 'chef';
      else if (pc && CATEGORY_COSTUME[pc.category]) costume = CATEGORY_COSTUME[pc.category];
      if (sig.missionActive || sig.searching) emote = 'berpikir';
      else if (sig.mediaPlaying || (pc && pc.category === 'media')) emote = 'pulih'; // owner 2026-12-02: media tidak lagi mengubah wajah (love dan senang dicabut dari konteks media)
      else if (costume) emote = 'berpikir';
      kind = 'context';
    }

    const talk = !!sig.speaking && !sig.alertActive && !(sig.pendingApprovals > 0);
    const decision = { emote, costume, gesture, celebrate, kind, talk, changed: true };
    if (!prev) return decision;
    const same = prev.emote === emote && (prev.costume || null) === costume && (prev.gesture || null) === gesture;
    if (same) { decision.changed = false; return decision; }
    // Dwell: a calm context change is held while the previous (calm)
    // decision is younger than the dwell window. Urgent/event candidates
    // always preempt; a previous urgent/event decision never blocks.
    const prevKind = prev.kind || 'context';
    if (kind === 'context' && prevKind === 'context' && typeof prev.since === 'number' && now - prev.since < DWELL_MS) {
      return { emote: prev.emote, costume: prev.costume || null, gesture: prev.gesture || null, celebrate: false, kind: prevKind, talk, changed: false };
    }
    return decision;
  }

  root.DamarNotchBehavior = { decideBehavior, DWELL_MS, PC_REST_IDLE_MS, CATEGORY_COSTUME };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.DamarNotchBehavior;
})(typeof window !== 'undefined' ? window : globalThis);
