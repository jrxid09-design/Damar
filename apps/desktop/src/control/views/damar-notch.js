// DAMAR Control, Damar Notch view (ADDENDUM-2, Coucou NOTCH group parity).
// Maps the 7 Coucou NOTCH sub-pages (General, Active pills, Agents, Chat,
// Integrations, Voice, Shortcuts) to Damar's real core-settings presence.*
// configuration and live Core projections. Sub-pages without dedicated settings
// state so honestly instead of rendering placeholder controls.
(function (root) {
  'use strict';
  var dn = { tab: 'general', settings: null, sessions: null, runs: null, gateway: null, media: null, lang: 'id', loading: false, saving: false, notice: null, noticeOk: false };
  var H = null;

  var TABS = [
    { id: 'general', idLabel: 'Umum', enLabel: 'General' },
    { id: 'pills', idLabel: 'Pill Aktif', enLabel: 'Active pills' },
    { id: 'agents', idLabel: 'Agen', enLabel: 'Agents' },
    { id: 'chat', idLabel: 'Percakapan', enLabel: 'Chat' },
    { id: 'integrations', idLabel: 'Integrasi', enLabel: 'Integrations' },
    { id: 'voice', idLabel: 'Suara', enLabel: 'Voice' },
    { id: 'shortcuts', idLabel: 'Pintasan', enLabel: 'Shortcuts' },
  ];

  function isId() { return dn.lang === 'id'; }
  function esc(v) { return H.escapeHtml(v == null ? '' : String(v)); }

  function load() {
    if (!H || dn.loading) return;
    dn.loading = true;
    Promise.all([
      H.get('/api/r9/cli/settings'),
      H.get('/api/r9/presence/settings'),
      H.get('/api/r9/sessions'),
      H.get('/api/r9/pandawa/runs'),
      H.get('/api/r9/gateway'),
      H.get('/api/r9/media'),
    ]).then(function (res) {
      dn.loading = false;
      if (res[0].ok && res[0].data && res[0].data.cli) dn.lang = res[0].data.cli.language === 'en' ? 'en' : 'id';
      if (res[1].ok && res[1].data) dn.settings = res[1].data.presence || res[1].data;
      if (res[2].ok && res[2].data) dn.sessions = res[2].data;
      if (res[3].ok && res[3].data) dn.runs = res[3].data;
      if (res[4].ok && res[4].data) dn.gateway = res[4].data;
      if (res[5].ok && res[5].data) dn.media = res[5].data;
      if (H) H.refresh();
    }).catch(function () { dn.loading = false; });
  }

  function savePresence(patch, okMsg) {
    if (!H || dn.saving) return;
    dn.saving = true; dn.notice = null; H.refresh();
    H.controlSession().then(function (cliSession) {
      var st = H.state ? H.state() : null;
      var clientId = (st && st.control && st.control.client) ? st.control.client : 'control';
      return H.post('/api/r9/settings', { action: 'update', cliSession: cliSession, client: clientId, values: { presence: patch } });
    }).then(function (r) {
      dn.saving = false;
      if (r && r.ok) {
        dn.noticeOk = true;
        dn.notice = okMsg || (isId() ? 'Pengaturan Damar Notch tersimpan dan diterapkan live dalam beberapa detik.' : 'Damar Notch settings saved and applied live.');
        load();
      } else {
        dn.noticeOk = false;
        dn.notice = (r && r.error) ? String(r.error) : (isId() ? 'Gagal menyimpan pengaturan.' : 'Failed to save settings.');
        H.refresh();
      }
    }).catch(function () {
      dn.saving = false; dn.noticeOk = false;
      dn.notice = isId() ? 'Gagal menghubungi DAMAR Core.' : 'Failed to reach DAMAR Core.';
      H.refresh();
    });
  }

  var bound = false;
  function bindEvents() {
    if (bound || typeof document === 'undefined') return;
    bound = true;
    document.addEventListener('click', function (ev) {
      var tabEl = ev.target && ev.target.closest ? ev.target.closest('[data-dn-tab]') : null;
      if (tabEl) {
        dn.tab = tabEl.getAttribute('data-dn-tab') || 'general';
        dn.notice = null;
        if (H) H.refresh();
        return;
      }
      var actEl = ev.target && ev.target.closest ? ev.target.closest('[data-dn-action]') : null;
      if (!actEl) return;
      var act = actEl.getAttribute('data-dn-action');
      if (act === 'save-general') {
        var patch = {
          notchEnabled: Boolean(document.getElementById('dnNotchEnabled')?.checked),
          position: String(document.getElementById('dnPosition')?.value || 'top-center'),
          display: String(document.getElementById('dnDisplay')?.value || 'primary').trim() || 'primary',
          idleToOrbSec: Number(document.getElementById('dnIdleToOrb')?.value || 120),
          orbToNotchSec: Number(document.getElementById('dnOrbToNotch')?.value || 120),
          notchHideSec: Number(document.getElementById('dnNotchHide')?.value || 1800),
          morphMs: Number(document.getElementById('dnMorphMs')?.value || 620),
          reducedMotion: String(document.getElementById('dnReducedMotion')?.value || 'system'),
          displayName: String(document.getElementById('dnDisplayName')?.value || '').trim(),
          salutation: String(document.getElementById('dnSalutation')?.value || '').trim(),
        };
        savePresence(patch);
      } else if (act === 'save-pills') {
        savePresence({
          notificationPrivacy: String(document.getElementById('dnNotifPrivacy')?.value || 'redacted'),
        });
      } else if (act === 'save-voice') {
        savePresence({
          characterSoundEnabled: Boolean(document.getElementById('dnCharSound')?.checked),
          characterSoundVolume: Number(document.getElementById('dnCharVol')?.value ?? 30),
          voiceEnabled: Boolean(document.getElementById('dnMicEnabled')?.checked),
        });
      } else if (act === 'reload') {
        load();
      }
    });
  }

  function fieldRow(label, controlHtml, hint) {
    return '<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:12px;">' +
      '<label style="font-size:12px;color:var(--text-ivory);font-weight:500;">' + esc(label) + '</label>' +
      controlHtml +
      (hint ? '<span style="font-size:11px;color:var(--text-muted);">' + esc(hint) + '</span>' : '') +
      '</div>';
  }

  function renderGeneral(s) {
    var html = '<div style="display:grid;grid-template-columns:repeat(2,minmax(220px,1fr));gap:14px;">';
    html += fieldRow(isId() ? 'Aktifkan Damar Notch' : 'Enable Damar Notch',
      '<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;"><input type="checkbox" id="dnNotchEnabled"' + (s.notchEnabled ? ' checked' : '') + ' /> ' + esc(isId() ? 'Tampilkan Notch saat standby' : 'Show Notch on standby') + '</label>');
    html += fieldRow(isId() ? 'Posisi Notch' : 'Notch position',
      '<select class="select-field" id="dnPosition" style="width:100%;"><option value="top-center"' + (s.position === 'top-center' ? ' selected' : '') + '>' + esc(isId() ? 'Atas tengah layar (top-center)' : 'Top center') + '</option></select>');
    html += fieldRow(isId() ? 'Layar target' : 'Target display',
      '<input class="input-field" id="dnDisplay" value="' + esc(s.display || 'primary') + '" style="width:100%;" />',
      isId() ? 'Gunakan "primary" untuk layar utama.' : 'Use "primary" for primary display.');
    html += fieldRow(isId() ? 'Kurangi gerak (reduced motion)' : 'Reduced motion',
      '<select class="select-field" id="dnReducedMotion" style="width:100%;">' +
      '<option value="system"' + (s.reducedMotion === 'system' ? ' selected' : '') + '>System</option>' +
      '<option value="on"' + (s.reducedMotion === 'on' ? ' selected' : '') + '>On</option>' +
      '<option value="off"' + (s.reducedMotion === 'off' ? ' selected' : '') + '>Off</option></select>');
    html += fieldRow(isId() ? 'Idle ke Orb (detik)' : 'Idle to Orb (sec)',
      '<input type="number" min="5" max="3600" class="input-field" id="dnIdleToOrb" value="' + esc(s.idleToOrbSec) + '" style="width:100%;" />',
      isId() ? 'Bawaan terkunci: 120 detik.' : 'Locked default: 120s.');
    html += fieldRow(isId() ? 'Orb ke Notch (detik)' : 'Orb to Notch (sec)',
      '<input type="number" min="5" max="3600" class="input-field" id="dnOrbToNotch" value="' + esc(s.orbToNotchSec) + '" style="width:100%;" />',
      isId() ? 'Bawaan terkunci: 120 detik.' : 'Locked default: 120s.');
    html += fieldRow(isId() ? 'Notch sembunyi otomatis (detik)' : 'Notch auto-hide (sec)',
      '<input type="number" min="10" max="86400" class="input-field" id="dnNotchHide" value="' + esc(s.notchHideSec) + '" style="width:100%;" />',
      isId() ? 'Bawaan terkunci: 1800 detik.' : 'Locked default: 1800s.');
    html += fieldRow(isId() ? 'Durasi transisi morph (ms)' : 'Morph duration (ms)',
      '<input type="number" min="0" max="5000" class="input-field" id="dnMorphMs" value="' + esc(s.morphMs) + '" style="width:100%;" />',
      isId() ? 'Bawaan: 620 ms.' : 'Default: 620 ms.');
    html += fieldRow(isId() ? 'Nama tampilan' : 'Display name',
      '<input class="input-field" id="dnDisplayName" maxlength="40" value="' + esc(s.displayName || '') + '" style="width:100%;" />');
    html += fieldRow(isId() ? 'Sapaan greeting Notch' : 'Notch greeting salutation',
      '<input class="input-field" id="dnSalutation" maxlength="40" value="' + esc(s.salutation || '') + '" style="width:100%;" />');
    html += '</div>';
    html += '<div style="margin-top:8px;">' + H.btn(isId() ? 'Simpan pengaturan Umum' : 'Save General settings', 'data-dn-action="save-general"', 'btn-primary') + '</div>';
    return H.panel(isId() ? 'Perilaku Umum Damar Notch' : 'Damar Notch General Behavior', html, { span: 12 });
  }

  function renderPills(s) {
    var html = fieldRow(isId() ? 'Privasi notifikasi & isi pill' : 'Notification & pill privacy',
      '<select class="select-field" id="dnNotifPrivacy" style="max-width:340px;">' +
      '<option value="redacted"' + (s.notificationPrivacy === 'redacted' ? ' selected' : '') + '>' + esc(isId() ? 'Tersensor aman (redacted)' : 'Redacted') + '</option>' +
      '<option value="counts-only"' + (s.notificationPrivacy === 'counts-only' ? ' selected' : '') + '>' + esc(isId() ? 'Hanya jumlah (counts-only)' : 'Counts only') + '</option>' +
      '<option value="hidden"' + (s.notificationPrivacy === 'hidden' ? ' selected' : '') + '>' + esc(isId() ? 'Sembunyikan (hidden)' : 'Hidden') + '</option></select>',
      isId() ? 'Mengatur apakah pill sesi/worker di Notch menampilkan judul tersensor, hanya jumlah, atau disembunyikan.' : 'Controls whether Notch pills show redacted labels, counts only, or are hidden.');
    html += '<div style="margin-top:8px;margin-bottom:14px;">' + H.btn(isId() ? 'Simpan Pill Aktif' : 'Save Active pills', 'data-dn-action="save-pills"', 'btn-primary') + '</div>';
    var sessList = (dn.sessions && Array.isArray(dn.sessions.sessions)) ? dn.sessions.sessions : [];
    var rows = sessList.slice(0, 8).map(function (x) {
      return [esc(x.title || x.client || '-'), H.mono(String(x.sessionId || '').slice(0, 12)), H.statusBadgeHtml(x.closed ? 'STOPPED' : 'READY', x.closed ? 'closed' : 'active')];
    });
    html += '<div style="margin-top:12px;">' + H.table([isId() ? 'Sesi' : 'Session', 'ID', 'Status'], rows, isId() ? 'Belum ada sesi aktif.' : 'No active sessions.') + '</div>';
    return H.panel(isId() ? 'Pill Aktif & Privasi Notch' : 'Active Pills & Notch Privacy', html, { span: 12 });
  }

  function renderAgents() {
    var runs = (dn.runs && Array.isArray(dn.runs.runs)) ? dn.runs.runs : [];
    var rows = runs.slice(0, 10).map(function (r) {
      return [esc(r.agent || r.worker || '-'), esc(r.task || '-'), H.statusBadgeHtml(r.state || 'UNKNOWN')];
    });
    var note = '<p style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px;">' +
      esc(isId() ? 'Notch menampilkan status worker Pandawa dan agen gateway secara real-time mengikuti mode privasi di tab Pill Aktif. Belum ada pengaturan tambahan khusus per-agen di rilis ini.' : 'Notch shows Pandawa and gateway worker status in real time based on Active pills privacy. No extra per-agent settings in this release.') + '</p>';
    return H.panel(isId() ? 'Status Agen di Notch' : 'Notch Agents Status', note + H.table([isId() ? 'Agen' : 'Agent', isId() ? 'Tugas' : 'Task', 'Status'], rows, isId() ? 'Belum ada run agen aktif.' : 'No active agent runs.'), { span: 12 });
  }

  function renderChat() {
    return H.panel(isId() ? 'Percakapan Notch' : 'Notch Chat',
      '<p style="font-size:12.5px;color:var(--text-secondary);">' +
      esc(isId() ? 'Belum ada pengaturan khusus untuk sub-halaman Percakapan Notch. Prompt dari tab Percakapan di Notch langsung terhubung ke sesi aktif DAMAR Core (damar-presence).' : 'No dedicated settings for Notch Chat yet. Prompts from the Notch Chat tab route directly to the active DAMAR Core session.') +
      '</p>', { span: 12 });
  }

  function renderIntegrations() {
    var m = dn.media || {};
    var gw = dn.gateway || {};
    var items = [
      ['Windows Media (SMTC)', H.statusBadgeHtml(m.available ? 'READY' : 'UNAVAILABLE', m.title ? esc(m.title) : (isId() ? 'Siaga' : 'Standby'))],
      ['DAMAR /v1 Gateway', H.statusBadgeHtml(gw.settings && gw.settings.enabled ? 'READY' : 'OFFLINE', gw.settings && gw.settings.enabled ? esc(gw.settings.bind + ':' + gw.settings.port) : (isId() ? 'Nonaktif' : 'Disabled'))],
    ];
    var note = '<p style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px;">' +
      esc(isId() ? 'Belum ada pengaturan tambahan di Damar Notch untuk Integrasi. Integrasi media dan gateway dikelola otomatis oleh DAMAR Core.' : 'No extra Damar Notch settings for Integrations yet. Media and gateway integrations are managed by DAMAR Core.') + '</p>';
    return H.panel(isId() ? 'Integrasi Terhubung ke Notch' : 'Notch Integrations', note + H.table([isId() ? 'Integrasi' : 'Integration', 'Status'], items, '-'), { span: 12 });
  }

  function renderVoice(s) {
    var html = '';
    html += fieldRow(isId() ? 'Suara karakter Moci di Notch' : 'Notch character sound',
      '<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;"><input type="checkbox" id="dnCharSound"' + (s.characterSoundEnabled ? ' checked' : '') + ' /> ' + esc(isId() ? 'Aktifkan efek suara karakter saat interaksi Notch' : 'Enable character sound effects on Notch interactions') + '</label>');
    html += fieldRow(isId() ? 'Volume suara karakter (0-100)' : 'Character sound volume (0-100)',
      '<input type="range" min="0" max="100" id="dnCharVol" value="' + esc(s.characterSoundVolume) + '" style="max-width:320px;" /> <span style="font-size:12px;">' + esc(s.characterSoundVolume) + '%</span>');
    html += fieldRow(isId() ? 'Mikrofon Presence (opt-in)' : 'Presence microphone (opt-in)',
      '<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;"><input type="checkbox" id="dnMicEnabled"' + (s.voiceEnabled ? ' checked' : '') + ' /> ' + esc(isId() ? 'Izinkan akses mikrofon untuk perintah suara' : 'Allow microphone access for voice commands') + '</label>');
    html += '<p style="font-size:12px;color:var(--text-muted);margin-bottom:12px;">' +
      esc(isId() ? 'Preset suara Supertonic (M1-M5), pitch, dan gaya Jarvis tetap dikelola terpusat di Pengaturan -> Suara agar hanya ada satu jalur TTS Core.' : 'Supertonic voice preset (M1-M5), pitch, and Jarvis style remain centralized under Settings -> Voice.') + '</p>';
    html += H.btn(isId() ? 'Simpan Suara Notch' : 'Save Notch Voice', 'data-dn-action="save-voice"', 'btn-primary');
    return H.panel(isId() ? 'Umpan Balik Suara Notch' : 'Notch Voice Feedback', html, { span: 12 });
  }

  function renderShortcuts() {
    var rows = [
      ['Alt + D', isId() ? 'Buka atau lipat Damar Notch / Standby Orb' : 'Toggle Damar Notch / Standby Orb'],
      ['Escape', isId() ? 'Tutup Notch yang terbuka atau kembali ke tab Beranda' : 'Dismiss expanded Notch or return to Overview tab'],
      [isId() ? 'Hover tepi atas layar (y <= 6 px)' : 'Top-edge hover (y <= 6 px)', isId() ? 'Bangunkan Notch dari mode tersembunyi ke compact peek' : 'Reveal Notch from hidden into compact peek'],
    ];
    var note = '<p style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px;">' +
      esc(isId() ? 'Belum ada pengaturan kustomisasi tombol pintasan di rilis ini. Daftar pintasan aktif saat ini:' : 'Shortcut customization is not available in this release. Active shortcuts:') + '</p>';
    return H.panel(isId() ? 'Pintasan Keyboard Notch' : 'Notch Shortcuts', note + H.table([isId() ? 'Pintasan' : 'Shortcut', isId() ? 'Fungsi' : 'Action'], rows, '-'), { span: 12 });
  }

  function render(helpers) {
    H = helpers;
    bindEvents();
    if (!dn.settings && !dn.loading) load();
    var s = dn.settings || { notchEnabled: true, position: 'top-center', display: 'primary', idleToOrbSec: 120, orbToNotchSec: 120, notchHideSec: 1800, morphMs: 620, reducedMotion: 'system', notificationPrivacy: 'redacted', voiceEnabled: false, characterSoundEnabled: true, characterSoundVolume: 30, displayName: '', salutation: '' };
    var html = H.pageHeader('DAMAR PRESENCE', 'Damar Notch', isId() ? 'Konfigurasi Damar Notch terhubung langsung ke pengaturan Core dan diterapkan live.' : 'Damar Notch configuration bound to Core settings.');
    html += '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;">' + TABS.map(function (t) {
      var active = dn.tab === t.id;
      return '<button type="button" class="btn ' + (active ? 'btn-primary' : 'btn-ghost') + ' btn-sm" data-dn-tab="' + t.id + '">' + esc(isId() ? t.idLabel : t.enLabel) + '</button>';
    }).join('') + '</div>';
    if (dn.notice) {
      html += '<div style="margin-bottom:12px;padding:10px 12px;border-radius:8px;border:1px solid ' + (dn.noticeOk ? 'rgba(62,207,142,0.35)' : 'rgba(239,68,68,0.35)') + ';font-size:12.5px;">' + esc(dn.notice) + '</div>';
    }
    html += '<div class="grid-12">';
    if (dn.tab === 'general') html += renderGeneral(s);
    else if (dn.tab === 'pills') html += renderPills(s);
    else if (dn.tab === 'agents') html += renderAgents();
    else if (dn.tab === 'chat') html += renderChat();
    else if (dn.tab === 'integrations') html += renderIntegrations();
    else if (dn.tab === 'voice') html += renderVoice(s);
    else html += renderShortcuts();
    html += '</div>';
    return html;
  }

  if (root.DamarControl && typeof root.DamarControl.registerView === 'function') {
    root.DamarControl.registerView('damar-notch', {
      label: 'Damar Notch',
      group: 'Damar Organs',
      icon: '<rect x="5" y="4" width="14" height="5" rx="2.5"/><rect x="3" y="12" width="18" height="8" rx="2"/>',
      render: render,
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
