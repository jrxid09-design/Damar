/*
 * DAMAR Companion Island state logic, adapted from Coucou Windows.
 * Upstream: Louis-CFM/coucou, windows/src/island/fsm.ts
 * Reviewed revision: b1bc09de7f7c24a80bd8eca5729b8bee60f66402
 * Copyright (c) 2026 Louis Raillé. Licensed under the MIT License.
 * This adaptation uses only generic state/timer behavior; no Coucou
 * character, artwork, sounds, agent hooks, credentials, or approval logic.
 *
 * Owner lifecycle (final):
 *   FULL_IDLE_PRESENCE
 *     -> (tidak ada interaksi; idle pemicu dari prototipe) ORB_STANDBY
 *     -> (10 detik tanpa aktivitas percakapan di mode orb) MORPH -> NOTCH_COMPACT
 *   Notch dijalankan oleh pointer: pointer masuk -> expanded, keluar -> compact
 *   lalu hidden; klik di luar -> hidden; hover area notch saat hidden -> compact
 *   lagi. Ditambah default Owner 2026-11-27: notch yang tampil terus selama
 *   notchHideSec (default 1800 detik, dari Core settings) tanpa aktivitas
 *   pointer sembunyi penuh (BUKAN balik ke orb); hover wake membangunkannya.
 *   Percakapan suara memakai orb: notch yield, lalu kembali setelahnya.
 */
'use strict';

class DamarIslandFSM {
  constructor({
    orbMorphAfterMs = 120000,    // Owner default 2026-11-27: orb 120 detik tanpa percakapan -> notch
    morphMs = 620,               // durasi transisi visual orb -> notch
    orbIntroMs = 3000,           // Owner 2026-12-08: dari orb LANGSUNG ke intro expand notch (3 detik), lalu mengecil ke compact
    notchHideAfterMs = 1800000   // Owner default 2026-11-27: notch tampil 1800 detik -> sembunyi penuh (hover wake di strip atas membangunkannya lagi)
  } = {}) {
    this.state = 'hidden';
    this.orbMorphAfterMs = orbMorphAfterMs;
    this.morphMs = morphMs;
    this.orbIntroMs = orbIntroMs;
    this.notchHideAfterMs = notchHideAfterMs;
    this.onTransition = null;
    this.onOrbIntroComplete = null;
    this.canCollapseOrbIntro = null;
    this.timers = new Map();
    // Coucou alert parity: an unanswered permission PINS the island open -
    // the hide timer must not take it away before the Owner decides.
    this.pinned = false;
  }

  setPinned(v) {
    this.pinned = !!v;
    if (this.pinned) { this.clear('notchHide'); this.clear('orbIntro'); }
    else if (this.state === 'compact' || this.state === 'expanded') this.scheduleNotchHide();
  }

  setIntervals({ orbMorphAfterMs, morphMs, orbIntroMs, notchHideAfterMs } = {}) {
    const orbChanged = Number.isFinite(orbMorphAfterMs) && orbMorphAfterMs >= 0 && orbMorphAfterMs !== this.orbMorphAfterMs;
    if (Number.isFinite(orbMorphAfterMs) && orbMorphAfterMs >= 0) this.orbMorphAfterMs = orbMorphAfterMs;
    if (Number.isFinite(morphMs) && morphMs >= 0) this.morphMs = morphMs;
    if (Number.isFinite(orbIntroMs) && orbIntroMs >= 0) this.orbIntroMs = orbIntroMs;
    if (Number.isFinite(notchHideAfterMs) && notchHideAfterMs >= 0) this.notchHideAfterMs = notchHideAfterMs;
    // Reschedule orbMorph hanya bila durasi benar-benar berubah atau belum terjadwal (jangan me-reset hitung mundur yang sedang berjalan).
    if (this.state === 'orb' && (orbChanged || !this.timers.has('orbMorph'))) this.scheduleOrbMorph();
    if (this.state === 'compact' || this.state === 'expanded') this.scheduleNotchHide();
  }

  scheduleNotchHide() {
    // Notch yang terus tampil tanpa aktivitas pointer akhirnya sembunyi penuh;
    // aktivitas pointer (notchActivity) mengulang jendelanya. <= 0 = nonaktif.
    // Terkunci oleh izin yang belum dijawab: timer tidak berjalan sama sekali.
    if (this.pinned) { this.clear('notchHide'); return; }
    if (!Number.isFinite(this.notchHideAfterMs) || this.notchHideAfterMs <= 0) { this.clear('notchHide'); return; }
    this.schedule('notchHide', this.notchHideAfterMs, () => this.hide());
  }

