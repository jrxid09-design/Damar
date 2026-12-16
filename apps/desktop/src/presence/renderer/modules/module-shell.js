'use strict';
// Shared iframe bridge + fluid canvas ResizeObserver + honest freshness helpers
// for DAMAR Presence module stages (served on damar-presence://app/modules/*).
(function (root) {
  const esc = v => String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  function formatAge(ts, now = Date.now()) {
    if (ts == null) return 'belum tersinkron';
    const ms = typeof ts === 'number' ? ts : Date.parse(ts);
    if (!Number.isFinite(ms)) return 'waktu tidak valid';
    const diff = Math.max(0, Math.floor((now - ms) / 1000));
    if (diff < 5) return 'baru saja';
    if (diff < 60) return diff + ' dtk lalu';
    const mins = Math.floor(diff / 60);
    if (mins < 60) return mins + ' mnt lalu';
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + ' jam lalu';
    const days = Math.floor(hrs / 24);
    return days + ' hari lalu';
  }

  function formatTime(ts) {
    if (ts == null) return '-';
    const ms = typeof ts === 'number' ? ts : Date.parse(ts);
    if (!Number.isFinite(ms)) return '-';
    try { return new Date(ms).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'medium' }); }
    catch { return new Date(ms).toISOString(); }
  }

  function freshnessBadge(connected, ts, staleMs = 60000, now = Date.now()) {
    if (!connected) return { cls: 'crit', label: 'Core Terputus' };
    if (ts == null) return { cls: 'muted', label: 'Belum Ada Data' };
    const ms = typeof ts === 'number' ? ts : Date.parse(ts);
    if (!Number.isFinite(ms)) return { cls: 'muted', label: 'Umur Tidak Diketahui' };
    const age = Math.max(0, now - ms);
    if (age > staleMs) return { cls: 'warn', label: 'Stale · ' + formatAge(ms, now) };
    return { cls: 'ok', label: 'Segar · ' + formatAge(ms, now) };
  }

  function observeCanvas(canvas, drawFn) {
    if (!canvas || typeof drawFn !== 'function') return () => {};
    let raf = 0;
    const render = () => {
      raf = 0;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(10, Math.floor(rect.width));
      const h = Math.max(10, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.scale(dpr, dpr);
      try { drawFn(ctx, w, h); } finally { ctx.restore(); }
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(render); };
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(schedule);
      ro.observe(canvas);
    }
    window.addEventListener('resize', schedule);
    schedule();
    return {
      redraw: schedule,
      disconnect: () => {
        if (raf) cancelAnimationFrame(raf);
        if (ro) ro.disconnect();
        window.removeEventListener('resize', schedule);
      },
    };
  }

  function connect(moduleKey, onData) {
    const allowedOrigin = window.location.origin;
    window.addEventListener('message', (ev) => {
      if (ev.origin !== allowedOrigin) return;
      if (!ev.data || ev.data.type !== 'damar-module-data') return;
      if (ev.data.module && ev.data.module !== moduleKey) return;
      onData(ev.data.truth || null, ev.data.sentAt || Date.now());
    });
    const requestData = () => {
      try {
        window.parent.postMessage({ type: 'damar-module-request', module: moduleKey }, allowedOrigin);
      } catch {}
    };
    requestData();
    return {
      requestData,
      postAction: (action, payload) => {
        try {
          window.parent.postMessage({ type: 'damar-module-action', module: moduleKey, action, payload }, allowedOrigin);
        } catch {}
      },
    };
  }

  root.DamarModuleShell = Object.freeze({ esc, formatAge, formatTime, freshnessBadge, observeCanvas, connect });
})(window);
