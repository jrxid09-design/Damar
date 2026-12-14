// DAMAR Control, Damar Cyber view. Werkudara's real defensive record, served
// by Core at GET /api/r9/cyber (Owner only): patrol and task runs from Core's
// durable Pandawa registry, plus the DCD posture projection Core reads from
// the canonical daemon, which owns the single detection engine. Categories
// without real records render their honest empty state; nothing here is
// simulated. UI language follows the shared CLI language setting
// (GET /api/r9/cli/settings, cli.language; null -> English).
(function (root) {
  'use strict';
  var cy = { data: null, error: null, loading: false, lastLoad: 0, lastSuccess: 0, lang: 'en', radar: null, message: '' };
  var H = null;

  var STR = {
    en: { subtitle: 'Werkudara patrol record and the DCD detection posture, read live from Core.',
      loading: 'Loading from Core…', dcdStatus: 'DCD posture', engine: 'Engine', activeIncidents: 'Active incidents', totalIncidents: 'Total incidents', readAt: 'Read at',
      dcdDown: 'The DCD posture projection could not be read from the daemon.',
      reasonNotActive: 'The posture projection is not active on the running daemon yet. It activates when the daemon is next relaunched; no data is shown before that.',
      reasonNoCred: 'The daemon credential is not available in this installation, so the posture cannot be read.',
      reasonUnreachable: 'The Damar daemon is unreachable from Core, so the posture cannot be read.',
      patrol: 'Werkudara patrols', patrolEmpty: 'No Werkudara patrol recorded on this Core session yet. Patrols run through Damar appear here with their real results.',
      latestPatrol: 'Latest patrols', kindSistem: 'System', kindJaringan: 'Network', kindUmum: 'General', noKind: 'No patrol of this kind recorded yet.',
      modeNote: 'Patrols run on demand; there is no periodic patrol schedule in the backend at this time.',
      modeNoteBerkala: 'Patrols run periodically from the daemon: System every %s min, Network every %s min.',
      modeNoteBerkalaPlain: 'Patrols run periodically from the daemon.',
      engineLlm: 'LLM assessment', engineDet: 'Deterministic assessment', llmMiss: 'LLM unreachable this cycle', ownModel: 'Werkudara’s own model',
      incidents: 'Defence events', incidentsEmpty: 'No incidents recorded in the detection engine at this time.', incidentsWaiting: 'Waiting for the daemon projection to be readable.',
      activity: 'Werkudara activity', totalRuns: 'Recorded tasks', completed: 'Completed', failed: 'Failed', lastRun: 'Most recent',
      activityEmpty: 'No Werkudara task recorded on this Core session yet.',
      kind: 'Kind', when: 'Time', state: 'Status', task: 'Task', result: 'Result', risk: 'Risk', summary: 'Summary', source: 'Source',
      srcPatrol: 'Core Pandawa registry (Werkudara runs)', srcDcd: 'DCD engine in the canonical daemon, via Core',
      stCOMPLETED: 'Completed', stFAILED: 'Failed', stRUNNING: 'Running', stACCEPTED: 'Waiting', stCANCELLED: 'Cancelled', stOUTCOME_UNKNOWN: 'Outcome unknown',
      radarStored: 'A Radar API token is stored in the vault. Attack flow arcs on the Cybersec globe use it.',
      radarEmpty: 'No Radar token stored yet. Without one, the Cybersec globe shows the public feeds only.',
      radarPlaceholder: 'Radar API token', radarSave: 'Save token', radarForget: 'Remove token',
      radarNote: 'Write-only: the token is stored encrypted in the Core vault and never shown again. It takes effect on the next threat-intel refresh.',
      radarSaved: 'Radar token saved to the vault.', radarForgot: 'Radar token removed from the vault.',
      radarInvalid: 'Enter a token of 20 to 200 characters.', radarConfirm: 'Remove the Radar token from the vault?' },
    id: { subtitle: 'Catatan patroli Werkudara dan postur deteksi DCD, dibaca langsung dari Core.',
      loading: 'Memuat dari Core…', dcdStatus: 'Postur DCD', engine: 'Mesin', activeIncidents: 'Insiden aktif', totalIncidents: 'Total insiden', readAt: 'Dibaca pada',
      dcdDown: 'Proyeksi postur DCD tidak dapat dibaca dari daemon.',
      reasonNotActive: 'Proyeksi postur belum aktif pada daemon yang berjalan. Proyeksi aktif setelah daemon dimuat ulang; tidak ada data yang ditampilkan sebelum itu.',
      reasonNoCred: 'Kredensial daemon tidak tersedia pada instalasi ini, jadi postur tidak terbaca.',
      reasonUnreachable: 'Daemon Damar tidak terjangkau dari Core, jadi postur tidak terbaca.',
      patrol: 'Patroli Werkudara', patrolEmpty: 'Belum ada patroli Werkudara tercatat pada sesi Core ini. Patroli yang dijalankan lewat Damar tampil di sini dengan hasil aslinya.',
      latestPatrol: 'Patroli terakhir', kindSistem: 'Sistem', kindJaringan: 'Jaringan', kindUmum: 'Umum', noKind: 'Belum ada patroli jenis ini tercatat.',
      modeNote: 'Patroli berjalan atas permintaan; belum ada jadwal berkala di backend saat ini.',
      modeNoteBerkala: 'Patroli berjalan berkala dari daemon: Sistem tiap %s menit, Jaringan tiap %s menit.',
      modeNoteBerkalaPlain: 'Patroli berjalan berkala dari daemon.',
      engineLlm: 'Penilaian LLM', engineDet: 'Penilaian deterministik', llmMiss: 'LLM tidak tercapai siklus ini', ownModel: 'Model pilihan Werkudara sendiri',
      incidents: 'Kejadian pertahanan', incidentsEmpty: 'Tidak ada insiden tercatat di mesin deteksi saat ini.', incidentsWaiting: 'Menunggu proyeksi daemon terbaca.',
      activity: 'Aktivitas Werkudara', totalRuns: 'Tugas tercatat', completed: 'Selesai', failed: 'Gagal', lastRun: 'Terakhir',
      activityEmpty: 'Belum ada tugas Werkudara tercatat pada sesi Core ini.',
      kind: 'Jenis', when: 'Waktu', state: 'Status', task: 'Tugas', result: 'Hasil', risk: 'Risiko', summary: 'Ringkasan', source: 'Sumber',
      srcPatrol: 'Registri Pandawa Core (tugas Werkudara)', srcDcd: 'Mesin DCD di daemon kanonis, lewat Core',
      stCOMPLETED: 'Selesai', stFAILED: 'Gagal', stRUNNING: 'Berjalan', stACCEPTED: 'Menunggu', stCANCELLED: 'Dibatalkan', stOUTCOME_UNKNOWN: 'Hasil belum diketahui',
      radarStored: 'Token API Radar tersimpan di vault. Busur arus serangan di globe Cybersec memakainya.',
      radarEmpty: 'Belum ada token Radar tersimpan. Tanpa token, globe Cybersec hanya menampilkan feed publik.',
      radarPlaceholder: 'Token API Radar', radarSave: 'Simpan token', radarForget: 'Hapus token',
      radarNote: 'Sekali tulis: token disimpan terenkripsi di vault Core dan tidak pernah ditampilkan lagi. Berlaku pada penyegaran threat-intel berikutnya.',
      radarSaved: 'Token Radar tersimpan di vault.', radarForgot: 'Token Radar dihapus dari vault.',
      radarInvalid: 'Isi token 20 sampai 200 karakter.', radarConfirm: 'Hapus token Radar dari vault?' }
  };
  function T(k) { return (STR[cy.lang] || STR.en)[k] || STR.en[k] || k; }
  function esc(v) { return H.escapeHtml(v == null ? '' : String(v)); }
  function when(ts) { return ts ? new Date(ts).toLocaleString(cy.lang === 'id' ? 'id-ID' : 'en-GB') : '-'; }
  function stateLabel(s) { return T('st' + s) || s || '-'; }
  function cut(v, n) { var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; }

  function load() {
    if (!H || cy.loading) return;
    cy.loading = true;
    H.get('/api/r9/cli/settings').then(function (r) { if (r.ok && r.data && r.data.cli) cy.lang = r.data.cli.language === 'id' ? 'id' : 'en'; });
    H.get('/api/r9/cyber/radar-key').then(function (r) { if (r.ok && r.data) { cy.radar = r.data; if (H) H.refresh(); } });
    H.get('/api/r9/cyber').then(function (r) {
      cy.loading = false; cy.lastLoad = Date.now();
      if (r.ok && r.data) { cy.lastSuccess = cy.lastLoad; cy.data = r.data; cy.error = null; } else cy.error = r.error || ('HTTP ' + r.status);
      if (H) H.refresh();
    });
  }

  function reasonText(reason) {
    if (reason === 'PROYEKSI_BELUM_AKTIF') return T('reasonNotActive');
    if (reason === 'KREDENSIAL_TIDAK_TERSEDIA') return T('reasonNoCred');
    return T('reasonUnreachable');
  }

  function render(helpers) {
    H = helpers;
    if (Date.now() - cy.lastLoad > 15000) load();
    var head = H.pageHeader('DAMAR INTELLIGENCE • SECURITY POSTURE', 'Damar Cyber', T('subtitle'));
    var lc = H.state && H.state().core.lifecycle;
    var issue = lc && !lc.ok ? lc.error : cy.error;
    if (issue) {
      var id = cy.lang === 'id';
      var label = issue === 'CORE_UNREACHABLE' && lc && !lc.ok ? (id ? 'Core tidak terjangkau' : 'Core unreachable')
        : issue === 'CORE_TIMEOUT' ? (id ? 'Waktu tunggu habis' : 'Request timed out')
        : (id ? 'Data Cyber tidak tersedia' : 'Cyber data unavailable');
      var stale = cy.data ? (id ? 'Data kedaluwarsa' : 'Stale data') + ' · ' + when(cy.lastSuccess) + ' · ' : '';
      return head + H.panel('Damar Cyber', '<div role="alert">' + H.statusBadgeHtml('UNAVAILABLE', stale + label + ' · ' + issue) + '</div>', { span: 12 });
    }
    if (!cy.data) return head + H.panel('Damar Cyber', cy.error ? H.statusBadgeHtml('UNAVAILABLE', 'Core · ' + cy.error) : '<div style="font-size:12px;color:var(--text-muted);">' + esc(T('loading')) + '</div>', { span: 12 });
    var d = cy.data, wk = d.werkudara || { runs: [], totalRuns: 0, completed: 0, failed: 0, lastRunAt: null }, dcd = d.dcd || { available: false };
    var gfStat = function (title, val, sub, tone) {
      if (H.grafanaStatPanel) return H.grafanaStatPanel({ span: 3, title: title, value: val, subtitle: sub, source: 'CYBER', tone: tone || '' });
      return '<div class="grafana-panel gf-span-3"><div class="grafana-head"><span class="grafana-title">' + esc(title) + '</span></div><div class="grafana-body"><div class="grafana-stat-value">' + esc(val) + '</div><div class="grafana-sub"><span>' + esc(sub) + '</span></div></div></div>';
    };
    var actInc = dcd.available && dcd.counts ? dcd.counts.active : null;
    var totInc = dcd.available && dcd.counts ? dcd.counts.total : null;
    var html = head + '<div class="grafana-grid">' +
      gfStat(T('activeIncidents'), actInc !== null ? String(actInc) : '-', dcd.available ? 'DCD Engine' : reasonText(dcd.reason), actInc === 0 ? 'ok' : (actInc > 0 ? 'crit' : '')) +
      gfStat(T('totalIncidents'), totInc !== null ? String(totInc) : '-', dcd.available ? when(dcd.generatedAt) : 'DCD standby') +
      gfStat(T('totalRuns'), String(wk.totalRuns || 0), T('completed') + ': ' + String(wk.completed || 0), wk.totalRuns > 0 ? 'ok' : '') +
      gfStat(T('failed'), String(wk.failed || 0), T('lastRun') + ': ' + when(wk.lastRunAt), wk.failed > 0 ? 'crit' : 'ok') +
      '</div><div class="workspace-grid-12">';
    if (dcd.available) {
      html += H.panel(T('dcdStatus'), H.kvList([H.kv(T('engine'), 'DCD'), H.kv(T('activeIncidents'), String(dcd.counts ? dcd.counts.active : 0)),
        H.kv(T('totalIncidents'), String(dcd.counts ? dcd.counts.total : 0)), H.kv(T('readAt'), when(dcd.generatedAt)), H.kv(T('source'), T('srcDcd'))]),
        { span: 5, badge: H.statusBadgeHtml('READY', T('activeIncidents') + ' ' + (dcd.counts ? dcd.counts.active : 0)) });
    } else {
      html += H.panel(T('dcdStatus'), '<div style="font-size:12.5px;color:var(--text-secondary);">' + esc(reasonText(dcd.reason)) + '</div>',
        { span: 5, badge: H.statusBadgeHtml('UNAVAILABLE', 'DCD') });
    }
    html += H.panel(T('activity'), wk.totalRuns ? H.kvList([H.kv(T('totalRuns'), String(wk.totalRuns)), H.kv(T('completed'), String(wk.completed)),
      H.kv(T('failed'), String(wk.failed)), H.kv(T('lastRun'), when(wk.lastRunAt)), H.kv(T('source'), T('srcPatrol'))])
      : '<div style="font-size:12.5px;color:var(--text-secondary);">' + esc(T('activityEmpty')) + '</div>', { span: 7 });
    var runRow = function (r) { return [esc(when(r.createdAt)), H.statusBadgeHtml(r.state, stateLabel(r.state)), esc(cut(r.task, 140)), esc(cut(r.outputPreview || r.error || '', 160))]; };
    var engineNote = function (r) {
      if (r.engine === 'llm') return T('engineLlm') + (r.model ? ' · ' + r.model : '') + (r.modelSource === 'pandawa' ? ' · ' + T('ownModel') : '');
      if (r.source === 'daemon-otomatis') return T('engineDet') + (r.llmError ? ' · ' + T('llmMiss') + ': ' + r.llmError : '');
      return '';
    };
    var patrolRow = function (r) { var note = engineNote(r); return [esc(when(r.createdAt)), H.statusBadgeHtml(r.state, stateLabel(r.state)), esc(cut(r.task, 140)), esc(cut((r.outputPreview || r.error || '') + (note ? ' [' + note + ']' : ''), 220))]; };
    var lt = d.patroliTerbaru || {};
    var latestRows = [['kindSistem', lt.sistem], ['kindJaringan', lt.jaringan], ['kindUmum', lt.umum]].map(function (pair) {
      var r = pair[1];
      return [esc(T(pair[0])), r ? H.statusBadgeHtml(r.state, stateLabel(r.state)) : esc(T('noKind')), r ? esc(when(r.createdAt)) : '-', r ? esc(cut((r.outputPreview || r.error || r.task) + (engineNote(r) ? ' [' + engineNote(r) + ']' : ''), 220)) : '-'];
    });
    var modeNote = T('modeNote');
    if (d.modePatroli === 'berkala') {
      var jp = d.jadwalPatroli || {};
      modeNote = (jp.sistemMenit || jp.jaringanMenit)
        ? T('modeNoteBerkala').replace('%s', jp.sistemMenit || '-').replace('%s', jp.jaringanMenit || '-')
        : T('modeNoteBerkalaPlain');
    }
    html += H.panel(T('latestPatrol'), H.table([T('kind'), T('state'), T('when'), T('result')], latestRows) +
      '<div style="font-size:11.5px;color:var(--text-muted);padding:8px 12px;">' + esc(modeNote) + '</div>', { span: 12, flush: true });
    html += H.panel(T('patrol'), H.table([T('when'), T('state'), T('task'), T('result')], (d.patroli || []).map(patrolRow), T('patrolEmpty')), { span: 12, flush: true });
    var incBody;
    if (!dcd.available) incBody = '<div style="padding:18px;text-align:center;color:var(--text-muted);font-size:12px;">' + esc(T('incidentsWaiting')) + '</div>';
    else incBody = H.table([T('when'), T('risk'), T('state'), T('summary')], (dcd.incidents || []).map(function (i) {
      return [esc(when(i.createdAt)), esc(i.riskLevel || '-'), esc(i.state || '-'), esc(cut(i.summary, 200))]; }), T('incidentsEmpty'));
    html += H.panel(T('incidents'), incBody, { span: 12, flush: true });
    html += radarPanel();
    html += H.panel(T('activity') + ' · Werkudara', H.table([T('when'), T('state'), T('task'), T('result')], (wk.runs || []).map(runRow), T('activityEmpty')), { span: 12, flush: true });
    return html + '</div>';
  }

  function radarPanel() {
    var body;
    if (!cy.radar) body = '<div style="font-size:12px;color:var(--text-muted);">' + esc(T('loading')) + '</div>';
    else {
      body = (cy.message ? '<div style="font-size:12.5px;margin-bottom:8px;">' + esc(cy.message) + '</div>' : '') +
        '<div style="font-size:12.5px;margin-bottom:8px;">' + esc(cy.radar.configured ? T('radarStored') : T('radarEmpty')) + '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">' +
        '<input type="password" data-cy-radar-token class="input-field" placeholder="' + esc(T('radarPlaceholder')) + '" autocomplete="off" style="flex:1;min-width:220px;" />' +
        H.btn(T('radarSave'), 'data-cy-action="save-radar"', 'btn-primary') +
        (cy.radar.configured ? H.btn(T('radarForget'), 'data-cy-action="forget-radar"', 'btn-danger') : '') +
        '</div><div style="font-size:11.5px;color:var(--text-secondary);margin-top:8px;">' + esc(T('radarNote')) + '</div>';
    }
    return H.panel('Cloudflare Radar', body, { span: 12 });
  }

  function afterRadar(r, okText) {
    cy.message = r && r.ok ? okText : 'Core ' + (r ? r.status : '?') + ' · ' + (r ? (r.message || r.error) : 'NO_RESPONSE');
    cy.radar = null; cy.lastLoad = 0;
    load();
    if (H) H.refresh();
  }

  var ACTIONS = {
    'save-radar': function () {
      var el = document.querySelector('[data-cy-radar-token]');
      var token = el ? el.value.trim() : '';
      if (el) el.value = '';
      if (token.length < 20 || token.length > 200) { cy.message = T('radarInvalid'); if (H) H.refresh(); return; }
      H.post('/api/r9/cyber/radar-key', { token: token }).then(function (r) { afterRadar(r, T('radarSaved')); });
    },
    'forget-radar': function () {
      if (root.confirm && !root.confirm(T('radarConfirm'))) return;
      H.post('/api/r9/cyber/radar-key', { forget: true }).then(function (r) { afterRadar(r, T('radarForgot')); });
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-cy-action]'); if (!b || !H) return;
      var fn = ACTIONS[b.getAttribute('data-cy-action')]; if (fn) fn(b);
    });
  }

  var def = { label: 'Damar Cyber', render: render };
  if (root.DamarControl && root.DamarControl.registerView) root.DamarControl.registerView('cyber', def);
  if (typeof module !== 'undefined' && module.exports) module.exports = { def: def, state: cy, STR: STR };
})(typeof window !== 'undefined' ? window : globalThis);