  enterOrb() {
    if (this.state !== 'hidden') return;
    this.cancelTimers();
    this.transition('orb');
    this.scheduleOrbMorph();
  }

  scheduleOrbMorph() {
    // Owner: 10 detik tanpa aktivitas percakapan di mode orb -> morph ke notch.
    this.schedule('orbMorph', this.orbMorphAfterMs, () => this.wakeFromOrb());
  }

  wakeFromOrb() {
    // Owner 2026-12-08: dari idle orb transisi LANGSUNG ke intro expand notch,
    // dan sesudah intro expand selesai barulah mengecil ke notch kecil (compact).
    if (this.state !== 'orb') return;
    this.cancelTimers();
    this.transition('expanded');
    this.schedule('orbIntro', this.orbIntroMs, () => {
      this.onOrbIntroComplete?.();
      if (this.state !== 'expanded' || this.pinned) return;
      if (typeof this.canCollapseOrbIntro === 'function' && !this.canCollapseOrbIntro()) return;
      this.transition('compact');
    });
  }

  orbActivity() {
    // Aktivitas percakapan di mode orb mengulang jendela 10 detik.
    if (this.state !== 'orb') return;
    this.scheduleOrbMorph();
  }

  notchActivity() {
    // Aktivitas pointer di atas notch mengulang jendela auto-hide-nya
    // (pointer-leave/klik-luar tetap menutupnya lebih dulu bila terjadi).
    if (this.state === 'compact' || this.state === 'expanded') this.scheduleNotchHide();
  }

  reveal() {
    // Hover wake: dari hidden (auto-hidden) -> compact notch lagi; dari orb -> morph.
    if (this.state === 'orb') { this.wakeFromOrb(); return; }
    if (this.state !== 'hidden') return;
    this.cancelTimers();
    this.transition('compact');
  }

  pointerEntered() {
    if (this.state === 'compact') { this.transition('expanded'); this.notchActivity(); }
    else if (this.state === 'expanded') this.notchActivity();
    else if (this.state === 'hidden') { this.reveal(); }
  }

  pointerLeft() {
    if (this.state === 'expanded') {
      if (this.timers.has('orbIntro')) { this.notchActivity(); return; }
      this.transition('compact');
      this.notchActivity();
    }
    // Compact TIDAK sembunyi karena pointer pergi: masa tampil notch diatur
    // timer notchHideSec (Owner: 1800 detik); pointer pergi hanya mengulang
    // jendela timernya. Sembunyi pasif lain: dismiss eksplisit / timer.
    else if (this.state === 'compact') this.notchActivity();
  }

  toggle() {
    if (this.state === 'hidden') this.reveal();
    else if (this.state === 'orb') this.reveal();
    else if (this.state === 'compact') { this.transition('expanded'); this.notchActivity(); }
    else if (this.state === 'expanded') { this.clear('orbIntro'); this.transition('compact'); this.notchActivity(); }
  }

  dismiss() {
    if (this.state === 'compact' || this.state === 'expanded') this.hide();
  }

  hide() { this.cancelTimers(); this.transition('hidden'); }

  schedule(name, delay, action) {
    this.clear(name);
    this.timers.set(name, setTimeout(() => { this.timers.delete(name); action(); }, Math.max(0, delay)));
  }

  clear(name) {
    const timer = this.timers.get(name);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(name);
  }

  cancelTimers() { for (const name of [...this.timers.keys()]) this.clear(name); }

  transition(next) {
    if (!['hidden', 'orb', 'morph', 'compact', 'expanded'].includes(next) || this.state === next) return;
    const previous = this.state;
    this.state = next;
    if (next !== 'expanded') this.clear('orbIntro');
    if (next === 'compact' || next === 'expanded') this.scheduleNotchHide();
    else this.clear('notchHide');
    this.onTransition?.(previous, next);
  }
}

if (typeof module !== 'undefined') module.exports = { DamarIslandFSM };
if (typeof window !== 'undefined') window.DamarIslandFSM = DamarIslandFSM;
