// DAMAR Control, Katalog Harness & Worker MCP view (ADDENDUM-14 + ADDENDUM-15).
// Data-driven: seluruh entri harness dimuat dari Core (/api/r9/mcp/harnesses ->
// src/mcp/harnessCatalog.json) beserta status sesi worker MCP nyata dari daemon.
// Tidak ada perubahan pada control.js; view ini didaftarkan mandiri lewat
// DamarControl.registerView('mcp-harnesses', def).
(function (root) {
  'use strict';

  var st = {
    data: null,
    error: null,
    loading: false,
    lastLoad: 0,
    message: '',
    expandedId: 'claude-code',
    delegateSessionId: '',
    delegateTask: '',
    delegating: false,
    showToken: false,
  };
  var H = null;

  function esc(v) { return H ? H.escapeHtml(v == null ? '' : v) : String(v == null ? '' : v); }

  function load(force) {
    if (st.loading || !H) return;
    if (!force && st.data && Date.now() - st.lastLoad < 10000) return;
    st.loading = true;
    H.get('/api/r9/mcp/harnesses').then(function (r) {
      st.loading = false;
      if (r && r.ok) {
        st.data = r.data;
        st.error = null;
        st.lastLoad = Date.now();
        var liveSessions = (r.data && Array.isArray(r.data.sessions) ? r.data.sessions : []).filter(function (s) {
          return s && s.state !== 'disconnected';
        });
        if (!st.delegateSessionId && liveSessions.length) st.delegateSessionId = liveSessions[0].sessionId;
      } else {
        st.error = r || { status: 0, error: 'NO_RESPONSE' };
      }
      H.refresh();
    }, function () {
      st.loading = false;
    });
  }

  function copyText(text, label) {
    if (!text) return;
    if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
      root.navigator.clipboard.writeText(text).then(function () {
        st.message = (label || 'Teks') + ' disalin ke papan klip.';
        if (H) H.refresh();
      }, function () {
        st.message = 'Gagal menyalin ke papan klip; salin manual dari kotak kode.';
        if (H) H.refresh();
      });
    } else {
      st.message = 'Clipboard tidak tersedia; salin manual dari kotak kode.';
      if (H) H.refresh();
    }
  }

  function connBadge(status) {
    var map = {
      running: ['RUNNING', 'Berjalan'],
      waiting: ['PENDING', 'Menunggu keputusan'],
      connected: ['READY', 'Terhubung'],
      done: ['COMPLETED', 'Selesai'],
      failed: ['FAILED', 'Gagal'],
      disconnected: ['OFFLINE', 'Terputus'],
      not_connected: ['IDLE', 'Belum terhubung'],
    };
    var pair = map[status] || ['IDLE', 'Belum terhubung'];
    return H.statusBadgeHtml(pair[0], pair[1]);
  }

  function verifyBadge(status) {
    return status === 'verified'
      ? H.statusBadgeHtml('COMPLETED', 'Terverifikasi')
      : H.statusBadgeHtml('PENDING', 'Belum terverifikasi');
  }

  function formatTime(ts) {
    if (!ts) return '-';
    try { return new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
    catch (e) { return '-'; }
  }

  function renderActiveWorkers(d) {
    var sessions = Array.isArray(d.sessions) ? d.sessions : [];
    var notifs = Array.isArray(d.notifications) ? d.notifications : [];
    var dels = Array.isArray(d.delegations) ? d.delegations : [];
    var live = sessions.filter(function (s) { return s && s.state !== 'disconnected'; });

    var body = '';
    if (!d.daemonAvailable) {
      body += '<div style="font-size:12.5px;color:var(--text-muted);margin-bottom:10px;">'
        + 'Daemon MCP Damar belum merespons proyeksi worker (' + esc(d.daemonReason || 'DAEMON_TIDAK_TERJANGKAU') + '). '
        + 'Template katalog di bawah tetap bisa disalin untuk persiapan koneksi.'
        + '</div>';
    } else if (!sessions.length) {
      body += '<div style="font-size:12.5px;color:var(--text-muted);margin-bottom:8px;">'
        + 'Belum ada sesi worker MCP yang terhubung. Pilih salah satu harness di bawah, salin konfigurasinya, lalu sambungkan ke '
        + '<code>' + esc(d.endpoint) + '</code>.'
        + '</div>';
    } else {
      body += '<div style="display:grid;gap:8px;margin-bottom:12px;">';
      sessions.forEach(function (s) {
        body += '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:rgba(255,255,255,0.02);">'
          + '<div>'
          + '<div style="font-weight:600;font-size:13px;">' + esc(s.clientName) + ' <span style="font-weight:400;color:var(--text-muted);">(' + esc(s.harness) + ')</span></div>'
          + '<div style="font-size:11.5px;color:var(--text-muted);">Sesi: <code>' + esc(s.sessionId) + '</code> · Terakhir aktif: ' + esc(formatTime(s.lastSeenAt))
          + (s.detail ? ' · ' + esc(s.detail) : '') + '</div>'
          + '</div>'
          + '<div style="display:flex;align-items:center;gap:8px;">'
          + (s.unreadNotifications > 0 ? '<span class="badge">' + esc(s.unreadNotifications) + ' notifikasi</span>' : '')
          + connBadge(s.state)
          + '</div>'
          + '</div>';
      });
      body += '</div>';
    }

    if (live.length) {
      var opts = live.map(function (s) {
        var sel = s.sessionId === st.delegateSessionId ? ' selected' : '';
        return '<option value="' + esc(s.sessionId) + '"' + sel + '>' + esc(s.clientName) + ' (' + esc(s.sessionId.slice(0, 14)) + ')</option>';
      }).join('');
      body += '<div style="border-top:1px solid var(--border);padding-top:10px;margin-top:8px;">'
        + '<div style="font-size:12px;font-weight:600;margin-bottom:6px;">Delegasi tugas ke worker MCP aktif</div>'
        + '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">'
        + '<select data-mh-field="sessionId" style="min-width:200px;padding:6px 8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-elevated, #15171c);color:inherit;">' + opts + '</select>'
        + '<input type="text" data-mh-field="task" value="' + esc(st.delegateTask) + '" placeholder="Tulis tugas delegasi dari Damar ke worker..." style="flex:1;min-width:240px;padding:6px 10px;border-radius:6px;border:1px solid var(--border);background:var(--bg-elevated, #15171c);color:inherit;" />'
        + H.btn(st.delegating ? 'Mengirim...' : 'Kirim delegasi', 'data-mh-action="delegate"' + (st.delegating ? ' disabled' : ''), 'btn-primary')
        + '</div>'
        + '</div>';
    }

    if (notifs.length || dels.length) {
      body += '<div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(280px, 1fr));gap:10px;margin-top:12px;border-top:1px solid var(--border);padding-top:10px;">';
      body += '<div><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><span style="font-size:12px;font-weight:600;">Notifikasi Worker terbaru (T5)</span>'
        + (notifs.some(function (n) { return !n.read; }) ? H.btn('Tandai dibaca', 'data-mh-action="ack-notifs"', 'btn-ghost') : '')
        + '</div>';
      if (!notifs.length) {
        body += '<div style="font-size:11.5px;color:var(--text-muted);">Belum ada notifikasi worker.</div>';
      } else {
        notifs.slice(0, 5).forEach(function (n) {
          body += '<div style="font-size:11.5px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-bottom:4px;opacity:' + (n.read ? '0.65' : '1') + ';">'
            + '<strong>' + esc(n.clientName) + '</strong> · ' + esc(n.title) + ' (' + esc(formatTime(n.at)) + ')<br/>'
            + '<span style="color:var(--text-muted);">' + esc(n.message) + '</span>'
            + '</div>';
        });
      }
      body += '</div>';

      body += '<div><div style="font-size:12px;font-weight:600;margin-bottom:6px;">Riwayat Delegasi Damar</div>';
      if (!dels.length) {
        body += '<div style="font-size:11.5px;color:var(--text-muted);">Belum ada delegasi dikirim.</div>';
      } else {
        dels.slice(0, 5).forEach(function (item) {
          body += '<div style="font-size:11.5px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-bottom:4px;">'
            + '<strong>' + esc(item.clientName) + '</strong> · ' + esc(item.state) + ' (' + esc(formatTime(item.updatedAt)) + ')<br/>'
            + '<span style="color:var(--text-muted);">' + esc(item.task) + '</span>'
            + (item.result ? '<div style="margin-top:2px;">Hasil: ' + esc(String(item.result).slice(0, 140)) + '</div>' : '')
            + '</div>';
        });
      }
      body += '</div></div>';
    }

    return H.panel('Sesi Worker MCP Aktif (' + live.length + ' terhubung)', body, { span: 12 });
  }

  function renderHarnessCard(entry) {
    var expanded = st.expandedId === entry.id;
    var iconStyle = 'width:24px;height:24px;object-fit:contain;border-radius:5px;flex:none;'
      + (entry.iconTone === 'mono' ? 'filter:invert(1);' : '');

    var headerRow = '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">'
      + '<div style="display:flex;align-items:center;gap:10px;min-width:0;">'
      + '<img src="' + esc(entry.iconUrl) + '" alt="' + esc(entry.name) + '" style="' + iconStyle + '" />'
      + '<div style="min-width:0;">'
      + '<div style="font-weight:600;font-size:13.5px;">' + esc(entry.name) + '</div>'
      + '<div style="font-size:11.5px;color:var(--text-muted);">' + esc(entry.vendor) + ' · ' + esc(entry.transport) + '</div>'
      + '</div>'
      + '</div>'
      + '<div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;">'
      + connBadge(entry.connectionStatus)
      + verifyBadge(entry.verificationStatus)
      + '</div>'
      + '</div>';

    var meta = '<div style="font-size:11.5px;color:var(--text-muted);margin-bottom:8px;">'
      + 'Berkas konfigurasi: <code>' + esc(entry.configPath || '-') + '</code>'
      + '</div>';

    var actions = '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:' + (expanded ? '10px' : '0') + ';">'
      + H.btn(expanded ? 'Tutup detail' : 'Lihat config & cara connect', 'data-mh-action="toggle" data-id="' + esc(entry.id) + '"', expanded ? 'btn-ghost' : 'btn-primary')
      + H.btn('Salin config', 'data-mh-action="copy-config" data-id="' + esc(entry.id) + '"', 'btn-ghost')
      + (entry.cliCommand ? H.btn('Salin perintah CLI', 'data-mh-action="copy-cli" data-id="' + esc(entry.id) + '"', 'btn-ghost') : '')
      + '</div>';

    var detail = '';
    if (expanded) {
      if (entry.cliCommand) {
        detail += '<div style="margin-bottom:8px;">'
          + '<div style="font-size:11.5px;font-weight:600;margin-bottom:4px;">Perintah CLI</div>'
          + '<pre style="margin:0;padding:8px 10px;border-radius:6px;border:1px solid var(--border);background:rgba(0,0,0,0.3);font-size:11.5px;overflow-x:auto;white-space:pre-wrap;">' + esc(entry.cliCommand) + '</pre>'
          + '</div>';
      }
      detail += '<div style="margin-bottom:8px;">'
        + '<div style="font-size:11.5px;font-weight:600;margin-bottom:4px;">Cuplikan konfigurasi siap tempel (' + esc(entry.configFormat) + ')</div>'
        + '<pre style="margin:0;padding:8px 10px;border-radius:6px;border:1px solid var(--border);background:rgba(0,0,0,0.3);font-size:11.5px;overflow-x:auto;white-space:pre-wrap;">' + esc(entry.configSnippet) + '</pre>'
        + '</div>';

      if (Array.isArray(entry.steps) && entry.steps.length) {
        detail += '<div style="margin-bottom:8px;">'
          + '<div style="font-size:11.5px;font-weight:600;margin-bottom:4px;">Langkah menghubungkan</div>'
          + '<ol style="margin:0;padding-left:18px;font-size:12px;color:var(--text-muted);line-height:1.5;">'
          + entry.steps.map(function (step) { return '<li>' + esc(step) + '</li>'; }).join('')
          + '</ol>'
          + '</div>';
      }
      detail += '<div style="font-size:11px;color:var(--text-muted);border-top:1px solid var(--border);padding-top:6px;">'
        + 'Sumber format: ' + esc(entry.docSource || '-') + '<br/>'
        + 'Catatan verifikasi: ' + esc(entry.verificationNote || '-')
        + '</div>';
    }

    return '<div class="panel" style="grid-column:span 6;"><div class="panel-body">'
      + headerRow + meta + actions + detail
      + '</div></div>';
  }

  function render(helpers) {
    H = helpers;
    if (!st.data || Date.now() - st.lastLoad > 15000) load(false);

    var head = H.pageHeader(
      '',
      'Katalog Harness (MCP)',
      'Preset siap-connect untuk menyambungkan harness agen eksternal ke server MCP Damar. Preset adalah template konfigurasi; status terhubung dibaca langsung dari sesi worker MCP nyata di Core.',
      H.btn('Muat ulang', 'data-mh-action="reload"', 'btn-ghost')
    );

    if (st.message) {
      head += '<div class="panel" style="border-left:3px solid var(--damar-accent);margin-bottom:12px;"><div class="panel-body" style="font-size:12.5px;">' + esc(st.message) + '</div></div>';
    }

    if (!st.data) {
      return head + H.panel(
        'Katalog Harness (MCP)',
        st.error ? H.statusBadgeHtml('UNAVAILABLE', 'Core ' + st.error.status + ' · ' + st.error.error) : '<div style="font-size:12px;color:var(--text-muted);">Memuat katalog dari Core...</div>',
        { span: 12 }
      );
    }

    var d = st.data;
    var tokenRow = '';
    if (d.mcpToken) {
      var displayToken = st.showToken ? d.mcpToken : (d.mcpToken.slice(0, 12) + '••••••••••••••••' + d.mcpToken.slice(-4));
      tokenRow = '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border);">'
        + '<div>'
        + '<div style="font-size:12px;color:var(--text-muted);">Token MCP Persisten (tetap sama lintas restart Core)</div>'
        + '<div style="font-size:12.5px;font-weight:600;margin-top:2px;"><code data-mh-token>' + esc(displayToken) + '</code></div>'
        + '</div>'
        + '<div style="display:flex;gap:8px;align-items:center;">'
        + H.btn(st.showToken ? 'Sembunyikan token' : 'Tampilkan token', 'data-mh-action="toggle-token"', 'btn-ghost')
        + H.btn('Salin token', 'data-mh-action="copy-token"', 'btn-primary')
        + '</div>'
        + '</div>';
    }
    var endpointBanner = '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">'
      + '<div>'
      + '<div style="font-size:12px;color:var(--text-muted);">Endpoint MCP Damar (Streamable HTTP JSON-RPC 2.0, Core 29623)</div>'
      + '<div style="font-size:13.5px;font-weight:600;margin-top:2px;"><code>' + esc(d.endpoint) + '</code></div>'
      + '</div>'
      + '<div style="display:flex;gap:8px;align-items:center;">'
      + H.statusBadgeHtml(d.daemonAvailable ? 'READY' : 'OFFLINE', d.daemonAvailable ? 'Server MCP aktif' : 'Server MCP belum aktif')
      + H.btn('Salin endpoint', 'data-mh-action="copy-endpoint"', 'btn-ghost')
      + '</div>'
      + '</div>'
      + tokenRow;

    var html = head
      + '<div class="workspace-grid-12">'
      + H.panel('Alamat Server MCP Damar', endpointBanner, { span: 12 })
      + renderActiveWorkers(d);

    var entries = Array.isArray(d.entries) ? d.entries : [];
    entries.forEach(function (entry) {
      html += renderHarnessCard(entry);
    });

    return html + '</div>';
  }

  function findEntry(id) {
    if (!st.data || !Array.isArray(st.data.entries)) return null;
    return st.data.entries.find(function (e) { return e.id === id; }) || null;
  }

  var ACTIONS = {
    reload: function () { st.message = ''; load(true); },
    'copy-endpoint': function () { if (st.data) copyText(st.data.endpoint, 'Endpoint MCP Damar'); },
    'toggle-token': function () { st.showToken = !st.showToken; if (H) H.refresh(); },
    'copy-token': function () { if (st.data && st.data.mcpToken) copyText(st.data.mcpToken, 'Token MCP Damar'); },
    toggle: function (b) {
      var id = b.getAttribute('data-id');
      st.expandedId = st.expandedId === id ? null : id;
      if (H) H.refresh();
    },
    'copy-config': function (b) {
      var e = findEntry(b.getAttribute('data-id'));
      if (e) copyText(e.configSnippet, 'Konfigurasi ' + e.name);
    },
    'copy-cli': function (b) {
      var e = findEntry(b.getAttribute('data-id'));
      if (e && e.cliCommand) copyText(e.cliCommand, 'Perintah CLI ' + e.name);
    },
    'ack-notifs': function () {
      if (!H) return;
      H.post('/api/r9/mcp/workers/notifications/ack', {}).then(function (r) {
        st.message = r && r.ok ? 'Notifikasi worker ditandai sudah dibaca.' : 'Gagal menandai notifikasi.';
        load(true);
      });
    },
    delegate: function () {
      if (!H || st.delegating) return;
      var sid = st.delegateSessionId;
      var task = String(st.delegateTask || '').trim();
      if (!sid || !task) {
        st.message = 'Pilih sesi worker MCP dan isi tugas delegasi terlebih dahulu.';
        H.refresh();
        return;
      }
      st.delegating = true;
      H.refresh();
      H.post('/api/r9/mcp/workers/delegate', { sessionId: sid, task: task, priority: 'normal' }).then(function (r) {
        st.delegating = false;
        if (r && r.ok && r.data && r.data.available !== false) {
          st.delegateTask = '';
          st.message = 'Delegasi berhasil dimasukkan ke antrean worker MCP.';
          load(true);
        } else {
          st.message = 'Gagal mengirim delegasi: ' + ((r && (r.data && r.data.detail || r.data && r.data.reason || r.error)) || 'UNKNOWN');
          H.refresh();
        }
      }, function () {
        st.delegating = false;
        st.message = 'Gagal menghubungi Core untuk delegasi.';
        H.refresh();
      });
    },
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest && e.target.closest('[data-mh-action]');
      if (!b || !H) return;
      var fn = ACTIONS[b.getAttribute('data-mh-action')];
      if (fn) fn(b);
    });
    document.addEventListener('input', function (e) {
      var t = e.target;
      if (!t || !t.getAttribute) return;
      var f = t.getAttribute('data-mh-field');
      if (f === 'task') st.delegateTask = t.value;
    });
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.getAttribute) return;
      var f = t.getAttribute('data-mh-field');
      if (f === 'sessionId') st.delegateSessionId = t.value;
    });
  }

  var def = {
    label: 'Katalog Harness (MCP)',
    group: 'AI Infrastructure',
    icon: '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="12" cy="18" r="3"/><line x1="8.6" y1="7.5" x2="10.7" y2="15.2"/><line x1="15.4" y1="7.5" x2="13.3" y2="15.2"/>',
    render: render,
  };

  if (root.DamarControl && root.DamarControl.registerView) root.DamarControl.registerView('mcp-harnesses', def);
  if (typeof module !== 'undefined' && module.exports) module.exports = { def: def, state: st };
})(typeof window !== 'undefined' ? window : globalThis);
