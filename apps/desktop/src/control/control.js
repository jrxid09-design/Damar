// DAMAR Control, product surface bound to the R9 Core API (no fixtures, no mock approvals).
// Shell, navigation, command palette, drawer and keyboard behaviour follow the accepted CC2-M2 prototype;
// every datum comes from Core over the same loopback origin with the Owner credential the launcher put in
// the URL fragment (kept in memory only). Panels Core does not serve say so instead of showing data.
(function (root) {
  'use strict';

  // ==========================================================================
  // 1. PURE HELPERS (also exercised by tests/control-*.test.cjs under Node)
  // ==========================================================================
  var SECRET_KEY = /(secret|password|passwd|api[-_]?key|access[-_]?token|refresh[-_]?token|bearer|authorization|credential|cookie|private[-_]?key)/i;
  var SECRET_EXACT = /^(token|key|env|headers|auth)$/i;
  var SECRET_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/g;
  var REDACTED = '[REDACTED]';

  // Deep copy with secret-named fields and secret-shaped strings replaced. Numbers/booleans stay
  // (token *counts* and hasKey flags are not secrets). `known` = exact credential strings to scrub.
  function redact(value, known, depth) {
    depth = depth || 0;
    if (depth > 12) return REDACTED;
    if (typeof value === 'string') {
      var s = value;
      (known || []).forEach(function (k) { if (k && k.length >= 8) s = s.split(k).join(REDACTED); });
      return s.replace(SECRET_TEXT, REDACTED);
    }
    if (Array.isArray(value)) return value.slice(0, 500).map(function (v) { return redact(v, known, depth + 1); });
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (k) {
        var v = value[k];
        if ((SECRET_KEY.test(k) || SECRET_EXACT.test(k)) && v !== null && typeof v === 'object' && !Array.isArray(v)) {
          // A secret-named container (env map, headers, a credential descriptor): keep its shape and
          // recurse per key. Real secret values sit under secret-named leaves of their own (env var
          // names, header names, password fields) and are still scrubbed by this same rule one level
          // down; descriptor objects that carry no secrets (Mata Dewa's feed credential descriptor:
          // field names, a public signup URL, a hasKey flag) survive intact instead of being flattened
          // into a shape that crashes its consumer.
          out[k] = redact(v, known, depth + 1);
        } else if ((SECRET_KEY.test(k) || SECRET_EXACT.test(k)) && v !== null && typeof v !== 'boolean' && typeof v !== 'number') {
          out[k] = REDACTED;
        } else out[k] = redact(v, known, depth + 1);
      });
      return out;
    }
    return value;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Credentials arrive only in the fragment: #owner=<hex>&console=<hex>.
  function parseFragment(hash) {
    var out = { owner: '', console: '', view: '' };
    String(hash || '').replace(/^#/, '').split('&').forEach(function (pair) {
      var i = pair.indexOf('='); if (i < 0) return;
      var k = pair.slice(0, i), v = decodeURIComponent(pair.slice(i + 1));
      if ((k === 'owner' || k === 'console') && /^[A-Za-z0-9._~+\/=-]{16,4096}$/.test(v)) out[k] = v;
      if (k === 'view' && /^[a-z]{2,20}$/.test(v)) out.view = v;
    });
    return out;
  }

  // Core client. Every call: same origin, bearer auth, JSON envelopes {success,data}|{success:false,error}.
  // On 401 (e.g. after Core rotated to a new session), recovers fresh in-memory credentials via same-origin
  // loopback POST /api/r9/control/session-recover and retries once automatically.
  function createCore(opts) {
    var base = opts.base || '', doFetch = opts.fetch || (typeof fetch === 'function' ? fetch.bind(root) : null);
    var ownerCred = opts.owner || '', consoleCred = opts.console || '';
    var known = [ownerCred, consoleCred];
    var recovering = null;
    var TOKEN_SHAPE = /^[A-Za-z0-9._~+\/=-]{16,4096}$/;
    function syncKnown() { known = [ownerCred, consoleCred]; }
    function recoverCredentials() {
      if (opts.autoRecover === false || !doFetch) return Promise.resolve(false);
      if (recovering) return recovering;
      recovering = doFetch(base + '/api/r9/control/session-recover', {
        method: 'POST',
        headers: { accept: 'application/json', 'x-damar-control-recover': '1' },
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
      }).then(function (r) {
        if (!r.ok) return false;
        return r.text().then(function (text) {
          var j = null; try { j = JSON.parse(text); } catch (e) { j = null; }
          var d = j && j.success !== false && j.data;
          if (!d || typeof d.owner !== 'string' || !TOKEN_SHAPE.test(d.owner)) return false;
          ownerCred = d.owner;
          if (typeof d.console === 'string' && TOKEN_SHAPE.test(d.console)) consoleCred = d.console;
          syncKnown();
          if (typeof opts.onCredentialsRefreshed === 'function') {
            try { opts.onCredentialsRefreshed({ owner: ownerCred, console: consoleCred }); } catch (e) {}
          }
          return true;
        });
      }, function () { return false; }).then(function (ok) { recovering = null; return ok; });
      return recovering;
    }
    function call(method, route, body, retried) {
      var isConsole = route.indexOf('/api/v1/console/') === 0;
      // Memory-entry writes are Owner-gated at the Core front door: they carry
      // the owner credential even though the route lives under /console.
      var memoryWrite = isConsole && method !== 'GET' && /^\/api\/v1\/console\/memory\/entries(\/[0-9]+)?$/.test(route.split('?')[0]);
      var cred = isConsole && !memoryWrite ? consoleCred : ownerCred;
      if (!cred) {
        if (!retried && opts.autoRecover !== false) {
          return recoverCredentials().then(function (ok) {
            return ok ? call(method, route, body, true) : { ok: false, status: 401, error: 'OWNER_CREDENTIAL_MISSING', data: null };
          });
        }
        return Promise.resolve({ ok: false, status: 401, error: 'OWNER_CREDENTIAL_MISSING', data: null });
      }
      var headers = { accept: 'application/json', authorization: 'Bearer ' + cred };
      if (body !== undefined) headers['content-type'] = 'application/json';
      var started = Date.now();
      return doFetch(base + route, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', credentials: 'omit', redirect: 'error' })
        .then(function (r) {
          if (r.status === 401 && !retried && opts.autoRecover !== false) {
            return recoverCredentials().then(function (ok) {
              if (ok) return call(method, route, body, true);
              return r.text().then(function (text) {
                var j = null; try { j = JSON.parse(text); } catch (e) { j = null; }
                var error = j && typeof j.error === 'string' ? j.error.replace(/[^A-Za-z0-9_:. -]/g, '').slice(0, 120) : 'HTTP_401';
                return { ok: false, status: 401, error: error, data: j && j.data ? redact(j.data, known) : null, ms: Date.now() - started };
              });
            });
          }
          return r.text().then(function (text) {
            var j = null; try { j = JSON.parse(text); } catch (e) { j = null; }
            var ms = Date.now() - started;
            if (r.ok && j && j.success !== false) return { ok: true, status: r.status, data: redact(j.data === undefined ? null : j.data, known), ms: ms };
            var error = j && typeof j.error === 'string' ? j.error.replace(/[^A-Za-z0-9_:. -]/g, '').slice(0, 120) : 'HTTP_' + r.status;
            return { ok: false, status: r.status, error: error, data: j && j.data ? redact(j.data, known) : null, ms: ms };
          });
        }, function () { return { ok: false, status: 0, error: 'CORE_UNREACHABLE', data: null, ms: Date.now() - started }; });
    }
    // Server-sent events with the Owner credential. Calls onEvent per event (secrets redacted); returns an abort function.
    function stream(route, onEvent, onEnd, retried) {
      var ctl = typeof AbortController === 'function' ? new AbortController() : null;
      doFetch(base + route, { headers: { accept: 'text/event-stream', authorization: 'Bearer ' + ownerCred }, cache: 'no-store', credentials: 'omit', signal: ctl && ctl.signal })
        .then(function (r) {
          if (r.status === 401 && !retried && opts.autoRecover !== false) {
            return recoverCredentials().then(function (ok) {
              if (ok) return stream(route, onEvent, onEnd, true);
              throw Error('STREAM_UNAVAILABLE');
            });
          }
          if (!r.ok || !r.body || !r.body.getReader) throw Error('STREAM_UNAVAILABLE');
          var reader = r.body.getReader(), dec = new TextDecoder(), buf = '';
          return (function pump() {
            return reader.read().then(function (x) {
              if (x.done) return;
              buf += dec.decode(x.value, { stream: true });
              var i; while ((i = buf.indexOf('\n\n')) >= 0) {
                var block = buf.slice(0, i); buf = buf.slice(i + 2);
                var line = block.split('\n').filter(function (l) { return l.indexOf('data: ') === 0; })[0];
                if (line) { try { onEvent(redact(JSON.parse(line.slice(6)), known)); } catch (e) {} }
              }
              return pump();
            });
          })();
        }).then(function () { if (onEnd) onEnd(null); }, function (e) { if (onEnd) onEnd(e); });
      return function () { if (ctl) ctl.abort(); };
    }
    return { get: function (route) { return call('GET', route); }, post: function (route, body) { return call('POST', route, body || {}); }, patch: function (route, body) { return call('PATCH', route, body || {}); }, del: function (route) { return call('DELETE', route); }, stream: stream };
  }

  // Human text for a failed Core mutation (error code is Core's, never invented).
  // Interface language: Core setting cli.language (shared by the CLI and Control). Indonesian is the product default.
  var LANG = 'id';
  var ID = {
    'Workspace': 'Ruang kerja', 'Summary': 'Ringkasan', 'Damar Mind': 'Pikiran Damar', 'Damar Organs': 'Organ Damar', 'Models & Providers': 'Model dan Provider', 'Tools & Capabilities': 'Kemampuan', 'System': 'Sistem', 'Security': 'Keamanan', 'Overview': 'Ikhtisar', 'Sessions': 'Sesi', 'Usage': 'Pemakaian', 'Automations': 'Otomasi', 'AI Infrastructure': 'Infrastruktur AI',
    'Capabilities Hub': 'Pusat Kapabilitas', 'Models': 'Model', 'Providers': 'Provider', 'Skills': 'Skill', 'Plugins': 'Plugin', 'MCP Servers': 'Server MCP',
    'DAMAR Intelligence': 'Kecerdasan DAMAR', 'Memory & Continuity': 'Memori & Kontinuitas', 'Development': 'Pengembangan', 'Runtime': 'Runtime', 'Logs': 'Log',
    'Diagnostics': 'Diagnostik', 'Administration': 'Administrasi', 'Security & Governance': 'Keamanan & Tata Kelola', 'Settings': 'Pengaturan', 'Damar CLI': 'Damar CLI',
    'Manage intelligence, runtime operations, tools and system governance.': 'Kelola kecerdasan, operasi runtime, tool, dan tata kelola sistem.',
    'View Sessions': 'Lihat Sesi', 'Pandawa Runs': 'Run Pandawa', 'Runtime State': 'Status Runtime', 'Outstanding Work': 'Pekerjaan Berjalan', 'Active Provider': 'Provider Aktif',
    'Session Tokens': 'Token Sesi', 'Capabilities': 'Kapabilitas', 'Recent Pandawa Runs': 'Run Pandawa Terbaru', 'Provider Budget': 'Anggaran Provider', 'Budget': 'Anggaran',
    'From Core run ledger': 'Dari ledger run Core', 'Inspect Runtime →': 'Periksa Runtime →', 'Lifecycle:': 'Siklus hidup:', 'Active provider:': 'Provider aktif:',
    'Live inference:': 'Inferensi live:', 'Emergency stop:': 'Henti darurat:', 'Session Ledger': 'Ledger Sesi', 'Title': 'Judul', 'Session': 'Sesi', 'Model': 'Model', 'State': 'Status',
    'Tokens': 'Token', 'Updated': 'Diperbarui', 'Inspect': 'Periksa', 'Per-session usage': 'Pemakaian per sesi', 'Load receipts': 'Muat bukti', 'Status': 'Status', 'Cost': 'Biaya',
    'Tools': 'Tool', 'Agents': 'Agen', 'Catalog': 'Katalog', 'Activate': 'Aktifkan', 'Connect…': 'Hubungkan…', 'Revoke': 'Cabut', 'Grant…': 'Beri grant…', 'Revoke grant…': 'Cabut grant…',
    'Model Grant (live dispatch authority)': 'Model Grant (otoritas inferensi live)', 'View Model Catalog →': 'Lihat Katalog Model →', 'Provider id': 'ID provider', 'Kind': 'Jenis',
    'Endpoint': 'Endpoint', 'Configured': 'Dikonfigurasi', 'Key stored': 'Kunci tersimpan', 'Dispatch': 'Dispatch', 'Image input': 'Input gambar', 'Configuration version': 'Versi konfigurasi',
    'Effective': 'Berlaku', 'Revision': 'Revisi', 'Grant': 'Grant', 'Limits': 'Batas', 'Scope': 'Cakupan', '+ Delegate Run': '+ Delegasikan Run', 'Pandawa Agent Registry': 'Registri Agen Pandawa',
    'Run Ledger': 'Ledger Run', 'Agent': 'Agen', 'Role': 'Peran', 'Availability': 'Ketersediaan', 'Active runs': 'Run aktif', 'Completed': 'Selesai', 'Run': 'Run', 'Worker': 'Worker',
    'Provider / model': 'Provider / model', 'Attempts': 'Percobaan', 'Result': 'Hasil', 'Cancel': 'Batal', 'Confirm': 'Konfirmasi', 'Not available in this release': 'Belum tersedia di rilis ini',
    'Available in v1.1': 'Belum tersedia', 'Core Memory Store': 'Penyimpanan Memori Core', 'Project Memory': 'Memori Proyek', 'List': 'Daftar', 'Add note…': 'Tambah catatan…', 'Forget': 'Lupakan',
    'Checkpoints (undo / redo)': 'Checkpoint (undo / redo)', 'Launch': 'Jalankan', 'CLI Sessions': 'Sesi CLI', 'Lifecycle': 'Siklus hidup', 'Host': 'Host', 'Sandbox Boundary': 'Batas Sandbox',
    'Re-run checks': 'Jalankan ulang', 'Core route checks': 'Pemeriksaan rute Core', 'Safety': 'Keselamatan', 'Permissions': 'Izin', 'Core Settings': 'Pengaturan Core',
    'Load settings from Core': 'Muat pengaturan dari Core', 'Agent Permissions': 'Izin Agen', 'Autonomy profile': 'Profil otonomi', 'Skill routing': 'Routing skill', 'Save…': 'Simpan…',
    'Workspace Access': 'Akses Ruang Kerja', 'Extra folders': 'Folder tambahan', 'Allowed extra folders (one absolute path per line, max 8)': 'Folder tambahan yang diizinkan (satu path absolut per baris, maks 8)', 'Core validates each folder: absolute, existing, not protected, not a drive root.': 'Core memeriksa setiap folder: absolut, ada, tidak dilindungi, bukan akar drive.', 'Idle Presence & Notch': 'Idle Presence & Notch', 'Reduced motion': 'Kurangi animasi',
    'Notification privacy': 'Privasi notifikasi', 'Display': 'Layar', 'Position': 'Posisi', 'Microphone / voice (opt-in)': 'Mikrofon / suara (opsional)', 'Save presence…': 'Simpan presence…',
    'Theme': 'Tema', 'Banner': 'Banner', 'Interface language (CLI & Control)': 'Bahasa antarmuka (CLI & Control)', 'HUD dock': 'Posisi HUD', 'Save CLI settings…': 'Simpan pengaturan CLI…',
    'Last provider / model': 'Provider / model terakhir', 'Source': 'Sumber', 'Mobile': 'Mobile', 'Providers & Models': 'Provider & Model', 'Providers →': 'Provider →', 'Models →': 'Model →',
    'Project Plugins': 'Plugin Proyek', 'Trusted': 'Dipercaya', 'Get started': 'Mulai', 'Hide': 'Sembunyikan', 'Connect a model provider': 'Hubungkan provider model',
    'Allow models (grant *)': 'Izinkan model (grant *)', 'Start the DAMAR CLI': 'Jalankan DAMAR CLI', 'Done': 'Selesai', 'Next': 'Berikutnya',
    'Owner action': 'Aksi Owner', 'Sent to DAMAR Core': 'Dikirim ke DAMAR Core', 'Skip to main content': 'Lewati ke konten utama', 'New Run': 'Run Baru',
    'Search capabilities, models, tools, or jump to view...': 'Cari kapabilitas, model, tool, atau buka tampilan...', 'Idle Presence Surface': 'Permukaan Idle Presence',
    'Core Host': 'Host Core', 'Owner credential required': 'Kredensial Owner diperlukan', 'Nothing reported by Core.': 'Tidak ada data dari Core.',
    'accepted by Core': 'diterima Core', 'Discussions': 'Diskusi', 'Discussion': 'Diskusi', 'Projects': 'Project', 'Project': 'Project', 'Projects born from Pandawa Council discussions, approved by the Owner.': 'Project yang lahir dari diskusi Pandawa Council, disetujui oleh Owner.', 'No projects yet. Approved Council projects will appear here.': 'Belum ada project. Project Council yang disetujui akan tampil di sini.', '+ New discussion': '+ Diskusi baru', 'New discussion': 'Diskusi baru', 'Team debates run as a sequential chain: each member answers the previous speaker, short and sharp, until they converge or DAMAR rules a deadlock and closes with a decision. Delegations run in parallel.': 'Debat tim berjalan sebagai rantai berurutan: tiap anggota menjawab pembicara sebelumnya, singkat dan tajam, sampai mereka konvergen atau DAMAR memutuskan buntu dan menutup dengan keputusan. Delegasi berjalan paralel.', 'No provider calls yet.': 'Belum ada panggilan provider.', 'Interjection': 'Selaan', '(active)': '(aktif)', 'Open': 'Buka', 'Topic': 'Topik', 'Mode': 'Mode', 'Round': 'Ronde', 'round': 'ronde',
    'Team': 'Tim', 'Member': 'Anggota', 'Calls': 'Panggilan', 'In': 'Masuk', 'Out': 'Keluar', 'Send': 'Kirim', 'Stop': 'Hentikan', 'Per-member usage': 'Pemakaian per anggota', 'Transcript': 'Transkrip',
    'You (interjection)': 'Anda (sela)', 'did not reply': 'tidak menjawab', 'synthesis (Decision / Rationale / Dissent)': 'sintesis (Keputusan / Alasan / Perbedaan pendapat)',
    'Open a discussion to follow it live.': 'Buka diskusi untuk mengikutinya secara langsung.', 'Add your view to the discussion…': 'Tambahkan pendapat Anda…',
    'Started in a CLI window: interject or stop it there.': 'Dimulai di jendela CLI: sela atau hentikan dari sana.', 'No discussions yet. Start one here, or with /discuss in the CLI.': 'Belum ada diskusi. Mulai di sini, atau dengan /discuss di CLI.',
    'Cycle': 'Siklus', 'Turn': 'Giliran', 'Cycle / Turn': 'Siklus / Giliran', 'Extend discussion': 'Lanjutkan diskusi', 'Discussion continued by the Owner': 'Diskusi dilanjutkan oleh Owner',
    'Reopens the debate chain from the last decision.': 'Membuka lagi rantai debat dari keputusan terakhir.', 'Members (debate)': 'Anggota (debat)', "DAMAR's decision": 'Keputusan DAMAR',
    'The debate chain resumes from the full transcript, including DAMAR\'s decision. Members answer it turn by turn until they converge or DAMAR rules a deadlock.': 'Rantai debat berlanjut dari transkrip penuh, termasuk keputusan DAMAR. Anggota menjawabnya giliran demi giliran sampai konvergen atau DAMAR memutuskan buntu.',
    'Debate cycle safety limit (1-100)': 'Batas pengaman siklus debat (1-100)', 'Inherit the main model': 'Warisi model utama', 'Save Pandawa models…': 'Simpan model Pandawa…',
    'Your name (greeting, optional)': 'Nama Anda (sapaan, opsional)', 'How DAMAR addresses you (optional)': 'Sapaan DAMAR untuk Anda (opsional)', 'Memory & Context': 'Memori & Konteks', 'Long-term memory': 'Memori jangka panjang', 'Ask before remembering': 'Tanya sebelum mengingat',
    'Keep memories (days, 0 = forever)': 'Simpan memori (hari, 0 = selamanya)', 'Memory in context (chars, 500-20000)': 'Memori dalam konteks (karakter, 500-20000)', 'Conversation turns kept (0-50)': 'Giliran percakapan disimpan (0-50)',
    'Conversation chars kept (2000-400000)': 'Karakter percakapan disimpan (2000-400000)', 'Core mind block': 'Blok mind Core', 'Export memory…': 'Ekspor memori…', 'Clear workspace memory…': 'Hapus memori ruang kerja…',
    'Save memory settings…': 'Simpan pengaturan memori…', 'Pandawa Team': 'Tim Pandawa', 'Active provider': 'Provider aktif', "DAMAR's model": 'Model DAMAR', 'Discussion rounds (1-10)': 'Ronde diskusi (1-10)',
    'Token budget per discussion (1000-2000000)': 'Anggaran token per diskusi (1000-2000000)', 'Save team…': 'Simpan tim…', 'Time limit per member reply (seconds, 30-1800)': 'Batas waktu jawaban anggota (detik, 30-1800)', 'Usage by Pandawa member': 'Pemakaian per anggota Pandawa',
    'Operations': 'Operasi', 'Conversation': 'Percakapan', 'User': 'Pengguna', 'Unavailable': 'Tidak tersedia', 'None.': 'Tidak ada.',
    'No conversation recorded for this session.': 'Belum ada percakapan tercatat untuk sesi ini.',
    'Tokens used': 'Token terpakai', 'Blocked': 'Diblokir', 'Yes': 'Ya', 'No': 'Tidak', 'Usage reporting': 'Pelaporan pemakaian', 'Recorded by Core': 'Tercatat di Core',
    'Runaway guard, total tokens': 'Pengaman lonjakan, total token', 'Runaway guard, per request': 'Pengaman lonjakan, per permintaan', 'Runaway guard, requests': 'Pengaman lonjakan, jumlah permintaan',
    'Restart Core…': 'Mulai ulang Core…', 'Restart Core': 'Mulai ulang Core', 'Reason': 'Alasan', 'Restart attempts': 'Percobaan mulai ulang', 'Active turns': 'Giliran aktif',
    'Pending permissions': 'Izin menunggu', 'Active Pandawa runs': 'Run Pandawa aktif', 'Queued Pandawa runs': 'Run Pandawa antre', 'Active jobs': 'Tugas aktif',
    'Job state available': 'Status tugas tersedia', 'Restart limit': 'Batas mulai ulang', 'Core uptime': 'Uptime Core', 'AI platform': 'Platform AI', 'Memory': 'Memori',
    'Core restarts under its supervisor. The restart rotates this tab\'s session credential, so this tab stops working once Core is back: reopen DAMAR Control from Presence or the damar control command. Core refuses the restart while turns, permissions, runs or jobs are outstanding.': 'Core mulai ulang di bawah supervisornya. Mulai ulang mengganti kredensial sesi tab ini, jadi tab ini berhenti bekerja begitu Core kembali: buka lagi DAMAR Control dari Presence atau perintah damar control. Core menolak mulai ulang selama masih ada giliran, izin, run, atau tugas yang berjalan.',
    'Core lifecycle and enforced sandbox boundary. Restart is an Owner action: Core refuses while work is outstanding.': 'Siklus hidup Core dan batas sandbox yang ditegakkan. Mulai ulang adalah aksi Owner: Core menolak selama masih ada pekerjaan berjalan.',
    'Token usage from Core durable receipts per session. Cost is shown only when Core has rate provenance.': 'Pemakaian token dari bukti persisten Core per sesi. Biaya hanya tampil bila Core punya asal-usul tarif.',
    'CLI and Control sessions recorded by Core (append-only ledger). Open a session to inspect its conversation, operations and usage.': 'Sesi CLI dan Control yang dicatat Core (ledger append-only). Buka sesi untuk memeriksa percakapan, operasi, dan pemakaiannya.',
    'Project memory export / clear uses the workspace folder from Memory & Continuity.': 'Ekspor / hapus memori proyek memakai folder ruang kerja dari Memori & Kontinuitas.',
    'In / Out tokens': 'Token masuk / keluar', 'Receipts': 'Bukti', 'Command': 'Perintah', 'No sessions recorded.': 'Belum ada sesi tercatat.',
    "Load a session's receipts to see which Pandawa member used how many tokens.": 'Muat bukti sebuah sesi untuk melihat pemakaian token tiap anggota Pandawa.',
    'Settings are read and written through an Owner Control session on Core.': 'Pengaturan dibaca dan ditulis lewat sesi Owner Control di Core.',
    'Persistent Core settings (Owner). Changes take effect for every session on this Core profile.': 'Pengaturan Core persisten (Owner). Perubahan berlaku untuk semua sesi pada profil Core ini.',
    'Tools, plugins, agents and MCP servers registered in DAMAR Core (read-only console routes; secrets redacted).': 'Tool, plugin, agen, dan server MCP yang terdaftar di DAMAR Core (rute konsol hanya-baca; rahasia disamarkan).',
    'Models each provider offers (metadata only). Activating a model is an Owner action Core validates against the current configuration version.': 'Model yang ditawarkan tiap provider (metadata saja). Mengaktifkan model adalah aksi Owner yang divalidasi Core terhadap versi konfigurasi saat ini.',
    'Provider configuration as reported by Core. Keys are write-only: Control can send a key to Core but never reads one back.': 'Konfigurasi provider sebagaimana dilaporkan Core. Key bersifat tulis-saja: Control bisa mengirim key ke Core tetapi tidak pernah membacanya kembali.',
    'Team debates and delegations run by Core: each round, the model each member used, DAMAR\'s decision and per-member token usage.': 'Debat tim dan delegasi yang dijalankan Core: tiap ronde, model yang dipakai tiap anggota, keputusan DAMAR, dan pemakaian token per anggota.',
    'Owner-approved runs through Core agentHub. Cancel stops queued runs; a running provider call finishes and its result is discarded.': 'Run yang disetujui Owner lewat agentHub Core. Batal menghentikan run yang antre; panggilan provider yang sedang berjalan selesai dan hasilnya dibuang.',
    'Core memory statistics, Owner-approved project memory per workspace, and per-session undo/redo checkpoints.': 'Statistik memori Core, memori proyek per ruang kerja yang disetujui Owner, dan checkpoint undo/redo per sesi.',
    'The CLI is a terminal surface on the same Core. Control lists its sessions; it does not emulate a terminal.': 'CLI adalah permukaan terminal pada Core yang sama. Control mendaftar sesinya; Control tidak mengemulasi terminal.',
    'Measured from this browser: status and latency of every Core read Control uses.': 'Diukur dari browser ini: status dan latensi setiap pembacaan Core yang dipakai Control.',
    'Safety state, agent permission profile and authority boundaries as Core enforces them.': 'Keadaan keselamatan, profil izin agen, dan batas otoritas sebagaimana ditegakkan Core.',
    'Pandawa Multi-Agent System': 'Sistem Multi-Agen Pandawa', 'Delegate Pandawa run': 'Delegasikan run Pandawa', '+ Delegate Run': '+ Delegasikan Run',
    'Remove an added model (optional)': 'Hapus model tambahan (opsional)', 'Remove an alias (optional)': 'Hapus alias (opsional)',
    'Go to': 'Buka', 'Refresh from Core': 'Segarkan dari Core', 'No matching commands.': 'Tidak ada perintah yang cocok.', 'Action': 'Aksi', 'Help': 'Bantuan',
    'Activate provider': 'Aktifkan provider', 'Activate model': 'Aktifkan model', 'Revoke provider': 'Cabut provider', 'Connect provider': 'Hubungkan provider',
    'Grant live model': 'Beri grant model live', 'Revoke model grant': 'Cabut grant model', 'Add provider': 'Tambah provider', 'Import keys': 'Impor key',
    'Test model': 'Uji model', 'Key rotation': 'Rotasi key', 'Connection limits': 'Batas koneksi', 'New combo': 'Combo baru', 'Create gateway key': 'Buat key gateway',
    'Remove provider': 'Hapus provider', 'Cancel Pandawa run': 'Batalkan run Pandawa', 'Save Core settings': 'Simpan pengaturan Core', 'Save CLI settings': 'Simpan pengaturan CLI', 'Routing': 'Routing',
    'Make %s the active provider in Core?': 'Jadikan %s provider aktif di Core?', 'Activate %s on %s?': 'Aktifkan %s di %s?',
    'Remove the stored configuration and key for %s in Core?': 'Hapus konfigurasi dan key tersimpan untuk %s di Core?',
    'Remove the connection %s and its remembered key from Core?': 'Hapus koneksi %s dan key yang diingatnya dari Core?',
    'Request cancellation of %s? A running provider call finishes; its result is discarded.': 'Minta pembatalan %s? Panggilan provider yang sedang berjalan akan selesai; hasilnya dibuang.',
    'Set autonomy %s, skill routing %s?': 'Atur otonomi %s, routing skill %s?',
    'Emergency stop': 'Henti darurat', 'Engaged': 'Aktif', 'Policy enforcement': 'Penegakan kebijakan', 'Pending permission requests': 'Permintaan izin menunggu',
    'Agent autonomy profile': 'Profil otonomi agen', 'Live model grant': 'Grant model live', 'Approvals': 'Persetujuan',
    'Memories': 'Memori', 'Entities': 'Entitas', 'Documents': 'Dokumen', 'Embeddings': 'Embedding', 'Note': 'Catatan', 'Added': 'Ditambahkan',
    'Workspace folder (absolute path)': 'Folder ruang kerja (path absolut)', 'No project memory for this workspace.': 'Belum ada memori proyek untuk ruang kerja ini.',
    'Search': 'Cari', 'Search memory content...': 'Cari isi memori...', 'Type': 'Jenis', 'Content': 'Isi', 'Edit': 'Ubah', 'Delete': 'Hapus',
    'Add memory…': 'Tambah memori…', 'Edit memory…': 'Ubah memori…', 'Delete memory': 'Hapus memori',
    'Delete this memory from Core?': 'Hapus memori ini dari Core?', 'No memory entries.': 'Belum ada entri memori.', 'Core memory entries': 'Entri memori Core',
    'No sessions.': 'Tidak ada sesi.', 'held by a CLI window': 'dipegang jendela CLI', 'Attach & list': 'Ambil & daftar', 'Refresh': 'Segarkan', 'Undo…': 'Urungkan…', 'Redo…': 'Ulangi…',
    'Resume a session': 'Lanjutkan sesi', 'Core endpoint': 'Endpoint Core', 'Attached': 'Terhubung', 'Messages': 'Pesan', 'Sub-agent runs': 'Run sub-agen',
    'Read': 'Baca', 'Route': 'Rute', 'Latency': 'Latensi',
    "Load a session's receipts to see which Pandawa member used how many tokens.": 'Muat bukti sesi untuk melihat token yang dipakai tiap anggota Pandawa.', 'Help & Support': 'Bantuan & Dukungan', 'Report a problem': 'Laporkan masalah', 'License': 'Lisensi',
    'Questions and ideas': 'Pertanyaan dan ide', 'DAMAR is free and open source.': 'DAMAR gratis dan open source.', 'Core enforces Owner authority; nothing changes until Core accepts.': 'Core menegakkan otoritas Owner; tidak ada yang berubah sebelum Core menerima.'
  };
  Object.assign(ID, {
    'Loading from Core:': 'Memuat dari Core:', 'Live DAMAR Core': 'Core DAMAR aktif', 'same origin': 'asal yang sama',
    'no model': 'tanpa model', 'AUTHORIZED': 'DIIZINKAN', 'NOT AUTHORIZED': 'TIDAK DIIZINKAN', 'ENGAGED': 'AKTIF', 'OFF': 'NONAKTIF',
    'queued': 'antre', 'queued (last 32 shown)': 'antre (32 terakhir ditampilkan)', 'active': 'aktif',
    'cancel requested': 'pembatalan diminta', 'Ledger disclosure': 'Kondisi ledger', 'Corrupt lines:': 'Baris rusak:',
    'Torn tail:': 'Baris akhir terpotong:', 'none': 'tidak ada', 'yes': 'ya', 'no': 'tidak', 'unknown': 'tidak diketahui',
    '(incomplete)': '(belum lengkap)', 'sessions': 'sesi', 'Report a problem (GitHub Issues)': 'Laporkan masalah (GitHub Issues)',
    'Ask a question (GitHub Discussions)': 'Ajukan pertanyaan (GitHub Discussions)',
    'auto': 'otomatis', 'off': 'nonaktif', 'never': 'belum pernah',
    'Voice pitch (semitones, -12 to +12)': 'Nada suara (semiton, -12 hingga +12)', 'Voice style': 'Gaya suara', 'Supertonic voice preset': 'Preset suara Supertonic', 'supertonic-M1': 'M1', 'supertonic-M2': 'M2', 'supertonic-M3': 'M3', 'supertonic-M4': 'M4', 'supertonic-M5': 'M5',
    'Jarvis pitch offset (semitones, -6 to 0)': 'Perubahan nada Jarvis (semiton, -6 hingga 0)',
    'Jarvis ring modulator (Hz, 5-120)': 'Modulator cincin Jarvis (Hz, 5 hingga 120)',
    'Jarvis ring depth (0-0.9)': 'Kedalaman modulasi Jarvis (0 hingga 0,9)',
    'Jarvis reverb wet (0-0.5)': 'Reverb Jarvis (0 hingga 0,5)',
    'Jarvis reverb decay (ms, 40-400)': 'Durasi reverb Jarvis (ms, 40 hingga 400)',
    'Jarvis EQ low shelf (dB, -6 to 6)': 'EQ frekuensi rendah Jarvis (dB, -6 hingga 6)',
    'Jarvis EQ presence (dB, -6 to 6)': 'EQ kejelasan Jarvis (dB, -6 hingga 6)',
    'Jarvis EQ high shelf (dB, -6 to 6)': 'EQ frekuensi tinggi Jarvis (dB, -6 hingga 6)',
    'Pitch and the Jarvis robot preset are post-processing on the local Supertonic output; Indonesian synthesis is unchanged.': 'Nada dan preset robot Jarvis diterapkan setelah keluaran Supertonic lokal. Sintesis Bahasa Indonesia tetap sama.',
    'Primary Navigation': 'Navigasi utama', 'DAMAR Control Center': 'Pusat Kontrol DAMAR', 'Toggle Sidebar (Ctrl+B)': 'Tampilkan atau sembunyikan bilah samping (Ctrl+B)',
    'Collapse Sidebar': 'Sembunyikan bilah samping', 'Views': 'Tampilan', 'Open command palette': 'Buka palet perintah',
    'Search views and actions (Ctrl + K)': 'Cari tampilan dan aksi (Ctrl + K)', 'Open runtime status': 'Buka status runtime',
    'Live DAMAR Core lifecycle state': 'Status siklus hidup Core DAMAR', 'Owner session': 'Sesi Owner',
    'Delegate a Pandawa run through Core': 'Delegasikan run Pandawa melalui Core', 'Pending permissions reported by Core': 'Izin tertunda yang dilaporkan Core',
    'Open settings': 'Buka pengaturan', 'Command Palette': 'Palet Perintah', 'Search commands and modules': 'Cari perintah dan modul',
    'Type a view or action name...': 'Ketik nama tampilan atau aksi...', 'Close command palette': 'Tutup palet perintah',
    'Close dialog': 'Tutup dialog', 'Inspector Drawer': 'Panel pemeriksaan', 'Detail View': 'Tampilan detail', 'Close inspector drawer': 'Tutup panel pemeriksaan',
    'Idle Presence is a separate desktop surface': 'Idle Presence adalah tampilan desktop terpisah', 'Open navigation menu': 'Buka menu navigasi', 'Breadcrumb': 'Jejak navigasi',
    'normal': 'biasa', 'jarvis': 'Jarvis', 'enabled': 'aktif', 'disabled': 'nonaktif', 'system': 'sistem', 'on': 'aktif',
    'CONNECTING': 'MENGHUBUNGKAN', 'READY': 'SIAP', 'RUNNING': 'BERJALAN', 'IDLE': 'SIAGA', 'UNREACHABLE': 'TIDAK TERJANGKAU',
    'UNAUTHORIZED': 'TANPA IZIN', 'WARN': 'PERINGATAN', 'CLOSED': 'DITUTUP', 'ATTACHED': 'TERHUBUNG', 'OUTCOME_UNKNOWN': 'HASIL BELUM PASTI',
    'Control Center': 'Pusat Kontrol', 'Updated': 'Diperbarui', 'turns': 'giliran', 'runs': 'run', 'jobs': 'tugas',
    'Pandawa runs': 'Run Pandawa', 'offline': 'luring', 'lifecycle': 'siklus hidup', 'provider': 'provider', 'tools': 'tool', 'context': 'konteks',
    'Core receipts': 'Bukti Core', 'cost unavailable': 'biaya belum tersedia', 'tools registered in Core': 'tool terdaftar di Core'
  });
  // Provider connections, router-grade keys/combos and the DAMAR gateway (provider work). Existing entries win.
  (function (add) { Object.keys(add).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(ID, k)) ID[k] = add[k]; }); })({
      "+ Add provider…": "+ Tambah provider…",
      "Add provider": "Tambah provider",
      "Connect a provider": "Hubungkan provider",
      "Connect a provider…": "Hubungkan provider…",
      "No provider is connected. Add any OpenAI-compatible endpoint: OpenAI, OpenRouter, Groq, Ollama, LM Studio, your own router, …": "Belum ada provider yang terhubung. Tambahkan endpoint OpenAI-compatible apa pun: OpenAI, OpenRouter, Groq, Ollama, LM Studio, router Anda sendiri, …",
      "Model grant": "Model grant",
      "Forget key": "Lupakan key",
      "Remove": "Hapus",
      "Remove provider": "Hapus provider",
      "Grants": "Grant",
      "Start from": "Mulai dari",
      "Connection id (lowercase letters, digits, -)": "Id koneksi (huruf kecil, angka, -)",
      "Name": "Nama",
      "Endpoint (https://…, or http://127.0.0.1:<port>/v1 on this computer)": "Endpoint (https://…, atau http://127.0.0.1:<port>/v1 di komputer ini)",
      "API key (sent to Core once; never shown again)": "API key (dikirim ke Core sekali; tidak pernah ditampilkan lagi)",
      "Remember key on this PC (Windows DPAPI)": "Ingat key di PC ini (Windows DPAPI)",
      "Allow all models for this connection (30 days)": "Izinkan semua model untuk koneksi ini (30 hari)",
      "Core checks the endpoint (/models) before saving. Allowing all models authorizes live inference on this connection.": "Core memeriksa endpoint (/models) sebelum menyimpan. Mengizinkan semua model mengotorisasi inferensi live pada koneksi ini.",
      "Key rotation": "Rotasi key",
      "Models added / aliases": "Model tambahan / alias",
      "Key": "Key",
      "Last OK": "Terakhir OK",
      "Last error": "Error terakhir",
      "No keys yet.": "Belum ada key.",
      "Import keys…": "Impor key…",
      "Import keys": "Impor key",
      "Test all keys": "Uji semua key",
      "Test model… (spends tokens)": "Uji model… (memakai token)",
      "Rotation…": "Rotasi…",
      "Catalog…": "Katalog…",
      "Test": "Uji",
      "Enable": "Aktifkan",
      "Disable": "Nonaktifkan",
      "Delete": "Hapus",
      "cooldown until": "jeda hingga",
      "ok": "ok",
      "cooldown": "jeda",
      "error": "error",
      "untested": "belum diuji",
      "disabled": "nonaktif",
      "round-robin": "bergiliran (round-robin)",
      "fill-first": "isi dulu (prioritas)",
      "lru": "paling lama tidak dipakai (LRU)",
      "fallback": "cadangan berurutan (fallback)",
      "Combos (virtual models with fallback)": "Combo (model virtual dengan cadangan)",
      "Combo": "Combo",
      "Targets": "Target",
      "Available": "Tersedia",
      "granted": "diizinkan",
      "no granted target": "tidak ada target yang diizinkan",
      "No combos yet.": "Belum ada combo.",
      "New combo…": "Combo baru…",
      "New combo": "Combo baru",
      "Delete combo": "Hapus combo",
      "Routing…": "Routing…",
      "Routing": "Routing",
      "Cooldown after a failed key": "Jeda setelah key gagal",
      "Combos, routing and gateway": "Combo, routing dan gateway",
      "DAMAR Gateway (OpenAI-compatible /v1)": "Gateway DAMAR (OpenAI-compatible /v1)",
      "listening on": "mendengarkan di",
      "off": "mati",
      "Bind": "Alamat",
      "LAN (all interfaces)": "LAN (semua antarmuka)",
      "this computer only": "hanya komputer ini",
      "Base URL": "Base URL",
      "Prefix": "Awalan",
      "Usage": "Pemakaian",
      "No gateway keys yet.": "Belum ada key gateway.",
      "Gateway settings…": "Pengaturan gateway…",
      "Gateway settings": "Pengaturan gateway",
      "Create key…": "Buat key…",
      "Create gateway key": "Buat key gateway",
      "Revoke gateway key": "Cabut key gateway",
      "Any OpenAI client": "Klien OpenAI apa pun",
      "Gateway on": "Gateway aktif",
      "Listen on": "Dengarkan di",
      "Port": "Port",
      "Enable key": "Aktifkan key",
      "Disable key": "Nonaktifkan key",
      "Delete key": "Hapus key",
      "Enable this key for rotation?": "Aktifkan key ini untuk rotasi?",
      "Take this key out of rotation?": "Keluarkan key ini dari rotasi?",
      "Delete this key from Core and from secure storage?": "Hapus key ini dari Core dan penyimpanan aman?",
      "Key test (/models, no tokens)": "Uji key (/models, tanpa token)",
      "All keys (/models, no tokens)": "Semua key (/models, tanpa token)",
      "Test model": "Uji model",
      "Model test": "Uji model",
      "Model catalog": "Katalog model",
      "Model": "Model",
      "Result": "Hasil",
      "Latency": "Latensi",
      "Tokens": "Token",
      "Error": "Error",
      "none (metadata only)": "tidak ada (hanya metadata)",
      "Copy this key now": "Salin key ini sekarang",
      "This is the only time DAMAR shows this key. Core keeps only a hash.": "Ini satu-satunya kali DAMAR menampilkan key ini. Core hanya menyimpan hash-nya.",
      "Clients using this key stop working immediately.": "Klien yang memakai key ini langsung berhenti bekerja.",
      "API keys, one per line (duplicates are skipped; keys are never shown again)": "API key, satu per baris (duplikat dilewati; key tidak pernah ditampilkan lagi)",
      "Core stores each key with Windows DPAPI for this user and shows only its last 4 characters.": "Core menyimpan setiap key dengan Windows DPAPI untuk pengguna ini dan hanya menampilkan 4 karakter terakhirnya.",
      "Spends tokens: one tiny completion (max 8 output tokens), metered and covered by the model grant.": "Memakai token: satu completion kecil (maks 8 token keluaran), tercatat di meter dan dicakup model grant.",
      "round-robin: spread requests; fill-first: use keys in order (priority); lru: least recently used first. Failing keys cool down automatically.": "round-robin: sebar permintaan; fill-first: pakai key berurutan (prioritas); lru: yang paling lama tidak dipakai dulu. Key yang gagal otomatis dijeda.",
      "Add a model id (optional)": "Tambah id model (opsional)",
      "Alias name (optional)": "Nama alias (opsional)",
      "Alias points to model": "Alias menunjuk ke model",
      "Combo name (used as the model id)": "Nama combo (dipakai sebagai id model)",
      "Targets in order, one per line: connection model": "Target berurutan, satu per baris: koneksi model",
      "A combo tries its targets in order and falls back on errors. Each target still needs its connection’s model grant.": "Combo mencoba target berurutan dan beralih saat error. Setiap target tetap memerlukan model grant koneksinya.",
      "First cooldown after a failure (seconds)": "Jeda pertama setelah gagal (detik)",
      "Maximum cooldown (seconds)": "Jeda maksimum (detik)",
      "Warning: LAN mode lets other devices on your network use this gateway with a DAMAR gateway key. Keep it on “this computer only” unless you need it.": "Peringatan: mode LAN membuat perangkat lain di jaringan Anda dapat memakai gateway ini dengan key gateway DAMAR. Biarkan “hanya komputer ini” kecuali Anda membutuhkannya.",
      "Label (e.g. opencode, hermes)": "Label (mis. opencode, hermes)",
      "Allowed models and combos (comma separated, * = all)": "Model dan combo yang diizinkan (pisahkan koma, * = semua)",
      "Optional limits: requests, total tokens (blank = none)": "Batas opsional: permintaan, total token (kosong = tanpa batas)",
      "The key is shown once. Clients use it as their OpenAI API key with the gateway base URL.": "Key ditampilkan sekali. Klien memakainya sebagai OpenAI API key bersama base URL gateway."
  });
  // Provider router phase 3 strings (provider work). Existing entries win.
  (function (add) { Object.keys(add).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(ID, k)) ID[k] = add[k]; }); })({
      "Injected-token allowance": "Jatah token tersisip",
      "Max parallel requests": "Maks permintaan paralel",
      "Limits…": "Batas…",
      "Connection limits": "Batas koneksi",
      "Max parallel requests (more wait in a queue)": "Maks permintaan paralel (sisanya mengantre)",
      "Usage meter": "Meter pemakaian",
      "In flight": "Sedang berjalan",
      "reserved": "dicadangkan",
      "Total tokens": "Total token",
      "Estimated (model reports no usage)": "Perkiraan (model tidak melaporkan pemakaian)",
      "Uncertain (usage lost; charged upper bound)": "Tidak pasti (pemakaian hilang; dibebankan batas atas)",
      "Over the input bound": "Melebihi batas input",
      "Models without usage reports": "Model tanpa laporan pemakaian",
      "When": "Kapan",
      "Provider / model": "Provider / model",
      "Charged": "Dibebankan",
      "No uncertain requests.": "Tidak ada permintaan tidak pasti.",
      "The provider added hidden prompt tokens beyond the current allowance.": "Provider menambahkan token prompt tersembunyi melebihi jatah saat ini.",
      "Prompt tokens": "Token prompt",
      "bound": "batas",
      "allowance": "jatah",
      "Apply suggested allowance…": "Terapkan jatah yang disarankan…",
      "Apply suggested allowance": "Terapkan jatah yang disarankan",
      "Set the injected-token allowance of": "Atur jatah token tersisip untuk",
      "Injected-token allowance (hidden prompt tokens a router adds; default 4096)": "Jatah token tersisip (token prompt tersembunyi yang ditambahkan router; bawaan 4096)",
      "Max parallel requests per connection (default)": "Maks permintaan paralel per koneksi (bawaan)",
      "Max parallel requests per provider key": "Maks permintaan paralel per key provider",
      "Optional limits: requests, total tokens, parallel requests (blank = none; parallel default 8)": "Batas opsional: permintaan, total token, permintaan paralel (kosong = tanpa batas; paralel bawaan 8)"
  });
  function L(s) { return LANG === 'id' && Object.prototype.hasOwnProperty.call(ID, s) ? ID[s] : s; }

  // Core error codes in plain language with the fix (English / Indonesian). Unknown codes fall back to the status class.
  var ERRORS = {
    AUTHENTICATION_REQUIRED: ['Control is not signed in to DAMAR Core.', 'Open Control again from the DAMAR launcher.', 'Control belum masuk ke DAMAR Core.', 'Buka Control lagi dari launcher DAMAR.'],
    OWNER_CREDENTIAL_MISSING: ['No Owner credential was passed to Control.', 'Open Control from the DAMAR launcher.', 'Kredensial Owner tidak diberikan ke Control.', 'Buka Control dari launcher DAMAR.'],
    OWNER_REQUIRED: ['Only the Owner can do this.', 'Use the Owner launcher (not a requester credential).', 'Hanya Owner yang dapat melakukan ini.', 'Gunakan launcher Owner.'],
    CORE_UNREACHABLE: ['DAMAR Core is not running or not reachable.', 'Start DAMAR Core, then reload this page.', 'DAMAR Core tidak berjalan atau tidak terjangkau.', 'Jalankan DAMAR Core, lalu muat ulang halaman.'],
    PROVIDER_CONFIGURATION_CHANGED: ['Provider settings changed since this page loaded.', 'Review the refreshed values and try again.', 'Pengaturan provider berubah sejak halaman dimuat.', 'Periksa nilai terbaru lalu coba lagi.'],
    LIVE_MODEL_NOT_AUTHORIZED: ['This model is not covered by a model grant.', 'Providers > Grant: allow this model or * (all models).', 'Model ini belum tercakup model grant.', 'Provider > Grant: izinkan model ini atau * (semua).'],
    LIVE_INFERENCE_NOT_AUTHORIZED: ['The active provider cannot run yet.', 'Connect it and grant models in Providers, or activate an offline fixture.', 'Provider aktif belum bisa berjalan.', 'Hubungkan dan beri grant di Provider.'],
    PROVIDER_NOT_CONNECTED: ['This provider is not connected.', 'Use Connect… with its endpoint and API key.', 'Provider ini belum terhubung.', 'Gunakan Hubungkan… dengan endpoint dan API key.'],
    MODEL_GRANT_REQUEST_INVALID: ['The grant request is incomplete.', 'Enter an approval reference and a model id or *.', 'Permintaan grant belum lengkap.', 'Isi referensi persetujuan dan model atau *.'],
    MODEL_GRANT_EXPIRY_INVALID: ['The grant expiry is out of range.', 'Choose 1 to 365 days.', 'Masa berlaku grant di luar batas.', 'Pilih 1 sampai 365 hari.'],
    MODEL_GRANT_LIMITS_INVALID: ['Grant limits must be positive whole numbers.', 'Leave limits blank for none, or enter numbers.', 'Batas grant harus bilangan bulat positif.', 'Kosongkan untuk tanpa batas.'],
    SESSION_ATTACHED_ELSEWHERE: ['A CLI window is using this session.', 'Close that CLI window or wait 15 seconds.', 'Jendela CLI sedang memakai sesi ini.', 'Tutup jendela CLI itu atau tunggu 15 detik.'],
    SESSION_NOT_ATTACHED: ['Control lost its session lease.', 'Try again; Control re-attaches automatically.', 'Control kehilangan lease sesi.', 'Coba lagi.'],
    WORKSPACE_INVALID: ['That folder cannot be used.', 'Enter an existing absolute folder outside protected locations.', 'Folder itu tidak dapat dipakai.', 'Masukkan folder absolut yang ada, di luar lokasi terlindungi.'],
    PRESENCE_SETTINGS_INVALID: ['A presence value is out of range.', 'Check the delays and choices, then save again.', 'Nilai presence di luar batas.', 'Periksa lalu simpan lagi.'],
    CLI_SETTINGS_INVALID: ['A CLI setting is not valid.', 'Choose one of the listed options.', 'Pengaturan CLI tidak valid.', 'Pilih salah satu opsi.'],
    QUEUE_FULL: ['Core is busy with queued work.', 'Wait for runs to finish, then try again.', 'Core sedang sibuk.', 'Tunggu run selesai lalu coba lagi.'],
    RUN_NOT_FOUND: ['That run no longer exists.', 'Refresh the run list.', 'Run itu tidak ada lagi.', 'Muat ulang daftar run.'],
    ALREADY_TERMINAL: ['That run has already finished.', 'Nothing to cancel.', 'Run itu sudah selesai.', 'Tidak ada yang dibatalkan.'],
    CORE_RESTART_SUPERVISOR_UNAVAILABLE: ['This Core instance is running without a respawn supervisor.', 'Restart Core manually from the launcher instead.', 'Proses Core ini berjalan tanpa supervisor mulai ulang.', 'Mulai ulang Core lewat perintah damar core stop lalu damar core start; Core tidak dihentikan agar sesi tetap hidup.'],
    CORE_RESTART_BLOCKED_OUTSTANDING_WORK: ['Core has work in progress.', 'Wait for active turns, permissions, runs or jobs to finish before restarting.', 'Masih ada pekerjaan berjalan di Core.', 'Tunggu giliran, izin, run, atau tugas aktif selesai sebelum memulai ulang.']
  };
  var STATUS_TEXT = { 0: ['DAMAR Core is not reachable.', 'Start DAMAR Core, then reload.'], 400: ['Core rejected the request as invalid.', 'Check the fields and try again.'],
    401: ['Control is not signed in to DAMAR Core.', 'Open Control again from the DAMAR launcher.'], 403: ['Only the Owner can do this.', 'Use the Owner launcher.'],
    404: ['Core could not find that item.', 'Refresh and try again.'], 409: ['Core state changed or conflicts with this action.', 'Review the refreshed values and try again.'],
    413: ['The request is too large.', 'Shorten the input.'], 429: ['Core rate or queue limit reached.', 'Wait a moment and try again.'], 503: ['Core cannot do this right now.', 'Try again shortly.'] };
  function describeFailure(res) {
    if (!res || res.ok) return '';
    var e = ERRORS[res.error], s = STATUS_TEXT[res.status] || STATUS_TEXT[Math.floor((res.status || 0) / 100) * 100] || ['Core could not complete this action.', 'Try again.'];
    var text = e ? (LANG === 'id' ? e[2] + ' ' + e[3] : e[0] + ' ' + e[1]) : s[0] + ' ' + s[1];
    return text + ' (' + (res.error || 'HTTP_' + res.status) + ')';
  }

  // Model-grant body from the form: '*' or one model, 1-365 days, limits optional (blank = none; any subset).
  function grantRequest(provider, baseUrl, approval, model, days, limitsText, now) {
    var body = { approval: approval, provider: provider, baseUrl: baseUrl, model: model || '*', expiresAt: now + Math.round(Number(days) * 86400000) };
    var names = ['completions', 'maxTokens', 'totalTokens'], limits = {};
    String(limitsText || '').split(',').forEach(function (x, i) { x = x.trim(); if (x && names[i]) limits[names[i]] = Number(x); });
    if (Object.keys(limits).length) body.limits = limits;
    return body;
  }
  var READS = {
    provider: '/api/r9/provider', budget: '/api/r9/provider/budget', grant: '/api/r9/provider/model-grant', padmin: '/api/r9/provider-admin/state', oauth: '/api/r9/oauth',
    lifecycle: '/api/r9/lifecycle', sandbox: '/api/r9/sandbox', runs: '/api/r9/pandawa/runs', sessions: '/api/r9/sessions',
    tools: '/api/v1/console/tools', plugins: '/api/v1/console/plugins', mcp: '/api/v1/console/mcp/servers',
    presence: '/api/r9/presence/settings', cliSettings: '/api/r9/cli/settings', discussions: '/api/r9/pandawa/discussions', councilProjects: '/api/r9/pandawa/projects', councilProposals: '/api/r9/pandawa/proposals', agents: '/api/v1/console/agents', safety: '/api/v1/console/safety', memoryStats: '/api/v1/console/memory/stats', context: '/api/v1/console/context', activityFeed: '/api/r9/activity'
  };
  var UNAVAILABLE = {
    matadewa: { title: 'Mata Dewa', kicker: 'DAMAR INTELLIGENCE • SYSTEM OBSERVABILITY', why: 'Tampilan Mata Dewa belum termuat. Data Mata Dewa disajikan Core lewat tampilannya sendiri; muat ulang halaman ini.' },
    cyber: { title: 'Damar Cyber', kicker: 'DAMAR INTELLIGENCE • SECURITY POSTURE', why: 'Mesin deteksi siber Damar (DCD) ada di Core, tetapi data posturnya belum terhubung ke Control. Saat ini tidak ada data insiden yang mengalir ke halaman ini.' },
    automations: { title: 'Otomasi', kicker: 'WORKSPACE • SCHEDULED WORK', why: 'Core belum memiliki rute otomasi untuk Control. Penjadwalan yang berjalan saat ini hanya brief harian di layanan daemon, dan belum terhubung ke halaman ini.' },
    logs: { title: 'Log', kicker: 'DEVELOPMENT • CORE LOGS', why: 'Log Core belum termuat.' }
  };

  // ==========================================================================
  // 2. STATE
  // ==========================================================================
  var state = {
    activeView: 'overview', sidebarCollapsed: false, mobileDrawerOpen: false, capabilityFilter: 'Tools',
    core: {}, models: {}, loaded: false, endpoint: '', usage: {}, checkpoints: {}, memory: null, memoryEntries: null, memoryQuery: '', memorySearch: '', settings: null, diagnostics: null, kapabilitas: null,
    skillsRegistry: null, skillsQuery: '', skillsSource: 'all', skillsOffset: 0,
    modelQuery: '', modelCapFilter: 'all', logFileFilter: 'all',
    telemetryHistory: [],
    picker: {
      open: {}, tests: {}, groupMsg: {}, advanced: false,
      customCompat: 'openai',
      customDraft: { name: '', id: '', idTouched: false, baseUrl: '', model: '', remember: true, allowAll: true },
      customStatus: null
    },
    control: { id: null, client: null, held: {} }, workspace: ''
  };
  var core = null;
  var TERMINAL = ['COMPLETED', 'COMPLETED_NO_ARTIFACT', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN'];
  var LIVE = { ok: function (k) { return !!(state.core[k] && state.core[k].ok); }, d: function (k) { return state.core[k] && state.core[k].ok ? state.core[k].data : null; } };

  // ==========================================================================
  // 3. MARKUP, CARD-GRID, 9ROUTER MODEL METADATA & GRAFANA PANEL HELPERS
  // ==========================================================================
  function statusBadgeHtml(status, customLabel) {
    var s = String(status || '').toUpperCase(), cls = 'badge-neutral', dot = 'dot-neutral';
    if (['HEALTHY', 'READY', 'COMPLETED', 'CONFIRMED', 'EXECUTABLE', 'ACTIVE', 'ONLINE', 'TRUSTED', 'PASS', 'OK'].indexOf(s) >= 0) { cls = 'badge-healthy'; dot = 'dot-healthy'; }
    else if (['RUNNING', 'ACCEPTED', 'QUEUED', 'STARTING', 'RESUMING', 'RESTARTING', 'ATTACHED', 'PENDING', 'WARN'].indexOf(s) >= 0) { cls = 'badge-simulated'; dot = 'dot-simulated'; }
    else if (['FAILED', 'COMPLETED_NO_ARTIFACT', 'ERROR', 'BLOCKED', 'STOPPED', 'OFFLINE', 'UNAVAILABLE', 'DENIED', 'CANCELLED', 'OUTCOME_UNKNOWN', 'UNREACHABLE', 'NOT_AVAILABLE'].indexOf(s) >= 0) { cls = 'badge-blocked'; dot = 'dot-blocked'; }
    else if (['NOT_CONFIGURED', 'DISABLED', 'INFO', 'CLOSED', 'IDLE', 'UNMANAGED'].indexOf(s) >= 0) { cls = 'badge-review'; dot = 'dot-info'; }
    return '<span class="badge ' + cls + '"><span class="status-dot ' + dot + '" aria-hidden="true"></span>' + escapeHtml(L(customLabel || s)) + '</span>';
  }
  function pageHeader(kicker, title, subtitle, actions) {
    return '<div class="page-header"><div class="page-title-group"><h1 class="page-title">' + escapeHtml(L(title)) + '</h1>' +
      (subtitle ? '<p class="page-subtitle">' + escapeHtml(L(subtitle)) + '</p>' : '') + '</div>' + (actions ? '<div class="page-actions">' + actions + '</div>' : '') + '</div>';
  }
  function panel(title, body, opts) {
    opts = opts || {};
    var cls = (opts.span ? 'col-span-' + opts.span + ' ' : '') + 'panel' + (opts.extraClass ? ' ' + opts.extraClass : '');
    var attrs = opts.attrs ? ' ' + opts.attrs : '';
    return '<section class="' + cls + '"' + attrs + '><div class="panel-header"><div class="panel-title-wrap"><h2 class="panel-title">' + escapeHtml(L(title)) + '</h2></div>' +
      (opts.badge || '') + (opts.subtitle ? '<span class="panel-subtitle">' + escapeHtml(L(opts.subtitle)) + '</span>' : '') + '</div>' +
      '<div class="panel-body">' + body + '</div></section>';
  }
  function kv(label, value, mono) {
    return '<div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:var(--text-muted);">' + escapeHtml(L(label)) + '</span><span style="' +
      (mono ? 'font-family:var(--font-mono);color:var(--damar-gold-bright);' : 'color:var(--text-ivory);') + 'text-align:right;overflow-wrap:anywhere;">' + escapeHtml(value) + '</span></div>';
  }
  function kvList(rows) { return '<div style="display:flex;flex-direction:column;gap:10px;font-size:12px;">' + rows.join('') + '</div>'; }
  function fmtInt(v) {
    if (v === null || v === undefined || v === '' || (typeof v === 'number' && !isFinite(v))) return '-';
    var n = Number(v);
    if (!isFinite(n)) return String(v);
    return Math.round(n).toLocaleString(LANG === 'id' ? 'id-ID' : 'en-US');
  }
  function fmtCompact(v) {
    var n = Number(v);
    if (!isFinite(n)) return '-';
    var abs = Math.abs(n);
    if (abs >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
    if (abs >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (abs >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(Math.round(n * 10) / 10);
  }
  function fmtDurationSec(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    if (h > 0) return h + 'j ' + m + 'm';
    if (m > 0) return m + 'm ' + r + 'd';
    return r + ' dtk';
  }
  function cardGrid(cards, empty, extraClass) {
    if (!cards || !cards.length) {
      return '<div style="padding:18px;text-align:center;color:var(--text-muted);font-size:12px;">' + escapeHtml(L(empty || 'Nothing reported by Core.')) + '</div>';
    }
    return '<div class="damar-card-grid' + (extraClass ? ' ' + extraClass : '') + '">' + cards.join('') + '</div>';
  }
  function gridCard(opts) {
    opts = opts || {};
    var metaHtml = '';
    if (opts.meta && opts.meta.length) {
      metaHtml = '<div class="dgc-meta">' + opts.meta.map(function (pair) {
        return '<div class="dgc-kv"><span class="dgc-k">' + escapeHtml(L(pair[0])) + '</span><span class="dgc-v">' + pair[1] + '</span></div>';
      }).join('') + '</div>';
    }
    return '<article class="damar-grid-card' + (opts.extraClass ? ' ' + opts.extraClass : '') + '"' + (opts.attrs ? ' ' + opts.attrs : '') + '>' +
      '<div class="dgc-head"><div style="min-width:0;flex:1;"><div class="dgc-title">' + (opts.titleHtml || escapeHtml(opts.title || '-')) + '</div>' +
      (opts.subHtml ? '<div class="dgc-sub">' + opts.subHtml + '</div>' : (opts.sub ? '<div class="dgc-sub">' + escapeHtml(opts.sub) + '</div>' : '')) +
      '</div>' + (opts.badge || '') + '</div>' +
      metaHtml +
      (opts.bodyHtml ? '<div class="dgc-body">' + opts.bodyHtml + '</div>' : '') +
      (opts.footHtml ? '<div class="dgc-foot">' + opts.footHtml + '</div>' : '') +
      '</article>';
  }
  // Card-grid default replacement for tabular item collections (used by helpers.table across separately shipped views too).
  function cardTable(headers, rows, empty) {
    if (!rows || !rows.length) {
      return '<div style="padding:18px;text-align:center;color:var(--text-muted);font-size:12px;">' + escapeHtml(L(empty || 'Nothing reported by Core.')) + '</div>';
    }
    var cards = rows.map(function (r) {
      var titleCell = r[0] || '-';
      var badgeCell = '';
      var actionCell = '';
      var metaPairs = [];
      for (var i = 1; i < r.length; i++) {
        var h = headers[i] || '';
        var cell = r[i] == null ? '' : String(r[i]);
        if (!h && (cell.indexOf('<button') >= 0 || !cell.trim())) {
          if (cell.trim()) actionCell += (actionCell ? ' ' : '') + cell;
        } else if (!badgeCell && /^(state|status|online|availability|trusted|enabled|dispatch|outcome)$/i.test(h) && cell.indexOf('class="badge') >= 0 && cell.indexOf('<input') < 0) {
          badgeCell = cell;
        } else {
          metaPairs.push([h || ('#' + (i + 1)), cell || '-']);
        }
      }
      return gridCard({
        titleHtml: titleCell,
        badge: badgeCell,
        meta: metaPairs,
        footHtml: actionCell ? '<span style="flex:1;"></span><div style="display:flex;gap:6px;flex-wrap:wrap;">' + actionCell + '</div>' : ''
      });
    });
    return cardGrid(cards, empty);
  }
  function table(headers, rows, empty) { return cardTable(headers, rows, empty); }
  function mono(v) { return '<span style="font-family:var(--font-mono);font-size:11.5px;">' + escapeHtml(v) + '</span>'; }
  function tile(label, badge, value, tag, meta, jump) {
    return '<div class="signal-tile"' + (jump ? ' data-jump-view="' + jump + '"' : '') + '><div class="signal-top"><span class="signal-label">' + escapeHtml(L(label)) + '</span>' + badge + '</div>' +
      '<div class="signal-value-row"><div class="signal-value">' + escapeHtml(value) + '</div><span class="signal-index-tag">' + escapeHtml(tag) + '</span></div>' +
      '<div class="signal-meta"><span>' + escapeHtml(meta) + '</span></div></div>';
  }

  // ---- Grafana-style telemetry panels (100% real Core data, zero fabricated curves) ----
  function grafanaSparkSvg(points, strokeColor) {
    var pts = (points || []).filter(function (p) { return p && p.t > 0 && typeof p.v === 'number' && isFinite(p.v); }).sort(function (a, b) { return a.t - b.t; });
    if (pts.length < 2) return '';
    var w = 220, h = 36, pad = 3;
    var minV = pts[0].v, maxV = pts[0].v;
    pts.forEach(function (p) { if (p.v < minV) minV = p.v; if (p.v > maxV) maxV = p.v; });
    var spanV = maxV - minV || (maxV || 1);
    var minT = pts[0].t, maxT = pts[pts.length - 1].t, spanT = Math.max(1, maxT - minT);
    var coords = pts.map(function (p, idx) {
      var x = spanT > 1 ? pad + ((p.t - minT) / spanT) * (w - pad * 2) : pad + (idx / Math.max(1, pts.length - 1)) * (w - pad * 2);
      var y = (h - pad) - ((p.v - minV) / spanV) * (h - pad * 2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    });
    var col = strokeColor || 'var(--gold-bright)';
    var area = 'M ' + coords[0].replace(',', ' ') + ' L ' + coords.join(' L ') + ' L ' + coords[coords.length - 1].split(',')[0] + ' ' + (h - 1) + ' L ' + coords[0].split(',')[0] + ' ' + (h - 1) + ' Z';
    return '<svg class="grafana-spark-svg" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<path d="' + area + '" fill="rgba(229,193,101,0.13)" />' +
      '<polyline fill="none" stroke="' + col + '" stroke-width="1.8" points="' + coords.join(' ') + '" /></svg>';
  }
  function grafanaStatPanel(opts) {
    opts = opts || {};
    var span = opts.span || 3;
    var tone = opts.tone ? ' tone-' + opts.tone : '';
    var spark = opts.series && opts.series.length >= 2 ? grafanaSparkSvg(opts.series, opts.stroke) : '';
    return '<div class="grafana-panel gf-span-' + span + '"' + (opts.jump ? ' data-jump-view="' + escapeHtml(opts.jump) + '" style="cursor:pointer;"' : '') + '>' +
      '<div class="grafana-head"><span class="grafana-title">' + escapeHtml(L(opts.title || '')) + '</span>' +
      (opts.badge || (opts.source ? '<span class="grafana-source-tag">' + escapeHtml(opts.source) + '</span>' : '')) + '</div>' +
      '<div class="grafana-body">' +
      '<div><div class="grafana-stat-value' + tone + '">' + escapeHtml(opts.value == null ? '-' : String(opts.value)) +
      (opts.unit ? '<span class="grafana-stat-unit">' + escapeHtml(opts.unit) + '</span>' : '') + '</div></div>' +
      spark +
      '<div class="grafana-sub"><span>' + escapeHtml(opts.subtitle || '') + '</span>' + (opts.rightNote ? '<span>' + escapeHtml(opts.rightNote) + '</span>' : '') + '</div>' +
      '</div></div>';
  }
  function polarPoint(cx, cy, r, deg) {
    var rad = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  }
  function svgArcPath(cx, cy, r, startDeg, endDeg) {
    if (endDeg <= startDeg + 0.2) return '';
    var s = polarPoint(cx, cy, r, startDeg), e = polarPoint(cx, cy, r, endDeg);
    var large = (endDeg - startDeg) > 180 ? 1 : 0;
    return 'M ' + s[0].toFixed(2) + ' ' + s[1].toFixed(2) + ' A ' + r + ' ' + r + ' 0 ' + large + ' 1 ' + e[0].toFixed(2) + ' ' + e[1].toFixed(2);
  }
  function grafanaGaugePanel(opts) {
    opts = opts || {};
    var span = opts.span || 4;
    var valNum = typeof opts.value === 'number' && isFinite(opts.value) ? opts.value : null;
    var maxNum = typeof opts.max === 'number' && isFinite(opts.max) && opts.max > 0 ? opts.max : null;
    if (valNum === null || maxNum === null) {
      return grafanaStatPanel({
        span: span,
        title: opts.title,
        value: valNum !== null ? fmtInt(valNum) : '-',
        unit: opts.unit || '',
        subtitle: opts.unboundedNote || 'Tanpa batas atas di pengaturan Core',
        source: opts.source || 'CORE',
        badge: opts.badge
      });
    }
    var ratio = Math.max(0, Math.min(1, valNum / maxNum));
    var pct = Math.round(ratio * 1000) / 10;
    var startDeg = -210, sweep = 240, endDeg = startDeg + sweep * ratio;
    var trackD = svgArcPath(90, 82, 60, startDeg, startDeg + sweep);
    var valD = ratio > 0.002 ? svgArcPath(90, 82, 60, startDeg, endDeg) : '';
    var stroke = ratio >= 0.9 ? 'var(--status-critical)' : ratio >= 0.72 ? 'var(--gold-champagne)' : (opts.color || 'var(--status-success)');
    var ticks = [0, 0.25, 0.5, 0.75, 1].map(function (t) {
      var deg = startDeg + sweep * t;
      var p1 = polarPoint(90, 82, 68, deg), p2 = polarPoint(90, 82, 73, deg);
      return '<line x1="' + p1[0].toFixed(1) + '" y1="' + p1[1].toFixed(1) + '" x2="' + p2[0].toFixed(1) + '" y2="' + p2[1].toFixed(1) + '" stroke="rgba(229,193,101,0.32)" stroke-width="1.2" />';
    }).join('');
    var centerText = opts.displayValue || (pct.toFixed(pct % 1 === 0 ? 0 : 1) + '%');
    return '<div class="grafana-panel gf-span-' + span + '">' +
      '<div class="grafana-head"><span class="grafana-title">' + escapeHtml(L(opts.title || '')) + '</span>' +
      (opts.badge || (opts.source ? '<span class="grafana-source-tag">' + escapeHtml(opts.source) + '</span>' : '')) + '</div>' +
      '<div class="grafana-body"><div class="grafana-gauge-wrap">' +
      '<svg class="grafana-gauge-svg" viewBox="0 0 180 120" role="img" aria-label="' + escapeHtml((opts.title || 'Gauge') + ': ' + centerText) + '">' +
      ticks +
      '<path d="' + trackD + '" fill="none" stroke="rgba(229,193,101,0.14)" stroke-width="11" stroke-linecap="round" />' +
      (valD ? '<path d="' + valD + '" fill="none" stroke="' + stroke + '" stroke-width="11" stroke-linecap="round" />' : '') +
      '<text x="90" y="79" text-anchor="middle" fill="var(--text-ivory)" font-family="var(--font-serif)" font-size="23" font-weight="600">' + escapeHtml(centerText) + '</text>' +
      '<text x="90" y="98" text-anchor="middle" fill="var(--text-muted)" font-family="var(--font-mono)" font-size="9.5">' + escapeHtml(opts.subLabel || (fmtCompact(valNum) + ' / ' + fmtCompact(maxNum))) + '</text>' +
      '</svg></div>' +
      '<div class="grafana-sub"><span>' + escapeHtml(opts.subtitle || '') + '</span><span>' + escapeHtml(pct.toFixed(1) + '%') + '</span></div>' +
      '</div></div>';
  }
  function grafanaTimeSeriesPanel(opts) {
    opts = opts || {};
    var span = opts.span || 8;
    var rawSeries = (opts.series || []).map(function (s, idx) {
      var pts = (s.points || []).filter(function (p) { return p && p.t > 0 && typeof p.v === 'number' && isFinite(p.v); }).sort(function (a, b) { return a.t - b.t; });
      var colors = ['var(--gold-bright)', 'var(--status-success)', 'var(--status-info)'];
      return { name: s.name || ('Seri ' + (idx + 1)), color: s.color || colors[idx % colors.length], fill: s.fill || 'rgba(247,223,148,0.14)', points: pts };
    }).filter(function (s) { return s.points.length > 0; });
    var maxPts = rawSeries.reduce(function (m, s) { return Math.max(m, s.points.length); }, 0);
    if (maxPts < 2) {
      var singleNote = maxPts === 1
        ? '1 titik berstempel waktu tercatat dari Core (' + fmtInt(rawSeries[0].points[0].v) + (opts.unit ? ' ' + opts.unit : '') + '). Grafik deret waktu tampil otomatis saat ada >= 2 titik tanpa data karangan.'
        : (opts.emptyText || 'Belum ada riwayat berstempel waktu di sesi Core ini. Panel ini tidak menampilkan deret karangan.');
      return '<div class="grafana-panel gf-span-' + span + '">' +
        '<div class="grafana-head"><span class="grafana-title">' + escapeHtml(L(opts.title || '')) + '</span>' +
        '<span class="grafana-source-tag">' + escapeHtml(opts.source || 'CORE') + '</span></div>' +
        '<div class="grafana-body"><div style="padding:22px 10px;text-align:center;color:var(--text-secondary);font-size:12px;">' + escapeHtml(singleNote) + '</div></div></div>';
    }
    var allPts = [];
    rawSeries.forEach(function (s) { s.points.forEach(function (p) { allPts.push(p); }); });
    var minT = allPts[0].t, maxT = allPts[0].t, maxV = 0;
    allPts.forEach(function (p) { if (p.t < minT) minT = p.t; if (p.t > maxT) maxT = p.t; if (p.v > maxV) maxV = p.v; });
    if (maxV <= 0) maxV = 1;
    var W = 560, H = 152, Lpad = 48, Rpad = 14, Tpad = 12, Bpad = 24;
    var plotW = W - Lpad - Rpad, plotH = H - Tpad - Bpad;
    var spanT = Math.max(1, maxT - minT);
    var gridSvg = [0, 0.33, 0.66, 1].map(function (f) {
      var y = Tpad + plotH * (1 - f);
      var val = maxV * f;
      return '<line x1="' + Lpad + '" y1="' + y.toFixed(1) + '" x2="' + (W - Rpad) + '" y2="' + y.toFixed(1) + '" stroke="rgba(229,193,101,0.13)" stroke-dasharray="3 3" stroke-width="1" />' +
        '<text x="' + (Lpad - 6) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" fill="var(--text-muted)" font-family="var(--font-mono)" font-size="9.5">' + escapeHtml(fmtCompact(val)) + '</text>';
    }).join('');
    var fmtTs = function (t) { var d = new Date(t); return isNaN(d) ? '' : d.toLocaleTimeString(LANG === 'id' ? 'id-ID' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
    var xLabels = '<text x="' + Lpad + '" y="' + (H - 5) + '" text-anchor="start" fill="var(--text-muted)" font-family="var(--font-mono)" font-size="9.5">' + escapeHtml(fmtTs(minT)) + '</text>' +
      '<text x="' + (Lpad + plotW / 2).toFixed(1) + '" y="' + (H - 5) + '" text-anchor="middle" fill="var(--text-muted)" font-family="var(--font-mono)" font-size="9.5">' + escapeHtml(fmtTs(Math.round((minT + maxT) / 2))) + '</text>' +
      '<text x="' + (W - Rpad) + '" y="' + (H - 5) + '" text-anchor="end" fill="var(--text-muted)" font-family="var(--font-mono)" font-size="9.5">' + escapeHtml(fmtTs(maxT)) + '</text>';
    var pathsSvg = rawSeries.map(function (s, sIdx) {
      var coords = s.points.map(function (p, i) {
        var x = maxT > minT ? Lpad + ((p.t - minT) / spanT) * plotW : Lpad + (i / Math.max(1, s.points.length - 1)) * plotW;
        var y = Tpad + plotH - (Math.max(0, p.v) / maxV) * plotH;
        return { x: x, y: y, p: p };
      });
      var poly = coords.map(function (c) { return c.x.toFixed(1) + ',' + c.y.toFixed(1); }).join(' ');
      var area = sIdx === 0
        ? '<path d="M ' + coords[0].x.toFixed(1) + ' ' + coords[0].y.toFixed(1) + ' L ' + coords.map(function (c) { return c.x.toFixed(1) + ' ' + c.y.toFixed(1); }).join(' L ') +
          ' L ' + coords[coords.length - 1].x.toFixed(1) + ' ' + (Tpad + plotH).toFixed(1) + ' L ' + coords[0].x.toFixed(1) + ' ' + (Tpad + plotH).toFixed(1) + ' Z" fill="' + s.fill + '" />'
        : '';
      var dots = coords.map(function (c) {
        return '<circle cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="3" fill="' + s.color + '" stroke="#08080c" stroke-width="1"><title>' +
          escapeHtml(s.name + ' · ' + fmtTs(c.p.t) + ': ' + fmtInt(c.p.v) + (opts.unit ? ' ' + opts.unit : '')) + '</title></circle>';
      }).join('');
      return area + '<polyline fill="none" stroke="' + s.color + '" stroke-width="2" points="' + poly + '" />' + dots;
    }).join('');
    var legends = rawSeries.map(function (s) {
      var minS = s.points[0].v, maxS = s.points[0].v, sumS = 0;
      s.points.forEach(function (p) { if (p.v < minS) minS = p.v; if (p.v > maxS) maxS = p.v; sumS += p.v; });
      var lastS = s.points[s.points.length - 1].v;
      return '<div class="grafana-legend"><span class="grafana-legend-series"><span class="grafana-swatch" style="background:' + s.color + ';"></span>' + escapeHtml(s.name) + '</span>' +
        '<span>Min: ' + escapeHtml(fmtInt(minS)) + ' · Maks: ' + escapeHtml(fmtInt(maxS)) + ' · Terakhir: ' + escapeHtml(fmtInt(lastS)) + ' · Total: ' + escapeHtml(fmtInt(sumS)) + '</span></div>';
    }).join('');
    return '<div class="grafana-panel gf-span-' + span + '" data-timeseries-points="' + maxPts + '">' +
      '<div class="grafana-head"><span class="grafana-title">' + escapeHtml(L(opts.title || '')) + '</span>' +
      '<span class="grafana-source-tag">' + escapeHtml(opts.source || 'CORE') + '</span></div>' +
      '<div class="grafana-body">' +
      '<svg class="grafana-timeseries-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + escapeHtml(opts.title || 'Time series') + '">' +
      gridSvg + pathsSvg + xLabels + '</svg>' + legends + '</div></div>';
  }
  function grafanaBarGaugePanel(opts) {
    opts = opts || {};
    var span = opts.span || 6;
    var rows = (opts.rows || []).filter(function (r) { return r && typeof r.value === 'number' && isFinite(r.value); });
    if (!rows.length) {
      return '<div class="grafana-panel gf-span-' + span + '"><div class="grafana-head"><span class="grafana-title">' + escapeHtml(L(opts.title || '')) + '</span><span class="grafana-source-tag">' + escapeHtml(opts.source || 'CORE') + '</span></div>' +
        '<div class="grafana-body"><div style="padding:14px;text-align:center;color:var(--text-muted);font-size:12px;">' + escapeHtml(opts.emptyText || L('Nothing reported by Core.')) + '</div></div></div>';
    }
    var maxV = opts.max || rows.reduce(function (m, r) { return Math.max(m, r.value); }, 0) || 1;
    var bars = rows.map(function (r) {
      var pct = Math.max(0, Math.min(100, (r.value / maxV) * 100));
      var fillCls = r.tone === 'ok' ? ' fill-ok' : r.tone === 'crit' ? ' fill-crit' : r.tone === 'info' ? ' fill-info' : '';
      return '<div class="grafana-bar-row"><span class="grafana-bar-label" title="' + escapeHtml(r.label) + '">' + escapeHtml(r.label) + '</span>' +
        '<div class="grafana-bar-track"><div class="grafana-bar-fill' + fillCls + '" style="width:' + pct.toFixed(1) + '%;"></div></div>' +
        '<span class="grafana-bar-val">' + escapeHtml(r.displayValue != null ? r.displayValue : fmtInt(r.value) + (opts.unit ? ' ' + opts.unit : '')) + '</span></div>';
    }).join('');
    return '<div class="grafana-panel gf-span-' + span + '"><div class="grafana-head"><span class="grafana-title">' + escapeHtml(L(opts.title || '')) + '</span>' +
      '<span class="grafana-source-tag">' + escapeHtml(opts.source || 'CORE') + '</span></div>' +
      '<div class="grafana-body"><div class="grafana-bargauge">' + bars + '</div>' +
      (opts.subtitle ? '<div class="grafana-sub"><span>' + escapeHtml(opts.subtitle) + '</span></div>' : '') + '</div></div>';
  }

  // ---- 9router-parity connection slug & deterministic model metadata resolver ----
  function deriveConnectionId(rawName, compat) {
    var pref = compat === 'anthropic' ? 'ac' : 'oc';
    var slug = String(rawName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    if (!slug) slug = pref + '-custom';
    if (slug === 'combos') slug = pref + '-combos';
    slug = slug.slice(0, 32).replace(/-+$/g, '');
    return /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,31}$/.test(slug) && slug !== 'combos' ? slug : (pref + '-custom');
  }
  function fmtCtxCount(n) {
    if (!n || typeof n !== 'number') return '';
    if (n >= 1000000) return Math.round((n / 1000000) * 10) / 10 + 'M';
    return Math.round(n / 1000) + 'K';
  }
  var MODEL_SPECS_EXACT = {
    'deepseek-flash': { name: 'DeepSeek Flash', vision: true, reasoning: true, tools: true, contextWindow: 128000, maxOutput: 64000 },
    'deepseek-v4-pro': { name: 'DeepSeek V4 Pro', vision: true, reasoning: true, tools: true, contextWindow: 1000000, maxOutput: 384000 },
    'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash', vision: true, reasoning: true, tools: true, contextWindow: 1000000, maxOutput: 384000 },
    'deepseek-v4-flash': { name: 'DeepSeek V4 Flash', vision: true, reasoning: true, tools: true, contextWindow: 1000000, maxOutput: 384000 },
    'deepseek-chat': { name: 'DeepSeek Chat', vision: false, reasoning: false, tools: true, contextWindow: 128000, maxOutput: 8192 },
    'deepseek-reasoner': { name: 'DeepSeek Reasoner', vision: false, reasoning: true, tools: true, contextWindow: 128000, maxOutput: 64000 }
  };
  var MODEL_SPECS_RULES = [
    { re: /deepseek[-_.]v4/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 1000000, maxOutput: 384000 } },
    { re: /deepseek.*(reasoner|r1|r2)/i, caps: { reasoning: true, tools: true, contextWindow: 128000, maxOutput: 64000 } },
    { re: /deepseek/i, caps: { reasoning: true, tools: true, contextWindow: 128000, maxOutput: 64000 } },
    { re: /claude.*(opus|sonnet)[-_.]?(4\.[678]|4-[678]|5)/i, caps: { vision: true, pdf: true, reasoning: true, search: true, tools: true, contextWindow: 1000000, maxOutput: 128000 } },
    { re: /claude.*(opus|sonnet|haiku)[-_.]?4/i, caps: { vision: true, pdf: true, reasoning: true, tools: true, contextWindow: 200000, maxOutput: 64000 } },
    { re: /claude[-_.]?3/i, caps: { vision: true, tools: true, contextWindow: 200000, maxOutput: 8192 } },
    { re: /claude/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 200000, maxOutput: 64000 } },
    { re: /gemini[-_.]?(3|4)/i, caps: { vision: true, pdf: true, reasoning: true, search: true, tools: true, contextWindow: 1048576, maxOutput: 65536 } },
    { re: /gemini[-_.]?2\.5/i, caps: { vision: true, reasoning: true, search: true, tools: true, contextWindow: 1048576, maxOutput: 65536 } },
    { re: /gemini/i, caps: { vision: true, tools: true, contextWindow: 1048576, maxOutput: 32768 } },
    { re: /gpt[-_.]?(5\.[456]|6)/i, caps: { vision: true, reasoning: true, search: true, tools: true, contextWindow: 1050000, maxOutput: 128000 } },
    { re: /gpt[-_.]?5/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 400000, maxOutput: 128000 } },
    { re: /gpt[-_.]?4\.1/i, caps: { vision: true, tools: true, contextWindow: 1000000, maxOutput: 32768 } },
    { re: /gpt[-_.]?4o/i, caps: { vision: true, tools: true, contextWindow: 128000, maxOutput: 16384 } },
    { re: /(?:^|\/)o[134](?:[-_.]|$)/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 200000, maxOutput: 100000 } },
    { re: /grok[-_.]?4\.[567]/i, caps: { vision: true, reasoning: true, search: true, tools: true, contextWindow: 500000, maxOutput: 64000 } },
    { re: /grok/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 256000 } },
    { re: /qwen.*(3\.[567]|max|plus)/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 1000000, maxOutput: 65536 } },
    { re: /qwen.*(vl|omni)/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 262144 } },
    { re: /qwq|qwen/i, caps: { reasoning: true, tools: true, contextWindow: 262144 } },
    { re: /kimi[-_.]?k3/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 1048576, maxOutput: 131072 } },
    { re: /kimi/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 262144, maxOutput: 65536 } },
    { re: /glm[-_.]?5/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 1000000, maxOutput: 128000 } },
    { re: /glm/i, caps: { reasoning: true, tools: true, contextWindow: 200000 } },
    { re: /llama[-_.]?4/i, caps: { vision: true, tools: true, contextWindow: 1000000 } },
    { re: /llama|mistral|codestral/i, caps: { tools: true, contextWindow: 128000 } },
    { re: /minimax[-_.]?m3/i, caps: { vision: true, reasoning: true, tools: true, contextWindow: 512000, maxOutput: 128000 } },
    { re: /sonar|perplexity/i, caps: { search: true, tools: true, contextWindow: 128000 } }
  ];
  function humanizeModelName(modelId) {
    var base = String(modelId || '').split('/').pop();
    return base.split(/[-_]+/).map(function (w) {
      if (/^(gpt|vl|vlm|llm|ai|pro|max|xl)$/i.test(w)) return w.toUpperCase();
      if (/^v\d/i.test(w)) return w.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    }).join(' ');
  }
  function resolveModelMetadata(providerId, modelId, entry, providerObj) {
    var raw = String(modelId || '');
    var leaf = raw.indexOf('/') >= 0 ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
    var spec = MODEL_SPECS_EXACT[leaf.toLowerCase()] || MODEL_SPECS_EXACT[raw.toLowerCase()] || null;
    if (!spec) {
      for (var i = 0; i < MODEL_SPECS_RULES.length; i++) {
        if (MODEL_SPECS_RULES[i].re.test(raw) || MODEL_SPECS_RULES[i].re.test(leaf)) { spec = MODEL_SPECS_RULES[i].caps; break; }
      }
    }
    var visionByKeyword = /(?:^|[-_/:.])(vision|vl|vlm|multimodal|omni|pixtral|llava)(?:[-_/:.]|$)/i.test(raw);
    var visionByCore = !!(providerObj && providerObj.capabilities && providerObj.capabilities.imageInput === 'supported' && providerObj.model === raw);
    var isEmbedOrAudio = /(?:^|[-_/:.])(embed|rerank|tts|stt|whisper|moderation)(?:[-_/:.]|$)/i.test(raw);
    var vision = !!((spec && spec.vision) || visionByKeyword || visionByCore);
    var reasoning = !!(spec && spec.reasoning);
    var tools = isEmbedOrAudio ? false : (spec && spec.tools !== undefined ? !!spec.tools : true);
    var pdf = !!(spec && spec.pdf);
    var search = !!(spec && spec.search);
    var ctx = spec && spec.contextWindow ? spec.contextWindow : null;
    var maxOut = spec && spec.maxOutput ? spec.maxOutput : null;
    var src = (entry && entry.source) || 'upstream';
    return {
      id: raw,
      fullId: providerId ? (providerId + '/' + raw) : raw,
      displayName: (spec && spec.name) || humanizeModelName(leaf),
      source: src,
      upstreamMissing: !!(entry && entry.upstreamMissing),
      target: entry && entry.target ? entry.target : null,
      vision: vision,
      reasoning: reasoning,
      tools: tools,
      pdf: pdf,
      search: search,
      contextWindow: ctx,
      maxOutput: maxOut,
      contextLabel: ctx ? fmtCtxCount(ctx) + ' ctx' : '',
      maxOutputLabel: maxOut ? fmtCtxCount(maxOut) + ' out' : ''
    };
  }
  function renderModelCard(providerObj, modelName, entry, pv) {
    var meta = resolveModelMetadata(providerObj.id, modelName, entry, providerObj);
    var isActive = !!(pv && pv.active === providerObj.id && pv.model === modelName);
    var iconSvg = isActive
      ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--status-success)" stroke-width="2.4" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>'
      : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--gold-champagne)" stroke-width="1.9" aria-hidden="true"><rect x="3" y="8" width="18" height="12" rx="3"/><circle cx="9" cy="14" r="1.5"/><circle cx="15" cy="14" r="1.5"/><line x1="12" y1="3" x2="12" y2="8"/></svg>';
    // Calm card: capabilities as one plain text line instead of stacked colored pills.
    var capsText = [];
    if (meta.contextLabel) capsText.push(meta.contextLabel);
    if (meta.maxOutputLabel) capsText.push(meta.maxOutputLabel);
    if (meta.vision) capsText.push('Vision');
    if (meta.reasoning) capsText.push('Reasoning');
    if (meta.tools) capsText.push('Tools');
    if (meta.pdf) capsText.push('PDF');
    if (meta.search) capsText.push('Search');
    capsText.push(meta.source + (meta.target ? ' → ' + meta.target : ''));
    if (meta.upstreamMissing) capsText.push('absen di upstream');
    // Status only stands out when active or ready; "Perlu grant" stays a small neutral marker.
    var statusHtml;
    if (isActive) statusHtml = statusBadgeHtml('ACTIVE', 'Aktif');
    else if (providerObj.executable) statusHtml = statusBadgeHtml('READY', 'Siap');
    else statusHtml = '<span class="model-grant-note" title="Model bisa diaktifkan setelah Core memberi model grant untuk provider ini.">Perlu grant</span>';
    // Actions keep the exact same data-* hooks; they just stop dominating the card (revealed on hover/focus).
    var actions =
      btn('Salin', 'data-copy-model="' + escapeHtml(meta.fullId) + '"', 'btn-ghost') +
      (providerObj.kind === 'live' && !providerObj.virtual ? btn('Uji', 'data-quick-model-test="' + escapeHtml(providerObj.id) + '" data-model="' + escapeHtml(modelName) + '"', 'btn-ghost') : '') +
      (isActive ? '' : btn('Aktifkan', 'data-select-model="' + escapeHtml(providerObj.id) + '" data-model="' + escapeHtml(modelName) + '"', 'btn-primary'));
    return '<article class="model-meta-card' + (isActive ? ' is-active' : '') + '" data-model-card="' + escapeHtml(meta.fullId) + '">' +
      '<div class="model-card-top">' + iconSvg +
        '<span class="model-card-name" title="' + escapeHtml(meta.displayName) + '">' + escapeHtml(meta.displayName) + '</span>' +
        statusHtml +
      '</div>' +
      '<code class="model-card-id" title="' + escapeHtml(meta.fullId) + '">' + escapeHtml(meta.fullId) + '</code>' +
      '<div class="model-caps-line" title="' + escapeHtml(capsText.join(' · ')) + '">' + escapeHtml(capsText.join(' · ')) + '</div>' +
      '<div class="model-card-actions">' + actions + '</div>' +
      '</article>';
  }
  // Uniform rendering of a read that is loading, failed, or not served.
  function readState(key, label) {
    var r = state.core[key];
    if (!r) return '<div style="padding:14px;color:var(--text-muted);font-size:12px;">' + escapeHtml(L('Loading from Core:')) + ' ' + escapeHtml(L(label)) + '</div>';
    if (!r.ok) return '<div style="padding:14px;font-size:12px;">' + statusBadgeHtml('UNAVAILABLE', 'Core ' + (r.status || L('offline'))) + ' <span style="color:var(--text-secondary);">' + escapeHtml(L(label)) + ': ' + escapeHtml(r.error) + '</span></div>';
    return null;
  }
  function when(ms) { if (!ms) return '-'; var d = new Date(typeof ms === 'number' ? ms : Date.parse(ms)); return isNaN(d) ? '-' : d.toLocaleString(); }
  function num(v) { return v === null || v === undefined ? '-' : String(v); }
  function btn(label, attrs, kind) { return '<button type="button" class="btn ' + (kind || 'btn-secondary') + ' btn-sm" ' + attrs + '>' + escapeHtml(L(label)) + '</button>'; }

  function liveStrip() {
    var lc = LIVE.d('lifecycle'), pv = LIVE.d('provider'), sf = LIVE.d('safety');
    var st = lc ? lc.state.state : (state.core.lifecycle ? 'UNREACHABLE' : 'CONNECTING');
    return '<div class="governance-strip" role="region" aria-label="' + escapeHtml(L('Live DAMAR Core')) + '"><div class="gov-strip-items">' +
      '<span class="badge badge-gold">' + escapeHtml(L('Live DAMAR Core')) + ' · ' + escapeHtml(state.endpoint || L('same origin')) + '</span>' +
      '<span class="gov-kv"><span class="gov-k">' + escapeHtml(L('Lifecycle:')) + '</span><span class="gov-v">' + escapeHtml(L(st)) + '</span></span>' +
      '<span class="gov-kv"><span class="gov-k">' + escapeHtml(L('Active provider:')) + '</span><span class="gov-v">' + escapeHtml(pv ? pv.active + ' / ' + (pv.model || L('no model')) : '-') + '</span></span>' +
      '<span class="gov-kv"><span class="gov-k">' + escapeHtml(L('Live inference:')) + '</span><span class="gov-v" style="color:' + (pv && pv.liveInference ? 'var(--status-success)' : 'var(--status-critical)') + ';">' + (pv ? L(pv.liveInference ? 'AUTHORIZED' : 'NOT AUTHORIZED') : '-') + '</span></span>' +
      '<span class="gov-kv"><span class="gov-k">' + escapeHtml(L('Emergency stop:')) + '</span><span class="gov-v">' + (sf ? L(sf.stopped ? 'ENGAGED' : 'OFF') : '-') + '</span></span>' +
      '</div><button type="button" class="btn btn-ghost btn-sm" data-jump-view="runtime">' + escapeHtml(L('Inspect Runtime →')) + '</button></div>';
  }

  // ==========================================================================
  // 4. NAVIGATION (prototype groups; labels map to real Core data)
  // ==========================================================================
  var NAV_GROUPS = [
    { group: 'Summary', items: [
      { id: 'overview', label: 'Overview', icon: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>' },
      { id: 'activity', label: 'Sessions', icon: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>', badgeFn: function () { var d = LIVE.d('sessions'); return d ? d.sessions.length : null; } },
      { id: 'tasks', label: 'Usage', icon: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>' }
    ] },
    { group: 'Damar Mind', items: [
      { id: 'norma', label: 'Norma', icon: '<path d="M12 3v18M5 7l7-4 7 4M5 7v6a3.5 3.5 0 0 0 7 0V7M12 7v6a3.5 3.5 0 0 0 7 0V7"/>' },
      { id: 'memory', label: 'Memory & Continuity', icon: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>' },
      { id: 'discussions', label: 'Discussions', icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', badgeFn: function () { var d = LIVE.d('discussions'); return d ? d.discussions.filter(function (x) { return x.state === 'RUNNING'; }).length + ' live' : null; } },
      { id: 'pandawa', label: 'Pandawa', icon: '<circle cx="12" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><line x1="10.5" y1="8.5" x2="7.5" y2="15.5"/><line x1="13.5" y1="8.5" x2="16.5" y2="15.5"/><line x1="9" y1="18" x2="15" y2="18"/>', badgeFn: function () { var d = LIVE.d('runs'); return d ? d.runs.filter(function (r) { return TERMINAL.indexOf(r.state) < 0; }).length + ' active' : null; } }
    ] },
    { group: 'Damar Organs', items: [
      { id: 'projects', label: 'Projects', icon: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>' },
      { id: 'automations', label: 'Automations', icon: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M4.93 4.93l2.12 2.12m9.9 9.9l2.12 2.12M2 12h3m14 0h3M4.93 19.07l2.12-2.12m9.9-9.9l2.12-2.12"/>' },
      { id: 'damar-notch', label: 'Damar Notch', icon: '<rect x="5" y="4" width="14" height="5" rx="2.5"/><rect x="3" y="12" width="18" height="8" rx="2"/>' },
      { id: 'matadewa', label: 'Mata Dewa', icon: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>' },
      { id: 'cyber', label: 'Damar Cyber', icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>' },
      { id: 'finance', label: 'Finance', icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M15 9.5c-.6-1-1.7-1.5-3-1.5-1.7 0-3 .9-3 2.2 0 3 6 1.6 6 4 0 1.3-1.3 2.3-3 2.3-1.4 0-2.6-.6-3.2-1.7"/>' }
    ] },
    { group: 'Models & Providers', items: [
      { id: 'providers', label: 'Providers', icon: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>', badgeFn: function () { var d = LIVE.d('provider'); return d ? d.providers.filter(function (p) { return p.executable; }).length + ' exec' : null; }, badgeClass: 'badge-warn' },
      { id: 'models', label: 'Models', icon: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>' }
    ] },
    { group: 'Tools & Capabilities', items: [
      { id: 'capabilities', label: 'Capabilities Hub', icon: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>', badgeFn: function () { var d = LIVE.d('tools'); return d ? d.total : null; } },
      { id: 'skills', label: 'Skills', icon: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>' },
      { id: 'plugins', label: 'Plugins', icon: '<path d="M12 2v4m-4-2v4m8-4v4M6 6h12a2 2 0 0 1 2 2v5a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6V8a2 2 0 0 1 2-2zm4 13v3m4-3v3"/>' },
      { id: 'mcp', label: 'MCP Servers', icon: '<rect x="2" y="2" width="20" height="8" rx="2" ry="2"/><rect x="2" y="14" width="20" height="8" rx="2" ry="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/>' },
      { id: 'mcp-harnesses', label: 'Katalog Harness (MCP)', icon: '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="12" cy="18" r="3"/><line x1="8.6" y1="7.5" x2="10.7" y2="15.2"/><line x1="15.4" y1="7.5" x2="13.3" y2="15.2"/>' },
      { id: 'mcp-productivity', label: 'Produktivitas (MCP)', icon: '<rect x="2" y="2" width="20" height="8" rx="2" ry="2"/><rect x="2" y="14" width="20" height="8" rx="2" ry="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/>' }
    ] },
    { group: 'System', items: [
      { id: 'runtime', label: 'Runtime', icon: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/>' },
      { id: 'logs', label: 'Logs', icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>' },
      { id: 'diagnostics', label: 'Diagnostics', icon: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>' },
      { id: 'cli', label: 'Damar CLI', icon: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>' }
    ] },
    { group: 'Security', items: [
      { id: 'security', label: 'Security & Governance', icon: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>', badgeFn: function () { var d = LIVE.d('safety'); return d ? (d.stopped ? 'STOP' : d.risk ? d.risk.destructive + ' destr.' : null) : null; }, badgeClass: 'badge-crit' },
      { id: 'settings', label: 'Settings', icon: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>' }
    ] }
  ];

  // ==========================================================================
  // 5. VIEW RENDERERS (pure: state -> HTML)
  // ==========================================================================
  function sessionTokenSeries(ss) {
    if (!ss || !Array.isArray(ss.sessions)) return [];
    return ss.sessions.map(function (s) {
      var t = Number(s.updatedAt || s.createdAt || 0);
      var v = Number(s.tokens && s.tokens.total || 0);
      return { t: t, v: v, label: s.title || s.sessionId };
    }).filter(function (p) { return p.t > 0 && isFinite(p.v); }).sort(function (a, b) { return a.t - b.t; });
  }
  function sessionInputSeries(ss) {
    if (!ss || !Array.isArray(ss.sessions)) return [];
    return ss.sessions.map(function (s) {
      var t = Number(s.updatedAt || s.createdAt || 0);
      var v = Number(s.tokens && s.tokens.input || 0);
      return { t: t, v: v };
    }).filter(function (p) { return p.t > 0 && isFinite(p.v); }).sort(function (a, b) { return a.t - b.t; });
  }
  function receiptTokenSeriesFromLogs() {
    return (state.logs || []).filter(function (e) {
      return e && e.file === 'usage-receipts.jsonl' && e.t > 0 && e.row && (typeof e.row.inputTokens === 'number' || typeof e.row.outputTokens === 'number');
    }).map(function (e) {
      return { t: Number(e.t), v: Number(e.row.inputTokens || 0) + Number(e.row.outputTokens || 0) };
    }).sort(function (a, b) { return a.t - b.t; });
  }

  function renderOverviewView() {
    var lc = LIVE.d('lifecycle'), pv = LIVE.d('provider'), runs = LIVE.d('runs'), ss = LIVE.d('sessions'), bd = LIVE.d('budget'), tl = LIVE.d('tools'), cx = LIVE.d('context');
    var out = lc ? lc.outstanding : null;
    var active = runs ? runs.runs.filter(function (r) { return TERMINAL.indexOf(r.state) < 0; }).length : null;
    var tokens = ss ? ss.sessions.reduce(function (n, s) { return n + (s.tokens && s.tokens.total || 0); }, 0) : null;
    var sSeries = sessionTokenSeries(ss);
    var bdLimits = (bd && bd.limits) || {};
    var html = '<div class="page-header"><div class="page-title-group">' +
       '<h1 class="page-title" style="display:flex;align-items:center;gap:12px;"><img src="damaricon-clean.png" alt="DAMAR" style="width:32px;height:36px;object-fit:contain;filter:drop-shadow(0 0 8px rgba(247,223,148,0.5));" /><span><span class="gold-gradient-text">DAMAR</span> ' + escapeHtml(L('Control Center')) + '</span></h1>' +
      '<p class="page-subtitle">' + escapeHtml(L('Manage intelligence, runtime operations, tools and system governance.')) + '</p></div>' +
      '<div class="page-actions"><button type="button" class="btn btn-secondary" data-jump-view="activity"><span>' + escapeHtml(L('View Sessions')) + '</span></button><button type="button" class="btn btn-primary" data-jump-view="pandawa"><span>' + escapeHtml(L('Pandawa Runs')) + '</span></button></div></div>';
    html += liveStrip();
    html += onboarding();
    html += '<div class="status-strip-grid">';
    html += tile('Runtime State', statusBadgeHtml(lc ? lc.state.state : 'UNREACHABLE'), lc ? L(lc.state.state) : '-', 'SYS-01', lc ? L('Updated') + ' ' + when(lc.state.updatedAt) : readErr('lifecycle'), 'runtime');
    html += tile('Outstanding Work', statusBadgeHtml(out && (out.activeTurns || out.activePandawaRuns || out.activeJobs) ? 'RUNNING' : 'IDLE'), out ? String(out.activeTurns + out.activePandawaRuns + out.activeJobs) : '-', 'SYS-02', out ? out.activeTurns + ' ' + L('turns') + ' • ' + out.activePandawaRuns + ' ' + L('runs') + ' • ' + out.activeJobs + ' ' + L('jobs') : readErr('lifecycle'), 'runtime');
    html += tile('Active Provider', statusBadgeHtml(pv ? (pv.executable ? 'EXECUTABLE' : 'BLOCKED') : 'UNAVAILABLE'), pv ? pv.active : '-', 'SYS-03', pv ? (pv.model || L('no model')) : readErr('provider'), 'providers');
    html += tile('Pandawa Runs', statusBadgeHtml(active ? 'RUNNING' : 'IDLE', active === null ? '-' : active + ' ' + L('active')), runs ? String(runs.runs.length) : '-', 'SYS-04', runs ? runs.queued + ' ' + L('queued (last 32 shown)') : readErr('runs'), 'pandawa');
    html += tile('Session Tokens', statusBadgeHtml(ss ? 'CONFIRMED' : 'UNAVAILABLE', L('Core receipts')), tokens === null ? '-' : fmtInt(tokens), 'SYS-05', ss ? ss.sessions.length + ' ' + L('sessions') + ' • ' + L('cost unavailable') : readErr('sessions'), 'tasks');
    html += tile('Capabilities', statusBadgeHtml(tl ? 'READY' : 'UNAVAILABLE'), tl ? fmtInt(tl.total) : '-', 'SYS-06', tl ? L('tools registered in Core') : readErr('tools'), 'capabilities');
    html += '</div>';

    html += '<div class="grafana-grid">';
    html += grafanaStatPanel({
      span: 4,
      title: 'Total Metered Tokens',
      value: bd ? fmtInt(bd.totalTokens) : '-',
      unit: bd ? 'tok' : '',
      series: sSeries,
      source: 'CORE METER',
      subtitle: bd ? (fmtInt(bd.attempts) + ' permintaan · mode ' + (bd.mode || 'live')) : readErr('budget'),
      jump: 'tasks'
    });
    html += grafanaGaugePanel({
      span: 4,
      title: 'Permintaan vs Batas Anggaran',
      value: bd ? bd.attempts : null,
      max: bdLimits.completions,
      source: 'BUDGET GUARD',
      subtitle: bdLimits.completions ? (fmtInt(bd.attempts) + ' / ' + fmtInt(bdLimits.completions) + ' req') : 'Tanpa batas permintaan',
      unboundedNote: 'Tanpa batas permintaan di pengaturan Core'
    });
    html += cx && cx.system ? grafanaGaugePanel({
      span: 4,
      title: 'Memori Host (' + (cx.system.host || 'Host') + ')',
      value: Number(cx.system.memory),
      max: 100,
      displayValue: cx.system.memory + '%',
      subLabel: 'CPU ' + cx.system.cpu + '% · Up ' + fmtDurationSec(cx.system.uptime),
      subtitle: 'Telemetri sistem langsung dari Core',
      source: 'HOST'
    }) : grafanaStatPanel({
      span: 4,
      title: 'Host Telemetry',
      value: '-',
      subtitle: readErr('context'),
      source: 'HOST'
    });
    html += '</div>';

    html += '<div class="workspace-grid-12">';
    html += panel('Recent Pandawa Runs', runsTable(runs ? runs.runs.slice(-6).reverse() : [], !runs), { span: 7, flush: true, subtitle: 'From Core run ledger' });
    html += panel('Provider Budget', readState('budget', 'budget') || kvList([kv('Mode', bd.mode), kv('Attempts', fmtInt(bd.attempts)), kv('Total tokens', fmtInt(bd.totalTokens)), kv('Blocked', bd.blocked ? 'YES' : 'no')]), { span: 5 });
    html += '</div>';
    return html;
  }
  // First run: connect a provider -> allow models (grant '*') -> start the CLI. Each step is derived from Core state.
  function onboarding() {
    var pv = LIVE.d('provider'), ss = LIVE.d('sessions');
    if (!pv || state.onboardingHidden) return '';
    var live = pv.providers.filter(function (p) { return p.kind === 'live'; });
    var connected = live.length > 0;
    var granted = live.some(function (p) { return p.grantStatus === 'granted'; }), started = !!(ss && ss.sessions.length);
    if (connected && granted && started) return '';
    var id = LANG === 'id';
    var stepCard = function (n, done, title, text, action) {
      return gridCard({
        titleHtml: '<span style="color:var(--gold-champagne);font-family:var(--font-mono);margin-right:6px;">0' + n + '</span>' + escapeHtml(L(title)),
        badge: statusBadgeHtml(done ? 'COMPLETED' : 'PENDING', done ? 'Done' : ('Langkah ' + n)),
        bodyHtml: escapeHtml(text),
        footHtml: done ? '' : ('<span style="flex:1;"></span>' + action)
      });
    };
    return panel('Get started', cardGrid([
      stepCard(1, connected, 'Connect a model provider', id ? 'Endpoint OpenAI atau Anthropic compatible pilihan Anda (cloud atau lokal). API key dikirim ke Core sekali dan tidak pernah ditampilkan lagi.' : 'Any OpenAI or Anthropic compatible endpoint you choose (cloud or local). The API key goes to Core once and is never shown again.', btn('Connect…', 'data-onboard="connect"', 'btn-primary')),
      stepCard(2, granted, 'Allow models (grant *)', id ? 'Model grant mengizinkan inferensi live. Default: semua model (*), 30 hari, tanpa batas tambahan.' : 'A model grant allows live inference. Default: every model (*), 30 days, no extra limits.', btn('Grant…', 'data-onboard="grant"', 'btn-primary')),
      stepCard(3, started, 'Start the DAMAR CLI', id ? 'Jalankan damar.cmd di terminal. Sesi CLI akan muncul di sini.' : 'Run damar.cmd in a terminal. Its sessions appear here.', mono('damar.cmd'))
    ]), { badge: btn('Hide', 'data-hide-onboarding="1"', 'btn-ghost') });
  }
  function readErr(k) { var r = state.core[k]; return r && !r.ok ? 'Core: ' + r.error : 'loading…'; }

  function runsTable(list, loading) {
    if (loading) return readState('runs', 'Pandawa runs') || '';
    var cards = list.map(function (r) {
      var canCancel = TERMINAL.indexOf(r.state) < 0 && !r.cancelRequested;
      return gridCard({
        titleHtml: '<span style="font-weight:700;color:var(--damar-gold-bright);">' + escapeHtml(r.worker || 'pandawa') + '</span>',
        subHtml: mono(r.runId || '-'),
        badge: statusBadgeHtml(r.state) + (r.cancelRequested ? ' <span class="badge badge-review">' + escapeHtml(L('cancel requested')) + '</span>' : ''),
        meta: [
          ['Provider / model', escapeHtml((r.provider || '-') + ' / ' + (r.model || '-'))],
          ['Attempts', '<span class="td-num">' + fmtInt(r.attempts) + '</span>']
        ],
        bodyHtml: (r.error || r.reason || r.outputPreview) ? escapeHtml(String(r.error || r.reason || r.outputPreview).slice(0, 220)) : '',
        footHtml: canCancel ? ('<span style="flex:1;"></span>' + btn('Cancel', 'data-cancel-run="' + escapeHtml(r.runId) + '"', 'btn-danger')) : ''
      });
    });
    return cardGrid(cards, 'No Pandawa runs recorded in this Core session.');
  }

  function renderSessionsView() {
    var ss = LIVE.d('sessions');
    var html = pageHeader('WORKSPACE • CORE SESSION LEDGER', 'Sessions', 'CLI and Control sessions recorded by Core (append-only ledger). Open a session to inspect its conversation, operations and usage.');
    if (!ss) return html + panel('Sessions', readState('sessions', 'sessions'), { flush: true });
    if (ss.ledger && (ss.ledger.corruptLines.length || ss.ledger.tornTail)) html += '<div class="governance-strip"><div class="gov-strip-items">' + statusBadgeHtml('WARN', L('Ledger disclosure')) + '<span class="gov-kv"><span class="gov-k">' + escapeHtml(L('Corrupt lines:')) + '</span><span class="gov-v">' + escapeHtml(ss.ledger.corruptLines.join(', ') || L('none')) + '</span></span><span class="gov-kv"><span class="gov-k">' + escapeHtml(L('Torn tail:')) + '</span><span class="gov-v">' + L(ss.ledger.tornTail ? 'yes' : 'no') + '</span></span></div></div>';
    var totalTokens = ss.sessions.reduce(function (n, s) { return n + (s.tokens && s.tokens.total || 0); }, 0);
    var totalMsgs = ss.sessions.reduce(function (n, s) { return n + (s.messages || 0); }, 0);
    var attachedCount = ss.sessions.filter(function (s) { return s.attached && !s.closed; }).length;
    var sSeries = sessionTokenSeries(ss);
    html += '<div class="grafana-grid">' +
      grafanaStatPanel({ span: 3, title: 'Total Sesi Tercatat', value: fmtInt(ss.sessions.length), subtitle: attachedCount + ' sesi sedang aktif terikat', source: 'LEDGER' }) +
      grafanaStatPanel({ span: 3, title: 'Sesi Aktif (Attached)', value: fmtInt(attachedCount), tone: attachedCount > 0 ? 'ok' : '', subtitle: (ss.sessions.length - attachedCount) + ' sesi idle / tertutup', source: 'LEASE' }) +
      grafanaStatPanel({ span: 3, title: 'Total Pesan Percakapan', value: fmtInt(totalMsgs), subtitle: 'Akumulasi lintas sesi ledger', source: 'LEDGER' }) +
      grafanaStatPanel({ span: 3, title: 'Token Ledger Sesi', value: fmtInt(totalTokens), unit: 'tok', series: sSeries, subtitle: 'Dari tanda terima sesi Core', source: 'RECEIPTS' }) +
      '</div>';
    var cards = ss.sessions.map(function (s) {
      var stBadge = statusBadgeHtml(s.closed ? 'CLOSED' : s.attached ? 'ATTACHED' : 'IDLE') +
        (s.unresolvedOperations && s.unresolvedOperations.length ? ' ' + statusBadgeHtml('OUTCOME_UNKNOWN', s.unresolvedOperations.length + ' ' + L('unknown')) : '');
      return gridCard({
        title: s.title || 'Sesi DAMAR',
        subHtml: mono(s.sessionId.slice(0, 16) + '…'),
        badge: stBadge,
        meta: [
          ['Model', escapeHtml((s.provider || '-') + ' / ' + (s.model || '-'))],
          ['Tokens', '<span class="td-num">' + fmtInt(s.tokens && s.tokens.total || 0) + (s.tokens && s.tokens.complete ? '' : ' <span style="color:var(--text-muted);">' + escapeHtml(L('(incomplete)')) + '</span>') + '</span>'],
          ['In / Out', '<span class="td-num">' + fmtInt(s.tokens && s.tokens.input || 0) + ' / ' + fmtInt(s.tokens && s.tokens.output || 0) + '</span>'],
          ['Messages', '<span class="td-num">' + fmtInt(s.messages || 0) + ' msg · ' + fmtInt(s.subagentRuns || 0) + ' sub-run</span>'],
          ['Workspace', '<span style="font-family:var(--font-mono);font-size:11px;">' + escapeHtml(s.cwd || '-') + '</span>'],
          ['Updated', escapeHtml(when(s.updatedAt))]
        ],
        footHtml: '<span style="flex:1;"></span>' + btn('Inspect', 'data-inspect-session="' + escapeHtml(s.sessionId) + '"', 'btn-primary')
      });
    });
    html += panel('Session Ledger', cardGrid(cards, 'No sessions yet. Sessions are created by the DAMAR CLI.'), { flush: true, subtitle: ss.sessions.length + ' ' + L('sessions') });
    return html;
  }

  function renderUsageView() {
    var ss = LIVE.d('sessions'), bd = LIVE.d('budget'), pa = LIVE.d('padmin'), pv = LIVE.d('provider');
    var meter = pa && pa.meter ? pa.meter : null;
    var html = pageHeader('WORKSPACE • TOKEN RECEIPTS & TELEMETRY', 'Usage', 'Token usage from Core durable receipts per session. Cost is shown only when Core has rate provenance.');
    var bdLimits = (bd && bd.limits) || (meter && meter.limits) || {};
    var bdLimit = function (v) { return v == null ? L('Tanpa batas') : fmtInt(v); };

    // Time-range selector over the real session ledger (the only Core source with timestamps).
    var range = state.usageRange || 'all';
    var rangeCutoff = range === '1h' ? Date.now() - 3600000 : range === '24h' ? Date.now() - 86400000 : range === '7d' ? Date.now() - 604800000 : 0;
    var allSessions = ss && Array.isArray(ss.sessions) ? ss.sessions : [];
    var sessions = rangeCutoff ? allSessions.filter(function (s) { var t = Number(s.updatedAt || s.createdAt || 0); return t > 0 && t >= rangeCutoff; }) : allSessions;
    var rangeName = { all: 'Semua', '1h': '1 jam', '24h': '24 jam', '7d': '7 hari' }[range] || 'Semua';
    html += '<div class="usage-range-bar"><span class="usage-range-label">Rentang waktu</span><div class="segmented-tabs">' +
      [['all', 'Semua'], ['1h', '1 jam'], ['24h', '24 jam'], ['7d', '7 hari']].map(function (p) {
        return '<button type="button" class="seg-tab' + (range === p[0] ? ' active' : '') + '" data-usage-range="' + p[0] + '">' + escapeHtml(p[1]) + '</button>';
      }).join('') + '</div>' +
      '<span class="usage-range-note">' + escapeHtml(L('Sesi dalam rentang:')) + ' ' + fmtInt(sessions.length) + ' / ' + fmtInt(allSessions.length) + ' · ' + escapeHtml(rangeName) + '</span></div>';

    var rs = { sessions: sessions };
    var sessTotalPts = sessionTokenSeries(rs);
    var sessInPts = sessionInputSeries(rs);
    var logReceiptPts = receiptTokenSeriesFromLogs();
    var tsSeries = [];
    if (sessTotalPts.length >= 2) {
      tsSeries.push({ name: 'Total token sesi', points: sessTotalPts, color: 'var(--gold-bright)', fill: 'rgba(247,223,148,0.16)' });
      if (sessInPts.length >= 2) tsSeries.push({ name: 'Token input sesi', points: sessInPts, color: 'var(--status-success)' });
    } else if (logReceiptPts.length >= 2) {
      tsSeries.push({ name: 'Token receipt jurnal', points: logReceiptPts, color: 'var(--gold-bright)', fill: 'rgba(247,223,148,0.16)' });
    } else if (sessTotalPts.length === 1) {
      tsSeries.push({ name: 'Total token sesi', points: sessTotalPts, color: 'var(--gold-bright)' });
    }

    var sessionInSum = ss ? sessions.reduce(function (n, s) { return n + (s.tokens && s.tokens.input || 0); }, 0) : null;
    var sessionOutSum = ss ? sessions.reduce(function (n, s) { return n + (s.tokens && s.tokens.output || 0); }, 0) : null;
    var sessionTokSum = ss ? sessions.reduce(function (n, s) { return n + (s.tokens && s.tokens.total || 0); }, 0) : null;
    var receipts = (state.logs || []).filter(function (e) { return e && e.file === 'usage-receipts.jsonl' && e.row; }).map(function (e) { return e.row; });

    // Big number cards: requests, input tokens, cache tokens, output tokens, estimated cost.
    // Cache and money cost are never invented: Core reports no cache field and no rate provenance.
    html += '<div class="grafana-grid">';
    html += grafanaStatPanel({
      span: 3,
      title: 'Total Permintaan',
      value: bd ? fmtInt(bd.attempts) : '-',
      source: 'BUDGET GUARD',
      subtitle: bd ? (bdLimits.completions ? fmtInt(bd.attempts) + ' dari ' + fmtInt(bdLimits.completions) + ' batas' : 'Tanpa batas permintaan di Core') : readErr('budget')
    });
    html += grafanaStatPanel({
      span: 3,
      title: 'Token Masuk',
      value: sessionInSum !== null ? fmtInt(sessionInSum) : '-',
      unit: sessionInSum !== null ? 'tok' : '',
      source: 'SESSION LEDGER',
      subtitle: ss ? (fmtInt(sessions.length) + ' sesi dalam rentang ' + rangeName) : readErr('sessions')
    });
    html += grafanaStatPanel({
      span: 3,
      title: 'Token Cache',
      value: 'Tidak tersedia',
      source: 'RECEIPTS',
      subtitle: 'Core tidak melaporkan token cache pada receipt sesi ini; angka tidak dikarang.'
    });
    html += grafanaStatPanel({
      span: 3,
      title: 'Token Keluar',
      value: sessionOutSum !== null ? fmtInt(sessionOutSum) : '-',
      unit: sessionOutSum !== null ? 'tok' : '',
      source: 'SESSION LEDGER',
      subtitle: ss ? ('Total ' + fmtInt(sessionTokSum) + ' token sesi dalam rentang') : readErr('sessions')
    });
    html += grafanaStatPanel({
      span: 3,
      title: 'Perkiraan Biaya',
      value: 'Tidak tersedia',
      source: 'COST',
      subtitle: 'Tanpa rate provenance resmi dari Core; biaya uang tidak diestimasi.'
    });
    html += grafanaStatPanel({
      span: 3,
      title: 'Total Token Meter Core',
      value: bd ? fmtInt(bd.totalTokens) : '-',
      unit: bd ? 'tok' : '',
      series: sessTotalPts,
      source: 'CORE METER',
      subtitle: bd ? (fmtInt(bd.attempts) + ' permintaan kumulatif · ' + (bd.blocked ? 'DIBLOKIR' : 'aktif')) : readErr('budget')
    });
    html += grafanaGaugePanel({
      span: 3,
      title: 'Permintaan vs Batas',
      value: bd ? bd.attempts : null,
      max: bdLimits.completions,
      source: 'BUDGET GUARD',
      subtitle: bdLimits.completions ? (fmtInt(bd.attempts) + ' dari ' + fmtInt(bdLimits.completions)) : 'Tanpa batas permintaan',
      unboundedNote: 'Tanpa batas permintaan di pengaturan Core'
    });
    html += grafanaGaugePanel({
      span: 3,
      title: 'Token vs Batas Anggaran',
      value: bd ? bd.totalTokens : null,
      max: bdLimits.totalTokens,
      source: 'BUDGET GUARD',
      subtitle: bdLimits.totalTokens ? (fmtCompact(bd.totalTokens) + ' dari ' + fmtCompact(bdLimits.totalTokens)) : 'Tanpa batas total token',
      unboundedNote: 'Tanpa batas total token di pengaturan Core'
    });
    html += '</div>';

    // Provider node map (real providers, real status, real key/model counts).
    var nodeProviders = pv ? (pv.providers || []).filter(function (x) { return x.kind === 'live' && !x.virtual; }) : [];
    var nodeMapHtml = nodeProviders.length
      ? '<div class="usage-node-map"><div class="usage-node-core"><span class="usage-node-core-name">DAMAR Core</span><span class="usage-node-core-sub">' + escapeHtml(fmtInt(nodeProviders.length) + ' provider tersambung') + '</span></div>' +
        '<div class="usage-node-list">' + nodeProviders.map(function (x) {
          var mm = state.models[x.id], modelCount = mm && mm.ok ? (mm.data.models || []).length : 0;
          var c = padminConn(x.id), keyCount = c && Array.isArray(c.keys) ? c.keys.length : 0;
          var st = pv.active === x.id ? 'ACTIVE' : x.executable ? 'READY' : 'BLOCKED';
          return '<div class="usage-node"><div class="usage-node-head"><span class="usage-node-name">' + escapeHtml(x.label || x.id) + '</span>' +
            statusBadgeHtml(st, st === 'ACTIVE' ? 'Aktif' : st === 'READY' ? 'Siap' : 'Terblokir') + '</div>' +
            '<div class="usage-node-meta">' + escapeHtml(fmtInt(modelCount) + ' model · ' + fmtInt(keyCount) + ' kunci') + '</div></div>';
        }).join('') + '</div></div>'
      : '<div style="padding:14px;text-align:center;color:var(--text-muted);font-size:12px;">Core belum melaporkan provider tersambung.</div>';
    html += '<div class="grafana-grid">';
    html += grafanaTimeSeriesPanel({
      span: 8,
      title: 'Deret Waktu Pemakaian Token (Stempel Waktu Nyata Core)',
      source: 'CORE LEDGER',
      unit: 'tok',
      series: tsSeries,
      emptyText: 'Belum ada riwayat sesi berstempel waktu untuk digambar sebagai deret waktu. Nilai kumulatif asli ditampilkan pada panel Stat di atas tanpa data karangan.'
    });
    html += '<div class="grafana-panel gf-span-4"><div class="grafana-head"><span class="grafana-title">Peta Simpul Provider</span><span class="grafana-source-tag">REGISTRY</span></div>' +
      '<div class="grafana-body">' + nodeMapHtml + '</div></div>';
    html += '</div>';

    // Latest requests from the durable receipt journal. Receipts carry no timestamp field, so the
    // list shows tail order and states that plainly instead of inventing times.
    var latest = receipts.slice(-8).reverse();
    var receiptRows = latest.map(function (r) {
      var stt = String(r.status || '');
      var badge = stt === 'CONFIRMED' ? statusBadgeHtml('CONFIRMED', 'Terkonfirmasi') : stt === 'ESTIMATED' ? statusBadgeHtml('PENDING', 'Estimasi') : statusBadgeHtml('WARN', stt || 'Tanpa status');
      return '<div class="pd-row"><div class="pd-row-main"><span class="pd-row-title">' + escapeHtml((r.provider || '-') + '/' + (r.model || '-')) + '</span>' +
        '<code class="pd-row-id">' + escapeHtml(r.receiptId ? String(r.receiptId).slice(0, 28) : '') + '</code></div>' +
        '<div class="pd-row-meta">' + badge + '<span>' + escapeHtml('in ' + fmtInt(r.inputTokens) + ' · out ' + fmtInt(r.outputTokens)) + '</span></div></div>';
    }).join('');
    var receiptListHtml = latest.length
      ? '<div class="pd-rows">' + receiptRows + '</div><div class="pd-note">Receipt Core tidak membawa stempel waktu; urutan mengikuti tail jurnal (maks. 60 baris terakhir).</div>'
      : '<div style="padding:14px;text-align:center;color:var(--text-muted);font-size:12px;">Belum ada receipt pemakaian pada tail jurnal Core.</div>';

    // Tokens per hour from real session updatedAt values (no synthetic buckets).
    var hourBuckets = {};
    sessions.forEach(function (s) {
      var t = Number(s.updatedAt || s.createdAt || 0);
      if (!t) return;
      var d = new Date(t); d.setMinutes(0, 0, 0);
      var k = d.getTime();
      hourBuckets[k] = (hourBuckets[k] || 0) + Number(s.tokens && s.tokens.total || 0);
    });
    var hourRows = Object.keys(hourBuckets).map(Number).sort(function (a, b) { return a - b; }).map(function (k) {
      var d = new Date(k);
      return { label: d.toLocaleString(LANG === 'id' ? 'id-ID' : 'en-US', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }), value: hourBuckets[k], displayValue: fmtInt(hourBuckets[k]) + ' tok' };
    });

    html += '<div class="grafana-grid">';
    html += '<div class="grafana-panel gf-span-6"><div class="grafana-head"><span class="grafana-title">Permintaan Terbaru (Receipt Jurnal)</span><span class="grafana-source-tag">USAGE RECEIPTS</span></div>' +
      '<div class="grafana-body">' + receiptListHtml + '</div></div>';
    html += grafanaBarGaugePanel({
      span: 6,
      title: 'Token Tercatat per Jam',
      source: 'SESSIONS',
      rows: hourRows,
      emptyText: 'Belum ada sesi berstempel waktu pada rentang ini.',
      subtitle: 'Akumulasi tokens.total sesi pada jam updatedAt; bukan estimasi.'
    });
    html += '</div>';

    // Top provider and model by real session tokens.
    var aggSessions = function (keyFn) {
      var map = {};
      sessions.forEach(function (s) {
        var k = keyFn(s);
        if (!k) return;
        map[k] = (map[k] || 0) + Number(s.tokens && s.tokens.total || 0);
      });
      return Object.keys(map).map(function (k) { return { key: k, value: map[k] }; }).sort(function (a, b) { return b.value - a.value; }).slice(0, 6).map(function (r) {
        return { label: r.key, value: r.value, displayValue: fmtInt(r.value) + ' tok' };
      });
    };
    var providerBars = aggSessions(function (s) { return s.provider || '-'; });
    var modelBars = aggSessions(function (s) { return (s.provider || '-') + '/' + (s.model || '-'); });
    html += '<div class="grafana-grid">';
    html += grafanaBarGaugePanel({ span: 6, title: 'Provider Teratas (Token Sesi)', source: 'SESSIONS', rows: providerBars, emptyText: 'Belum ada token provider pada rentang ini.' });
    html += grafanaBarGaugePanel({ span: 6, title: 'Model Teratas (Token Sesi)', source: 'SESSIONS', rows: modelBars, emptyText: 'Belum ada token model pada rentang ini.' });
    html += '</div>';

    // Per-model usage rows from the session ledger (div rows, no table).
    var perModel = {};
    sessions.forEach(function (s) {
      var key = (s.provider || '-') + '/' + (s.model || '-');
      var b = perModel[key] || (perModel[key] = { sessions: 0, input: 0, output: 0, total: 0, incomplete: 0 });
      b.sessions++;
      b.input += Number(s.tokens && s.tokens.input || 0);
      b.output += Number(s.tokens && s.tokens.output || 0);
      b.total += Number(s.tokens && s.tokens.total || 0);
      if (!(s.tokens && s.tokens.complete)) b.incomplete++;
    });
    var perModelRows = Object.keys(perModel).sort(function (a, b) { return perModel[b].total - perModel[a].total; }).map(function (k) {
      var b = perModel[k];
      return '<div class="pd-row"><div class="pd-row-main"><code class="pd-row-id">' + escapeHtml(k) + '</code></div>' +
        '<div class="pd-row-meta"><span>' + escapeHtml(fmtInt(b.sessions) + ' sesi') + '</span><span>' + escapeHtml('in ' + fmtInt(b.input)) + '</span><span>' + escapeHtml('out ' + fmtInt(b.output)) + '</span><span class="pd-row-total">' + escapeHtml(fmtInt(b.total) + ' tok') + '</span>' +
        (b.incomplete ? statusBadgeHtml('PENDING', fmtInt(b.incomplete) + ' belum lengkap') : '') + '</div></div>';
    }).join('');
    html += panel('Pemakaian per Model', perModelRows ? '<div class="pd-rows">' + perModelRows + '</div>' : cardGrid([], 'Belum ada pemakaian model pada rentang ini.'), { flush: true, subtitle: 'Dari ledger sesi Core, rentang ' + rangeName });

    html += '<div class="workspace-grid-12">';
    html += panel('Provider Budget', bd ? kvList([
      kv('Attempts', fmtInt(bd.attempts)),
      kv('Tokens used', fmtInt(bd.totalTokens)),
      kv('Blocked', bd.blocked ? L('Yes') : L('No')),
      kv('Runaway guard, total tokens', bdLimit(bdLimits.totalTokens)),
      kv('Runaway guard, per request', bdLimit(bdLimits.maxTokens)),
      kv('Runaway guard, requests', bdLimit(bdLimits.completions)),
      kv('Usage reporting', bd.usageReporting && Object.keys(bd.usageReporting).length ? L('Recorded by Core') : '-')
    ]) : readState('budget', 'budget'), { span: 4 });

    var sessionCards = sessions.map(function (s) {
      var u = state.usage[s.sessionId];
      var inOut = u ? (u.ok ? (fmtInt(u.data.inputTokens) + ' / ' + fmtInt(u.data.outputTokens)) : statusBadgeHtml('ERROR', u.error)) : (fmtInt(s.tokens.input) + ' / ' + fmtInt(s.tokens.output));
      var badge = u && u.ok ? statusBadgeHtml(u.data.complete ? 'CONFIRMED' : 'PENDING', u.data.complete ? 'complete' : 'incomplete') : statusBadgeHtml(s.tokens && s.tokens.complete ? 'CONFIRMED' : 'IDLE', s.tokens && s.tokens.complete ? 'ledger' : 'ringkasan');
      return gridCard({
        title: s.title || 'Sesi DAMAR',
        subHtml: mono(s.sessionId.slice(0, 14) + '…'),
        badge: badge,
        meta: [
          ['In / Out tokens', '<span class="td-num">' + inOut + '</span>'],
          ['Total tokens', '<span class="td-num">' + fmtInt(u && u.ok ? u.data.totalTokens : (s.tokens && s.tokens.total || 0)) + '</span>'],
          ['Receipts', u && u.ok ? escapeHtml(u.data.confirmedReceipts + ' confirmed, ' + u.data.unknownUsageReceipts + ' unknown') : '-'],
          ['Cost', u && u.ok ? escapeHtml(typeof u.data.cost === 'number' ? fmtInt(u.data.cost) : L('Unavailable')) : statusBadgeHtml('UNAVAILABLE', 'Unavailable')]
        ],
        footHtml: u && u.ok ? '' : ('<span style="flex:1;"></span>' + btn('Load receipts', 'data-load-usage="' + escapeHtml(s.sessionId) + '"', 'btn-primary'))
      });
    });
    html += panel('Per-session usage', ss ? cardGrid(sessionCards, 'No sessions in this range.') : readState('sessions', 'sessions'), { span: 8, flush: true });

    // Confirmed tokens per Pandawa member (Core usage receipts, byMember) for the sessions whose receipts are loaded.
    var members = {};
    Object.keys(state.usage).forEach(function (sid) {
      var u = state.usage[sid];
      if (u && u.ok && u.data.byMember) {
        Object.keys(u.data.byMember).forEach(function (m) {
          var b = u.data.byMember[m], t = members[m] || (members[m] = { inputTokens: 0, outputTokens: 0, receipts: 0 });
          t.inputTokens += b.inputTokens; t.outputTokens += b.outputTokens; t.receipts += b.receipts;
        });
      }
    });
    var memberNames = Object.keys(members).sort();
    var memberBars = memberNames.length ? '<div class="grafana-grid" style="margin-bottom:14px;">' + grafanaBarGaugePanel({
      span: 12,
      title: 'Proporsi Pemakaian Token per Anggota Pandawa',
      source: 'RECEIPTS BY MEMBER',
      rows: memberNames.map(function (m) {
        var tot = members[m].inputTokens + members[m].outputTokens;
        return { label: m, value: tot, displayValue: fmtInt(tot) + ' tok (' + fmtInt(members[m].receipts) + ' rcpt)' };
      })
    }) + '</div>' : '';
    var memberCards = memberNames.map(function (m) {
      return gridCard({
        titleHtml: '<span style="color:var(--damar-gold-bright);font-weight:700;">' + escapeHtml(m) + '</span>',
        badge: statusBadgeHtml('CONFIRMED', fmtInt(members[m].receipts) + ' receipts'),
        meta: [
          ['Input tokens', '<span class="td-num">' + fmtInt(members[m].inputTokens) + '</span>'],
          ['Output tokens', '<span class="td-num">' + fmtInt(members[m].outputTokens) + '</span>'],
          ['Total', '<span class="td-num">' + fmtInt(members[m].inputTokens + members[m].outputTokens) + '</span>']
        ]
      });
    });
    html += panel('Usage by Pandawa member', memberBars + cardGrid(memberCards, 'Load a session\'s receipts to see which Pandawa member used how many tokens.'), { span: 12, flush: true });
    html += '</div>';
    return html;
  }

  function renderCapabilitiesView(forced) {
    var tab = forced || state.capabilityFilter || 'Tools';
    var html = pageHeader('AI INFRASTRUCTURE • CAPABILITIES', 'Capabilities Hub', 'Kelola tool, plugin, agen, skill, dan server MCP yang terdaftar di DAMAR Core. Penambahan dan penghapusan berjalan lewat registry dan loader kanonis Core; rahasia tidak pernah ditampilkan.',
      '<div class="segmented-tabs">' + ['Tools', 'Plugins', 'Agents', 'Skills', 'MCP'].map(function (t) { return '<button type="button" class="seg-tab' + (t === tab ? ' active' : '') + '" data-cap-tab="' + t + '">' + escapeHtml(L(t)) + '</button>'; }).join('') + '</div>');
    var body;
    if (tab === 'Tools') {
      var t = LIVE.d('tools');
      if (!t) body = readState('tools', 'tools');
      else {
        var byPlugin = {};
        t.tools.forEach(function (x) { byPlugin[x.pluginId || 'core'] = (byPlugin[x.pluginId || 'core'] || 0) + 1; });
        var statsHtml = '<div class="grafana-grid">' +
          grafanaStatPanel({ span: 4, title: 'Tool Terdaftar di Core', value: fmtInt(t.total || t.tools.length), subtitle: Object.keys(byPlugin).length + ' modul penyedia tool', source: 'CORE REGISTRY' }) +
          grafanaBarGaugePanel({
            span: 8,
            title: 'Distribusi Tool per Modul / Plugin',
            source: 'TOOL REGISTRY',
            rows: Object.keys(byPlugin).sort(function (a, b) { return byPlugin[b] - byPlugin[a]; }).slice(0, 6).map(function (k) {
              return { label: k, value: byPlugin[k], displayValue: fmtInt(byPlugin[k]) + ' tool' };
            })
          }) + '</div>';
        body = statsHtml + cardGrid(t.tools.map(function (x) {
          return gridCard({
            titleHtml: '<code class="model-code-pill">' + escapeHtml(x.id) + '</code>',
            badge: '<span class="badge badge-gold">' + escapeHtml(x.pluginId || 'core') + '</span>',
            bodyHtml: escapeHtml(x.description || '-')
          });
        }), 'Belum ada tool terdaftar di Core.');
      }
    } else if (tab === 'Plugins') {
      var kapP = state.kapabilitas; if (!kapP) ensureKapabilitas();
      var addBarP = '<div style="display:flex;justify-content:flex-end;margin:0 0 12px;">' + btn('+ Pasang plugin…', 'data-kap-plugin-add="1"', 'btn-primary') + '</div>';
      if (kapP && kapP.ok) {
        var pItems = kapP.data.plugins.items || [];
        body = addBarP + cardGrid(pItems.map(function (x) {
          var status = x.loaded ? statusBadgeHtml('ACTIVE', 'Dimuat') : (x.valid === false ? statusBadgeHtml('ERROR', 'Manifest tidak valid') : statusBadgeHtml('DISABLED', 'Tidak dimuat'));
          var acts = x.source === 'user' && x.id
            ? btn(x.loaded ? 'Nonaktifkan' : 'Aktifkan', 'data-kap-plugin-toggle="' + escapeHtml(x.id) + '" data-enabled="' + (x.loaded ? 'true' : 'false') + '"') + ' ' + btn('Hapus', 'data-kap-plugin-remove="' + escapeHtml(x.id) + '"', 'btn-danger')
            : '<span style="font-size:11.5px;color:var(--text-muted);">' + escapeHtml(L('Bawaan Core')) + '</span>';
          return gridCard({
            title: x.name || x.id,
            subHtml: mono('v' + (x.version || '-')),
            badge: status,
            meta: [
              ['Sumber', escapeHtml(x.source === 'user' ? L('Pengguna') : L('Bawaan'))],
              ['Jumlah Tool', '<span class="td-num">' + fmtInt(x.toolCount || 0) + '</span>']
            ],
            footHtml: '<span style="flex:1;"></span><div style="display:flex;gap:6px;flex-wrap:wrap;">' + acts + '</div>'
          });
        }), 'Belum ada plugin yang terdaftar di Core.') +
        (pItems.some(function (x) { return x.valid === false; }) ? '<p style="padding:10px 4px 0;font-size:12px;color:var(--text-secondary);">' + escapeHtml(L('Plugin bertanda manifest tidak valid terpasang di folder pengguna tetapi ditolak loader. Hapus dari daftar di atas atau perbaiki manifestnya.')) + '</p>' : '');
      } else {
        var p = LIVE.d('plugins');
        body = addBarP + (kapP && !kapP.ok ? '<div style="padding:10px 0;font-size:12px;">' + statusBadgeHtml('ERROR', kapP.error) + '</div>' : '') +
          (p ? cardGrid((p.plugins || []).map(function (x) {
            return gridCard({
              title: x.name,
              subHtml: mono('v' + (x.version || '-')),
              badge: '<span class="badge badge-gold">' + escapeHtml(x.category || 'plugin') + '</span>',
              meta: [
                ['Tools', '<span class="td-num">' + fmtInt(x.toolCount || 0) + '</span>'],
                ['Permissions', escapeHtml((x.permissions || []).join(', ') || '-')]
              ],
              bodyHtml: escapeHtml(x.description || '')
            });
          })) : readState('plugins', 'plugins'));
      }
    } else if (tab === 'Agents') {
      var a = LIVE.d('agents');
      body = a ? cardGrid((a.agents || []).map(function (x) {
        return gridCard({
          titleHtml: '<span style="color:var(--damar-gold-bright);font-weight:700;">' + escapeHtml(x.label || x.id) + '</span>',
          subHtml: mono(x.id || '-'),
          badge: statusBadgeHtml(x.online ? 'ONLINE' : 'OFFLINE'),
          meta: [['Kind', escapeHtml(x.kind || 'pandawa')]],
          bodyHtml: escapeHtml(shortRole(x))
        });
      }), 'Belum ada agen terdaftar.') : readState('agents', 'agents');
    } else if (tab === 'MCP') {
      var m = LIVE.d('mcp');
      var kapM = state.kapabilitas; if (!kapM) ensureKapabilitas();
      var addBarM = '<div style="display:flex;justify-content:flex-end;margin:10px 0 12px;">' + btn('+ Tambah server MCP…', 'data-kap-mcp-add="1"', 'btn-primary') + '</div>';
      var noteM = '<p style="padding:12px 2px 0;font-size:12px;color:var(--text-secondary);">' + escapeHtml(L('Registry MCP Damar memakai transport stdio: server adalah proses lokal yang dijalankan Core lewat perintahnya. Server yang tersimpan langsung dijalankan; registry tidak memiliki status nonaktif, jadi menonaktifkan server berarti menghapusnya dari registry.')) + '</p>';
      var mcpStats = m ? '<div class="grafana-grid">' +
        grafanaStatPanel({ span: 4, title: 'DAMAR MCP Server', value: m.server ? (m.server.name || 'damar-mcp') : '-', subtitle: m.server && m.server.destructiveHidden ? 'Tool destruktif disembunyikan' : 'Aktif', source: 'CORE MCP' }) +
        grafanaGaugePanel({ span: 4, title: 'Tool MCP Terekspos', value: m.server ? m.server.exposed : null, max: m.server ? m.server.total : null, source: 'MCP EXPOSURE', subtitle: m.server ? (m.server.exposed + ' dari ' + m.server.total + ' tool') : '-' }) +
        grafanaStatPanel({ span: 4, title: 'Klien MCP Berjalan', value: m.clients ? fmtInt(m.clients.running) : '0', subtitle: m.clients ? (fmtInt(m.clients.bridged) + ' bridged ke Core') : '-', source: 'MCP CLIENTS', tone: m.clients && m.clients.running > 0 ? 'ok' : '' }) +
        '</div>' : '';
      var srvGrid;
      if (kapM && kapM.ok) {
        srvGrid = cardGrid((kapM.data.mcp.servers || []).map(function (x) {
          var cmdText = x.command + (x.args && x.args.length ? ' ' + x.args.join(' ') : '');
          return gridCard({
            title: x.id,
            subHtml: mono(cmdText),
            badge: statusBadgeHtml(x.running ? 'RUNNING' : 'IDLE', x.running ? 'Berjalan' : 'Terkonfigurasi'),
            meta: [['Tool', escapeHtml((x.tools || []).join(', ') || (x.lastError ? String(x.lastError) : '-'))]],
            footHtml: '<span style="flex:1;"></span>' + btn('Hapus', 'data-kap-mcp-remove="' + escapeHtml(x.id) + '"', 'btn-danger')
          });
        }), 'Belum ada server MCP klien yang terkonfigurasi di Core.');
      } else {
        srvGrid = m ? cardGrid((m.servers || []).map(function (x) {
          return gridCard({
            title: x.name || x.id,
            subHtml: mono(x.command || x.url || x.transport || '-'),
            badge: statusBadgeHtml(x.online ? 'RUNNING' : 'IDLE'),
            meta: [['Environment', escapeHtml(x.env ? Object.keys(x.env).map(function (k) { return k + '=' + REDACTED; }).join(', ') : '-')]]
          });
        }), 'No MCP client servers configured in Core.') : readState('mcp', 'MCP servers');
      }
      body = mcpStats + addBarM + srvGrid + noteM;
    } else {
      var st = state.settings;
      if (!st) ensureSettings();
      var sr = state.skillsRegistry;
      if (!sr) ensureSkillsRegistry();
      var counts = sr && sr.ok && sr.data && sr.data.counts ? sr.data.counts : null;
      var totalCount = sr && sr.ok && sr.data ? sr.data.total : (st && st.ok && st.data.availableSkills ? st.data.availableSkills.length : 0);
      var filteredTotal = sr && sr.ok && sr.data ? sr.data.filteredTotal : totalCount;
      var srItems = sr && sr.ok && sr.data && Array.isArray(sr.data.items) ? sr.data.items : (st && st.ok && Array.isArray(st.data.availableSkills) ? st.data.availableSkills : []);
      var curOff = sr && sr.ok && sr.data ? sr.data.offset : 0;
      var curLim = sr && sr.ok && sr.data ? sr.data.limit : 100;
      var summaryLine = counts
        ? '<span style="font-size:12px;color:var(--text-secondary);">Total <strong>' + fmtInt(totalCount) + '</strong> skill (Bawaan: ' + fmtInt(counts.builtin) + ' · Lokal: ' + fmtInt(counts.local) + ' · Profil/Workspace: ' + fmtInt(counts.owner) + ')</span>'
        : '<span style="font-size:12px;color:var(--text-secondary);">Memuat indeks registry skill Core…</span>';
      var filterBtns = [['all', 'Semua'], ['builtin', 'Bawaan'], ['local', 'Library Lokal'], ['owner', 'Profil']].map(function (pair) {
        return '<button type="button" class="seg-tab' + (state.skillsSource === pair[0] ? ' active' : '') + '" data-skills-source="' + pair[0] + '">' + escapeHtml(pair[1]) + '</button>';
      }).join('');
      var toolbarS = '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin:0 0 12px;">'
        + '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">'
        + '<input type="text" class="input-field" id="skillsSearchInput" value="' + escapeHtml(state.skillsQuery || '') + '" placeholder="Cari skill (nama/deskripsi)..." style="min-width:220px;" />'
        + btn('Cari', 'data-skills-search="1"', 'btn-ghost')
        + '<div class="segmented-tabs">' + filterBtns + '</div>'
        + '</div>'
        + '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' + summaryLine + btn('+ Impor skill…', 'data-kap-skill-add="1"', 'btn-primary') + '</div>'
        + '</div>';
      var pagerS = filteredTotal > curLim
        ? '<div style="display:flex;align-items:center;justify-content:space-between;padding:12px 4px 0;font-size:12px;color:var(--text-secondary);border-top:1px solid var(--border-subtle);margin-top:12px;">'
          + '<span>Menampilkan ' + fmtInt(curOff + 1) + ' - ' + fmtInt(Math.min(filteredTotal, curOff + srItems.length)) + ' dari ' + fmtInt(filteredTotal) + '</span>'
          + '<div style="display:flex;gap:8px;">'
          + (curOff > 0 ? btn('Sebelumnya', 'data-skills-page="' + Math.max(0, curOff - curLim) + '"', 'btn-ghost') : '')
          + (curOff + curLim < filteredTotal ? btn('Berikutnya', 'data-skills-page="' + (curOff + curLim) + '"', 'btn-ghost') : '')
          + '</div></div>'
        : '';
      body = toolbarS + ((sr && sr.ok) || (st && st.ok) ? cardGrid(srItems.map(function (x) {
        var acts = btn(x.enabled ? 'Nonaktifkan' : 'Aktifkan', 'data-kap-skill-toggle="' + escapeHtml(x.name) + '" data-enabled="' + (x.enabled ? 'true' : 'false') + '"') +
          (x.source === 'profile' ? ' ' + btn('Hapus', 'data-kap-skill-remove="' + escapeHtml(x.name) + '"', 'btn-danger') : '');
        return gridCard({
          title: x.name,
          sub: 'Sumber: ' + (x.source || 'builtin'),
          badge: statusBadgeHtml(x.enabled ? 'ACTIVE' : 'DISABLED'),
          bodyHtml: escapeHtml(String(x.description || '').slice(0, 180)),
          footHtml: '<span style="flex:1;"></span><div style="display:flex;gap:6px;flex-wrap:wrap;">' + acts + '</div>'
        });
      }), 'No skills installed.') + pagerS
        : '<div style="padding:14px;font-size:12px;color:var(--text-secondary);">' + escapeHtml(L(sr ? 'Gagal membaca registry skill dari Core.' : 'Memuat skill dari Core…')) + ' ' + (sr && !sr.ok ? statusBadgeHtml('ERROR', sr.error) : '') + '</div>');
    }
    return html + panel(tab, body, { flush: true });
  }

  // Collapsible per-provider model groups (9router-style calm sections).
  var MODEL_GROUP_CHEVRON = '<svg class="model-group-chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
  function collectModelGroups(providers, pv, q, capF) {
    var groups = [];
    (providers || []).forEach(function (p) {
      var m = state.models[p.id];
      var list = m && m.ok ? (m.data.models || []) : (p.model ? [p.model] : []);
      var entryMap = {};
      if (m && m.ok && Array.isArray(m.data.entries)) {
        m.data.entries.forEach(function (e) { if (e && e.id) entryMap[e.id] = e; });
      }
      var cards = [], hasActive = false;
      list.forEach(function (name) {
        var meta = resolveModelMetadata(p.id, name, entryMap[name], p);
        if (capF === 'vision' && !meta.vision) return;
        if (capF === 'reasoning' && !meta.reasoning) return;
        if (capF === 'tools' && !meta.tools) return;
        if (q && meta.fullId.toLowerCase().indexOf(q) < 0 && meta.displayName.toLowerCase().indexOf(q) < 0 && String(p.label || '').toLowerCase().indexOf(q) < 0) return;
        if (pv && pv.active === p.id && pv.model === name) hasActive = true;
        cards.push(renderModelCard(p, name, entryMap[name], pv));
      });
      if (cards.length) groups.push({ id: p.id, label: p.label || p.id, cards: cards, hasActive: hasActive });
    });
    return groups;
  }
  function renderModelGroupSections(groups, openMap, effectiveMap, autoOpen) {
    return '<div class="model-groups">' + groups.map(function (g) {
      var open = openMap[g.id];
      if (typeof open !== 'boolean') open = !!autoOpen || !!g.hasActive;
      if (effectiveMap) effectiveMap[g.id] = open;
      var bodyId = 'modelGroupBody_' + g.id;
      return '<section class="model-group' + (open ? ' is-open' : '') + (g.hasActive ? ' has-active' : '') + '">' +
        '<button type="button" class="model-group-head" data-model-group-toggle="' + escapeHtml(g.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="' + bodyId + '">' +
          MODEL_GROUP_CHEVRON +
          '<span class="model-group-title">' + escapeHtml(g.label) + '</span>' +
          '<span class="model-group-count">' + g.cards.length + ' model</span>' +
          (g.hasActive ? statusBadgeHtml('ACTIVE', 'Aktif') : '') +
        '</button>' +
        (open ? '<div class="model-group-body" id="' + bodyId + '"><div class="model-card-grid">' + g.cards.join('') + '</div></div>' : '') +
        '</section>';
    }).join('') + '</div>';
  }

  function renderModelsView() {
    var pv = LIVE.d('provider');
    var html = pageHeader('AI INFRASTRUCTURE • MODEL CATALOG', 'Models', 'Katalog model setiap provider lengkap dengan metadata jendela konteks, batas output, dan kapabilitas setara 9router. Aktivasi model divalidasi oleh Core.');
    if (!pv) return html + panel('Models', readState('provider', 'providers'));
    var totalModels = 0, visionCount = 0, reasoningCount = 0;
    var q = String(state.modelQuery || '').toLowerCase().trim();
    var capF = state.modelCapFilter || 'all';
    var loadingNotes = [];

    pv.providers.forEach(function (p) {
      var m = state.models[p.id];
      var list = m && m.ok ? (m.data.models || []) : (p.model ? [p.model] : []);
      if (!m) loadingNotes.push(p.label + ': memuat daftar model…');
      else if (!m.ok) loadingNotes.push(p.label + ': ' + m.error);
      list.forEach(function (name) {
        var meta = resolveModelMetadata(p.id, name, null, p);
        totalModels++;
        if (meta.vision) visionCount++;
        if (meta.reasoning) reasoningCount++;
      });
    });

    html += '<div class="grafana-grid">' +
      grafanaStatPanel({ span: 3, title: 'Total Model Tersedia', value: fmtInt(totalModels), subtitle: pv.providers.length + ' koneksi terdaftar di Core', source: 'MODEL CATALOG' }) +
      grafanaStatPanel({ span: 3, title: 'Mendukung Vision', value: fmtInt(visionCount), subtitle: 'Input multimodal / gambar', source: '9ROUTER SPECS', tone: visionCount > 0 ? 'ok' : '' }) +
      grafanaStatPanel({ span: 3, title: 'Mendukung Reasoning', value: fmtInt(reasoningCount), subtitle: 'Chain-of-thought / thinking', source: '9ROUTER SPECS', tone: reasoningCount > 0 ? 'ok' : '' }) +
      grafanaStatPanel({ span: 3, title: 'Model Aktif Damar', value: pv.model || '-', subtitle: 'Provider: ' + (pv.active || '-'), source: 'ACTIVE DISPATCH', tone: pv.executable ? 'ok' : 'warn' }) +
      '</div>';

    var capTabs = [['all', 'Semua'], ['vision', 'Vision'], ['reasoning', 'Reasoning'], ['tools', 'Tools']].map(function (pair) {
      return '<button type="button" class="seg-tab' + (capF === pair[0] ? ' active' : '') + '" data-model-cap="' + pair[0] + '">' + escapeHtml(pair[1]) + '</button>';
    }).join('');
    var visibleCount = pv.providers.reduce(function (acc, p) {
      var m = state.models[p.id];
      var list = m && m.ok ? (m.data.models || []) : (p.model ? [p.model] : []);
      return acc + list.filter(function (name) {
        var meta = resolveModelMetadata(p.id, name, null, p);
        if (capF === 'vision' && !meta.vision) return false;
        if (capF === 'reasoning' && !meta.reasoning) return false;
        if (capF === 'tools' && !meta.tools) return false;
        if (q && meta.fullId.toLowerCase().indexOf(q) < 0 && meta.displayName.toLowerCase().indexOf(q) < 0 && String(p.label || '').toLowerCase().indexOf(q) < 0) return false;
        return true;
      }).length;
    }, 0);
    var toolbar = '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;">' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">' +
      '<input type="text" class="input-field" id="modelsSearchInput" value="' + escapeHtml(state.modelQuery || '') + '" placeholder="Cari model atau provider (mis. deepseek-v4, flash, claude)..." style="min-width:260px;" />' +
      btn('Cari', 'data-model-search="1"', 'btn-ghost') +
      '<div class="segmented-tabs">' + capTabs + '</div>' +
      '</div>' +
      '<span style="font-size:12px;color:var(--text-secondary);">Menampilkan <strong>' + fmtInt(visibleCount) + '</strong> dari ' + fmtInt(totalModels) + ' model</span></div>';
    var notesHtml = loadingNotes.length ? '<div style="font-size:11.5px;color:var(--text-muted);margin-bottom:10px;">' + escapeHtml(loadingNotes.join(' · ')) + '</div>' : '';
    var groups = collectModelGroups(pv.providers, pv, q, capF);
    var openMap = state.modelGroupOpen || (state.modelGroupOpen = {});
    var effMap = state.modelGroupEffective || (state.modelGroupEffective = {});
    // Groups holding the active model open by default; searching or filtering opens every matching group.
    var groupsHtml = groups.length
      ? renderModelGroupSections(groups, openMap, effMap, !!(q || capF !== 'all'))
      : '<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:12.5px;">Tidak ada model yang cocok dengan saringan saat ini.</div>';
    return html + panel('Catalog', toolbar + notesHtml + groupsHtml, { flush: true });
  }

  // ---- 9router-style Provider surface: Top Custom API card + Provider Card Grids + Model Metadata Grid ----
  var PP_RISK = 'Menghubungkan akun lewat login berlangganan adalah keputusan masing-masing pengguna. Token hasil login disimpan terenkripsi di vault DPAPI Core (bukan berkas teks biasa) dan disegarkan otomatis sebelum kedaluwarsa.';
  function ppTile(id, label) {
    var h = 0; for (var i = 0; i < String(id).length; i++) h = (h * 31 + String(id).charCodeAt(i)) % 360;
    var words = String(label || id).split(/\s+/).filter(Boolean);
    var ini = ((words[0] || '?').charAt(0) + (words.length > 1 ? words[1].charAt(0) : (words[0] || '?').charAt(1) || '')).toUpperCase();
    return '<span aria-hidden="true" style="width:36px;height:36px;border-radius:9px;flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:700;color:#fff;border:1px solid rgba(247,223,148,0.28);background:linear-gradient(145deg, hsl(' + h + ',40%,30%), hsl(' + h + ',46%,19%));">' + escapeHtml(ini) + '</span>';
  }
  function ppHumanError(e) {
    var s = String(e || '');
    if (/401|AUTH_REQUIRED|AUTH_FAILED|INVALID_KEY|KEY_INVALID|UNAUTHORIZED/i.test(s)) return 'Kunci ditolak penyedia (401). Periksa kunci, atau buat kunci baru di penyedia.';
    if (/429|RATE_LIMIT|QUOTA/i.test(s)) return 'Batas pemakaian penyedia tercapai (429). Tunggu sebentar, atau naikkan batas di penyedia.';
    if (/UNREACHABLE|ECONN|NETWORK|FETCH_FAILED|ENOTFOUND/i.test(s)) return 'Endpoint tidak terjangkau. Periksa alamat endpoint dan koneksi internet.';
    if (/TIMEOUT|TIMED_OUT|ABORT/i.test(s)) return 'Waktu habis saat menghubungi penyedia. Coba lagi.';
    if (/MODEL_NOT_FOUND|NO_MODELS/i.test(s)) return 'Model tidak ditemukan di penyedia ini.';
    if (/404/.test(s)) return 'Alamat tidak ditemukan di penyedia (404). Periksa endpoint.';
    return s || 'Gagal';
  }
  function ppConnBadge(p, pv) {
    if (pv && pv.active === p.id) return statusBadgeHtml('ACTIVE', 'Aktif · ' + (pv.model || p.model || ''));
    if (!p.configured) return statusBadgeHtml('BLOCKED', 'Belum lengkap');
    if (p.grantStatus === 'needs-new-grant') return statusBadgeHtml('PENDING', 'Perlu izin model');
    if (!p.executable) {
      var rMap = {
        LIVE_INFERENCE_NOT_AUTHORIZED: p.grantStatus === 'granted' ? 'Siap dipilih' : 'Perlu izin model',
        LIVE_MODEL_NOT_AUTHORIZED: 'Perlu izin model',
        MODEL_NOT_SELECTED: 'Pilih model',
        API_KEY_REQUIRED: 'Perlu kunci API',
        PROVIDER_NOT_CONFIGURED: 'Belum lengkap'
      };
      var lbl = rMap[p.reason] || (p.grantStatus === 'granted' ? 'Terhubung' : (p.reason || 'Perlu dicek'));
      return statusBadgeHtml(p.grantStatus === 'granted' ? 'READY' : 'BLOCKED', lbl);
    }
    return statusBadgeHtml('READY', 'Terhubung');
  }
  function ppTestChip(id) {
    var t = state.picker.tests[id]; if (!t) return '';
    return '<div style="font-size:11px;margin-top:4px;' + (t.ok ? 'color:var(--status-success);' : 'color:var(--status-critical);') + '">' +
      (t.ok ? 'Lolos uji /models ' + new Date(t.at).toLocaleTimeString('id-ID') : 'Uji gagal: ' + escapeHtml(t.error)) + '</div>';
  }

  // Always-visible top-most card in the Provider segment (zero clicks, never hidden behind Advanced settings).
  function renderCustomProviderCard() {
    var pk = state.picker || {};
    var compat = pk.customCompat === 'anthropic' ? 'anthropic' : 'openai';
    var draft = pk.customDraft || { name: '', id: '', idTouched: false, baseUrl: '', model: '', remember: true, allowAll: true };
    var autoId = deriveConnectionId(draft.name || (compat === 'anthropic' ? 'anthropic-custom' : 'openai-custom'), compat);
    var baseUrlPlaceholder = compat === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1';
    var namePlaceholder = compat === 'anthropic' ? 'Mis. Anthropic Proxy / Claude Gateway' : 'Mis. OpenAI Compatible / vLLM / Proxy Kustom';
    var modelPlaceholder = compat === 'anthropic' ? 'claude-sonnet-4-5 (opsional)' : 'gpt-4.1-mini / deepseek-chat (opsional)';
    var compatNote = compat === 'anthropic'
      ? 'Mode Anthropic Compatible: gunakan Base URL endpoint /v1 kompatibel Anthropic (mis. https://api.anthropic.com/v1 atau gateway lokal http://127.0.0.1:<port>/v1).'
      : 'Mode OpenAI Compatible: gunakan Base URL endpoint /v1 kompatibel OpenAI (mis. https://api.openai.com/v1, https://api.deepseek.com, OpenRouter, Groq, Ollama, LM Studio, atau 9router lokal).';
    var stBox = '';
    if (state.picker.customStatus && state.picker.customStatus.text) {
      var cs = state.picker.customStatus;
      var bdColor = cs.busy ? 'rgba(229,193,101,0.4)' : (cs.ok ? 'rgba(114,209,156,0.45)' : 'rgba(229,115,115,0.5)');
      var txColor = cs.busy ? 'var(--gold-champagne)' : (cs.ok ? 'var(--status-success)' : 'var(--status-critical)');
      stBox = '<div id="cpStatusBox" style="margin-top:10px;padding:9px 12px;border-radius:8px;border:1px solid ' + bdColor + ';background:rgba(0,0,0,0.28);font-size:12px;color:' + txColor + ';">' +
        escapeHtml(cs.text) + '</div>';
    }
    var body =
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;">' +
        '<div style="font-size:12.5px;color:var(--text-secondary);">Tambahkan provider API kustom secara langsung tanpa membuka pengaturan lanjutan. Koneksi yang sudah aktif tidak akan tertimpa otomatis.</div>' +
        '<div class="segmented-tabs" role="group" aria-label="Kompatibilitas API">' +
          '<button type="button" class="seg-tab' + (compat === 'openai' ? ' active' : '') + '" data-custom-compat="openai">OpenAI Compatible</button>' +
          '<button type="button" class="seg-tab' + (compat === 'anthropic' ? ' active' : '') + '" data-custom-compat="anthropic">Anthropic Compatible</button>' +
        '</div>' +
      '</div>' +
      '<div style="font-size:11.5px;color:var(--gold-champagne);margin-bottom:12px;padding:7px 11px;border-radius:7px;background:rgba(229,193,101,0.06);border:1px solid rgba(229,193,101,0.16);">' + escapeHtml(compatNote) + '</div>' +
      '<div class="custom-connect-grid">' +
        field('cpName', 'Nama Provider', '<input type="text" class="input-field" id="cpName" maxlength="64" style="width:100%;" placeholder="' + escapeHtml(namePlaceholder) + '" value="' + escapeHtml(draft.name || '') + '" autocomplete="off" />') +
        field('cpId', 'ID / Prefix Koneksi (huruf kecil/angka/-; otomatis dari nama)', '<input type="text" class="input-field" id="cpId" maxlength="32" style="width:100%;font-family:var(--font-mono);" placeholder="' + escapeHtml(autoId) + '" value="' + escapeHtml(draft.id || '') + '" autocomplete="off" />') +
        '<div class="span-2">' +
          field('cpBaseUrl', 'Base URL Endpoint', '<input type="text" class="input-field" id="cpBaseUrl" style="width:100%;font-family:var(--font-mono);" placeholder="' + escapeHtml(baseUrlPlaceholder) + '" value="' + escapeHtml(draft.baseUrl || '') + '" autocomplete="off" />') +
        '</div>' +
        field('cpApiKey', 'Kunci API (write-only ke vault DPAPI; kosongkan untuk lokal tanpa kunci)', '<input type="password" class="input-field" id="cpApiKey" style="width:100%;" placeholder="sk-..." autocomplete="off" />') +
        field('cpModel', 'Model Kustom / Default (opsional)', '<input type="text" class="input-field" id="cpModel" style="width:100%;font-family:var(--font-mono);" placeholder="' + escapeHtml(modelPlaceholder) + '" value="' + escapeHtml(draft.model || '') + '" autocomplete="off" />') +
      '</div>' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-top:12px;padding-top:10px;border-top:1px solid rgba(229,193,101,0.14);">' +
        '<div style="display:flex;flex-wrap:wrap;gap:16px;align-items:center;">' +
          '<label style="font-size:12px;display:flex;gap:7px;align-items:center;color:var(--text-secondary);"><input type="checkbox" id="cpRemember"' + (draft.remember !== false ? ' checked' : '') + ' /> ' + escapeHtml(L('Ingat kunci di PC ini (Windows DPAPI)')) + '</label>' +
          '<label style="font-size:12px;display:flex;gap:7px;align-items:center;color:var(--text-secondary);"><input type="checkbox" id="cpAllowAll"' + (draft.allowAll !== false ? ' checked' : '') + ' /> ' + escapeHtml(L('Izinkan semua model (*) selama 30 hari')) + '</label>' +
        '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
          btn('Bersihkan', 'data-custom-reset="1"', 'btn-ghost') +
          btn('Validasi Input', 'data-custom-check="1"', 'btn-secondary') +
          btn('+ Sambungkan Provider', 'data-custom-connect="1"', 'btn-primary') +
        '</div>' +
      '</div>' + stBox;
    return panel('Sambungan API Kustom (OpenAI & Anthropic Compatible)', body, {
      extraClass: 'custom-connect-card',
      attrs: 'data-custom-provider-card="1"',
      badge: '<span class="badge badge-gold">Direct Custom Endpoint</span>'
    });
  }

  function ppCardConn(p, pv) {
    var m = state.models[p.id], models = m && m.ok ? m.data.models : (p.model ? [p.model] : []);
    var cur = pv.active === p.id ? (pv.model || p.model || '') : (p.model || (models[0] || ''));
    var isActive = pv.active === p.id;
    var sel = '<select class="select-field" id="ppModel_' + escapeHtml(p.id) + '" style="width:100%;font-family:var(--font-mono);font-size:11.5px;">' +
      (models.length ? models.map(function (x) { return '<option value="' + escapeHtml(x) + '"' + (x === cur ? ' selected' : '') + '>' + escapeHtml(x) + '</option>'; }).join('') : '<option value="">' + (m ? 'Tidak ada model' : 'Memuat model…') + '</option>') + '</select>';
    var keyBadge = p.hasKey ? (p.keyRemembered ? 'Kunci DPAPI' : 'Kunci sesi') : 'Tanpa kunci';
    var grantBadge = p.grantStatus === 'granted' ? ('Grant ' + ((p.grant && p.grant.model) || '*')) : (p.grantStatus || 'Tanpa grant');
    return '<article class="provider-card' + (isActive ? ' is-active' : '') + '" data-provider-card="' + escapeHtml(p.id) + '">' +
      '<div class="provider-card-head">' +
        '<div class="provider-card-ident">' + ppTile(p.id, p.label) +
        '<div style="flex:1;min-width:0;">' +
          '<div class="provider-card-title">' + escapeHtml(p.label) + '</div>' +
          '<div class="provider-card-url">' + escapeHtml(p.baseUrl || '-') + '</div>' +
        '</div></div>' +
        ppConnBadge(p, pv) +
      '</div>' +
      '<div class="provider-card-meta">' +
        '<code class="model-code-pill">' + escapeHtml(p.id) + '</code>' +
        '<span class="model-cap-pill">' + escapeHtml(keyBadge) + '</span>' +
        '<span class="model-cap-pill">' + escapeHtml(grantBadge) + '</span>' +
        '<span class="model-cap-pill">' + fmtInt(models.length) + ' model</span>' +
      '</div>' +
      ppTestChip(p.id) +
      '<div><label for="ppModel_' + escapeHtml(p.id) + '" style="display:block;font-size:10.5px;color:var(--text-muted);margin-bottom:4px;">Model pilihan untuk aktivasi</label>' + sel + '</div>' +
      '<div class="provider-card-actions">' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
          btn('Uji', 'data-pp-test="' + escapeHtml(p.id) + '"', 'btn-ghost') +
          btn('Edit', 'data-connect-provider="' + escapeHtml(p.id) + '"', 'btn-ghost') +
        '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
          btn(isActive ? 'Terapkan model' : p.grantStatus === 'granted' ? 'Jadikan aktif' : 'Izinkan & aktifkan', 'data-pp-activate="' + escapeHtml(p.id) + '"', 'btn-primary') +
          btn('Putuskan', 'data-remove-provider="' + escapeHtml(p.id) + '"', 'btn-danger') +
        '</div>' +
      '</div></article>';
  }

  function ppCardPreset(x) {
    var open = !!state.picker.open[x.id];
    var formHtml = '';
    if (open) {
      formHtml = '<div style="padding-top:10px;border-top:1px solid rgba(229,193,101,0.14);display:flex;flex-direction:column;gap:8px;">' +
        (x.keyRequired !== false
          ? field('ppKey_' + x.id, 'API key (dikirim ke Core sekali; tidak pernah ditampilkan lagi)', '<input type="password" class="input-field" id="ppKey_' + escapeHtml(x.id) + '" style="width:100%;" autocomplete="off" />') +
            '<label style="font-size:11.5px;display:flex;gap:8px;align-items:center;color:var(--text-secondary);"><input type="checkbox" id="ppRemember_' + escapeHtml(x.id) + '" checked /> ' + escapeHtml(L('Ingat kunci di PC ini (Windows DPAPI)')) + '</label>'
          : '<div style="font-size:11.5px;color:var(--text-secondary);">' + escapeHtml(L('Provider lokal ini berjalan di komputermu sendiri dan tidak membutuhkan kunci API.')) + '</div>') +
        '<div style="display:flex;justify-content:flex-end;gap:6px;">' +
          btn('Batal', 'data-pp-toggle="' + escapeHtml(x.id) + '"', 'btn-ghost') +
          btn('Sambungkan', 'data-pp-connect="' + escapeHtml(x.id) + '"', 'btn-primary') +
        '</div></div>';
    }
    return '<article class="provider-card" id="ppRow_' + escapeHtml(x.id) + '" data-preset-card="' + escapeHtml(x.id) + '">' +
      '<div class="provider-card-head">' +
        '<div class="provider-card-ident">' + ppTile(x.id, x.label) +
        '<div style="flex:1;min-width:0;">' +
          '<div class="provider-card-title">' + escapeHtml(x.label) + '</div>' +
          '<div class="provider-card-url">' + escapeHtml(x.baseUrl || '') + '</div>' +
        '</div></div>' +
        statusBadgeHtml('NOT_CONFIGURED', 'Siap dihubungkan') +
      '</div>' +
      '<div class="provider-card-meta">' +
        '<code class="model-code-pill">' + escapeHtml(x.id) + '</code>' +
        '<span class="model-cap-pill">' + (x.keyRequired === false ? 'Lokal · Tanpa kunci' : 'API Key · OpenAI-compatible') + '</span>' +
      '</div>' +
      (open ? formHtml : '<div class="provider-card-actions"><span style="font-size:11px;color:var(--text-muted);">Preset resmi Core</span>' + btn('Hubungkan', 'data-pp-toggle="' + escapeHtml(x.id) + '"', 'btn-primary') + '</div>') +
      '</article>';
  }

  // Last-resort wording when an older Core has no data.reason. New Core sends the exact line.
  var OAUTH_BLOCKED_TEXT = {
    'gemini-cli': 'Login satu klik tidak tersedia: exchange token Google menolak request tanpa client_secret, dan secret installed-app tidak boleh disimpan di repo.',
    antigravity: 'Login satu klik tidak tersedia: exchange token Google menolak request tanpa client_secret, dan secret installed-app tidak boleh disimpan di repo.',
    iflow: 'Login satu klik tidak tersedia: endpoint token iFlow menolak klien tanpa client_secret.'
  };

  function ppCardOAuth(oc) {
    var isConn = oc.status === 'connected';
    var isExp = oc.status === 'expired';
    var isInv = oc.status === 'invalid';
    var flowTag = oc.flow === 'device-code' ? 'Device Code' : (oc.pkce ? 'OAuth PKCE' : 'OAuth');
    var blocked = oc.oneClickBlocked === true;
    var oneClick = !blocked && (oc.autoCallback || oc.id === 'openrouter' || oc.id === 'kiro' || oc.id === 'glm' || oc.flow === 'device-code');
    var badge = isConn ? statusBadgeHtml('READY', 'Terhubung') : isExp ? statusBadgeHtml('PENDING', 'Kedaluwarsa') : isInv ? statusBadgeHtml('BLOCKED', 'Login ulang') : statusBadgeHtml('NOT_CONFIGURED', 'Belum login');
    // Every disconnected OAuth card keeps exactly one Login button. Providers that cannot
    // finish one-click without a forbidden secret answer that click with one honest line.
    var acts = isConn || isExp
      ? btn('Uji', 'data-pp-oauth-check="' + escapeHtml(oc.id) + '"', 'btn-ghost') +
        (oc.hasRefreshToken || oc.id === 'github' ? btn('Segarkan', 'data-oauth-refresh="' + escapeHtml(oc.id) + '"', 'btn-secondary') : '') +
        btn('Putuskan', 'data-oauth-disconnect="' + escapeHtml(oc.id) + '"', 'btn-danger')
      : btn('Login', 'data-oauth-login="' + escapeHtml(oc.id) + '"', 'btn-primary');
    var metaPills = '<code class="model-code-pill">' + escapeHtml(oc.alias || oc.id) + '</code>' +
      '<span class="model-cap-pill">' + escapeHtml(flowTag) + '</span>' +
      (oneClick ? '<span class="model-cap-pill">Satu klik</span>' : '') +
      (Array.isArray(oc.models) && oc.models.length ? '<span class="model-cap-pill">' + fmtInt(oc.models.length) + ' model</span>' : '');
    var extraInfo = [];
    if (oc.identity && oc.identity.label) extraInfo.push(L('Akun') + ': ' + oc.identity.label);
    if (oc.expiresAt) extraInfo.push((isExp ? 'Kedaluwarsa ' : 'Berlaku s.d. ') + new Date(oc.expiresAt).toLocaleString('id-ID'));
    return '<article class="provider-card' + (isConn ? ' is-active' : '') + '" data-oauth-card="' + escapeHtml(oc.id) + '">' +
      '<div class="provider-card-head">' +
        '<div class="provider-card-ident">' + ppTile(oc.id, oc.label) +
        '<div style="flex:1;min-width:0;">' +
          '<div class="provider-card-title">' + escapeHtml(oc.label) + '</div>' +
          '<div class="provider-card-url">' + escapeHtml(extraInfo.join(' · ') || (oneClick ? 'Login satu klik lewat browser' : 'OAuth subscription · ' + oc.id)) + '</div>' +
        '</div></div>' +
        badge +
      '</div>' +
      '<div class="provider-card-meta">' + metaPills + '</div>' +
      '<div class="provider-card-actions"><span style="font-size:11px;color:var(--text-muted);">' + (blocked ? 'Login satu klik tidak tersedia' : 'Token di vault DPAPI') + '</span><div style="display:flex;gap:6px;flex-wrap:wrap;">' + acts + '</div></div>' +
      '</article>';
  }

  function ppGroupBar(groupKey, hint) {
    return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;"><span style="font-size:12px;color:var(--text-secondary);">' + escapeHtml(L(hint)) + '</span>' +
      btn('Uji semua', 'data-pp-test-all="' + groupKey + '"', 'btn-ghost') + '</div>' +
      (state.picker.groupMsg[groupKey] ? '<div style="font-size:12px;color:var(--gold-champagne);margin-bottom:10px;">' + escapeHtml(state.picker.groupMsg[groupKey]) + '</div>' : '');
  }

  function renderProviderPicker(pv) {
    var presets = pv.presets || [];
    var live = pv.providers.filter(function (p) { return p.kind === 'live' && !p.virtual; });
    var liveIds = {}; live.forEach(function (p) { liveIds[p.id] = true; });
    var keyPresets = presets.filter(function (x) { return x.keyRequired !== false && x.id !== 'custom' && !liveIds[x.id]; });
    var localPresets = presets.filter(function (x) { return x.keyRequired === false && !liveIds[x.id]; });
    var errCount = live.filter(function (p) { return !p.executable; }).length;

    var liveGroups = collectModelGroups(live, pv, '', 'all');
    var connectedModelCount = liveGroups.reduce(function (acc, g) { return acc + g.cards.length; }, 0);
    var pOpenMap = state.providerModelGroupOpen || (state.providerModelGroupOpen = {});
    var pEffMap = state.providerModelGroupEffective || (state.providerModelGroupEffective = {});
    var connectedSection = liveGroups.length
      ? renderModelGroupSections(liveGroups, pOpenMap, pEffMap, false)
      : '<div style="padding:12px 0;font-size:12.5px;color:var(--text-muted);">Memuat daftar model dari koneksi aktif…</div>';

    var bd = LIVE.d('budget');
    var bdLimits = (bd && bd.limits) || {};
    var html = '<div class="grafana-grid">' +
      grafanaStatPanel({ span: 3, title: 'Provider Tersambung', value: fmtInt(live.length), subtitle: (live.length - errCount) + ' siap eksekusi · ' + errCount + ' perlu perhatian', source: 'REGISTRY', tone: live.length > 0 && errCount === 0 ? 'ok' : '' }) +
      grafanaStatPanel({ span: 3, title: 'Model Aktif', value: pv.model || '-', subtitle: 'Provider: ' + (pv.active || '-'), source: 'DISPATCH', tone: pv.liveInference ? 'ok' : 'warn' }) +
      grafanaStatPanel({ span: 3, title: 'Model Koneksi Aktif', value: fmtInt(connectedModelCount), subtitle: 'Siap dipilih atau dibuat combo', source: '9ROUTER CATALOG' }) +
      grafanaGaugePanel({ span: 3, title: 'Meter Permintaan Router', value: bd ? bd.attempts : null, max: bdLimits.completions, source: 'ROUTER METER', subtitle: bd ? (fmtInt(bd.totalTokens) + ' total token') : readErr('budget'), unboundedNote: bd ? (fmtInt(bd.totalTokens) + ' tok · Tanpa batas req') : 'Memuat meter Core' }) +
      '</div>';

    if (pv.restoreNotice) {
      var rn = pv.restoreNotice, rnWhy = {
        PROVIDER_NOT_IN_REGISTRY: 'provider tersimpan sudah tidak ada lagi di daftar koneksi',
        MODEL_NOT_OFFERED_BY_PROVIDER: 'model tersimpan tidak lagi ditawarkan oleh providernya',
        PROVIDER_AUTH_REQUIRED: 'kredensial provider tersimpan ditolak atau kedaluwarsa',
        PROVIDER_UNREACHABLE: 'provider tersimpan tidak terjangkau saat Core menyala',
        PROVIDER_METADATA_TIMEOUT: 'permintaan daftar model ke provider tersimpan melewati batas waktu',
        NO_GRANTED_CONNECTION: 'tidak ada koneksi terhubung yang modelnya sudah diizinkan',
        AMBIGUOUS_GRANTED_CONNECTIONS: 'ada beberapa koneksi yang sudah diizinkan dan tidak satu pun cocok dengan provider tersimpan',
        MODEL_LIST_UNAVAILABLE: 'daftar model koneksi pengganti tidak bisa dibaca',
        NO_MODEL_DETERMINED: 'tidak ada model pengganti yang bisa ditentukan dengan pasti',
        FALLBACK_SELECT_FAILED: 'pemilihan koneksi pengganti tetap gagal setelah dicoba berulang'
      }[rn.reason] || rn.reason;
      html += '<div class="panel"><div class="panel-body" style="font-size:12.5px;color:var(--text-secondary);">' +
        (rn.restored
          ? 'Saat Core menyala, pilihan provider tersimpan <strong style="color:var(--text-ivory);">' + escapeHtml((rn.stored || {}).provider || '-') + ' / ' + escapeHtml((rn.stored || {}).model || '-') + '</strong> tidak bisa dipakai karena ' + escapeHtml(rnWhy) + '. Core memulihkannya ke <strong style="color:var(--text-ivory);">' + escapeHtml(rn.restored.provider) + ' / ' + escapeHtml(rn.restored.model) + '</strong> dari koneksi yang sudah kamu izinkan, dan pilihan tersimpan sudah diperbarui.'
          : 'Saat Core menyala, pilihan provider tersimpan <strong style="color:var(--text-ivory);">' + escapeHtml((rn.stored || {}).provider || '-') + ' / ' + escapeHtml((rn.stored || {}).model || '-') + '</strong> tidak bisa dipakai dan tidak bisa dipulihkan otomatis karena ' + escapeHtml(rnWhy) + '. Live inference belum aktif; pilih provider dan model secara manual di halaman ini.') +
        '</div></div>';
    }

    html += panel('Provider Tersambung (' + live.length + ')', ppGroupBar('connected', 'Koneksi yang sudah tersimpan di Core. Pilih model dari daftar penemuan, uji /models, atau jadikan aktif.') +
      (live.length ? '<div class="provider-card-grid">' + live.map(function (p) { return ppCardConn(p, pv); }).join('') + '</div>'
        : '<div style="padding:14px 0;font-size:12.5px;color:var(--text-muted);">' + escapeHtml(L('Belum ada koneksi. Gunakan formulir Sambungan API Kustom di paling atas atau pilih kartu provider di bawah.')) + '</div>'),
      { attrs: 'data-provider-section="connected"' });

    html += panel('Model Tersedia pada Koneksi Aktif (' + connectedModelCount + ')',
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;"><span style="font-size:12px;color:var(--text-secondary);">Katalog model dikelompokkan per koneksi (kepala kelompok bisa dilipat); kartu metadata setara 9router (kode provider/model, jendela konteks, batas output, dan kapabilitas).</span>' +
      btn('Buka Katalog Penuh →', 'data-jump-view="models"', 'btn-ghost') + '</div>' +
      connectedSection,
      { attrs: 'data-provider-section="models"' });

    var oa = LIVE.d('oauth'), olist = (oa && Array.isArray(oa.connections) && oa.connections.length) ? oa.connections : [];
    var ogrid = olist.length
      ? '<div class="provider-card-grid">' + olist.map(ppCardOAuth).join('') + '</div>'
      : '<div style="padding:12px 0;font-size:12.5px;color:var(--text-muted);">' + escapeHtml(L('Memuat daftar provider OAuth dari Core…')) + '</div>';
    html += panel('Provider OAuth (akun & langganan)', ppGroupBar('oauth', 'Hubungkan akun langganan tanpa menempel API key manual. Token disimpan di vault DPAPI Core dan model otomatis disinkronkan.') +
      '<div style="margin-bottom:12px;padding:9px 11px;border:1px solid var(--border-subtle);border-radius:6px;font-size:12px;color:var(--text-secondary);">' + escapeHtml(L(PP_RISK)) + '</div>' + ogrid,
      { attrs: 'data-provider-section="oauth"' });

    html += panel('Provider Kunci API (' + keyPresets.length + ')', ppGroupBar('apikey', 'Pilih kartu provider untuk menghubungkannya dengan kunci API.') +
      (keyPresets.length ? '<div class="provider-card-grid">' + keyPresets.map(ppCardPreset).join('') + '</div>'
        : '<div style="padding:12px 0;font-size:12.5px;color:var(--text-muted);">' + escapeHtml(L('Semua preset provider kunci API sudah terhubung.')) + '</div>'),
      { attrs: 'data-provider-section="apikey"' });

    html += panel('Tier Gratis & Lokal (' + localPresets.length + ')', ppGroupBar('local', 'Berjalan di komputermu sendiri, tanpa kunci API.') +
      (localPresets.length ? '<div class="provider-card-grid">' + localPresets.map(ppCardPreset).join('') + '</div>'
        : '<div style="padding:12px 0;font-size:12.5px;color:var(--text-muted);">' + escapeHtml(L('Semua provider lokal sudah terhubung.')) + '</div>'),
      { attrs: 'data-provider-section="local"' });

    return html;
  }

  // Picker Test All: run the router key test (metadata only, no tokens) per connection, record the
  // per-row outcome for the inline chip, and summarize the group in plain language.
  function ppTestIds(ids, groupKey) {
    if (!ids.length) { if (groupKey) { state.picker.groupMsg[groupKey] = 'Belum ada koneksi di grup ini.'; renderAll(); } return; }
    var chain = Promise.resolve(), okCount = 0, fails = [];
    ids.forEach(function (id) {
      chain = chain.then(function () {
        return core.post('/api/r9/provider-admin/test', { provider: id, kind: 'keys' }).then(function (r) {
          var results = Array.isArray(r.data) ? r.data : [];
          var ok = r.ok && results.some(function (x) { return x && x.ok; });
          var bad = results.find(function (x) { return x && !x.ok; });
          state.picker.tests[id] = { ok: ok, error: ok ? '' : ppHumanError((bad && bad.error) || r.error), at: Date.now() };
          if (ok) okCount++; else fails.push(id + ': ' + state.picker.tests[id].error);
        });
      });
    });
    chain.then(function () {
      if (groupKey) state.picker.groupMsg[groupKey] = okCount + ' lolos · ' + (ids.length - okCount) + ' gagal' + (fails.length ? ': ' + fails.join('; ') : '');
      refresh().then(renderAll);
    });
  }

  function renderProvidersView() {
    var pv = LIVE.d('provider'), gr = LIVE.d('grant'), bd = LIVE.d('budget');
    var html = pageHeader('PROVIDER GATEWAYS', 'Providers', 'Provider configuration as reported by Core. Keys are write-only: Control can send a key to Core but never reads one back.', btn('View Model Catalog →', 'data-jump-view="models"'));
    // Top-most card in the Provider segment: always-visible custom API connection card (OpenAI & Anthropic Compatible).
    html += renderCustomProviderCard();
    html += '<div class="panel" style="border-left:3px solid var(--damar-accent);"><div class="panel-body" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;"><div><div style="font-weight:600;color:var(--text-ivory);">Credential &amp; Secret Protection Boundary</div><div style="font-size:12px;color:var(--text-secondary);">Core stores provider keys (DPAPI, current user). Control shows only whether a key exists.</div></div><span class="badge badge-gold">Write-only credentials</span></div></div>';
    if (!pv) return html + panel('Providers', readState('provider', 'providers'));
    html += renderProviderPicker(pv);
    html += '<div class="provider-detail-stack">';
    pv.providers.forEach(function (p) { html += providerDetailPanel(p, pv); });
    html += '</div>';
    html += '<div class="workspace-grid-12">';
    var grantCards = gr && Array.isArray(gr.grants) && gr.grants.length ? cardGrid(gr.grants.map(function (g) {
      return gridCard({
        titleHtml: '<code class="model-code-pill">' + escapeHtml(g.provider + ' / ' + g.model) + '</code>',
        badge: statusBadgeHtml(g.effective ? 'ACTIVE' : 'BLOCKED', g.effective ? 'effective' : 'expired'),
        meta: [
          ['Berlaku hingga', escapeHtml(when(g.expiresAt))],
          ['Batas tambahan', escapeHtml(g.limits && Object.keys(g.limits).length ? JSON.stringify(g.limits) : 'Tanpa batas tambahan')]
        ]
      });
    })) : '';
    html += panel('Model Grant (live dispatch authority)', gr ? kvList([kv('Effective', gr.effective ? 'YES' : 'no'), kv('Revision', fmtInt(gr.revision)),
      kv('Scope', gr.scopeId ? gr.scopeId.slice(0, 16) + '…' : '-', true)]) +
      (grantCards ? '<div style="margin-top:12px;">' + grantCards + '</div>' : '') +
      '<div style="display:flex;justify-content:flex-end;gap:8px;padding-top:10px;margin-top:10px;border-top:1px solid var(--border-subtle);">' + btn('Grant…', 'data-grant="1"') + ((gr.grants || []).length ? btn('Revoke grant…', 'data-revoke-grant="1"', 'btn-danger') : '') + '</div>'
      : readState('grant', 'model grant'), { span: 6 });
    html += panel('Budget', bd ? kvList(Object.keys(bd).map(function (k) { return kv(k, typeof bd[k] === 'object' ? JSON.stringify(bd[k]) : (typeof bd[k] === 'number' ? fmtInt(bd[k]) : String(bd[k]))); })) : readState('budget', 'budget'), { span: 6 });
    html += '</div>';
    return html + routerPanels();
  }

  // ---- Router-grade providers: keys + health per connection, combos, routing and the DAMAR /v1 gateway ----
  function padminConn(id) { var a = LIVE.d('padmin'); return a ? a.connections.filter(function (c) { return c.id === id; })[0] : null; }
  // 9router-style provider detail: wide stacked panels (header, endpoint, connections, models).
  // Every row and action maps to a real Core endpoint already used by Control.
  function providerDetailPanel(p, pv) {
    var id = escapeHtml(p.id);
    var c = (p.kind === 'live' && !p.virtual) ? padminConn(p.id) : null;
    var keys = c && Array.isArray(c.keys) ? c.keys : [];
    var m = state.models[p.id];
    var entries = (m && m.ok && Array.isArray(m.data.entries)) ? m.data.entries : [];
    var entryMap = {}; entries.forEach(function (e) { if (e && e.id) entryMap[e.id] = e; });
    var modelList = (m && m.ok) ? (m.data.models || []) : (p.model ? [p.model] : []);
    var extras = {}; ((c && c.extraModels) || []).forEach(function (x) { extras[x] = true; });
    var isActive = pv.active === p.id;
    var connCount = keys.length || (p.hasKey ? 1 : 0);
    var extraParts = (c ? (c.extraModels || []).slice() : []).concat(c ? Object.keys(c.aliases || {}).map(function (a) { return a + '→' + c.aliases[a]; }) : []);
    var extraModelNote = extraParts.join(', ');

    var head = '<div class="pd-head">' + ppTile(p.id, p.label) +
      '<div class="pd-head-text"><div class="pd-head-name">' + escapeHtml(p.label) + '</div>' +
      '<div class="pd-head-sub">' + escapeHtml(fmtInt(connCount) + ' koneksi · ' + fmtInt(modelList.length) + ' model') + '</div></div>' +
      ppConnBadge(p, pv) + '</div>';

    var endpointRows = [
      kv('Provider id', p.id, true),
      kv('Endpoint', p.baseUrl || 'belum diatur', true),
      kv('Protokol', p.protocol || (p.kind === 'live' ? 'OpenAI-compatible' : String(p.kind || '-'))),
      kv('Kunci', p.hasKey ? (p.keyRemembered ? 'tersimpan (DPAPI)' : 'sesi ini saja') : 'tanpa kunci'),
      kv('Model grant', p.grantStatus === 'granted' ? ((p.grant && p.grant.model) || '*') + ' s.d. ' + when(p.grant && p.grant.expiresAt) : (p.grantStatus || 'tanpa grant')),
      kv('Model', p.model || '-'),
      kv('Versi konfigurasi', p.configurationVersion || '-', true)
    ];
    if (p.catalogSync) endpointRows.push(kv('Sinkron katalog', (p.catalogSync.stale ? 'basi' : 'segar') + ' · ' + when(p.catalogSync.syncedAt), true));
    if (c) endpointRows.push(kv('Rotasi kunci', L(c.strategy)), kv('Maks paralel', fmtInt(c.maxConcurrency)), kv('Jatah token injeksi', fmtInt(c.injectedTokens)), kv('Model tambahan / alias', extraModelNote || '-'));
    var endpointInfo = kvList(endpointRows);

    var endpointActions = '<div class="pd-actions">' +
      (isActive ? '' : btn('Jadikan aktif', 'data-select-provider="' + id + '"', 'btn-primary')) +
      btn('Edit', 'data-connect-provider="' + id + '"', 'btn-ghost') +
      (c ? btn('Import keys…', 'data-keys-import="' + id + '"', 'btn-ghost') + btn('Uji kunci', 'data-keys-test-all="' + id + '"', 'btn-ghost') +
        btn('Batas…', 'data-conn-limits="' + id + '"', 'btn-ghost') + btn('Rotasi…', 'data-key-strategy="' + id + '"', 'btn-ghost') +
        btn('Katalog…', 'data-catalog="' + id + '"', 'btn-ghost') : '') +
      (p.hasKey ? btn('Lupakan kunci', 'data-revoke-provider="' + id + '"', 'btn-danger') : '') +
      (p.virtual ? '' : btn('Hapus koneksi', 'data-remove-provider="' + id + '"', 'btn-danger')) +
      '</div>';

    var endpointSection = '<section class="pd-section" data-provider-detail-section="endpoint">' +
      '<div class="pd-section-head"><span class="pd-section-title">Endpoint</span><span class="pd-section-note">kredensial hanya ditulis ke Core</span></div>' +
      '<div class="pd-kv-grid">' + endpointInfo + '</div>' + endpointActions + '</section>';

    var connectionRows = keys.map(function (k) {
      var kid = escapeHtml(k.kid);
      var badge = k.status === 'ok' ? statusBadgeHtml('COMPLETED', 'Aktif') : k.status === 'disabled' ? statusBadgeHtml('BLOCKED', 'Dimatikan') : k.status === 'untested' ? statusBadgeHtml('PENDING', 'Belum diuji') : statusBadgeHtml('FAILED', L(k.status || 'Gagal'));
      var cool = k.cooldownUntil && k.cooldownUntil > Date.now() ? ' · cooldown s.d. ' + when(k.cooldownUntil) : '';
      return '<div class="pd-row" data-pd-connection="' + kid + '">' +
        '<div class="pd-row-main"><span class="pd-dot ' + (k.status === 'ok' ? 'ok' : k.status === 'disabled' ? 'off' : 'bad') + '" aria-hidden="true"></span>' +
        '<span class="pd-row-title">' + escapeHtml(k.kid === 'primary' ? 'Kunci utama' : 'Kunci ' + k.kid) + '</span>' +
        '<code class="pd-row-id">' + escapeHtml(k.suffix || '') + '</code></div>' +
        '<div class="pd-row-meta">' + badge + '<span>' + escapeHtml(k.lastOk ? 'OK ' + when(k.lastOk) : 'belum ada hasil uji') + '</span>' +
        (k.lastError ? '<span class="pd-row-err">' + escapeHtml(String(k.lastError).slice(0, 120) + cool) + '</span>' : '') + '</div>' +
        '<div class="pd-row-actions">' + btn('Uji', 'data-key-test="' + id + '" data-kid="' + kid + '"', 'btn-ghost') +
        (k.kid === 'primary' ? '' : btn(k.enabled ? 'Matikan' : 'Aktifkan', 'data-key-toggle="' + id + '" data-kid="' + kid + '" data-enabled="' + (!k.enabled) + '"', 'btn-ghost')) +
        btn('Hapus', 'data-key-delete="' + id + '" data-kid="' + kid + '"', 'btn-danger') + '</div></div>';
    }).join('');
    var connectionsSection = '<section class="pd-section" data-provider-detail-section="connections">' +
      '<div class="pd-section-head"><span class="pd-section-title">Connections</span><span class="pd-section-note">' + fmtInt(keys.length) + ' kunci</span></div>' +
      (keys.length ? '<div class="pd-rows">' + connectionRows + '</div>'
        : '<div class="pd-empty">' + escapeHtml(c ? 'Belum ada kunci tersimpan untuk koneksi ini.' : 'Koneksi ini belum punya pengelola kunci di router Core.') + '</div>') + '</section>';

    var modelRows = modelList.map(function (name) {
      var meta = resolveModelMetadata(p.id, name, entryMap[name], p);
      var src = meta.source || 'upstream';
      var srcLabel = src === 'extra' ? 'tambahan' : src === 'alias' ? 'alias' : src === 'upstream' ? 'upstream' : src;
      var deletable = !!extras[name] || src === 'extra';
      var caps = [meta.contextLabel, meta.maxOutputLabel, meta.vision ? 'Vision' : '', meta.reasoning ? 'Reasoning' : '', meta.tools ? 'Tools' : ''].filter(Boolean).join(' · ');
      return '<div class="pd-row pd-model-row" data-pd-model="' + escapeHtml(meta.fullId) + '">' +
        '<div class="pd-row-main"><span class="pd-row-title">' + escapeHtml(meta.displayName) + '</span>' +
        '<code class="pd-row-id">' + escapeHtml(meta.fullId) + '</code></div>' +
        '<div class="pd-row-meta"><span>' + escapeHtml(caps || 'kapabilitas belum terbaca') + '</span>' +
        '<span class="pd-src">' + escapeHtml(srcLabel) + (meta.target ? ' → ' + escapeHtml(meta.target) : '') + (meta.upstreamMissing ? ' · absen di upstream' : '') + '</span></div>' +
        '<div class="pd-row-actions">' + btn('Salin', 'data-copy-model="' + escapeHtml(meta.fullId) + '"', 'btn-ghost') +
        (p.kind === 'live' && !p.virtual ? btn('Uji', 'data-quick-model-test="' + id + '" data-model="' + escapeHtml(name) + '"', 'btn-ghost') : '') +
        (deletable ? btn('Hapus', 'data-model-remove="' + id + '" data-model="' + escapeHtml(name) + '"', 'btn-danger') : '') + '</div></div>';
    }).join('');
    var modelsSection = '<section class="pd-section" data-provider-detail-section="models">' +
      '<div class="pd-section-head"><span class="pd-section-title">Available Models</span><span class="pd-section-note">' + fmtInt(modelList.length) + ' model</span>' +
      (p.kind === 'live' && !p.virtual ? btn('Tambah model…', 'data-catalog="' + id + '"', 'btn-ghost') : '') + '</div>' +
      (modelList.length ? '<div class="pd-rows">' + modelRows + '</div>'
        : '<div class="pd-empty">' + escapeHtml(m ? 'Provider ini belum melaporkan model.' : 'Memuat daftar model dari Core…') + '</div>') + '</section>';

    return panel(p.label, head + endpointSection + connectionsSection + modelsSection, {
      span: 12,
      attrs: 'data-provider-detail="' + id + '"',
      badge: statusBadgeHtml(isActive ? 'ACTIVE' : p.executable ? 'READY' : 'BLOCKED', isActive ? 'Aktif' : p.executable ? 'Siap' : 'Terblokir')
    });
  }
  function routerPanels() {
    var a = LIVE.d('padmin');
    if (!a) return panel('Combos, routing and gateway', readState('padmin', 'provider router'), { span: 12 });
    var combos = (a.combos || []).map(function (c) { return [mono(c.id), escapeHtml(L(c.strategy)), escapeHtml(c.targets.map(function (t) { return t.connection + '/' + t.model; }).join(' → ')),
      escapeHtml(c.available.length ? c.available.length + ' ' + L('granted') : L('no granted target')), btn('Delete', 'data-combo-delete="' + escapeHtml(c.id) + '"', 'btn-danger')]; });
    var html = panel('Combos (virtual models with fallback)', table(['Combo', 'Strategy', 'Targets', 'Available', ''], combos, 'No combos yet.') +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">' + btn('New combo…', 'data-combo-new="1"') + btn('Routing…', 'data-routing="1"') + '</div>' +
      '<p style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">' + escapeHtml(L('Cooldown after a failed key')) + ': ' + fmtInt(Math.round(a.routing.cooldownMs / 1000)) + ' s → ' + fmtInt(Math.round(a.routing.maxCooldownMs / 1000)) + ' s · ' + escapeHtml(L('Max parallel requests')) + ': ' + fmtInt(a.routing.maxConcurrency) + '</p>', { span: 6 });
    var m = a.meter;
    if (m) html += panel('Usage meter', kvList([kv('In flight', fmtInt(m.inFlight) + ' (' + fmtInt(m.reservedTokens) + ' tok ' + L('reserved') + ')'), kv('Total tokens', fmtInt(m.totalTokens)),
      kv('Estimated (model reports no usage)', fmtInt(m.estimated)), kv('Uncertain (usage lost; charged upper bound)', fmtInt(m.uncertain)), kv('Over the input bound', fmtInt(m.boundExceeded)),
      kv('Models without usage reports', Object.keys(m.usageReporting || {}).filter(function (k) { return m.usageReporting[k] === 'missing'; }).join(', ') || '-')]) +
      '<div style="margin-top:10px;">' + table(['When', 'Provider / model', 'Status', 'Charged'], (m.recentUncertain || []).slice().reverse().map(function (u) { return [escapeHtml(when(u.t)), escapeHtml(u.provider + ' / ' + u.model + (u.gatewayKey ? ' · ' + u.gatewayKey : '')), escapeHtml(u.status), fmtInt(u.chargedTokens)]; }), 'No uncertain requests.') + '</div>', { span: 6 });
    var g = a.gateway;
    if (!g) return html;
    var keys = g.keys.filter(function (k) { return !k.revokedAt; }).map(function (k) { return [escapeHtml(k.label), mono(k.prefix), escapeHtml(k.models.join(', ')),
      escapeHtml(fmtInt(k.usage.requests) + ' req · ' + fmtInt(k.usage.inputTokens + k.usage.outputTokens) + ' tok'), btn('Revoke', 'data-gw-key-revoke="' + escapeHtml(k.id) + '"', 'btn-danger')]; });
    var s = g.snippets || {};
    var snippetCards = [['opencode', 'opencode (opencode.json)'], ['hermes', 'Hermes Agent (config.yaml)'], ['continue', 'Continue.dev'], ['cline', 'Cline / Roo Code'], ['aider', 'Aider'], ['librechat', 'LibreChat'], ['openwebui', 'Open WebUI'], ['generic', L('Any OpenAI client')]].filter(function (x) { return s[x[0]]; }).map(function (x) {
      return gridCard({
        title: x[1],
        bodyHtml: '<pre style="font-family:var(--font-mono);font-size:11px;white-space:pre-wrap;overflow-wrap:anywhere;background:rgba(0,0,0,0.28);padding:8px;border-radius:6px;margin:0;">' + escapeHtml(s[x[0]]) + '</pre>'
      });
    });
    html += panel('DAMAR Gateway (OpenAI-compatible /v1)', kvList([kv('Status', g.listening ? L('listening on') + ' ' + g.listening.address + ':' + g.listening.port : L('off')),
      kv('Bind', g.settings.bind === '0.0.0.0' ? L('LAN (all interfaces)') : L('this computer only')), kv('Base URL', s.baseUrl || '-', true)]) +
      '<div style="margin-top:10px;">' + table(['Key', 'Prefix', 'Models', 'Usage', ''], keys, 'No gateway keys yet.') + '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin:10px 0;">' + btn('Gateway settings…', 'data-gw-settings="1"') + btn('Create key…', 'data-gw-key-new="1"', 'btn-primary') + '</div>' +
      (snippetCards.length ? cardGrid(snippetCards) : ''), { span: 12 });
    return html;
  }

  // ---- Council projects (born from Pandawa Council briefs approved by the Owner) ----
  function renderProjectsView() {
    var html = pageHeader('DAMAR INTELLIGENCE • PANDAWA COUNCIL', 'Projects', 'Projects born from Pandawa Council discussions, approved by the Owner.');
    var pj = LIVE.d('councilProjects');
    var pr = LIVE.d('councilProposals');
    var projects = pj && Array.isArray(pj.projects) ? pj.projects : [];
    var pending = pr && Array.isArray(pr.pending) ? pr.pending : [];
    html += '<div class="grafana-grid">' +
      grafanaStatPanel({ span: 6, title: 'Project Council Disetujui', value: fmtInt(projects.length), subtitle: 'Aktif di workspace Damar', source: 'PANDAWA COUNCIL', tone: projects.length > 0 ? 'ok' : '' }) +
      grafanaStatPanel({ span: 6, title: 'Pengajuan Menunggu ACC Owner', value: fmtInt(pending.length), subtitle: 'Menunggu persetujuan pemilik', source: 'PROPOSALS', tone: pending.length > 0 ? 'warn' : '' }) +
      '</div>';
    if (pending.length) {
      html += panel('Pengajuan Menunggu ACC Owner (' + pending.length + ')', table(['Judul', 'Domain', 'Diskusi', 'Dibuat'], pending.map(function (p) {
        return [
          '<span style="color:var(--text-ivory);">' + escapeHtml(String(p.title || '-').slice(0, 90)) + '</span>',
          escapeHtml(p.domain || 'Pandawa Council'),
          mono(p.discussionId || '-'),
          p.createdAt ? escapeHtml(new Date(p.createdAt).toLocaleString('id-ID')) : '-'
        ];
      }), 'Tidak ada pengajuan menunggu.'), { flush: true });
    }
    if (!projects.length) {
      html += panel('Projects', cardGrid([], 'No projects yet. Approved Council projects will appear here.'), { flush: true });
      return html;
    }
    var projectCards = projects.map(function (p) {
      var kindLabel = p.projectKind === 'improvement' ? 'Perbaikan Project' : 'Project Baru';
      var strat = Array.isArray(p.strategy) ? p.strategy : [];
      var reqs = Array.isArray(p.dataRequirements) ? p.dataRequirements : [];
      var bodyParts = '<div style="white-space:pre-wrap;"><strong>Misi:</strong> ' + escapeHtml(p.mission || '-') + '</div>' +
        (strat.length ? '<div style="margin-top:6px;"><strong>Strategi (' + strat.length + '):</strong> ' + strat.map(function (s) { return escapeHtml((s.agent || s.label || 'Pandawa') + ': ' + String(s.detail || '').slice(0, 140)); }).join(' · ') + '</div>' : '') +
        (reqs.length ? '<div style="margin-top:6px;color:var(--text-muted);"><strong>Kebutuhan Data:</strong> ' + reqs.map(function (r) { return escapeHtml(String(r)); }).join(' · ') + '</div>' : '');
      return gridCard({
        title: p.title || 'Project Council',
        sub: 'Folder: ' + (p.targetDir || '-'),
        badge: statusBadgeHtml(p.status || 'ACTIVE') + ' <span class="model-cap-pill">' + escapeHtml(kindLabel) + '</span>',
        bodyHtml: bodyParts
      });
    });
    html += panel('Projects (' + projects.length + ')', cardGrid(projectCards), { flush: true });
    return html;
  }
  // ---- Pandawa team discussions (Core: /api/r9/pandawa/discussions) ----
  var PANDAWA_CANONICAL_META = {
    damar: { name: 'Damar', role: 'Ketua & Penentu Keputusan' },
    puntadewa: { name: 'Puntadewa', role: 'Strategi, sintesis & arbitrase' },
    werkudara: { name: 'Werkudara', role: 'Keamanan, infrastruktur & resiliensi' },
    janaka: { name: 'Janaka', role: 'Rekayasa & implementasi' },
    nakula: { name: 'Nakula', role: 'Data, statistik & analitik spasial' },
    sadewa: { name: 'Sadewa', role: 'Riset, bukti & verifikasi' }
  };
  function formatDiscussionMember(e) {
    var id = String(e.member || '').toLowerCase();
    var c = PANDAWA_CANONICAL_META[id];
    var nm = e.memberName || (c ? c.name : (e.member || 'Pandawa'));
    var rl = e.memberRole || (c ? c.role : '');
    return rl ? (nm + ' (' + rl + ')') : nm;
  }
  function discussionEvent(e, of) {
    // Conversation-style transcript: opening positions, Chair Damar's sharp challenges & returns, rebuttal rounds,
    // autonomous out-of-order interjections (type='interjection'), Owner interjections, and Damar's closing synthesis.
    if (e.type === 'round') {
      var phaseLabel = e.phase === 'opening' ? ' · Posisi Pembuka' : (e.phase === 'rebuttal' ? ' · Putaran Sanggahan' : '');
      return '<div class="discussion-cycle" style="margin-top:10px;font-size:12px;color:var(--text-secondary);">' + escapeHtml(L('Cycle') + ' ' + e.round + phaseLabel) + '</div>';
    }
    if (e.type === 'continued') return '<div style="text-align:center;font-size:11px;color:var(--text-muted);margin:10px 0;">' + escapeHtml(L('Discussion continued by the Owner')) + '</div>';
    if (e.type === 'chair_challenge') {
      return '<div style="border-left:3px solid var(--gold-bright);background:rgba(245,158,11,0.08);border-radius:8px;padding:8px 12px;margin:8px 0;">' +
        '<div style="font-size:11px;color:var(--gold-bright);font-family:var(--font-mono);">Damar (Ketua &amp; Penentu Keputusan) · Tantangan Ketua</div>' +
        '<div style="font-size:12.5px;color:var(--text-secondary);white-space:pre-wrap;margin-top:3px;">' + escapeHtml(String(e.text || '')) + '</div></div>';
    }
    if (e.type === 'chair_return') {
      return '<div style="font-size:11.5px;font-family:var(--font-mono);color:var(--gold-champagne);margin:5px 0 5px 12px;border-left:2px dashed var(--gold-champagne);padding-left:8px;">' +
        '[Ketua Damar mengembalikan giliran ' + escapeHtml(String(e.targetMember || e.member || '-')) + ' · ' + escapeHtml(String(e.reason || 'WAJIB_BUKTI')) + '] ' +
        escapeHtml(String(e.text || (e.resolved ? 'Diperbaiki dengan argumen & bukti baru.' : 'Dikembalikan karena suara kosong/tanpa bukti.'))) + '</div>';
    }
    if (e.type === 'interjection') {
      var intWho = formatDiscussionMember(e);
      var intTarget = e.targetMember ? (PANDAWA_CANONICAL_META[String(e.targetMember).toLowerCase()] ? PANDAWA_CANONICAL_META[String(e.targetMember).toLowerCase()].name : e.targetMember) : 'klaim meja';
      var intMeta = 'SELAAN OTONOM DI LUAR URUTAN → menyanggah ' + intTarget + (e.turn ? ' · ' + L('Turn') + ' ' + e.turn : '');
      return '<div style="display:flex;flex-direction:column;margin:8px 0;">' +
        '<div style="font-size:11px;color:var(--gold-bright);font-family:var(--font-mono);font-weight:600;">⚡ ' + escapeHtml(intWho) + ' · ' + escapeHtml(intMeta) + '</div>' +
        '<div style="max-width:94%;border:1px solid var(--gold-bright);background:rgba(245,158,11,0.10);border-radius:10px;padding:8px 12px;margin-top:3px;font-size:12.5px;color:var(--text-ivory);white-space:pre-wrap;">' + escapeHtml(String(e.text || '')) + '</div></div>';
    }
    if (e.type === 'message' || e.type === 'owner') {
      var own = e.type === 'owner';
      var who = own ? L('You (interjection)') : formatDiscussionMember(e);
      var kindBadge = !own && e.turnKind === 'rebuttal'
        ? ('Sanggahan' + (e.targetMember ? ' → ' + (PANDAWA_CANONICAL_META[String(e.targetMember).toLowerCase()] ? PANDAWA_CANONICAL_META[String(e.targetMember).toLowerCase()].name : e.targetMember) : '') + ' · ')
        : (!own && e.turnKind === 'opening' ? 'Posisi Pembuka · ' : '');
      var meta = kindBadge + (e.turn ? L('Turn') + ' ' + e.turn : L('round') + ' ' + e.round);
      return '<div style="display:flex;flex-direction:column;' + (own ? 'align-items:flex-end;' : '') + 'margin:8px 0;">' +
        '<div style="font-size:11px;color:var(--damar-accent);font-family:var(--font-mono);">' + escapeHtml(who) + ' · ' + escapeHtml(meta) + '</div>' +
        '<div style="max-width:94%;border:1px solid ' + (own ? 'var(--gold-champagne)' : 'var(--border-subtle)') + ';border-radius:10px;padding:8px 12px;margin-top:3px;font-size:12.5px;color:var(--text-secondary);white-space:pre-wrap;">' + escapeHtml(String(e.text || '')) + '</div></div>';
    }
    if (e.type === 'tool_step') return '<div style="font-size:11.5px;font-family:var(--font-mono);color:var(--text-muted);margin:4px 0 4px 12px;border-left:2px solid var(--damar-accent);padding-left:8px;">[' + escapeHtml(formatDiscussionMember(e)) + ' · tool ' + escapeHtml(String(e.tool || '-')) + '] ' + escapeHtml(String(e.summary || (e.ok ? 'ok' : 'error'))) + '</div>';
    if (e.type === 'member_error') return '<div style="font-size:11.5px;color:var(--status-critical);margin:6px 0;">' + escapeHtml(formatDiscussionMember(e)) + ' ' + escapeHtml(L('did not reply')) + ' (' + escapeHtml(e.error || '') + ')</div>';
    if (e.type === 'synthesis') return '<div style="border:1px solid var(--gold-bright);border-radius:10px;padding:10px 14px;margin:12px 0;"><div style="font-size:11px;color:var(--gold-bright);font-family:var(--font-mono);">Damar (Ketua &amp; Penentu Keputusan) · ' + escapeHtml(L("DAMAR's decision")) + '</div><div style="font-size:12.5px;color:var(--text-secondary);white-space:pre-wrap;margin-top:4px;">' + escapeHtml(String(e.text || '')) + '</div></div>';
    if (e.type === 'final') { var reasons = { CONSENSUS: 'Konvergen', DEADLOCK: 'Buntu substantif', SAFETY_CEILING: 'Batas pengaman siklus tercapai', TOKEN_BUDGET_REACHED: 'Anggaran token tercapai', NO_MEMBER_REPLIED: 'Tidak ada anggota yang menjawab', MEMBERS_UNREACHABLE: 'Anggota tidak terjangkau', CORE_RESTARTED: 'Core dimulai ulang' };
      return '<div style="margin-top:8px;">' + statusBadgeHtml(e.status) + (e.reason ? ' <span style="font-size:11.5px;color:var(--text-muted);">' + escapeHtml(reasons[e.reason] || e.reason) + '</span>' : '') + (Number.isSafeInteger(e.tokens) ? ' <span style="font-size:11.5px;color:var(--text-muted);">' + e.tokens + ' tokens</span>' : '') + '</div>'; }
    return '';
  }
  function renderDiscussionsView() {
    var dl = LIVE.d('discussions'), x = state.discussion;
    var html = pageHeader('DAMAR INTELLIGENCE • PANDAWA TEAM', 'Discussions', 'Team debates run as a sequential chain: each member answers the previous speaker, short and sharp, until they converge or DAMAR rules a deadlock and closes with a decision. Delegations run in parallel.', btn('+ New discussion', 'data-new-discussion="1"', 'btn-primary'));
    if (!dl) return html + panel('Discussions', readState('discussions', 'discussions'), { flush: true });
    var totalDiscTokens = dl.discussions.reduce(function (n, d) { return n + (Number(d.tokens) || 0); }, 0);
    var runningDisc = dl.discussions.filter(function (d) { return d.state === 'RUNNING'; }).length;
    html += '<div class="grafana-grid">' +
      grafanaStatPanel({ span: 4, title: 'Total Diskusi Pandawa', value: fmtInt(dl.discussions.length), subtitle: runningDisc + ' sedang berlangsung', source: 'DISCUSSIONS' }) +
      grafanaStatPanel({ span: 4, title: 'Diskusi Berjalan', value: fmtInt(runningDisc), tone: runningDisc > 0 ? 'ok' : '', subtitle: 'Debat & delegasi paralel', source: 'COUNCIL LIVE' }) +
      grafanaStatPanel({ span: 4, title: 'Akumulasi Token Diskusi', value: fmtInt(totalDiscTokens), unit: 'tok', subtitle: 'Lintas seluruh meja diskusi sesi ini', source: 'RECEIPTS' }) +
      '</div>';
    html += '<div class="workspace-grid-12">';
    html += panel('Discussions', table(['Topic', 'Mode', 'State', 'Cycle / Turn', 'Tokens', ''], dl.discussions.slice().reverse().map(function (d) {
      return ['<span style="color:var(--text-ivory);">' + escapeHtml(String(d.topic || '-').slice(0, 80)) + '</span>', escapeHtml(d.mode), statusBadgeHtml(d.state), '<span class="td-num">' + d.round + ' / ' + (d.turns != null ? d.turns : '-') + '</span>', '<span class="td-num">' + fmtInt(d.tokens) + '</span>', btn('Open', 'data-open-discussion="' + escapeHtml(d.discussionId) + '"', 'btn-primary')];
    }), 'No discussions yet. Start one here, or with /discuss in the CLI.'), { span: 5, flush: true });
    if (!x || !x.data) html += panel('Discussion', '<div style="font-size:12px;color:var(--text-muted);">' + escapeHtml(L(x && x.error ? x.error : 'Open a discussion to follow it live.')) + '</div>', { span: 7 });
    else {
      var d = x.data, mine = d.cliSession && d.cliSession === state.control.id, of = d.maxRounds;
      var head = kvList([kv('Mode', d.mode), kv('State', d.state), kv('Cycle', d.round), kv('Turn', d.turns != null ? d.turns : '-'),
        kv('Team', Object.keys(d.models || {}).map(function (m) { var r = d.models[m]; return m + ' → ' + (r ? r.connection + '/' + r.model + (r.assigned ? '' : ' ' + L('(active)')) : '?'); }).join(' · '))]);
      var usage = table(['Member', 'Model', 'Calls', 'In', 'Out'], (d.receipts || []).map(function (r) { return [escapeHtml(r.member), mono(r.connection + '/' + r.model), '<span class="td-num">' + fmtInt(r.calls) + '</span>', '<span class="td-num">' + fmtInt(r.inputTokens) + '</span>', '<span class="td-num">' + fmtInt(r.outputTokens) + (r.estimated ? ' ~' : '') + '</span>']; }), 'No provider calls yet.');
      var controls = '';
      if (d.state === 'RUNNING') controls = mine
        ? '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;"><label for="discInterject" class="skip-link" style="position:absolute;left:-9999px;">' + escapeHtml(L('Interjection')) + '</label><input type="text" class="input-field" id="discInterject" maxlength="2000" style="flex:1;min-width:200px;" placeholder="' + escapeHtml(L('Add your view to the discussion…')) + '" />' + btn('Send', 'data-interject="1"', 'btn-primary') + btn('Stop', 'data-stop-discussion="1"', 'btn-danger') + '</div>'
        : '<div style="font-size:11.5px;color:var(--text-muted);margin-top:10px;">' + escapeHtml(L('Started in a CLI window: interject or stop it there.')) + '</div>';
      else if (d.mode === 'debate' && mine) controls = '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px;">' + btn('Extend discussion', 'data-extend-discussion="1"', 'btn-primary') + '<span style="font-size:11.5px;color:var(--text-muted);">' + escapeHtml(L('Reopens the debate chain from the last decision.')) + '</span></div>';
      html += panel(String(d.topic || L('Discussion')).slice(0, 90), head + controls + '<h3 style="font-size:12px;margin:14px 0 6px;color:var(--damar-accent);">' + escapeHtml(L('Per-member usage')) + '</h3>' + usage +
        '<h3 style="font-size:12px;margin:14px 0 6px;color:var(--damar-accent);">' + escapeHtml(L('Transcript')) + '</h3><div aria-live="polite">' + (d.events || []).map(function (e) { if (e.type === 'round') of = e.of || of; return discussionEvent(e, of); }).join('') + '</div>', { span: 7, badge: statusBadgeHtml(d.state) });
    }
    return html + '</div>';
  }
  function openDiscussion(id) {
    if (state.discussion && state.discussion.stop) state.discussion.stop();
    state.discussion = { id: id, data: null };
    core.get('/api/r9/pandawa/discussions/' + id).then(function (r) {
      if (!state.discussion || state.discussion.id !== id) return;
      if (!r.ok) { state.discussion.error = describeFailure(r); renderAll(); return; }
      state.discussion.data = r.data; renderAll();
      if (r.data.state !== 'RUNNING') return;
      // Live: replay from the next event, append, re-render (never while the Owner is typing an interjection).
      state.discussion.stop = core.stream('/api/r9/pandawa/discussions/' + id + '/events?from=' + r.data.events.length, function (e) {
        var x = state.discussion; if (!x || x.id !== id || !x.data) return;
        if (x.data.events.some(function (o) { return o.seq === e.seq; })) return;
        x.data.events.push(e);
        if (e.type === 'round') x.data.round = e.round;
        if (e.type === 'final') { x.data.state = e.status; core.get('/api/r9/pandawa/discussions/' + id).then(function (f) { if (f.ok && state.discussion && state.discussion.id === id) { state.discussion.data = f.data; renderAll(); } }); }
        var a = document.activeElement; if (!(a && a.id === 'discInterject')) renderAll();
      });
    });
  }
  function shortRole(a) {
    // Registry role/description fields carry the agent's full persona prompt;
    // the table shows the short specialization from the label's parenthetical
    // ("Puntadewa (strategi, sintesis & arbitrase)"), else the first sentence.
    var m = String(a.label || '').match(/\(([^)]{3,60})\)/);
    if (m) return m[1];
    var s = String(a.description || a.role || '').split(/[.!?]\s/)[0].trim();
    return s.length > 80 ? s.slice(0, 77).trimEnd() + '…' : s;
  }
  function renderPandawaView() {
    var runs = LIVE.d('runs'), ag = LIVE.d('agents');
    var st = state.settings; if (!st) ensureSettings();
    var tmModels = (st && st.ok && st.data.pandawa && st.data.pandawa.models) || {};
    var pv = LIVE.d('provider');
    var html = pageHeader('DAMAR INTELLIGENCE • MISSION ORCHESTRATION', 'Pandawa Multi-Agent System', 'Owner-approved runs through Core agentHub. Cancel stops queued runs; a running provider call finishes and its result is discarded.',
      '<button type="button" class="btn btn-primary" id="pandawaCreateTaskBtn">' + escapeHtml(L('+ Delegate Run')) + '</button>');
    var workers = runs ? runs.workers : [];
    var byId = {}; (ag ? ag.agents : []).forEach(function (a) { byId[a.id] = a; });
    var effModel = function (w) { return tmModels[w] ? escapeHtml(tmModels[w]) + ' <span style="color:var(--text-muted);">(diatur)</span>' : escapeHtml(pv ? pv.active + '/' + (pv.model || '-') : '-') + ' <span style="color:var(--text-muted);">(waris)</span>'; };
    if (runs) {
      var activeRuns = runs.runs.filter(function (r) { return TERMINAL.indexOf(r.state) < 0; }).length;
      var completedRuns = runs.runs.filter(function (r) { return r.state === 'COMPLETED'; }).length;
      var failedRuns = runs.runs.filter(function (r) { return r.state === 'FAILED'; }).length;
      html += '<div class="grafana-grid">' +
        grafanaStatPanel({ span: 3, title: 'Total Run Pandawa', value: fmtInt(runs.runs.length), subtitle: 'Ledger sesi Core aktif', source: 'AGENT HUB' }) +
        grafanaStatPanel({ span: 3, title: 'Sedang Berjalan', value: fmtInt(activeRuns), tone: activeRuns > 0 ? 'ok' : '', subtitle: fmtInt(runs.queued || 0) + ' dalam antrean', source: 'ACTIVE' }) +
        grafanaStatPanel({ span: 3, title: 'Run Selesai', value: fmtInt(completedRuns), tone: completedRuns > 0 ? 'ok' : '', subtitle: 'Status COMPLETED', source: 'LEDGER' }) +
        grafanaStatPanel({ span: 3, title: 'Run Gagal', value: fmtInt(failedRuns), tone: failedRuns > 0 ? 'crit' : '', subtitle: 'Status FAILED', source: 'LEDGER' }) +
        '</div>';
    }
    html += panel('Pandawa Agent Registry', runs ? cardGrid(workers.map(function (w) {
      var mine = runs.runs.filter(function (r) { return r.worker === w; });
      var a = byId[w] || {};
      return gridCard({
        titleHtml: '<span style="font-weight:700;color:var(--damar-gold-bright);">' + escapeHtml(a.label || w) + '</span>',
        subHtml: mono('pandawa:' + w),
        badge: statusBadgeHtml(a.online === false ? 'OFFLINE' : 'ONLINE'),
        meta: [
          ['Role', escapeHtml(shortRole(a))],
          ['Model', '<span style="font-family:var(--font-mono);font-size:11px;">' + effModel(w) + '</span>'],
          ['Active runs', '<span class="td-num">' + fmtInt(mine.filter(function (r) { return TERMINAL.indexOf(r.state) < 0; }).length) + '</span>'],
          ['Completed', '<span class="td-num">' + fmtInt(mine.filter(function (r) { return r.state === 'COMPLETED'; }).length) + '</span>']
        ]
      });
    })) : readState('runs', 'Pandawa runs'), { flush: true });
    var refs = modelRefs();
    var ppSel = function (m) { var cur = tmModels[m] || ''; var opts = cur && refs.indexOf(cur) < 0 ? refs.concat([cur]) : refs;
      return '<select class="select-field" id="pp_' + m + '" style="width:100%;"><option value=""' + (cur ? '' : ' selected') + '>' + escapeHtml(L('Inherit the main model')) + '</option>' + opts.map(function (r) { return '<option value="' + escapeHtml(r) + '"' + (r === cur ? ' selected' : '') + '>' + escapeHtml(r) + '</option>'; }).join('') + '</select>'; };
    html += panel('Model per Pandawa', '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">' +
      ['werkudara', 'sadewa', 'puntadewa', 'nakula', 'janaka'].map(function (m) { return field('pp_' + m, m, ppSel(m)); }).join('') +
      '</div><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap;"><span style="font-size:11px;color:var(--text-muted);">Kosong berarti anggota itu mewarisi model utama DAMAR. Pilihan berlaku untuk run dan diskusi anggota tersebut, dan tersimpan di pengaturan Core.</span>' + btn('Save Pandawa models…', 'data-save-pandawa-models="1"', 'btn-primary') + '</div>', { span: 12 });
    html += panel('Run Ledger', runsTable(runs ? runs.runs.slice().reverse() : [], !runs), { flush: true, subtitle: runs ? runs.queued + ' ' + L('queued') : '' });
    return html;
  }

  // Log page (Owner 2026-11-28): bound to GET /api/r9/logs, the session
  // journals Core always kept on disk. Real entries only; nothing simulated.
  function loadLogs() {
    if (!core || state.logsLoading || (state.logsAt && Math.abs(Date.now() - state.logsAt) < 5000)) return;
    state.logsLoading = true;
    core.get('/api/r9/logs').then(function (r) { state.logsLoading = false; state.logsAt = Date.now(); if (r.ok) { state.logs = (r.data && r.data.entries) || []; renderAll(); } });
  }
  // One human line per journal record (the route's structured projection); raw JSON stays as the fallback
  // for record shapes this formatter does not know.
  function logLine(e) {
    var r = e.row || {};
    var cut = function (s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
    if (e.file === 'agent-turn-history.jsonl') return (r.role === 'user' ? 'Pengguna: ' : r.role === 'assistant' ? 'Damar: ' : '') + cut(r.content, 260);
    if (e.file === 'usage-receipts.jsonl') return cut([r.provider, r.model].filter(Boolean).join(' / '), 80) + (r.member ? ' · ' + cut(r.member, 24) : '') + ' · masuk ' + num(r.inputTokens) + ' · keluar ' + num(r.outputTokens) + (r.status ? ' · ' + cut(r.status, 24) : '');
    if (e.file === 'agent-turns.jsonl') {
      if (r.type === 'POLICY_DENIED') return 'POLICY_DENIED · ' + cut(r.category || '-', 48) + (r.tool ? ' · ' + cut(r.tool, 48) : '') + (r.gateMode ? ' · gate=' + cut(r.gateMode, 20) : '') + (r.actor && r.actor.kind ? ' · aktor=' + cut(r.actor.kind + (r.actor.id ? ':' + r.actor.id : ''), 32) : '') + (r.rule ? ' · ' + cut(r.rule, 140) : '');
      if (r.type === 'SABOTAGE') return 'SABOTAGE · ' + cut(r.kind || '-', 32) + (r.vector ? ' · vektor=' + cut(r.vector, 20) : '');
      if (r.type === 'END') return 'END · ' + cut(r.status || '-', 32) + (r.artifacts && r.artifacts.missing && r.artifacts.missing.length ? ' · artefak hilang: ' + cut(r.artifacts.missing.join(', '), 120) : '') + (r.metrics ? ' · wall=' + num(r.metrics.wall_clock_detik) + 's · model=' + num(r.metrics.model_latency_detik) + 's · tool_gagal=' + num(r.metrics.tool_call_gagal) : '') + (r.error ? ' · ' + cut(r.error, 120) : '');
      return cut(r.type || 'Giliran', 24) + (r.step ? ' · ' + cut(r.step, 200) : r.text ? ' · ' + cut(r.text, 200) : '') + (r.status ? ' · ' + cut(r.status, 32) : '');
    }
    if (e.file === 'cli-sessions.jsonl') return cut(r.type || 'Sesi', 24) + (r.title ? ' · ' + cut(r.title, 80) : '') + (r.role && r.text ? ' · ' + cut(r.text, 160) : '');
    if (e.file === 'discussions.jsonl') return cut(r.type || 'Diskusi', 24) + (r.topic ? ' · ' + cut(r.topic, 160) : '');
    return e.text;
  }

  function renderLogsView() {
    loadLogs();
    var entries = state.logs || [];
    var byFile = {};
    var latencyPts = [];
    entries.forEach(function (e) {
      var f = (e.file || 'log').replace('.jsonl', '');
      byFile[f] = (byFile[f] || 0) + 1;
      if (e.file === 'agent-turns.jsonl' && e.t > 0 && e.row && e.row.type === 'END' && e.row.metrics && typeof e.row.metrics.model_latency_detik === 'number') {
        latencyPts.push({ t: Number(e.t), v: Number(e.row.metrics.model_latency_detik) });
      }
    });
    var curFilter = state.logFileFilter || 'all';
    var fileKeys = Object.keys(byFile).sort();
    var filtered = curFilter === 'all' ? entries : entries.filter(function (e) { return (e.file || '').replace('.jsonl', '') === curFilter; });

    var html = pageHeader('DEVELOPMENT • CORE LOGS', 'Log', 'Catatan jurnal sesi Core ini: giliran agen, diskusi, pemakaian, dan sesi. Data asli dari Core.');
    html += '<div class="grafana-grid">' +
      grafanaStatPanel({ span: 3, title: 'Entri Jurnal Sesi', value: fmtInt(entries.length), subtitle: fileKeys.length + ' berkas jurnal aktif', source: 'CORE JOURNALS' }) +
      grafanaBarGaugePanel({
        span: 4,
        title: 'Distribusi Jurnal (.jsonl)',
        source: 'JOURNAL FILES',
        rows: fileKeys.map(function (k) { return { label: k, value: byFile[k], displayValue: fmtInt(byFile[k]) }; }),
        emptyText: 'Belum ada jurnal tercatat.'
      }) +
      grafanaTimeSeriesPanel({
        span: 5,
        title: 'Latensi Model per Giliran (detik)',
        source: 'AGENT-TURNS',
        unit: 'dtk',
        series: latencyPts.length ? [{ name: 'Latensi model (dtk)', points: latencyPts, color: 'var(--gold-bright)', fill: 'rgba(247,223,148,0.14)' }] : [],
        emptyText: 'Belum cukup catatan giliran END untuk grafik latensi.'
      }) +
      '</div>';

    var filterBar = fileKeys.length ? '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px;"><div class="segmented-tabs">' +
      [['all', 'Semua (' + entries.length + ')']].concat(fileKeys.map(function (k) { return [k, k + ' (' + byFile[k] + ')']; })).map(function (pair) {
        return '<button type="button" class="seg-tab' + (curFilter === pair[0] ? ' active' : '') + '" data-log-filter="' + escapeHtml(pair[0]) + '">' + escapeHtml(pair[1]) + '</button>';
      }).join('') + '</div></div>' : '';

    var cards = filtered.map(function (e) {
      var shortFile = (e.file || 'log').replace('.jsonl', '');
      var rowStatus = e.row && (e.row.status || e.row.type) ? String(e.row.status || e.row.type) : 'INFO';
      return gridCard({
        titleHtml: '<code class="model-code-pill">' + escapeHtml(shortFile) + '</code>',
        sub: e.t ? new Date(e.t).toLocaleTimeString('id-ID') : '-',
        badge: statusBadgeHtml(rowStatus, rowStatus),
        bodyHtml: '<span style="word-break:break-word;">' + escapeHtml(logLine(e)) + '</span>'
      });
    });
    var emptyMsg = state.logsAt ? 'Belum ada catatan pada sesi Core ini.' : 'Memuat log dari Core…';
    return html + panel('Catatan Jurnal (' + filtered.length + ')', filterBar + cardGrid(cards, emptyMsg), { flush: true });
  }

  function renderUnavailableView(id) {
    var u = UNAVAILABLE[id];
    return pageHeader(u.kicker, u.title, null) + '<section class="panel" data-unavailable="' + id + '"><div class="panel-header"><div class="panel-title-wrap"><h2 class="panel-title">' + escapeHtml(u.title) + '</h2></div>' +
      statusBadgeHtml('NOT_AVAILABLE', 'Belum tersedia') + '</div><div class="panel-body" style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;color:var(--text-secondary);">' +
      '<div>' + escapeHtml(u.why) + '</div><div style="color:var(--text-muted);">Halaman ini tidak menampilkan data simulasi.</div></div></section>';
  }

  function renderMemoryView() {
    var ms = LIVE.d('memoryStats'), pm = state.memory;
    var html = pageHeader('DAMAR INTELLIGENCE • MEMORY & CONTINUITY', 'Memory & Continuity', 'Core memory statistics, Owner-approved project memory per workspace, and per-session undo/redo checkpoints.');
    if (ms) {
      html += '<div class="grafana-grid">' +
        grafanaStatPanel({ span: 3, title: 'Memori Jangka Panjang', value: fmtInt(ms.memories.total), subtitle: fmtInt(ms.memories.pinned) + ' disematkan · ' + fmtInt(ms.memories.sensitive) + ' sensitif', source: 'MEMORY STORE' }) +
        grafanaStatPanel({ span: 3, title: 'Entitas Pengetahuan', value: fmtInt(ms.entities.total), subtitle: 'Graf entitas tersimpan', source: 'ENTITIES' }) +
        grafanaStatPanel({ span: 3, title: 'Potongan Dokumen', value: fmtInt(ms.documents.chunks), subtitle: fmtInt(ms.documents.total) + ' dokumen terindeks', source: 'DOCUMENTS' }) +
        grafanaStatPanel({ span: 3, title: 'Vektor Embedding', value: fmtInt(ms.embeddings.vectors), tone: ms.embeddings.available ? 'ok' : 'warn', subtitle: ms.embeddings.available ? 'Endpoint embedding siap' : (ms.embeddings.lastError || 'Offline / indeks lokal'), source: 'VECTORS' }) +
        grafanaBarGaugePanel({
          span: 6,
          title: 'Distribusi Memori menurut Jenis',
          source: 'BY TYPE',
          rows: (ms.memories.byType || []).map(function (x) { return { label: x.type, value: Number(x.total || 0), displayValue: fmtInt(x.total || 0) }; }),
          emptyText: 'Belum ada klasifikasi jenis memori.'
        }) +
        grafanaBarGaugePanel({
          span: 6,
          title: 'Distribusi Memori menurut Sumber',
          source: 'BY SOURCE',
          rows: (ms.memories.bySource || []).map(function (x) { return { label: x.source, value: Number(x.total || 0), displayValue: fmtInt(x.total || 0) }; }),
          emptyText: 'Belum ada klasifikasi sumber memori.'
        }) +
        '</div>';
    }
    html += '<div class="workspace-grid-12">';
    html += panel('Core Memory Store', ms ? kvList([kv('Memories', fmtInt(ms.memories.total) + ' (' + fmtInt(ms.memories.pinned) + ' pinned, ' + fmtInt(ms.memories.sensitive) + ' sensitive)'), kv('Entities', fmtInt(ms.entities.total)),
      kv('Documents', fmtInt(ms.documents.total) + ' (' + fmtInt(ms.documents.chunks) + ' chunks)'), kv('Embeddings', ms.embeddings.available ? 'available (' + fmtInt(ms.embeddings.vectors) + ' vectors)' : 'unavailable' + (ms.embeddings.lastError ? ', ' + ms.embeddings.lastError : ''))]) : readState('memoryStats', 'memory stats'), { span: 5 });
    var listing = '';
    if (pm && pm.ok) listing = table(['Note', 'Added', ''], (Array.isArray(pm.data) ? pm.data : []).map(function (n) { return [escapeHtml(n.text), escapeHtml(when(n.t || n.createdAt)), btn('Forget', 'data-forget-memory="' + escapeHtml(n.id) + '"', 'btn-danger')]; }), 'No project memory for this workspace.');
    else if (pm) listing = '<div style="font-size:12px;">' + statusBadgeHtml('ERROR', pm.error) + '</div>';
    html += panel('Project Memory', '<div style="display:flex;flex-direction:column;gap:10px;"><label for="memoryRootInput" style="font-size:11.5px;color:var(--text-secondary);">Workspace folder (absolute path)</label>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;"><input type="text" class="input-field" id="memoryRootInput" style="flex:1;min-width:200px;font-family:var(--font-mono);" value="' + escapeHtml(state.workspace) + '" />' + btn('List', 'data-memory-list="1"', 'btn-primary') + btn('Add note…', 'data-memory-add="1"') + '</div>' + listing + '</div>', { span: 7 });
    html += '</div>';
    // Isi memori jangka panjang Core (CRUD Owner). Dimuat dengan loader
    // khusus saat view dibuka, bukan lewat READS: Core snapshot harness
    // masih menjalankan rute kanonis lama tanpa /memory/entries.
    var me = state.memoryEntries;
    if (!me) ensureMemoryEntries();
    var entryList;
    if (!me) entryList = '<div style="padding:14px;color:var(--text-muted);font-size:12px;">' + escapeHtml(L('Loading from Core:')) + ' ' + escapeHtml(L('Core memory entries')) + '</div>';
    else if (!me.ok) entryList = '<div style="font-size:12px;">' + statusBadgeHtml('ERROR', me.error) + '</div>';
    else {
      var entryTotal = Number(me.data && me.data.total || 0);
      var entryItems = me.data && Array.isArray(me.data.items) ? me.data.items : [];
      var entryRows = entryItems.map(function (m) {
        var flags = [L('Source') + ': ' + (m.source || '-')];
        if (m.pinned) flags.push('pinned');
        if (m.sensitive) flags.push('sensitive');
        return [escapeHtml(m.content) + '<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">' + escapeHtml(flags.join(' · ')) + '</div>',
          escapeHtml(m.type), escapeHtml(when(m.occurredAt || m.createdAt)),
          btn('Edit', 'data-memory-entry-edit="' + escapeHtml(String(m.id)) + '"') + ' ' + btn('Delete', 'data-memory-entry-delete="' + escapeHtml(String(m.id)) + '"', 'btn-danger')];
      });
      entryList = table(['Memory', 'Type', 'Added', ''], entryRows, 'No memory entries.') +
        (entryTotal > entryItems.length ? '<div style="padding:10px 4px 0;font-size:12px;color:var(--text-secondary);">' + fmtInt(entryItems.length) + ' / ' + fmtInt(entryTotal) + '</div>' : '');
    }
    html += panel('Core Memory Store',
      '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 12px;">'
      + '<input type="text" class="input-field" id="memorySearchInput" value="' + escapeHtml(state.memoryQuery || '') + '" placeholder="' + escapeHtml(L('Search memory content...')) + '" style="min-width:220px;" />'
      + btn('Search', 'data-memory-search="1"', 'btn-ghost')
      + '<span style="flex:1;"></span>'
      + btn('Add memory…', 'data-memory-entry-add="1"', 'btn-primary')
      + '</div>' + entryList,
      { subtitle: 'Core memory entries' });
    var ss = LIVE.d('sessions');
    html += panel('Checkpoints (undo / redo)', ss ? table(['Session', 'State', 'Checkpoints', ''], ss.sessions.map(function (s) {
      var c = state.checkpoints[s.sessionId];
      var info = !c ? '-' : c.ok ? escapeHtml(JSON.stringify(c.data).slice(0, 160)) : statusBadgeHtml('ERROR', c.error);
      var held = state.control.held[s.sessionId];
      return [escapeHtml(s.title) + ' ' + mono(s.sessionId.slice(0, 8)), statusBadgeHtml(s.closed ? 'CLOSED' : s.attached ? 'ATTACHED' : 'IDLE'), '<span style="font-size:11.5px;">' + info + '</span>',
        s.closed ? '' : (s.attached && !held ? '<span style="font-size:11px;color:var(--text-muted);">held by a CLI window</span>' : btn(held ? 'Refresh' : 'Attach & list', 'data-checkpoints="' + escapeHtml(s.sessionId) + '"') + (held ? ' ' + btn('Undo…', 'data-undo="' + escapeHtml(s.sessionId) + '"') + ' ' + btn('Redo…', 'data-redo="' + escapeHtml(s.sessionId) + '"') : ''))];
    }), 'No sessions.') : readState('sessions', 'sessions'), { flush: true, subtitle: 'Attaching takes the session lease; a CLI window holding it is never displaced.' });
    return html;
  }

  function renderCliView() {
    var ss = LIVE.d('sessions');
    var html = pageHeader('DEVELOPMENT • DAMAR CLI', 'Damar CLI', 'The CLI is a terminal surface on the same Core. Control lists its sessions; it does not emulate a terminal.');
    if (ss) {
      var cliAttached = ss.sessions.filter(function (s) { return s.attached; }).length;
      var cliSubruns = ss.sessions.reduce(function (n, s) { return n + (s.subagentRuns || 0); }, 0);
      html += '<div class="grafana-grid">' +
        grafanaStatPanel({ span: 4, title: 'Sesi CLI Tercatat', value: fmtInt(ss.sessions.length), subtitle: 'Berbagi Core yang sama', source: 'CLI LEDGER' }) +
        grafanaStatPanel({ span: 4, title: 'Jendela CLI Terikat', value: fmtInt(cliAttached), tone: cliAttached > 0 ? 'ok' : '', subtitle: 'Memegang lease aktif', source: 'LEASE' }) +
        grafanaStatPanel({ span: 4, title: 'Sub-agent Runs dari CLI', value: fmtInt(cliSubruns), subtitle: 'Delegasi pekerja sesi CLI', source: 'AGENT HUB' }) +
        '</div>';
    }
    html += '<div class="workspace-grid-12">';
    html += panel('Launch', kvList([kv('Command', 'damar.cmd', true), kv('Resume a session', 'damar resume <sessionId>', true), kv('Core endpoint', state.endpoint || L('same origin'), true)]), { span: 5 });
    html += panel('CLI Sessions', ss ? table(['Title', 'Attached', 'Messages', 'Sub-agent runs'], ss.sessions.map(function (s) { return [escapeHtml(s.title), statusBadgeHtml(s.attached ? 'ATTACHED' : 'IDLE'), '<span class="td-num">' + fmtInt(s.messages) + '</span>', '<span class="td-num">' + fmtInt(s.subagentRuns) + '</span>']; }), 'No CLI sessions.') : readState('sessions', 'sessions'), { span: 7, flush: true });
    return html + '</div>';
  }

  function renderRuntimeView() {
    var lc = LIVE.d('lifecycle'), sb = LIVE.d('sandbox'), cx = LIVE.d('context');
    var html = pageHeader('DEVELOPMENT • CORE RUNTIME', 'Runtime', 'Core lifecycle and enforced sandbox boundary. Restart is an Owner action: Core refuses while work is outstanding.');
    var cpuHist = (state.telemetryHistory || []).filter(function (x) { return typeof x.cpu === 'number'; }).map(function (x) { return { t: x.t, v: x.cpu }; });
    var memHist = (state.telemetryHistory || []).filter(function (x) { return typeof x.mem === 'number'; }).map(function (x) { return { t: x.t, v: x.mem }; });
    html += '<div class="grafana-grid">' +
      (cx && cx.system ? grafanaGaugePanel({
        span: 3,
        title: 'Beban CPU Host',
        value: Number(cx.system.cpu),
        max: 100,
        displayValue: cx.system.cpu + '%',
        subLabel: cx.system.host || 'Host',
        subtitle: 'Penggunaan prosesor saat ini',
        source: 'HOST CPU'
      }) : grafanaStatPanel({ span: 3, title: 'Beban CPU Host', value: '-', subtitle: readErr('context'), source: 'HOST CPU' })) +
      (cx && cx.system ? grafanaGaugePanel({
        span: 3,
        title: 'Memori Host',
        value: Number(cx.system.memory),
        max: 100,
        displayValue: cx.system.memory + '%',
        subLabel: cx.system.host || 'Host',
        subtitle: 'Penggunaan RAM sistem saat ini',
        source: 'HOST RAM'
      }) : grafanaStatPanel({ span: 3, title: 'Memori Host', value: '-', subtitle: readErr('context'), source: 'HOST RAM' })) +
      grafanaStatPanel({
        span: 3,
        title: 'Uptime DAMAR Core',
        value: cx && cx.system ? fmtDurationSec(cx.system.uptime) : '-',
        tone: lc && lc.state.state === 'READY' ? 'ok' : '',
        series: cpuHist.length >= 2 ? cpuHist : memHist,
        subtitle: cx && cx.system ? (fmtInt(Math.round(cx.system.uptime)) + ' detik aktif · ' + (cx.ai && cx.ai.model || '-')) : readErr('context'),
        source: 'UPTIME'
      }) +
      grafanaGaugePanel({
        span: 3,
        title: 'Batas Restart Supervisor',
        value: lc ? Number(lc.state.attempt || 0) : null,
        max: lc ? Number(lc.restartLimit || 3) : null,
        displayValue: lc ? (lc.state.attempt + ' / ' + lc.restartLimit) : '-',
        subtitle: lc ? ('Jendela ' + lc.restartWindowSeconds + ' dtk') : readErr('lifecycle'),
        source: 'SUPERVISOR'
      }) +
      '</div>';

    html += '<div class="workspace-grid-12">';
    html += panel('Lifecycle', lc ? kvList([kv('State', lc.state.state), kv('Reason', lc.state.reason || '-'), kv('Updated', when(lc.state.updatedAt)), kv('Restart attempts', fmtInt(lc.state.attempt)),
      kv('Active turns', fmtInt(lc.outstanding.activeTurns)), kv('Pending permissions', fmtInt(lc.outstanding.pendingPermissions)), kv('Active Pandawa runs', fmtInt(lc.outstanding.activePandawaRuns)),
      kv('Queued Pandawa runs', fmtInt(lc.outstanding.queuedPandawaRuns)), kv('Active jobs', fmtInt(lc.outstanding.activeJobs)), kv('Job state available', L(lc.outstanding.jobStateAvailable ? 'yes' : 'no')),
      kv('Restart limit', lc.restartLimit + ' per ' + lc.restartWindowSeconds + ' s')]) +
      '<div style="display:flex;justify-content:flex-end;margin-top:12px;">' + btn('Restart Core…', 'data-lifecycle-restart="1"', 'btn-danger') + '</div>' : readState('lifecycle', 'lifecycle'), { span: 6, badge: lc ? statusBadgeHtml(lc.state.state) : '' });
    html += panel('Host', cx ? kvList([kv('Host', cx.system.host), kv('CPU', cx.system.cpu + '%'), kv('Memory', cx.system.memory + '%'), kv('Core uptime', fmtInt(Math.round(cx.system.uptime)) + ' s'), kv('AI platform', cx.ai.platform), kv('Model', cx.ai.model || '-')]) : readState('context', 'context'), { span: 6 });
    var sbCards = sb ? cardGrid(Object.keys(sb).map(function (k) {
      var valText = Array.isArray(sb[k]) ? sb[k].join(' • ') : String(sb[k]);
      return gridCard({ title: k, bodyHtml: '<span style="font-family:var(--font-mono);font-size:11.5px;">' + escapeHtml(valText) + '</span>' });
    })) : readState('sandbox', 'sandbox');
    html += panel('Sandbox Boundary', sbCards, { span: 12 });
    return html + '</div>';
  }

  function renderDiagnosticsView() {
    var html = pageHeader('DEVELOPMENT • DIAGNOSTICS', 'Diagnostics', 'Measured from this browser: status and latency of every Core read Control uses.', btn('Re-run checks', 'data-run-diagnostics="1"', 'btn-primary'));
    var keys = Object.keys(READS);
    var measured = keys.map(function (k) { return { key: k, r: state.core[k] }; }).filter(function (x) { return x.r; });
    var okCount = measured.filter(function (x) { return x.r.ok; }).length;
    var withMs = measured.filter(function (x) { return typeof x.r.ms === 'number' && isFinite(x.r.ms); });
    var avgMs = withMs.length ? Math.round(withMs.reduce(function (n, x) { return n + x.r.ms; }, 0) / withMs.length) : null;
    var slowest = withMs.slice().sort(function (a, b) { return b.r.ms - a.r.ms; })[0] || null;

    html += '<div class="grafana-grid">' +
      grafanaGaugePanel({
        span: 4,
        title: 'Kesehatan Rute Core',
        value: measured.length ? okCount : null,
        max: keys.length,
        displayValue: okCount + ' / ' + keys.length,
        subtitle: 'Rute API merespons normal',
        source: 'ROUTE PROBE'
      }) +
      grafanaStatPanel({
        span: 4,
        title: 'Rata-rata Latensi Baca',
        value: avgMs !== null ? fmtInt(avgMs) : '-',
        unit: avgMs !== null ? 'ms' : '',
        tone: avgMs !== null && avgMs < 80 ? 'ok' : '',
        subtitle: withMs.length + ' rute terukur dari browser',
        source: 'HTTP TIMING'
      }) +
      grafanaStatPanel({
        span: 4,
        title: 'Latensi Puncak',
        value: slowest ? fmtInt(slowest.r.ms) : '-',
        unit: slowest ? 'ms' : '',
        subtitle: slowest ? ('Rute: ' + slowest.key) : 'Menunggu pembacaan rute',
        source: 'PEAK LATENCY'
      }) +
      grafanaBarGaugePanel({
        span: 12,
        title: 'Profil Latensi Rute API Core (ms)',
        source: 'MEASURED LATENCY',
        unit: 'ms',
        rows: withMs.slice().sort(function (a, b) { return b.r.ms - a.r.ms; }).slice(0, 10).map(function (x) {
          return { label: x.key + ' (' + READS[x.key] + ')', value: x.r.ms, tone: x.r.ok ? 'ok' : 'crit', displayValue: fmtInt(x.r.ms) + ' ms' };
        }),
        emptyText: 'Latensi rute tampil otomatis setelah pembacaan Core selesai.'
      }) +
      '</div>';

    return html + panel('Core route checks', table(['Read', 'Route', 'Status', 'Latency'], keys.map(function (k) {
      var r = state.core[k];
      return [escapeHtml(k), mono(READS[k]), r ? statusBadgeHtml(r.ok ? 'OK' : 'ERROR', r.ok ? String(r.status) : (r.status || 'offline') + ' ' + r.error) : '-', '<span class="td-num">' + (r && r.ms !== undefined ? fmtInt(r.ms) + ' ms' : '-') + '</span>'];
    })), { flush: true });
  }

  // Authority Gate mode: the single autonomy setting resolved the same way the broker resolves it
  // (gateMode in agent-turns.cjs). Legacy stored profiles resolve to Mandat; the surfaces write only
  // the canonical values.
  function gateModeOf(profile) { return profile === 'read-only' ? 'read-only' : profile === 'tanya' ? 'tanya' : profile === 'nonaktif' ? 'nonaktif' : 'mandat'; }
  function gateModeLabel(mode) { return mode === 'tanya' ? 'Tanya dulu' : mode === 'nonaktif' ? 'Nonaktif' : mode === 'read-only' ? 'Hanya baca' : 'Mandat'; }
  var GATE_MODE_INFO = {
    mandat: 'Permintaan Anda adalah mandatnya. Kartu izin hanya muncul untuk tindakan yang menyentuh kredensial, penghapusan, setiap target computer use (jendela, layar, atau origin browser), dan setiap panggilan tool plugin yang mengubah sesuatu (git commit dan push, buat atau ekstrak arsip, browser); langkah biasa berjalan tanpa kartu.',
    tanya: 'Setiap tindakan berdampak meminta persetujuan Anda lebih dulu lewat kartu izin, termasuk langkah biasa.',
    nonaktif: 'Kartu izin dimatikan sepenuhnya, termasuk untuk tindakan yang menyentuh kredensial dan penghapusan. Semua tindakan berjalan langsung dan tetap tercatat dengan tanda mode Nonaktif di jurnal persetujuan profil (approvals.jsonl), yang bertahan melewati restart Core. Evaluasi Authority dan audit di dalam tool tetap berjalan.',
    'read-only': 'Semua tindakan berdampak ditolak tanpa bertanya.'
  };
  function gateModePanel(st) {
    if (!st || !st.ok) return panel('Mode Authority Gate', '<div style="font-size:12px;color:var(--text-secondary);">Pengaturan Core belum termuat. Buka halaman Pengaturan atau muat ulang halaman ini.</div>', { span: 12 });
    var mode = gateModeOf(st.data.autonomy);
    var opts = ['mandat', 'tanya', 'nonaktif']; if (mode === 'read-only') opts.push('read-only');
    var modeCards = cardGrid(['mandat', 'tanya', 'nonaktif'].map(function (m) {
      return gridCard({
        title: gateModeLabel(m),
        badge: m === mode ? statusBadgeHtml('ACTIVE', 'Aktif') : '',
        bodyHtml: escapeHtml(GATE_MODE_INFO[m])
      });
    }));
    var body = '<div style="display:flex;flex-direction:column;gap:12px;">' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">' +
        '<div><div style="font-size:11.5px;color:var(--text-secondary);">Mode yang berlaku sekarang</div>' +
        '<div style="font-size:20px;font-weight:700;color:var(--text-ivory);">' + escapeHtml(gateModeLabel(mode)) + '</div></div>' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
          '<label for="gateMode" style="font-size:11.5px;color:var(--text-secondary);">Ubah mode:</label>' +
          '<select class="select-field" id="gateMode">' + opts.map(function (m) { return '<option value="' + m + '"' + (m === mode ? ' selected' : '') + '>' + gateModeLabel(m) + '</option>'; }).join('') + '</select>' +
          btn('Simpan mode…', 'data-save-gate-mode="1"', 'btn-primary') +
        '</div>' +
      '</div>' +
      modeCards + '</div>';
    return panel('Mode Authority Gate', body, { span: 12 });
  }

  function renderSecurityView() {
    var sf = LIVE.d('safety'), lc = LIVE.d('lifecycle'), gr = LIVE.d('grant'), st = state.settings;
    if (!st) ensureSettings();
    var html = pageHeader('ADMINISTRATION • SECURITY & GOVERNANCE', 'Security & Governance', 'Safety state, agent permission profile and authority boundaries as Core enforces them.');
    if (sf && sf.risk) {
      html += '<div class="grafana-grid">' +
        grafanaStatPanel({ span: 3, title: 'Emergency Stop', value: sf.stopped ? 'ENGAGED' : 'OFF', tone: sf.stopped ? 'crit' : 'ok', subtitle: sf.policy && sf.policy.enforcement && sf.policy.enforcement.enabled ? 'Policy enforcement aktif' : 'Policy standby', source: 'SAFETY' }) +
        grafanaStatPanel({ span: 3, title: 'Permintaan Izin Tertunda', value: lc ? fmtInt(lc.outstanding.pendingPermissions) : '-', tone: lc && lc.outstanding.pendingPermissions > 0 ? 'warn' : 'ok', subtitle: st && st.ok ? ('Gate: ' + gateModeLabel(gateModeOf(st.data.autonomy))) : 'Memuat Gate', source: 'AUTHORITY GATE' }) +
        grafanaBarGaugePanel({
          span: 6,
          title: 'Klasifikasi Risiko Tool Terdaftar (' + fmtInt(sf.risk.total) + ' tool)',
          source: 'RISK REGISTRY',
          max: Math.max(1, Number(sf.risk.total || 1)),
          rows: [
            { label: 'Tool Aman (Safe)', value: Number(sf.risk.safe || 0), tone: 'ok', displayValue: fmtInt(sf.risk.safe) + ' tool' },
            { label: 'Tool Destruktif / Governed', value: Number(sf.risk.destructive || 0), tone: 'crit', displayValue: fmtInt(sf.risk.destructive) + ' tool' }
          ]
        }) +
        '</div>';
    }
    html += '<div class="workspace-grid-12">';
    html += gateModePanel(st);
    html += panel('Safety', sf ? kvList([kv('Emergency stop', sf.stopped ? 'ENGAGED' + (sf.reason ? ', ' + sf.reason : '') : 'off'), kv('Engaged', sf.engaged ? 'yes' : 'no'), kv('Tools', fmtInt(sf.risk.total) + ' total • ' + fmtInt(sf.risk.destructive) + ' destructive • ' + fmtInt(sf.risk.safe) + ' safe'),
      kv('Policy enforcement', sf.policy && sf.policy.enforcement && sf.policy.enforcement.enabled ? 'enabled' : 'disabled')]) : readState('safety', 'safety'), { span: 6, badge: sf ? statusBadgeHtml(sf.stopped ? 'STOPPED' : 'READY', sf.stopped ? 'stopped' : 'running') : '' });
    var af = LIVE.d('activityFeed'), afAnswers = {}, afHist = [];
    if (af && af.events) { af.events.forEach(function (e) { if (e.kind === 'permission_answer') afAnswers[e.permissionId] = e; }); af.events.forEach(function (e) { if (e.kind === 'permission') afHist.push(e); }); afHist = afHist.slice(-8).reverse(); }
    var afHistHtml = afHist.length ? '<div style="margin-top:12px;"><div style="color:var(--text-ivory);font-weight:600;font-size:12px;margin-bottom:8px;">Riwayat persetujuan (sesi Core ini; jurnal lengkap di approvals.jsonl profil)</div>' +
      cardGrid(afHist.map(function (h) {
        var a = afAnswers[h.permissionId];
        var dec = a ? (a.decision === 'once' && a.mode === 'nonaktif' ? 'Disetujui otomatis (Gate Nonaktif)' : a.decision === 'once' ? 'Disetujui sekali' : a.decision === 'session' ? 'Disetujui untuk sesi' : 'Ditolak') : 'Tanpa jawaban';
        return gridCard({
          titleHtml: '<code class="model-code-pill">' + escapeHtml(h.tool || 'Tindakan') + '</code>',
          sub: h.at ? new Date(h.at).toLocaleTimeString('id-ID') : '-',
          badge: statusBadgeHtml(a && a.decision !== 'deny' ? 'OK' : 'WARN', dec),
          bodyHtml: h.detail ? escapeHtml(String(h.detail).slice(0, 120)) : ''
        });
      })) + '</div>' : '';
    html += panel('Permissions', kvList([kv('Pending permission requests', lc ? fmtInt(lc.outstanding.pendingPermissions) : '-'), kv('Agent autonomy profile', st && st.ok ? gateModeLabel(gateModeOf(st.data.autonomy)) : 'load in Settings'),
      kv('Live model grant', gr ? (gr.effective ? 'effective' : 'none') : '-'), kv('Approvals', 'diputuskan di Presence (inline pada percakapan) atau CLI pemilik giliran')]) +
      '<div style="font-size:11.5px;color:var(--text-muted);margin-top:10px;">Persetujuan eksplisit hanya untuk tindakan yang menyentuh kredensial, penghapusan, target computer use, dan tool plugin yang mengubah sesuatu (git, arsip, browser); langkah biasa berjalan dengan mandat permintaan pemilik.</div>' + afHistHtml, { span: 6 });
    return html + '</div>';
  }

  function renderSettingsView() {
    var st = state.settings;
    if (!st) ensureSettings();
    var html = pageHeader('ADMINISTRATION • CORE SETTINGS', 'Settings', 'Persistent Core settings (Owner). Changes take effect for every session on this Core profile.');
    if (!st || !st.ok) return html + panel('Core Settings', '<div style="display:flex;flex-direction:column;gap:10px;font-size:12px;color:var(--text-secondary);"><div>' + escapeHtml(L('Settings are read and written through an Owner Control session on Core.')) + '</div>' +
      (st ? '<div>' + statusBadgeHtml('ERROR', st.error) + '</div>' : '') + '<div>' + btn('Load settings from Core', 'data-load-settings="1"', 'btn-primary') + '</div></div>');
    var d = st.data, profiles = [['mandat', 'Mandat'], ['tanya', 'Tanya dulu'], ['nonaktif', 'Nonaktif'], ['read-only', 'Hanya baca (read-only)']];
    var curGateMode = gateModeOf(d.autonomy);
    html += '<div class="workspace-grid-12">';
    html += panel('Agent Permissions', '<div style="display:flex;flex-direction:column;gap:12px;"><label for="settingsAutonomy" style="font-size:11.5px;color:var(--text-secondary);">' + escapeHtml(L('Mode Authority Gate')) + '</label><select class="select-field" id="settingsAutonomy">' +
      profiles.map(function (p) { return '<option value="' + p[0] + '"' + (p[0] === curGateMode ? ' selected' : '') + '>' + p[1] + '</option>'; }).join('') + '</select>' +
      '<label for="settingsRouting" style="font-size:11.5px;color:var(--text-secondary);">' + escapeHtml(L('Skill routing')) + '</label><select class="select-field" id="settingsRouting">' + ['auto', 'off'].map(function (p) { return '<option value="' + p + '"' + (p === d.skills.routing ? ' selected' : '') + '>' + escapeHtml(L(p)) + '</option>'; }).join('') + '</select>' +
      field('settingsExtraDirs', 'Allowed extra folders (one absolute path per line, max 8)', '<textarea class="input-field" id="settingsExtraDirs" rows="3" style="width:100%;font-family:var(--font-mono);" autocomplete="off" spellcheck="false">' + escapeHtml(d.extraDirs.join('\n')) + '</textarea>') +
      '<div style="font-size:11.5px;color:var(--text-muted);">' + escapeHtml(L('Core validates each folder: absolute, existing, not protected, not a drive root.')) + '</div>' +
      '<div style="display:flex;justify-content:flex-end;">' + btn('Save…', 'data-save-settings="1"', 'btn-primary') + '</div></div>', { span: 6 });
    html += panel('Workspace Access', kvList([kv('Extra folders', d.extraDirs.length ? d.extraDirs.join(' • ') : 'none'), kv('Updated', d.updatedAt ? when(d.updatedAt) : 'never'), kv('Control session', state.control.id ? state.control.id.slice(0, 12) + '…' : '-', true)]), { span: 6 });
    var tb = d.tokenBudget || { totalTokens: null, maxOutputTokens: null, completions: null };
    html += panel('Anggaran Token', '<div style="display:flex;flex-direction:column;gap:12px;">' +
      '<div style="font-size:11.5px;color:var(--text-secondary);">Pemakaian token adalah urusan pengguna. Kosongkan untuk tanpa batas; Damar tidak memotong giliran, diskusi, atau tugas karena anggaran kecuali Anda mengisinya sendiri. Laporan pemakaian tetap tampil di Diagnostik.</div>' +
      field('tbTotal', 'Total token per sesi Core (kosong = tanpa batas)', '<input type="number" class="input-field" id="tbTotal" min="1000" style="width:100%;" value="' + (tb.totalTokens == null ? '' : escapeHtml(tb.totalTokens)) + '" />') +
      field('tbOutput', 'Token keluaran maksimum per permintaan (kosong = tanpa batas)', '<input type="number" class="input-field" id="tbOutput" min="256" style="width:100%;" value="' + (tb.maxOutputTokens == null ? '' : escapeHtml(tb.maxOutputTokens)) + '" />') +
      field('tbCompletions', 'Jumlah permintaan per sesi Core (kosong = tanpa batas)', '<input type="number" class="input-field" id="tbCompletions" min="1" style="width:100%;" value="' + (tb.completions == null ? '' : escapeHtml(tb.completions)) + '" />') +
      '<div style="display:flex;justify-content:flex-end;">' + btn('Simpan anggaran…', 'data-save-token="1"', 'btn-primary') + '</div></div>', { span: 6 });
    var pr = (LIVE.d('presence') && LIVE.d('presence').presence) || d.presence || {};
    var sel = function (id, opts, cur) { return '<select class="select-field" id="' + id + '" style="width:100%;">' + opts.map(function (o) { return '<option value="' + escapeHtml(o) + '"' + (o === cur ? ' selected' : '') + '>' + escapeHtml(L(o)) + '</option>'; }).join('') + '</select>'; };
    var au = d.automation || { councilAuto: true, werkudaraPatrol: true };
    html += panel('Otomatis', '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;">' +
      field('auCouncil', 'Diskusi Pandawa Council otomatis', sel('auCouncil', ['on', 'off'], au.councilAuto === false ? 'off' : 'on')) +
      field('auPatrol', 'Patroli Werkudara Cybersec otomatis', sel('auPatrol', ['on', 'off'], au.werkudaraPatrol === false ? 'off' : 'on')) +
      '</div><div style="display:flex;justify-content:flex-end;margin-top:12px;">' + btn('Simpan otomatis', 'data-save-automation="1"', 'btn-primary') + '</div>', { span: 12 });
    html += panel('Idle Presence & Notch', '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;">' +
      field('prIdleOrb', 'Presence → orb (detik, 5–3600)', '<input type="number" class="input-field" id="prIdleOrb" min="5" max="3600" style="width:100%;" value="' + escapeHtml(pr.idleToOrbSec) + '" />') +
      field('prOrbNotch', 'Orb → Notch (detik, 5–3600)', '<input type="number" class="input-field" id="prOrbNotch" min="5" max="3600" style="width:100%;" value="' + escapeHtml(pr.orbToNotchSec) + '" />') +
      field('prNotchHide', 'Notch sembunyi (detik, 10–86400)', '<input type="number" class="input-field" id="prNotchHide" min="10" max="86400" style="width:100%;" value="' + escapeHtml(pr.notchHideSec) + '" />') +
      field('prCharSound', 'Suara karakter', sel('prCharSound', ['enabled', 'disabled'], pr.characterSoundEnabled === false ? 'disabled' : 'enabled')) +
      field('prCharVol', 'Volume suara karakter (%, 0–100)', '<input type="number" class="input-field" id="prCharVol" min="0" max="100" style="width:100%;" value="' + escapeHtml(pr.characterSoundVolume) + '" />') +
      field('prMorph', 'Morph duration (ms, 0–5000)', '<input type="number" class="input-field" id="prMorph" min="0" max="5000" style="width:100%;" value="' + escapeHtml(pr.morphMs) + '" />') +
      field('prMotion', 'Reduced motion', sel('prMotion', ['system', 'on', 'off'], pr.reducedMotion)) +
      field('prNotch', 'Notch', sel('prNotch', ['enabled', 'disabled'], pr.notchEnabled === false ? 'disabled' : 'enabled')) +
      field('prPrivacy', 'Notification privacy', sel('prPrivacy', ['redacted', 'counts-only', 'hidden'], pr.notificationPrivacy)) +
      field('prDisplay', 'Display', '<input type="text" class="input-field" id="prDisplay" maxlength="64" style="width:100%;font-family:var(--font-mono);" value="' + escapeHtml(pr.display) + '" />') +
      field('prPosition', 'Position', sel('prPosition', ['top-center'], pr.position)) +
      field('prVoice', 'Microphone / voice (opt-in)', sel('prVoice', ['off', 'on'], pr.voiceEnabled === true ? 'on' : 'off')) +
      field('prName', 'Your name (greeting, optional)', '<input type="text" class="input-field" id="prName" maxlength="40" style="width:100%;" value="' + escapeHtml(pr.displayName || '') + '" />') +
      field('prSalutation', 'How DAMAR addresses you (optional)', '<input type=\"text\" class=\"input-field\" id=\"prSalutation\" maxlength=\"40\" style=\"width:100%;\" value=\"' + escapeHtml(pr.salutation || '') + '\" />') +
      '</div><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap;"><span style="font-size:11px;color:var(--text-muted);">Presence membaca ini dari Core (GET /api/r9/presence/settings) · revisi ' + escapeHtml(num(d.revision)) + '</span>' + btn('Save presence…', 'data-save-presence="1"', 'btn-primary') + '</div>', { span: 12 });
    var cl = LIVE.d('cliSettings'), cv = cl ? (cl.cli || cl.defaults) : null;
    html += panel('Damar CLI', cv ? '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;">' +
      field('cliTheme', 'Theme', sel('cliTheme', ['damar-ember', 'damar-holo', 'cyberpunk', 'tokyonight', 'emerald'], cv.theme)) +
      field('cliBanner', 'Banner', sel('cliBanner', ['flame', 'static'], cv.animateBanner ? 'flame' : 'static')) +
      field('cliLanguage', 'Interface language (CLI & Control)', sel('cliLanguage', ['en', 'id'], cv.language)) +
      field('cliHud', 'HUD dock', sel('cliHud', ['left', 'right', 'bottom', 'hidden'], cv.hudPosition)) + '</div><div style="margin-top:12px;">' +
      kvList([kv('Last provider / model', cl.lastSelection ? cl.lastSelection.provider + ' / ' + cl.lastSelection.model : '-'), kv('Source', cl.cli ? 'Core settings (shared with the CLI Settings screen)' : 'defaults (not set yet)')]) +
      '</div><div style="display:flex;justify-content:flex-end;margin-top:10px;">' + btn('Save CLI settings…', 'data-save-cli="1"', 'btn-primary') + '</div>'
      : readState('cliSettings', 'CLI settings') || '', { span: 6 });
    var cg = d.cognitive || {}, num1 = function (id, label, min, max, v) { return field(id, label, '<input type="number" class="input-field" id="' + id + '" min="' + min + '" max="' + max + '" style="width:100%;" value="' + escapeHtml(v) + '" />'); };
    html += panel('Memory & Context', '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;">' +
      field('cgMemory', 'Long-term memory', sel('cgMemory', ['on', 'off'], cg.memoryEnabled === false ? 'off' : 'on')) +
      field('cgConsent', 'Ask before remembering', sel('cgConsent', ['always', 'autonomy'], cg.memoryConsent)) +
      num1('cgRetention', 'Keep memories (days, 0 = forever)', 0, 3650, cg.memoryRetentionDays) +
      num1('cgContext', 'Memory in context (chars, 500-20000)', 500, 20000, cg.memoryContextChars) +
      num1('cgTurns', 'Conversation turns kept (0-50)', 0, 50, cg.historyTurns) +
      num1('cgChars', 'Conversation chars kept (2000-400000)', 2000, 400000, cg.historyChars) +
      field('cgMind', 'Core mind block', sel('cgMind', ['on', 'off'], cg.mind)) +
      '</div><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap;"><span style="font-size:11px;color:var(--text-muted);">' + escapeHtml(L('Project memory export / clear uses the workspace folder from Memory & Continuity.')) + '</span><span style="display:flex;gap:8px;">' +
      btn('Export memory…', 'data-memory-export="1"') + btn('Clear workspace memory…', 'data-memory-clear="1"', 'btn-danger') + btn('Save memory settings…', 'data-save-cognitive="1"', 'btn-primary') + '</span></div>', { span: 12 });
    var tm = d.pandawa || { models: {}, discussion: {} }, refs = modelRefs();
    var refSel = function (m) { var cur = tm.models[m] || ''; var opts = refs.indexOf(cur) < 0 && cur ? refs.concat([cur]) : refs;
      return '<select class="select-field" id="pm_' + m + '" style="width:100%;"><option value=""' + (cur ? '' : ' selected') + '>' + escapeHtml(L(m === 'damar' ? 'Active provider' : "DAMAR's model")) + '</option>' + opts.map(function (r) { return '<option value="' + escapeHtml(r) + '"' + (r === cur ? ' selected' : '') + '>' + escapeHtml(r) + '</option>'; }).join('') + '</select>'; };
    html += panel('Pandawa Team', '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">' +
      ['damar', 'puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa'].map(function (m) { return field('pm_' + m, m, refSel(m)); }).join('') +
      num1('pdRounds', 'Debate cycle safety limit (1-100)', 1, 100, (tm.discussion || {}).maxRounds) + field('pdBudget', 'Anggaran token per diskusi (kosong = tanpa batas)', '<input type="number" class="input-field" id="pdBudget" min="1000" style="width:100%;" value="' + ((tm.discussion || {}).tokenBudget == null ? '' : escapeHtml((tm.discussion || {}).tokenBudget)) + '" />') +
      num1('pdTimeout', 'Time limit per member reply (seconds, 30-1800)', 30, 1800, (tm.discussion || {}).callTimeoutSec) +
      '</div><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap;"><span style="font-size:11px;color:var(--text-muted);">' + escapeHtml(L('Model options come from your connected providers. Empty = DAMAR\'s model (or the active provider for DAMAR).')) + '</span>' + btn('Save team…', 'data-save-team="1"', 'btn-primary') + '</div>', { span: 12 });
    var vx = d.voice || {}, vnum = function (id, label, min, max, step, v) { return field(id, label, '<input type="number" class="input-field" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '" style="width:100%;" value="' + escapeHtml(v) + '" />'); };
    var pvForVoice = LIVE.d('provider');
    var voiceProvIds = [''].concat((pvForVoice && pvForVoice.providers || []).filter(function (p) { return p.kind === 'live' && !p.virtual; }).map(function (p) { return p.id; }));
    var voiceProvSel = '<select class="select-field" id="vcProviderId" style="width:100%;">' + voiceProvIds.map(function (pid) {
      return '<option value="' + escapeHtml(pid) + '"' + ((vx.providerId || '') === pid ? ' selected' : '') + '>' + escapeHtml(pid || 'Otomatis (provider aktif)') + '</option>';
    }).join('') + '</select>';
    var voiceModeSel = '<select class="select-field" id="vcMode" style="width:100%;">' +
      [['local', 'Lokal (Supertonic TTS + Whisper STT)'], ['provider', 'Provider (OpenAI-compatible TTS/STT)'], ['auto', 'Otomatis (Provider dulu, fallback Lokal)']].map(function (pair) {
        return '<option value="' + pair[0] + '"' + ((vx.mode || 'local') === pair[0] ? ' selected' : '') + '>' + escapeHtml(pair[1]) + '</option>';
      }).join('') + '</select>';
    html += panel('Voice', '<div style="display:flex;flex-direction:column;gap:6px;">' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:6px;">' +
      field('vcMode', 'Mode suara (TTS & STT)', voiceModeSel) +
      field('vcProviderId', 'Provider suara', voiceProvSel) +
      field('vcProvTtsModel', 'Model TTS provider', '<input type="text" class="input-field" id="vcProvTtsModel" style="width:100%;" value="' + escapeHtml(vx.providerTtsModel || 'tts-1') + '" />') +
      field('vcProvTtsVoice', 'Suara TTS provider', '<input type="text" class="input-field" id="vcProvTtsVoice" style="width:100%;" value="' + escapeHtml(vx.providerTtsVoice || 'alloy') + '" />') +
      field('vcProvSttModel', 'Model STT provider', '<input type="text" class="input-field" id="vcProvSttModel" style="width:100%;" value="' + escapeHtml(vx.providerSttModel || 'whisper-1') + '" />') +
      '</div>' +
      '<label for="vcPitch" style="font-size:11.5px;color:var(--text-secondary);">' + escapeHtml(L('Voice pitch (semitones, -12 to +12)')) + ': <span id="vcPitchVal" style="color:var(--text-primary);font-family:var(--font-mono);">' + escapeHtml(vx.pitchSemitones) + '</span></label>' +
      '<input type="range" class="input-field" id="vcPitch" min="-12" max="12" step="0.5" style="width:100%;" value="' + escapeHtml(vx.pitchSemitones) + '" oninput="document.getElementById(\'vcPitchVal\').textContent=this.value" />' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-top:6px;">' +
       field('vcStyle', 'Voice style', sel('vcStyle', ['normal', 'jarvis'], vx.style)) +
      field('vcPreset', 'Supertonic voice preset', sel('vcPreset', ['supertonic-M1', 'supertonic-M2', 'supertonic-M3', 'supertonic-M4', 'supertonic-M5'], vx.preset || 'supertonic-M2')) +
       vnum('vcJarvisPitch', L('Jarvis pitch offset (semitones, -6 to 0)'), -6, 0, 0.5, vx.jarvisPitchSemitones) +
       vnum('vcRingHz', L('Jarvis ring modulator (Hz, 5-120)'), 5, 120, 1, vx.jarvisRingModHz) +
       vnum('vcRingDepth', L('Jarvis ring depth (0-0.9)'), 0, 0.9, 0.05, vx.jarvisRingModDepth) +
       vnum('vcReverbWet', L('Jarvis reverb wet (0-0.5)'), 0, 0.5, 0.01, vx.jarvisReverbWet) +
       vnum('vcReverbDecay', L('Jarvis reverb decay (ms, 40-400)'), 40, 400, 10, vx.jarvisReverbDecayMs) +
       vnum('vcEqLow', L('Jarvis EQ low shelf (dB, -6 to 6)'), -6, 6, 0.5, vx.jarvisEqLowDb) +
       vnum('vcEqPresence', L('Jarvis EQ presence (dB, -6 to 6)'), -6, 6, 0.5, vx.jarvisEqPresenceDb) +
       vnum('vcEqHigh', L('Jarvis EQ high shelf (dB, -6 to 6)'), -6, 6, 0.5, vx.jarvisEqHighDb) +
       '</div><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap;"><span style="font-size:11px;color:var(--text-muted);">' + escapeHtml(L('Pitch and the Jarvis robot preset are post-processing on the local Supertonic output; Indonesian synthesis is unchanged.')) + '</span>' + btn('Save voice…', 'data-save-voice="1"', 'btn-primary') + '</div></div>', { span: 12 });
    html += panel('Mobile', '<div data-unavailable="mobile" style="font-size:12px;color:var(--text-secondary);">' + statusBadgeHtml('NOT_AVAILABLE', 'Belum tersedia') + ' Damar Mobile belum terhubung sebagai pendamping. Core saat ini tidak menyimpan pengaturan mobile; pengaturan tampil di sini saat pendamping terhubung.</div>', { span: 6 });
    var pv = LIVE.d('provider');
    var pvCards = pv ? cardGrid(pv.providers.filter(function (p) { return p.kind === 'live' && !p.virtual; }).map(function (p) {
      return gridCard({
        titleHtml: '<span style="display:inline-flex;align-items:center;gap:8px;">' + ppTile(p.id, p.label) + '<span>' + escapeHtml(p.label) + '</span></span>',
        subHtml: mono(p.model || '-'),
        badge: ppConnBadge(p, pv)
      });
    })) : '';
    html += panel('Providers & Models', kvList([kv('Active provider', pv ? pv.active : '-'), kv('Active model', pv ? (pv.model || '-') : '-'), kv('Live inference', pv ? (pv.liveInference ? 'authorized' : 'not authorized') : '-')]) +
      (pvCards ? '<div style="margin-top:10px;">' + pvCards + '</div>' : '') +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">' + btn('Providers →', 'data-jump-view="providers"') + btn('Models →', 'data-jump-view="models"') + '</div>', { span: 6 });
    html += helpPanel();
    html += panel('Project Plugins', table(['Plugin', 'Trusted', ''], (d.plugins || []).map(function (p) { return [escapeHtml(p.name), statusBadgeHtml(p.trusted ? 'TRUSTED' : p.error ? 'ERROR' : 'DISABLED', p.trusted ? 'trusted' : p.error || (p.changedSinceTrust ? 'changed since trust' : 'untrusted')), p.key ? btn(p.trusted ? 'Untrust…' : 'Trust…', 'data-trust-plugin="' + escapeHtml(p.key) + '" data-trusted="' + (!p.trusted) + '"') : '']; }), 'No project plugins in the Control session workspace.'), { span: 12, flush: true });
    return html + '</div>';
  }

  // '<connection>/<model>' choices for the Pandawa pickers, from Core's provider list and the models it reported.
  function modelRefs() {
    var pv = LIVE.d('provider'), out = [];
    (pv ? pv.providers : []).forEach(function (p) { var m = state.models[p.id]; (m && m.ok ? m.data.models : (p.model ? [p.model] : [])).forEach(function (x) { if (/^[a-z0-9][a-z0-9-]{0,31}$/.test(p.id)) out.push(p.id + '/' + x); }); });
    return out.filter(function (v, i) { return out.indexOf(v) === i; });
  }
  function helpPanel() {
    var sl = root.DAMAR_SUPPORT || {};
    var link = function (href, text) { return href ? '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer" style="color:var(--gold-champagne);">' + escapeHtml(L(text)) + '</a>' : '-'; };
    return panel('Help & Support', cardGrid([
      gridCard({ title: L('Report a problem'), bodyHtml: link(sl.issues, 'GitHub Issues') }),
      gridCard({ title: L('Questions and ideas'), bodyHtml: link(sl.discussions, 'GitHub Discussions') }),
      gridCard({ title: L('License'), bodyHtml: escapeHtml((sl.license || 'MIT') + ' · ' + L('DAMAR is free and open source.')) })
    ]), { span: 6 });
  }
  var VIEWS = {
    overview: renderOverviewView, activity: renderSessionsView, tasks: renderUsageView, capabilities: function () { return renderCapabilitiesView(); },
    skills: function () { return renderCapabilitiesView('Skills'); }, plugins: function () { return renderCapabilitiesView('Plugins'); }, mcp: function () { return renderCapabilitiesView('MCP'); },
    models: renderModelsView, providers: renderProvidersView, pandawa: renderPandawaView, discussions: renderDiscussionsView, projects: renderProjectsView, memory: renderMemoryView, cli: renderCliView, runtime: renderRuntimeView,
    diagnostics: renderDiagnosticsView, security: renderSecurityView, settings: renderSettingsView,
    matadewa: function () { return renderUnavailableView('matadewa'); }, cyber: function () { return renderUnavailableView('cyber'); },
    automations: function () { return renderUnavailableView('automations'); }, logs: renderLogsView
  };
  function renderView(id, s) { if (s) state = s; return (VIEWS[id] || VIEWS.overview)(); }

  // ==========================================================================
  // 6. CORE DATA LOADING & OWNER ACTIONS
  // ==========================================================================
  function refresh() {
    var keys = Object.keys(READS);
    return Promise.all(keys.map(function (k) { return core.get(READS[k]).then(function (r) { state.core[k] = r; }); })).then(function () {
      state.loaded = true;
      var cs = LIVE.d('cliSettings'); if (cs) LANG = (cs.cli || cs.defaults).language === 'id' ? 'id' : 'en';
      var cx = LIVE.d('context'), bd = LIVE.d('budget');
      if (cx && cx.system) {
        if (!Array.isArray(state.telemetryHistory)) state.telemetryHistory = [];
        state.telemetryHistory.push({
          t: Date.now(),
          cpu: Number(cx.system.cpu),
          mem: Number(cx.system.memory),
          tokens: bd ? Number(bd.totalTokens || 0) : null
        });
        if (state.telemetryHistory.length > 60) state.telemetryHistory = state.telemetryHistory.slice(-60);
      }
      // Changes made in the CLI (or another Control) show up here: re-read session-bound settings while held.
      if (state.settings && state.settings.ok && state.control.id && state.control.held[state.control.id])
        core.post('/api/r9/settings', { action: 'read', cliSession: state.control.id, client: state.control.client }).then(function (r) { if (r.ok) state.settings = r; });
      var pv = LIVE.d('provider');
      if (pv && (state.activeView === 'models' || state.activeView === 'providers' || !Object.keys(state.models).length))
        return Promise.all(pv.providers.map(function (p) { return core.get('/api/r9/models?provider=' + encodeURIComponent(p.id)).then(function (r) { state.models[p.id] = r; }); }));
    });
  }

  function newClientId() { var a = new Uint8Array(12); root.crypto.getRandomValues(a); return 'ctl_' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function store(k, v) { try { if (v === null) root.localStorage.removeItem(k); else root.localStorage.setItem(k, v); } catch (e) {} }
  function load(k) { try { return root.localStorage.getItem(k); } catch (e) { return null; } }

  // The Owner Control session: a normal Core session (same ledger, same lease rules) used for session-bound routes.
  function controlSession() {
    var c = state.control;
    if (c.id && c.held[c.id]) return Promise.resolve(c.id);
    var attach = c.id ? core.post('/api/r9/sessions/' + c.id + '/attach', { client: c.client }) : Promise.resolve({ ok: false });
    return attach.then(function (a) {
      if (a.ok) return c.id;
      return core.post('/api/r9/sessions', { client: c.client, cwd: state.workspace || 'DAMAR Control', title: 'DAMAR Control' }).then(function (r) {
        if (!r.ok) throw r;
        c.id = r.data.sessionId; store('damar.control.session', c.id); return c.id;
      });
    }).then(function (id) { c.held[id] = true; return id; });
  }
  function holdSession(id) {
    return core.post('/api/r9/sessions/' + id + '/attach', { client: state.control.client }).then(function (r) { if (!r.ok) throw r; state.control.held[id] = true; return id; });
  }
  // Lease heartbeat for every session Control holds (empty event batch, the CLI's own pattern).
  function heartbeat() {
    Object.keys(state.control.held).forEach(function (id) {
      core.post('/api/r9/sessions/' + id + '/events', { client: state.control.client, events: [] }).then(function (r) { if (!r.ok) delete state.control.held[id]; });
    });
  }

  function loadSettings() {
    return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'read', cliSession: id, client: state.control.client }); })
      .then(function (r) { state.settings = r; }, function (r) { state.settings = r && r.error ? r : { ok: false, error: 'CONTROL_SESSION_FAILED' }; }).then(renderAll);
  }

  // Pusat Kapabilitas management state (MCP servers, plugins, profile skills)
  // from the Owner-only kapabilitas binding; loaded on open like settings.
  function loadKapabilitas() {
    return core.get('/api/r9/kapabilitas')
      .then(function (r) { state.kapabilitas = r; }, function (r) { state.kapabilitas = r && r.error ? r : { ok: false, error: 'KAPABILITAS_READ_FAILED' }; }).then(renderAll);
  }
  function loadSkillsRegistry() {
    var qs = '?q=' + encodeURIComponent(state.skillsQuery || '') + '&source=' + encodeURIComponent(state.skillsSource || 'all') + '&limit=100&offset=' + encodeURIComponent(String(state.skillsOffset || 0));
    return core.get('/api/r9/skills' + qs)
      .then(function (r) { state.skillsRegistry = r; }, function (r) { state.skillsRegistry = r && r.error ? r : { ok: false, error: 'SKILLS_REGISTRY_READ_FAILED' }; }).then(renderAll);
  }
  function ensureSkillsRegistry() {
    if (!core || state.skillsRegistry || state.skillsRegistryLoading) return;
    state.skillsRegistryLoading = true;
    loadSkillsRegistry().then(function () { state.skillsRegistryLoading = false; }, function () { state.skillsRegistryLoading = false; });
  }
  // Core long-term memory entries (Memory & Continuity): loaded on open with a
  // dedicated loader (the pinned-snapshot harness Core predates these routes,
  // so they stay out of READS), searched server-side with q, reloaded after
  // each mutation.
  function loadMemoryEntries() {
    var qs = '?limit=200&q=' + encodeURIComponent(state.memorySearch || '');
    return core.get('/api/v1/console/memory/entries' + qs)
      .then(function (r) { state.memoryEntries = r; }, function (r) { state.memoryEntries = r && r.error ? r : { ok: false, error: 'MEMORY_ENTRIES_READ_FAILED' }; }).then(renderAll);
  }
  function ensureMemoryEntries() {
    if (!core || state.memoryEntries || state.memoryEntriesLoading) return;
    state.memoryEntriesLoading = true;
    loadMemoryEntries().then(function () { state.memoryEntriesLoading = false; }, function () { state.memoryEntriesLoading = false; });
  }
  function memoryEntryById(id) {
    var items = state.memoryEntries && state.memoryEntries.ok && state.memoryEntries.data && Array.isArray(state.memoryEntries.data.items) ? state.memoryEntries.data.items : [];
    return items.find(function (x) { return String(x.id) === String(id); }) || {};
  }
  function memoryEntryForm(cur) {
    cur = cur || {};
    var types = ['episodic', 'semantic', 'preference', 'procedural'];
    return field('cmeContent', 'Content', '<textarea class="input-field" id="cmeContent" style="width:100%;min-height:80px;">' + escapeHtml(cur.content || '') + '</textarea>') +
      field('cmeType', 'Type', '<select class="input-field" id="cmeType" style="width:100%;">' + types.map(function (t) { return '<option value="' + t + '"' + (cur.type === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select>');
  }
  function ensureKapabilitas() {
    if (!core || state.kapabilitas || state.kapabilitasLoading) return;
    state.kapabilitasLoading = true;
    loadKapabilitas().then(function () { state.kapabilitasLoading = false; }, function () { state.kapabilitasLoading = false; });
  }
  // The guided MCP form's fields -> the registry entry shape configStore accepts.
  function kapMcpEntry() {
    var env = {};
    val('kmEnv').split(/\r?\n/).forEach(function (line) { var i = line.indexOf('='); if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim(); });
    var tools = val('kmTools') ? val('kmTools').split(',').map(function (s) { return s.trim(); }).filter(Boolean) : null;
    var entry = { id: val('kmId'), command: val('kmCommand'), args: val('kmArgs') };
    if (val('kmCwd')) entry.cwd = val('kmCwd');
    if (Object.keys(env).length) entry.env = env;
    if (tools) entry.allowedTools = tools;
    return entry;
  }

  // Settings back several pages (Pengaturan itself, the Skills tab, the Keamanan autonomy line): like every
  // other page they load on open instead of waiting for a manual "load" click. One request in flight at most.
  function ensureSettings() {
    if (!core || state.settings || state.settingsLoading) return;
    state.settingsLoading = true;
    loadSettings().then(function () { state.settingsLoading = false; }, function () { state.settingsLoading = false; });
  }

  // Confirm dialog -> Core mutation -> toast with Core's own result/error; then re-read Core.
  function ownerAction(title, bodyHtml, run, note) {
    var dlg = document.getElementById('actionModalBackdrop');
    document.getElementById('actionModalTitle').textContent = L(title);
    document.getElementById('actionModalBody').innerHTML = bodyHtml;
    document.getElementById('actionModalError').textContent = '';
    document.getElementById('actionModalNote').textContent = L(note || 'Core enforces Owner authority; nothing changes until Core accepts.');
    var submit = document.getElementById('submitActionModalBtn');
    submit.disabled = false;
    submit.onclick = function () {
      submit.disabled = true;
      Promise.resolve().then(run).then(function (res) {
        if (res && res.ok === false) { document.getElementById('actionModalError').textContent = describeFailure(res); submit.disabled = false; return; }
        closeCc2Dialog(dlg); state.formDirty = false; showToast(L(title) + ': ' + L('accepted by Core'));
        return refresh().then(renderAll);
      }, function (e) { document.getElementById('actionModalError').textContent = e && e.error ? describeFailure(e) : 'Control error: ' + String(e && e.message || e); submit.disabled = false; });
    };
    openCc2Dialog(dlg, dlg.querySelector('input, select, textarea') || submit);
  }
  function field(id, label, input) { return '<div><label for="' + id + '" style="display:block;font-size:11.5px;color:var(--text-secondary);margin-bottom:5px;">' + escapeHtml(L(label)) + '</label>' + input + '</div>'; }
  function val(id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; }
  function providerById(id) { var pv = LIVE.d('provider'); return pv ? pv.providers.filter(function (p) { return p.id === id; })[0] : null; }
  function showTestResult(title, data) {
    var list = Array.isArray(data) ? data : [data];
    openInspectorDrawer('TEST', L(title), list.map(function (r) { return kvList([kv('Result', r.ok ? 'OK' : 'FAILED'), kv('Key', r.kid || '-'), kv('Model', r.model || '-'), kv('Latency', r.latencyMs !== undefined ? r.latencyMs + ' ms' : '-'),
      kv('Tokens', r.tokens ? (r.tokens.input + ' in / ' + r.tokens.output + ' out') : r.spendsTokens ? '-' : L('none (metadata only)')), kv('Error', r.error || (r.completion && r.completion.error) || '-')]) + calibrationHtml(r.calibration || (r.completion && r.completion.calibration), r.provider); }).join('<hr style="border:none;border-top:1px solid var(--border-subtle);" />'));
  }
  // The provider reported more prompt tokens than Core's bound: offer the suggested per-connection allowance (Owner confirms).
  function calibrationHtml(c, provider) {
    if (!c) return '';
    return '<div style="margin-top:8px;padding:8px;border:1px solid var(--border-subtle);border-radius:6px;font-size:12px;">' + escapeHtml(L('The provider added hidden prompt tokens beyond the current allowance.')) + ' ' +
      escapeHtml(L('Prompt tokens')) + ': ' + num(c.promptTokens) + ' · ' + escapeHtml(L('bound')) + ': ' + num(c.bound) + ' · ' + escapeHtml(L('allowance')) + ': ' + num(c.currentInjectedTokens) + ' → ' + num(c.suggestedInjectedTokens) +
      (provider ? '<div style="display:flex;justify-content:flex-end;margin-top:6px;">' + btn('Apply suggested allowance…', 'data-apply-allowance="' + escapeHtml(provider) + '" data-value="' + c.suggestedInjectedTokens + '"', 'btn-primary') + '</div>' : '') + '</div>';
  }
  function providerTest(body, title) { core.post('/api/r9/provider-admin/test', body).then(function (r) { if (!r.ok) return showToast(describeFailure(r)); showTestResult(title, tagProvider(r.data, body.provider)); refresh().then(renderAll); }); }
  function tagProvider(data, provider) { return Array.isArray(data) ? data.map(function (x) { return Object.assign({ provider: provider }, x); }) : Object.assign({ provider: provider }, data); }
  function version() { var pv = LIVE.d('provider'); return pv ? pv.configurationVersion || (pv.providers[0] && pv.providers[0].configurationVersion) : undefined; }
  // Onboarding provider steps (see data-onboard): step 1 = focus top Custom Provider Card on Providers, step 2 = Grant.
  (root.DamarControl = root.DamarControl || {}).onboarding = {
    connect: function () {
      navigateTo('providers');
      setTimeout(function () { var el = document.getElementById('cpName'); if (el) el.focus(); }, 30);
    },
    grant: function () { ACTIONS['data-grant'](); }
  };

  var ACTIONS = {
    'data-select-provider': function (id) { ownerAction('Activate provider', '<p style="font-size:12.5px;">' + L('Make %s the active provider in Core?').replace('%s', '<strong>' + escapeHtml(id) + '</strong>') + '</p>', function () { return core.post('/api/r9/provider', { provider: id }); }); },
    'data-select-model': function (id, el) {
      var model = el.getAttribute('data-model');
      ownerAction('Activate model', '<p style="font-size:12.5px;">' + L('Activate %s on %s?').replace('%s', '<strong>' + escapeHtml(model) + '</strong>').replace('%s', '<strong>' + escapeHtml(id) + '</strong>') + '</p>', function () { return core.post('/api/r9/provider', { provider: id, model: model, expectedVersion: version() }); });
    },
    'data-revoke-provider': function (id) { ownerAction('Revoke provider', '<p style="font-size:12.5px;">' + L('Remove the stored configuration and key for %s in Core?').replace('%s', '<strong>' + escapeHtml(id) + '</strong>') + '</p>', function () { return core.post('/api/r9/provider/revoke', { provider: id }); }); },
    'data-connect-provider': function (id) {
      var p = providerById(id) || {};
      ownerAction('Connect provider', field('cxLabel', 'Name', '<input type="text" class="input-field" id="cxLabel" style="width:100%;" maxlength="64" value="' + escapeHtml(p.label || '') + '" />') +
        field('cxBase', 'Endpoint (blank = keep)', '<input type="text" class="input-field" id="cxBase" style="width:100%;font-family:var(--font-mono);" value="' + escapeHtml(p.baseUrl || '') + '" />') +
        field('cxKey', 'API key (sent to Core once; never shown again)', '<input type="password" class="input-field" id="cxKey" style="width:100%;" autocomplete="off" />') +
        field('cxInjected', 'Injected-token allowance (hidden prompt tokens a router adds; default 4096)', '<input type="number" class="input-field" id="cxInjected" min="0" max="65536" value="' + (p.injectedTokens != null ? p.injectedTokens : 4096) + '" style="width:100%;" />') +
        field('cxModel', 'Model (optional)', '<input type="text" class="input-field" id="cxModel" style="width:100%;font-family:var(--font-mono);" value="' + escapeHtml(p.model || '') + '" />') +
        '<label style="font-size:12px;display:flex;gap:8px;align-items:center;"><input type="checkbox" id="cxRemember" /> Remember key on this PC (Windows DPAPI)</label>',
      function () {
        var body = { provider: id }, b = val('cxBase'), k = document.getElementById('cxKey').value, m = val('cxModel');
        if (val('cxLabel') && val('cxLabel') !== p.label) body.label = val('cxLabel');
        if (val('cxInjected') !== '' && Number(val('cxInjected')) !== p.injectedTokens) body.injectedTokens = Number(val('cxInjected'));
        if (b && b !== p.baseUrl) body.baseUrl = b; if (k) body.apiKey = k; if (m) { body.model = m; body.expectedVersion = version(); }
        if (document.getElementById('cxRemember').checked) body.remember = true;
        document.getElementById('cxKey').value = '';
        return core.post('/api/r9/connect', body);
      }, 'Connecting configures the provider; live dispatch still needs a model grant.');
    },
    'data-grant': function () {
      var pv = LIVE.d('provider'), live = pv ? pv.providers.filter(function (p) { return p.kind === 'live'; }) : [];
      ownerAction('Grant live model', field('grProvider', 'Provider', '<select class="select-field" id="grProvider" style="width:100%;">' + live.map(function (p) { return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.label) + '</option>'; }).join('') + '</select>') +
        field('grApproval', 'Owner approval reference', '<input type="text" class="input-field" id="grApproval" style="width:100%;" />') +
        field('grModel', 'Model (* = every model)', '<input type="text" class="input-field" id="grModel" value="*" style="width:100%;font-family:var(--font-mono);" />') +
        field('grDays', 'Expires in (days, 1-365)', '<input type="number" class="input-field" id="grDays" value="30" min="1" max="365" style="width:100%;" />') +
        field('grLimits', 'Optional limits: completions, max tokens per call, total tokens (blank = none)', '<input type="text" class="input-field" id="grLimits" value="" placeholder="e.g. 100, 4096, 1000000" style="width:100%;font-family:var(--font-mono);" />'),
      function () {
        var body = grantRequest(val('grProvider'), (providerById(val('grProvider')) || {}).baseUrl, val('grApproval'), val('grModel'), val('grDays'), val('grLimits'), Date.now());
        body.expectedVersion = version();
        return core.post('/api/r9/provider/model-grant', body);
      }, 'A grant authorizes paid live inference for this provider. Core validates every field.');
    },
    'data-revoke-grant': function () {
      var gr = LIVE.d('grant'), grants = gr && gr.grants || [];
      ownerAction('Revoke model grant', field('rgProvider', 'Provider', '<select class="select-field" id="rgProvider" style="width:100%;">' + grants.map(function (g) { return '<option value="' + escapeHtml(g.provider) + '">' + escapeHtml(g.provider + ' / ' + g.model) + '</option>'; }).join('') + '</select>') +
        field('rgApproval', 'Owner approval reference', '<input type="text" class="input-field" id="rgApproval" style="width:100%;" />'),
        function () { return core.post('/api/r9/provider/model-grant/revoke', { expectedVersion: version(), approval: val('rgApproval'), provider: val('rgProvider') }); });
    },
    // Add a connection: a preset only prefills name/endpoint. One step: connect, then (default on) allow every model for 30 days.
    'data-add-provider': function () {
      var pv = LIVE.d('provider'), presets = pv && pv.presets || [];
      ownerAction('Add provider', field('apPreset', 'Start from', '<select class="select-field" id="apPreset" style="width:100%;">' + presets.map(function (x) { return '<option value="' + escapeHtml(x.id) + '">' + escapeHtml(x.label) + '</option>'; }).join('') + '</select>') +
        field('apId', 'Connection id (lowercase letters, digits, -)', '<input type="text" class="input-field" id="apId" style="width:100%;font-family:var(--font-mono);" maxlength="32" />') +
        field('apLabel', 'Name', '<input type="text" class="input-field" id="apLabel" style="width:100%;" maxlength="64" />') +
        field('apBase', 'Endpoint (https://…, or http://127.0.0.1:<port>/v1 on this computer)', '<input type="text" class="input-field" id="apBase" style="width:100%;font-family:var(--font-mono);" />') +
        field('apKey', 'API key (sent to Core once; never shown again)', '<input type="password" class="input-field" id="apKey" style="width:100%;" autocomplete="off" />') +
        '<label style="font-size:12px;display:flex;gap:8px;align-items:center;"><input type="checkbox" id="apRemember" /> ' + escapeHtml(L('Remember key on this PC (Windows DPAPI)')) + '</label>' +
        '<label style="font-size:12px;display:flex;gap:8px;align-items:center;"><input type="checkbox" id="apAllowAll" checked /> ' + escapeHtml(L('Allow all models for this connection (30 days)')) + '</label>',
      function () {
        var id = val('apId'), k = document.getElementById('apKey').value, body = { provider: id, label: val('apLabel') || id, baseUrl: val('apBase') };
        if (k) body.apiKey = k; if (document.getElementById('apRemember').checked) body.remember = true;
        var allowAll = document.getElementById('apAllowAll').checked;
        document.getElementById('apKey').value = '';
        return core.post('/api/r9/connect', body).then(function (r) {
          if (!r || r.ok === false || !allowAll) return r;
          return core.post('/api/r9/provider/model-grant', Object.assign(grantRequest(id, r.data.baseUrl, 'control-owner-' + Date.now(), '*', 30, '', Date.now()), { expectedVersion: r.data.configurationVersion }));
        });
      }, 'Core checks the endpoint (/models) before saving. Allowing all models authorizes live inference on this connection.');
      var preset = document.getElementById('apPreset'), fill = function () {
        var x = presets.filter(function (y) { return y.id === preset.value; })[0] || {};
        if (x.id !== 'custom') { document.getElementById('apId').value = x.id || ''; document.getElementById('apLabel').value = x.label || ''; }
        document.getElementById('apBase').value = x.baseUrl || '';
      };
      if (preset) { preset.onchange = fill; fill(); }
    },
    'data-oauth-login': function (providerId) {
      var pid = providerId || 'openrouter';
      return core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/start', {}).then(function (r) {
        if (!r || r.ok === false || !r.data) {
          // No form, no dead end: blocked providers answer with one honest line in the card.
          var blockErr = r && String(r.error || '');
          if (blockErr === 'OAUTH_ONE_CLICK_UNAVAILABLE' || blockErr === 'OAUTH_CLIENT_NOT_CONFIGURED') {
            var reason = (r.data && r.data.reason) || OAUTH_BLOCKED_TEXT[pid] ||
              'Login satu klik tidak tersedia: penyedia mewajibkan client secret aplikasi OAuth, dan repo ini tidak menyimpan kredensial tersebut.';
            state.picker.groupMsg.oauth = pid + ': ' + reason;
            showToast(pid + ': ' + reason);
            state.formDirty = false;
            renderAll();
            return;
          }
          showToast(describeFailure(r) || L('Gagal memulai login OAuth.'));
          return;
        }
        var d = r.data;
        if (d.autoCallback && d.authorizeUrl) {
          // Public-client PKCE with a managed loopback listener: the browser redirect finishes
          // the exchange by itself, so the owner never pastes a callback URL.
          window.open(d.authorizeUrl, '_blank');
          showToast('Browser dibuka. Setujui login, lalu kembali ke DAMAR. Login selesai otomatis.');
          if (state.picker.oauthPollTimer) clearTimeout(state.picker.oauthPollTimer);
          var pollUntil = Date.now() + 5 * 60 * 1000;
          var pollAuto = function () {
            core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/check', {}).then(function (cr) {
              var conns = (cr && cr.data && cr.data.connections) || [];
              var me = conns.filter(function (c) { return c.id === pid; })[0];
              if (me && me.status === 'connected') {
                state.picker.groupMsg.oauth = pid + ': terhubung lewat login satu klik.';
                showToast('Terhubung ke ' + pid + '.');
                refresh().then(renderAll);
                return;
              }
              if (Date.now() < pollUntil) state.picker.oauthPollTimer = setTimeout(pollAuto, 3000);
            }).catch(function () {
              if (Date.now() < pollUntil) state.picker.oauthPollTimer = setTimeout(pollAuto, 3000);
            });
          };
          state.picker.oauthPollTimer = setTimeout(pollAuto, 2500);
          return;
        }
        if (d.flow === 'device-code') {
          var url = d.verificationUriComplete || d.verificationUri || '';
          if (url) window.open(url, '_blank');
          var pollTimer = null;
          var bodyHtml = '<p style="font-size:12.5px;">Buka tautan berikut di browser dan selesaikan otorisasi akun:</p>' +
            '<p style="font-family:var(--font-mono);font-size:12px;word-break:break-all;color:var(--text-ivory);">' + escapeHtml(url) + '</p>' +
            (d.userCode ? '<p style="font-size:13px;">Kode perangkat: <strong style="font-family:var(--font-mono);font-size:16px;letter-spacing:2px;color:var(--damar-accent);">' + escapeHtml(d.userCode) + '</strong></p>' : '') +
            '<p id="oauthDeviceStatus" style="font-size:12px;color:var(--text-secondary);">Menunggu otorisasi dari browser…</p>';
          ownerAction('Login ' + pid + ' (Device Code)', bodyHtml, function () {
            if (pollTimer) clearInterval(pollTimer);
            return core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/poll', { deviceCode: d.deviceCode });
          }, 'Periksa sekarang');
          pollTimer = setInterval(function () {
            var stEl = document.getElementById('oauthDeviceStatus');
            if (!stEl) { clearInterval(pollTimer); return; }
            core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/poll', { deviceCode: d.deviceCode }).then(function (pr) {
              if (pr && pr.ok && pr.data && pr.data.ok) {
                clearInterval(pollTimer);
                stEl.textContent = 'Terhubung! Menyinkronkan katalog model…';
                showToast('Terhubung ke ' + pid + '.');
                refresh().then(renderAll);
              } else if (pr && pr.data && pr.data.pending) {
                stEl.textContent = 'Masih menunggu otorisasi di browser…';
              } else if (pr && pr.data && pr.data.error && !pr.data.pending) {
                clearInterval(pollTimer);
                stEl.textContent = 'Gagal: ' + pr.data.error;
              }
            }).catch(function () {});
          }, Math.max(3, Number(d.intervalSec) || 5) * 1000);
          return;
        }
        if (d.authorizeUrl) {
          window.open(d.authorizeUrl, '_blank');
          var cbHtml = '<p style="font-size:12.5px;">Browser sudah dibuka untuk otorisasi <strong>' + escapeHtml(pid) + '</strong>. Jika callback localhost tidak otomatis menyelesaikan login, tempel URL callback lengkap di bawah ini:</p>' +
            field('oauthCbUrl', 'URL Callback (opsional, untuk tempel manual)', '<input type="text" class="input-field" id="oauthCbUrl" style="width:100%;" placeholder="http://127.0.0.1:29623/oauth/' + escapeHtml(pid) + '/callback?code=..." />');
          ownerAction('Selesaikan Login ' + pid, cbHtml, function () {
            var cb = (document.getElementById('oauthCbUrl') || {}).value || '';
            if (!cb.trim()) return core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/check', {});
            return core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/exchange', { callbackUrl: cb.trim() });
          }, 'Tukar Token / Cek Status');
          showToast(L('Selesaikan login di browser, lalu kembali ke Dashboard.'));
        } else {
          showToast(L('Gagal memulai login OAuth.'));
        }
      });
    },
    'data-oauth-refresh': function (providerId) {
      var pid = providerId || 'openrouter';
      core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/refresh', {}).then(function (r) {
        state.picker.groupMsg.oauth = r.ok ? (pid + ': token berhasil disegarkan dan disimpan ke vault DPAPI.') : (pid + ': ' + ppHumanError(r.error));
        showToast(state.picker.groupMsg.oauth);
        refresh().then(renderAll);
      });
    },
    'data-oauth-disconnect': function (providerId) {
      var pid = providerId || 'openrouter';
      ownerAction('Putuskan koneksi ' + pid, '<p style="font-size:12.5px;">' + escapeHtml(L('Token hasil login OAuth dihapus dari vault DPAPI Core dan dicabut dari koneksi provider.')) + '</p>',
        function () { return core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/disconnect', {}); });
    },
    // ---- Provider picker & top Custom API card actions ----
    'data-pp-toggle': function (id) { state.picker.open[id] = !state.picker.open[id]; renderAll(); },
    'data-custom-compat': function (mode) {
      syncCustomDraftFromDom();
      state.picker.customCompat = mode === 'anthropic' ? 'anthropic' : 'openai';
      state.picker.customStatus = null;
      renderAll();
    },
    'data-custom-reset': function () {
      state.picker.customDraft = { name: '', id: '', idTouched: false, baseUrl: '', model: '', remember: true, allowAll: true };
      state.picker.customStatus = null;
      var keyEl = document.getElementById('cpApiKey'); if (keyEl) keyEl.value = '';
      state.formDirty = false;
      renderAll();
    },
    'data-custom-check': function () {
      syncCustomDraftFromDom();
      var compat = state.picker.customCompat === 'anthropic' ? 'anthropic' : 'openai';
      var draft = state.picker.customDraft;
      var id = draft.id ? deriveConnectionId(draft.id, compat) : deriveConnectionId(draft.name || (compat === 'anthropic' ? 'anthropic-custom' : 'openai-custom'), compat);
      var baseUrl = String(draft.baseUrl || '').trim();
      if (!baseUrl) {
        state.picker.customStatus = { ok: false, text: 'Isi Base URL endpoint terlebih dahulu (mis. ' + (compat === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1') + ').' };
        renderAll();
        return;
      }
      var validHttps = /^https:\/\/[^\s]+$/i.test(baseUrl);
      var validLocal = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[^\s]*)?$/i.test(baseUrl);
      if (!validHttps && !validLocal) {
        state.picker.customStatus = { ok: false, text: 'Base URL wajib memakai https:// (atau http://127.0.0.1:<port>/v1 untuk endpoint lokal di komputer ini).' };
        renderAll();
        return;
      }
      state.picker.customStatus = { ok: true, text: 'Format siap: ID koneksi "' + id + '" (' + (compat === 'anthropic' ? 'Anthropic Compatible' : 'OpenAI Compatible') + ') -> ' + baseUrl + '. Klik "+ Sambungkan Provider" untuk menguji /models di Core.' };
      renderAll();
    },
    'data-custom-connect': function () {
      syncCustomDraftFromDom();
      var compat = state.picker.customCompat === 'anthropic' ? 'anthropic' : 'openai';
      var draft = state.picker.customDraft;
      var id = draft.id ? deriveConnectionId(draft.id, compat) : deriveConnectionId(draft.name || (compat === 'anthropic' ? 'anthropic-custom' : 'openai-custom'), compat);
      var label = draft.name || id;
      var baseUrl = String(draft.baseUrl || '').trim();
      var keyEl = document.getElementById('cpApiKey');
      var apiKey = keyEl ? keyEl.value.trim() : '';
      if (keyEl) keyEl.value = '';
      if (!baseUrl) {
        state.picker.customStatus = { ok: false, text: 'Base URL wajib diisi sebelum menyambungkan provider.' };
        showToast(state.picker.customStatus.text);
        renderAll();
        return;
      }
      var validHttps = /^https:\/\/[^\s]+$/i.test(baseUrl);
      var validLocal = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[^\s]*)?$/i.test(baseUrl);
      if (!validHttps && !validLocal) {
        state.picker.customStatus = { ok: false, text: 'Base URL wajib memakai https:// (atau http://127.0.0.1:<port>/v1 untuk layanan lokal).' };
        showToast(state.picker.customStatus.text);
        renderAll();
        return;
      }
      var connectBody = { provider: id, label: label, baseUrl: baseUrl };
      if (apiKey) {
        connectBody.apiKey = apiKey;
        if (draft.remember !== false) connectBody.remember = true;
      }
      var customModel = String(draft.model || '').trim();
      var allowAll = draft.allowAll !== false;
      state.picker.customStatus = { busy: true, text: 'Menghubungi Core & memverifikasi katalog /models untuk ' + label + ' (' + id + ')…' };
      renderAll();
      return core.post('/api/r9/connect', connectBody).then(function (r) {
        if (!r || !r.ok) {
          state.picker.customStatus = { ok: false, text: 'Gagal menyambungkan ' + id + ': ' + describeFailure(r) };
          showToast(state.picker.customStatus.text);
          renderAll();
          return;
        }
        var nextStep = Promise.resolve({ ok: true });
        if (allowAll) {
          nextStep = nextStep.then(function () {
            return core.post('/api/r9/provider/model-grant', Object.assign(grantRequest(id, (r.data && r.data.baseUrl) || baseUrl, 'control-owner-' + Date.now(), '*', 30, '', Date.now()), { expectedVersion: r.data && r.data.configurationVersion }));
          });
        }
        if (customModel) {
          nextStep = nextStep.then(function () {
            return core.post('/api/r9/provider-admin/catalog', { provider: id, addModel: customModel });
          });
        }
        return nextStep.then(function () {
          state.picker.customDraft = { name: '', id: '', idTouched: false, baseUrl: '', model: '', remember: true, allowAll: true };
          state.picker.customStatus = { ok: true, text: 'Provider ' + label + ' (' + id + ') berhasil tersambung dan katalog modelnya sudah disinkronkan.' };
          state.formDirty = false;
          showToast(state.picker.customStatus.text);
          return refresh().then(renderAll);
        });
      });
    },
    'data-copy-model': function (fullId) {
      if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
        root.navigator.clipboard.writeText(fullId).then(function () { showToast('Disalin: ' + fullId); }, function () { showToast(fullId); });
      } else {
        showToast(fullId);
      }
    },
    'data-quick-model-test': function (providerId, el) {
      var model = el.getAttribute('data-model') || '';
      ownerAction('Test model', '<p style="font-size:12.5px;">Jalankan uji inferensi singkat (maks. 8 token output) pada <strong>' + escapeHtml(providerId + '/' + model) + '</strong>?</p>',
        function () {
          return core.post('/api/r9/provider-admin/test', { provider: providerId, kind: 'model', model: model }).then(function (r) {
            if (r.ok) setTimeout(function () { showTestResult('Model test', tagProvider(r.data, providerId)); }, 0);
            return r;
          });
        }, 'Menggunakan 1 panggilan uji kecil yang tercatat di meter Core.');
    },
    'data-model-cap': function (cap) {
      var inp = document.getElementById('modelsSearchInput');
      if (inp) state.modelQuery = inp.value.trim();
      state.modelCapFilter = cap || 'all';
      renderAll();
    },
    'data-model-search': function () {
      state.modelQuery = val('modelsSearchInput');
      renderAll();
    },
    'data-usage-range': function (r) {
      state.usageRange = r || 'all';
      renderAll();
    },
    'data-model-remove': function (providerId, el) {
      var model = el.getAttribute('data-model') || '';
      ownerAction('Hapus model tambahan', '<p style="font-size:12.5px;">' + escapeHtml(L('Hapus model')) + ' <strong>' + escapeHtml(providerId + '/' + model) + '</strong> ' + escapeHtml(L('dari katalog koneksi ini? Model upstream tetap tersedia.')) + '</p>',
        function () { return core.post('/api/r9/provider-admin/catalog', { provider: providerId, removeModel: model }); });
    },
    'data-model-group-toggle': function (providerId) {
      if (!state.modelGroupOpen) state.modelGroupOpen = {};
      if (!state.modelGroupEffective) state.modelGroupEffective = {};
      var eff = state.modelGroupEffective[providerId];
      state.modelGroupOpen[providerId] = !(typeof eff === 'boolean' ? eff : false);
      renderAll();
    },
    'data-log-filter': function (f) {
      state.logFileFilter = f || 'all';
      renderAll();
    },
    'data-pp-apikey': function (id) {
      state.picker.open[id] = true; renderAll();
      setTimeout(function () { var el = document.getElementById('ppRow_' + id); if (el) el.scrollIntoView({ block: 'center' }); var k = document.getElementById('ppKey_' + id); if (k) k.focus(); }, 30);
    },
    'data-pp-connect': function (id) {
      var pv = LIVE.d('provider'), preset = (pv && pv.presets || []).filter(function (x) { return x.id === id; })[0] || {};
      var keyEl = document.getElementById('ppKey_' + id), remEl = document.getElementById('ppRemember_' + id);
      var body = { provider: id, label: preset.label || id, baseUrl: preset.baseUrl || '' };
      if (keyEl && keyEl.value) body.apiKey = keyEl.value;
      if (!remEl || remEl.checked) body.remember = true;
      if (keyEl) keyEl.value = '';
      core.post('/api/r9/connect', body).then(function (r) {
        if (!r.ok) { showToast(describeFailure(r)); return; }
        return core.post('/api/r9/provider/model-grant', Object.assign(grantRequest(id, r.data.baseUrl, 'control-owner-' + Date.now(), '*', 30, '', Date.now()), { expectedVersion: r.data.configurationVersion }))
          .then(function (g) {
            state.picker.open[id] = false;
             showToast(g.ok ? L('Terhubung: ') + id + ': ' + L('model ditemukan otomatis, semua model diizinkan 30 hari.') : describeFailure(g));
            refresh().then(renderAll);
          });
      });
    },
    'data-pp-test': function (id) { ppTestIds([id], null); },
    'data-pp-oauth-check': function (providerId) {
      var pid = (providerId && providerId !== '1') ? providerId : 'openrouter';
      core.post('/api/r9/oauth/' + encodeURIComponent(pid) + '/check', {}).then(function (r) {
        state.picker.groupMsg.oauth = r.ok ? (pid + ': status login diperiksa ulang dari Core.') : ppHumanError(r.error);
        refresh().then(renderAll);
      });
    },
    'data-pp-test-all': function (group) {
      var pv = LIVE.d('provider'); if (!pv) return;
      if (group === 'oauth') { ACTIONS['data-pp-oauth-check'](); return; }
      var live = pv.providers.filter(function (p) { return p.kind === 'live' && !p.virtual; });
      var ids;
      if (group === 'connected') ids = live.map(function (p) { return p.id; });
      else {
        var want = {}; (pv.presets || []).forEach(function (x) { if ((group === 'local') === (x.keyRequired === false)) want[x.id] = true; });
        ids = live.filter(function (p) { return want[p.id]; }).map(function (p) { return p.id; });
      }
      ppTestIds(ids, group);
    },
    'data-pp-activate': function (id) {
      var sel = document.getElementById('ppModel_' + id), model = sel ? sel.value : '';
      var p = providerById(id) || {};
      ownerAction('Aktifkan model', '<p style="font-size:12.5px;">' + escapeHtml(L('Jadikan')) + ' <strong>' + escapeHtml(model || id) + '</strong> ' + escapeHtml(L('di')) + ' <strong>' + escapeHtml(id) + '</strong> ' + escapeHtml(L('sebagai model aktif Damar?')) + '</p>', function () {
        var doSelect = function () { return core.post('/api/r9/provider', { provider: id, model: model || undefined, expectedVersion: version() }); };
        if (p.grantStatus === 'granted') return doSelect();
        return core.post('/api/r9/provider/model-grant', Object.assign(grantRequest(id, p.baseUrl, 'control-owner-' + Date.now(), '*', 30, '', Date.now()), { expectedVersion: version() }))
          .then(function (g) { if (!g.ok) return g; return refresh().then(function () { return doSelect(); }); });
      }, 'Model aktif dipakai semua permukaan Damar. Izin model memberi wewenang inferensi langsung berbayar di koneksi ini.');
    },
    'data-keys-import': function (id) {
      ownerAction('Import keys', field('kiText', 'API keys, one per line (duplicates are skipped; keys are never shown again)', '<textarea class="input-field" id="kiText" rows="6" style="width:100%;font-family:var(--font-mono);" autocomplete="off"></textarea>'),
        function () { var t = document.getElementById('kiText').value; document.getElementById('kiText').value = ''; return core.post('/api/r9/provider-admin/keys', { provider: id, action: 'add', text: t }); },
        'Core stores each key with Windows DPAPI for this user and shows only its last 4 characters.');
    },
    'data-key-toggle': function (id, el) { var on = el.getAttribute('data-enabled') === 'true'; ownerAction(on ? 'Enable key' : 'Disable key', '<p style="font-size:12.5px;">' + escapeHtml(L(on ? 'Enable this key for rotation?' : 'Take this key out of rotation?')) + '</p>',
      function () { return core.post('/api/r9/provider-admin/keys', { provider: id, action: 'set', kid: el.getAttribute('data-kid'), enabled: on }); }); },
    'data-key-delete': function (id, el) { ownerAction('Delete key', '<p style="font-size:12.5px;">' + escapeHtml(L('Delete this key from Core and from secure storage?')) + '</p>',
      function () { return core.post('/api/r9/provider-admin/keys', { provider: id, action: 'delete', kid: el.getAttribute('data-kid') }); }); },
    'data-key-test': function (id, el) { providerTest({ provider: id, kind: 'key', kid: el.getAttribute('data-kid') }, 'Key test (/models, no tokens)'); },
    'data-keys-test-all': function (id) { providerTest({ provider: id, kind: 'keys' }, 'All keys (/models, no tokens)'); },
    'data-model-test': function (id) {
      ownerAction('Test model', field('mtModel', 'Model', '<input type="text" class="input-field" id="mtModel" style="width:100%;font-family:var(--font-mono);" />'),
        function () { return core.post('/api/r9/provider-admin/test', { provider: id, kind: 'model', model: val('mtModel') }).then(function (r) { if (r.ok) setTimeout(function () { showTestResult('Model test', tagProvider(r.data, id)); }, 0); return r; }); },
        'Spends tokens: one tiny completion (max 8 output tokens), metered and covered by the model grant.');
    },
    'data-key-strategy': function (id) {
      var a = LIVE.d('padmin'), c = padminConn(id) || {};
      ownerAction('Key rotation', field('ksStrategy', 'Strategy', '<select class="select-field" id="ksStrategy" style="width:100%;">' + ((a && a.strategies) || []).map(function (x) { return '<option value="' + x + '"' + (x === c.strategy ? ' selected' : '') + '>' + escapeHtml(L(x)) + '</option>'; }).join('') + '</select>'),
        function () { return core.post('/api/r9/provider-admin/strategy', { provider: id, strategy: val('ksStrategy') }); },
        'round-robin: spread requests; fill-first: use keys in order (priority); lru: least recently used first. Failing keys cool down automatically.');
    },
    'data-catalog': function (id) {
      var c = padminConn(id) || {};
      var extras = c.extraModels || [], aliases = Object.keys(c.aliases || {});
      var selOpts = function (list) { return '<option value=""></option>' + list.map(function (m) { return '<option value="' + escapeHtml(m) + '">' + escapeHtml(m) + '</option>'; }).join(''); };
      ownerAction('Model catalog', field('caAdd', 'Add a model id (optional)', '<input type="text" class="input-field" id="caAdd" style="width:100%;font-family:var(--font-mono);" />') +
        field('caAlias', 'Alias name (optional)', '<input type="text" class="input-field" id="caAlias" style="width:100%;font-family:var(--font-mono);" />') +
        field('caTarget', 'Alias points to model', '<input type="text" class="input-field" id="caTarget" style="width:100%;font-family:var(--font-mono);" />') +
        (extras.length ? field('caRemoveModel', 'Remove an added model (optional)', '<select class="select-field" id="caRemoveModel" style="width:100%;">' + selOpts(extras) + '</select>') : '') +
        (aliases.length ? field('caRemoveAlias', 'Remove an alias (optional)', '<select class="select-field" id="caRemoveAlias" style="width:100%;">' + selOpts(aliases) + '</select>') : ''),
        function () { var body = { provider: id }; if (val('caAdd')) body.addModel = val('caAdd'); if (val('caAlias')) body.alias = { name: val('caAlias'), model: val('caTarget') };
          var rm = document.getElementById('caRemoveModel'), ra = document.getElementById('caRemoveAlias');
          if (rm && rm.value) body.removeModel = rm.value; if (ra && ra.value) body.removeAlias = ra.value;
          return core.post('/api/r9/provider-admin/catalog', body); });
    },
    'data-conn-limits': function (id) {
      var c = padminConn(id) || {};
      ownerAction('Connection limits', field('clConc', 'Max parallel requests (more wait in a queue)', '<input type="number" class="input-field" id="clConc" min="1" max="256" value="' + (c.maxConcurrency || 8) + '" style="width:100%;" />') +
        field('clInj', 'Injected-token allowance', '<input type="number" class="input-field" id="clInj" min="0" max="65536" value="' + (c.injectedTokens != null ? c.injectedTokens : 4096) + '" style="width:100%;" />'),
        function () { return core.post('/api/r9/provider-admin/limits', { provider: id, maxConcurrency: Number(val('clConc')) }).then(function (r) { return r.ok && Number(val('clInj')) !== c.injectedTokens ? core.post('/api/r9/connect', { provider: id, injectedTokens: Number(val('clInj')) }) : r; }); });
    },
    'data-apply-allowance': function (id, el) {
      var v = Number(el.getAttribute('data-value'));
      ownerAction('Apply suggested allowance', '<p style="font-size:12.5px;">' + escapeHtml(L('Set the injected-token allowance of')) + ' <strong>' + escapeHtml(id) + '</strong> → ' + num(v) + '?</p>', function () { return core.post('/api/r9/connect', { provider: id, injectedTokens: v }); });
    },
    'data-combo-new': function () {
      ownerAction('New combo', field('coId', 'Combo name (used as the model id)', '<input type="text" class="input-field" id="coId" style="width:100%;font-family:var(--font-mono);" />') +
        field('coStrategy', 'Strategy', '<select class="select-field" id="coStrategy" style="width:100%;"><option value="fallback">' + escapeHtml(L('fallback')) + '</option><option value="round-robin">' + escapeHtml(L('round-robin')) + '</option></select>') +
        field('coTargets', 'Targets in order, one per line: connection model', '<textarea class="input-field" id="coTargets" rows="4" style="width:100%;font-family:var(--font-mono);" placeholder="my-router cx/model-a&#10;openai gpt-4.1-mini"></textarea>'),
        function () { var targets = val('coTargets').split(/\n+/).map(function (l) { var m = l.trim().split(/\s+/); return { connection: m[0], model: m[1] }; }).filter(function (t) { return t.connection && t.model; });
          return core.post('/api/r9/provider-admin/combos', { action: 'set', combo: { id: val('coId'), strategy: val('coStrategy'), targets: targets } }); },
        'A combo tries its targets in order and falls back on errors. Each target still needs its connection’s model grant.');
    },
    'data-combo-delete': function (cid) { ownerAction('Delete combo', '<p style="font-size:12.5px;">' + escapeHtml(L('Delete combo')) + ' <strong>' + escapeHtml(cid) + '</strong>?</p>', function () { return core.post('/api/r9/provider-admin/combos', { action: 'delete', id: cid }); }); },
    'data-routing': function () {
      var a = LIVE.d('padmin'), r = a ? a.routing : { cooldownMs: 30000, maxCooldownMs: 600000 };
      ownerAction('Routing', field('roCool', 'First cooldown after a failure (seconds)', '<input type="number" class="input-field" id="roCool" min="1" max="3600" value="' + Math.round(r.cooldownMs / 1000) + '" style="width:100%;" />') +
        field('roMax', 'Maximum cooldown (seconds)', '<input type="number" class="input-field" id="roMax" min="1" max="86400" value="' + Math.round(r.maxCooldownMs / 1000) + '" style="width:100%;" />') +
        field('roConc', 'Max parallel requests per connection (default)', '<input type="number" class="input-field" id="roConc" min="1" max="256" value="' + (r.maxConcurrency || 8) + '" style="width:100%;" />') +
        field('roKey', 'Max parallel requests per provider key', '<input type="number" class="input-field" id="roKey" min="1" max="256" value="' + (r.maxPerKey || 8) + '" style="width:100%;" />'),
        function () { return core.post('/api/r9/provider-admin/routing', { cooldownMs: Number(val('roCool')) * 1000, maxCooldownMs: Number(val('roMax')) * 1000, maxConcurrency: Number(val('roConc')), maxPerKey: Number(val('roKey')) }); });
    },
    'data-gw-settings': function () {
      var g = (LIVE.d('padmin') || {}).gateway || { settings: { enabled: false, bind: '127.0.0.1', port: 29631 } };
      ownerAction('Gateway settings', '<label style="font-size:12px;display:flex;gap:8px;align-items:center;"><input type="checkbox" id="gwOn"' + (g.settings.enabled ? ' checked' : '') + ' /> ' + escapeHtml(L('Gateway on')) + '</label>' +
        field('gwBind', 'Listen on', '<select class="select-field" id="gwBind" style="width:100%;"><option value="127.0.0.1"' + (g.settings.bind === '127.0.0.1' ? ' selected' : '') + '>' + escapeHtml(L('this computer only')) + '</option><option value="0.0.0.0"' + (g.settings.bind === '0.0.0.0' ? ' selected' : '') + '>' + escapeHtml(L('LAN (all interfaces)')) + '</option></select>') +
        field('gwPort', 'Port', '<input type="number" class="input-field" id="gwPort" min="1024" max="65535" value="' + g.settings.port + '" style="width:100%;" />'),
        function () { return core.post('/api/r9/gateway', { action: 'settings', enabled: document.getElementById('gwOn').checked, bind: val('gwBind'), port: Number(val('gwPort')) }); },
        'Warning: LAN mode lets other devices on your network use this gateway with a DAMAR gateway key. Keep it on “this computer only” unless you need it.');
    },
    'data-gw-key-new': function () {
      ownerAction('Create gateway key', field('gkLabel', 'Label (e.g. opencode, hermes)', '<input type="text" class="input-field" id="gkLabel" style="width:100%;" maxlength="64" />') +
        field('gkModels', 'Allowed models and combos (comma separated, * = all)', '<input type="text" class="input-field" id="gkModels" value="*" style="width:100%;font-family:var(--font-mono);" />') +
        field('gkLimits', 'Optional limits: requests, total tokens, parallel requests (blank = none; parallel default 8)', '<input type="text" class="input-field" id="gkLimits" placeholder="e.g. 1000, 2000000, 8" style="width:100%;font-family:var(--font-mono);" />'),
        function () {
          var lim = val('gkLimits').split(',').map(function (x) { return x.trim(); }), limits = {};
          if (lim[0]) limits.requests = Number(lim[0]); if (lim[1]) limits.totalTokens = Number(lim[1]); if (lim[2]) limits.concurrency = Number(lim[2]);
          return core.post('/api/r9/gateway', { action: 'create-key', label: val('gkLabel'), models: val('gkModels').split(',').map(function (x) { return x.trim(); }).filter(Boolean), limits: limits })
            .then(function (r) { if (r.ok) setTimeout(function () { openInspectorDrawer('GATEWAY KEY', L('Copy this key now'), '<p style="font-size:12px;color:var(--text-secondary);">' + escapeHtml(L('This is the only time DAMAR shows this key. Core keeps only a hash.')) + '</p><pre style="font-family:var(--font-mono);white-space:pre-wrap;overflow-wrap:anywhere;user-select:all;">' + escapeHtml(r.data.key) + '</pre>'); }, 0); return r; });
        }, 'The key is shown once. Clients use it as their OpenAI API key with the gateway base URL.');
    },
    'data-gw-key-revoke': function (kid) { ownerAction('Revoke gateway key', '<p style="font-size:12.5px;">' + escapeHtml(L('Clients using this key stop working immediately.')) + '</p>', function () { return core.post('/api/r9/gateway', { action: 'revoke-key', id: kid }); }); },
    'data-remove-provider': function (id) { ownerAction('Remove provider', '<p style="font-size:12.5px;">' + L('Remove the connection %s and its remembered key from Core?').replace('%s', '<strong>' + escapeHtml(id) + '</strong>') + '</p>', function () { return core.post('/api/r9/provider/remove', { provider: id, expectedVersion: version() }); }); },
    'data-cancel-run': function (id) { ownerAction('Cancel Pandawa run', '<p style="font-size:12.5px;">' + L('Request cancellation of %s? A running provider call finishes; its result is discarded.').replace('%s', mono(id)) + '</p>', function () { return core.post('/api/r9/pandawa/runs/' + id + '/cancel', {}); }); },
    'data-inspect-session': function (id) {
      core.get('/api/r9/sessions/' + id).then(function (r) {
        if (!r.ok) return showToast(describeFailure(r));
        var d = r.data;
        openInspectorDrawer('SESSION', d.title, kvList([kv('Session', d.sessionId, true), kv('Workspace', d.cwd), kv('Model', (d.provider || '-') + ' / ' + (d.model || '-')), kv('Tokens', num(d.usage.totalTokens) + (d.usage.complete ? '' : ' (incomplete)')), kv('Cost', typeof d.usage.cost === 'number' ? num(d.usage.cost) : L('Unavailable'))]) +
          '<h3 style="font-size:12px;margin:14px 0 6px;color:var(--damar-accent);">' + escapeHtml(L('Operations')) + '</h3>' + table(['Command', 'State', 'Reason'], d.operations.map(function (o) { return [escapeHtml(o.command || '-'), statusBadgeHtml(o.state), escapeHtml(o.reason || '')]; }), 'None.') +
          '<h3 style="font-size:12px;margin:14px 0 6px;color:var(--damar-accent);">' + escapeHtml(L('Conversation')) + ' (' + d.conversation.length + ')</h3>' + (d.conversation.length ? d.conversation.map(function (m) { return '<div style="font-size:12px;margin-bottom:8px;"><span class="badge badge-neutral">' + escapeHtml(m.role === 'user' ? L('User') : m.role === 'assistant' ? 'Damar' : m.role) + '</span> ' + (m.t ? '<span style="color:var(--text-muted);font-size:11px;">' + escapeHtml(new Date(m.t).toLocaleString('id-ID')) + '</span> ' : '') + '<span style="color:var(--text-secondary);white-space:pre-wrap;">' + escapeHtml(String(m.text).slice(0, 4000)) + '</span></div>'; }).join('') : '<div style="font-size:12px;color:var(--text-muted);">' + escapeHtml(L('No conversation recorded for this session.')) + '</div>'));
      });
    },
    'data-load-usage': function (id) { core.get('/api/r9/usage?cliSession=' + id).then(function (r) { state.usage[id] = r; renderAll(); }); },
    'data-lifecycle-restart': function () {
      ownerAction('Restart Core', '<p style="font-size:12.5px;">' + escapeHtml(L('Core restarts under its supervisor. The restart rotates this tab\'s session credential, so this tab stops working once Core is back: reopen DAMAR Control from Presence or the damar control command. Core refuses the restart while turns, permissions, runs or jobs are outstanding.')) + '</p>', function () {
        return core.post('/api/r9/lifecycle/restart', {});
      });
    },
    'data-load-settings': function () { loadSettings(); },
    'data-save-gate-mode': function () {
      var mode = val('gateMode');
      ownerAction('Simpan mode Authority Gate', '<p style="font-size:12.5px;">Atur mode Authority Gate menjadi <strong>' + escapeHtml(gateModeLabel(mode)) + '</strong>?</p><p style="font-size:12px;color:var(--text-secondary);">' + escapeHtml(GATE_MODE_INFO[mode] || '') + '</p>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { autonomy: mode } }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      });
    },
    'data-save-settings': function () {
      var extraDirs = val('settingsExtraDirs').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
      var values = { autonomy: val('settingsAutonomy'), skills: { routing: val('settingsRouting'), disabled: state.settings.data.skills.disabled }, extraDirs: extraDirs };
      ownerAction('Save Core settings', '<p style="font-size:12.5px;">' + L('Set autonomy %s, skill routing %s?').replace('%s', '<strong>' + escapeHtml(values.autonomy) + '</strong>').replace('%s', '<strong>' + escapeHtml(values.skills.routing) + '</strong>') + '</p>' +
        '<p style="font-size:12px;">' + escapeHtml(L('Extra folders')) + ': ' + (extraDirs.length ? extraDirs.map(function (x) { return '<code>' + escapeHtml(x) + '</code>'; }).join(' ') : escapeHtml(L('none'))) + '</p>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: values }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      });
    },
    'data-save-token': function () {
      var numOrNull = function (id) { var v = val(id); return v === '' ? null : Number(v); };
      var tokenBudget = { totalTokens: numOrNull('tbTotal'), maxOutputTokens: numOrNull('tbOutput'), completions: numOrNull('tbCompletions') };
      ownerAction('Simpan anggaran token', '<pre style="font-size:11px;white-space:pre-wrap;">' + escapeHtml(JSON.stringify(tokenBudget, null, 1)) + '</pre><p style="font-size:12px;">Nilai kosong berarti tanpa batas.</p>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { tokenBudget: tokenBudget } }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      });
    },
    'data-save-cli': function () {
      var cli = { theme: val('cliTheme'), animateBanner: val('cliBanner') === 'flame', language: val('cliLanguage'), hudPosition: val('cliHud') };
      ownerAction('Save CLI settings', '<pre style="font-size:11px;white-space:pre-wrap;">' + escapeHtml(JSON.stringify(cli, null, 1)) + '</pre>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { cli: cli } }); });
      }, 'Shared with the CLI Settings screen; a running CLI picks it up when its Settings opens or at start.');
    },
    'data-open-discussion': function (id) { openDiscussion(id); },
    'data-interject': function () {
      var text = val('discInterject'), x = state.discussion; if (!text || !x) return;
      core.post('/api/r9/pandawa/discussions/' + x.id + '/interject', { cliSession: state.control.id, client: state.control.client, text: text }).then(function (r) {
        if (!r.ok) return showToast(describeFailure(r)); var el = document.getElementById('discInterject'); if (el) el.value = ''; state.formDirty = false; });
    },
    'data-stop-discussion': function () { var x = state.discussion; if (!x) return;
      ownerAction('Stop discussion', '<p style="font-size:12.5px;">' + escapeHtml(L('Members finish their current reply; nothing further is sent.')) + '</p>', function () { return core.post('/api/r9/pandawa/discussions/' + x.id + '/cancel', { cliSession: state.control.id, client: state.control.client }); }); },
    'data-extend-discussion': function () { var x = state.discussion; if (!x) return;
      ownerAction('Extend discussion', '<p style="font-size:12.5px;">' + escapeHtml(L('The debate chain resumes from the full transcript, including DAMAR\'s decision. Members answer it turn by turn until they converge or DAMAR rules a deadlock.')) + '</p>', function () {
        return core.post('/api/r9/pandawa/discussions/' + x.id + '/extend', { cliSession: state.control.id, client: state.control.client }).then(function (r) { if (r.ok) openDiscussion(x.id); return r; });
      }); },
    'data-save-pandawa-models': function () {
      var models = {}; ['werkudara', 'sadewa', 'puntadewa', 'nakula', 'janaka'].forEach(function (m) { models[m] = val('pp_' + m) || null; });
      ownerAction('Save Pandawa models…', '<pre style="font-size:11px;white-space:pre-wrap;">' + escapeHtml(JSON.stringify(models, null, 1)) + '</pre><p style="font-size:12px;">Null berarti anggota itu mewarisi model utama DAMAR.</p>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { pandawa: { models: models } } }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      });
    },
    'data-new-discussion': function () {
      ownerAction('New discussion', field('ndMode', 'Mode', '<select class="select-field" id="ndMode" style="width:100%;"><option value="debate">debate</option><option value="delegate">delegate</option></select>') +
        field('ndTopic', 'Topic (debate) or one "member: task" per line (delegate)', '<textarea class="input-field" id="ndTopic" maxlength="4000" style="width:100%;min-height:90px;"></textarea>') +
        '<div style="margin-top:10px;"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:5px;">' + escapeHtml(L('Members (debate)')) + '</div><div style="display:flex;gap:10px;flex-wrap:wrap;">' +
        ['puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa'].map(function (m) { return '<label style="font-size:12px;display:flex;gap:5px;align-items:center;"><input type="checkbox" id="ndm_' + m + '" checked /> ' + m + '</label>'; }).join('') + '</div></div>',
      function () {
        var mode = val('ndMode'), text = val('ndTopic'), body = { mode: mode, topic: text };
        if (mode === 'debate') { body.members = ['puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa'].filter(function (m) { var el = document.getElementById('ndm_' + m); return el && el.checked; });
          if (body.members.length < 2) { showToast('Pilih minimal dua anggota untuk debat.'); return Promise.reject({ error: 'MEMBERS_MIN_2' }); } }
        if (mode === 'delegate') body.tasks = text.split(/\n|;/).map(function (l) { var i = l.indexOf(':'); return { worker: l.slice(0, i).trim().toLowerCase(), task: l.slice(i + 1).trim() }; }).filter(function (t) { return t.worker && t.task; });
        return controlSession().then(function (id) { body.cliSession = id; body.client = state.control.client; return core.post('/api/r9/pandawa/discussions', body); })
          .then(function (r) { if (r.ok) { navigateTo('discussions'); openDiscussion(r.data.discussionId); } return r; });
      }, 'Runs on the models set in Settings > Pandawa Team and may use paid inference.');
    },
    'data-save-cognitive': function () {
      var cognitive = { memoryEnabled: val('cgMemory') === 'on', memoryConsent: val('cgConsent'), memoryRetentionDays: Number(val('cgRetention')), memoryContextChars: Number(val('cgContext')),
        historyTurns: Number(val('cgTurns')), historyChars: Number(val('cgChars')), mind: val('cgMind') };
      ownerAction('Save memory settings', '<pre style="font-size:11px;white-space:pre-wrap;">' + escapeHtml(JSON.stringify(cognitive, null, 1)) + '</pre>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { cognitive: cognitive } }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      });
    },
    'data-save-team': function () {
      var models = {}; ['damar', 'puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa'].forEach(function (m) { models[m] = val('pm_' + m) || null; });
      var pandawa = { models: models, discussion: { maxRounds: Number(val('pdRounds')), tokenBudget: val('pdBudget') === '' ? null : Number(val('pdBudget')), callTimeoutSec: Number(val('pdTimeout')) } };
      ownerAction('Save Pandawa team', '<pre style="font-size:11px;white-space:pre-wrap;">' + escapeHtml(JSON.stringify(pandawa, null, 1)) + '</pre>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { pandawa: pandawa } }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      });
    },
    'data-save-voice': function () {
      var voice = { mode: val('vcMode') || 'local', providerId: val('vcProviderId') || '', providerTtsModel: (val('vcProvTtsModel') || 'tts-1').trim(),
        providerTtsVoice: (val('vcProvTtsVoice') || 'alloy').trim(), providerSttModel: (val('vcProvSttModel') || 'whisper-1').trim(),
        pitchSemitones: Number(val('vcPitch')), style: val('vcStyle'), preset: val('vcPreset'), jarvisPitchSemitones: Number(val('vcJarvisPitch')), jarvisRingModHz: Number(val('vcRingHz')),
        jarvisRingModDepth: Number(val('vcRingDepth')), jarvisReverbWet: Number(val('vcReverbWet')), jarvisReverbDecayMs: Number(val('vcReverbDecay')),
        jarvisEqLowDb: Number(val('vcEqLow')), jarvisEqPresenceDb: Number(val('vcEqPresence')), jarvisEqHighDb: Number(val('vcEqHigh')) };
      ownerAction('Save voice settings', '<pre style="font-size:11px;white-space:pre-wrap;">' + escapeHtml(JSON.stringify(voice, null, 1)) + '</pre>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { voice: voice } }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      }, 'Core validates every value. Applies to local Supertonic TTS output as post-processing (pitch + Jarvis preset).');
    },
    'data-memory-export': function () {
      ownerAction('Export memory', '<p style="font-size:12.5px;">' + escapeHtml(L('Download every workspace\'s project memory notes as a JSON file.')) + '</p>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/memory', { action: 'export', cliSession: id, client: state.control.client, root: state.workspace }); }).then(function (r) {
          if (r.ok) { var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 1)], { type: 'application/json' })); a.download = 'damar-memory-export.json'; document.body.appendChild(a); a.click(); a.remove(); }
          return r; });
      }, 'Needs a workspace folder (Memory & Continuity). The file stays on this PC.');
    },
    'data-memory-clear': function () {
      ownerAction('Clear workspace memory', '<p style="font-size:12.5px;">' + escapeHtml(L('Delete every project memory note of this workspace:')) + ' ' + mono(state.workspace || '-') + '</p>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/memory', { action: 'clear', cliSession: id, client: state.control.client, root: state.workspace }); });
      }, 'This cannot be undone.');
    },
    'data-save-automation': function () {
      var automation = { councilAuto: val('auCouncil') === 'on', werkudaraPatrol: val('auPatrol') === 'on' };
      ownerAction('Simpan otomatis', '<pre style="font-size:11px;white-space:pre-wrap;">' + escapeHtml(JSON.stringify(automation, null, 1)) + '</pre>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { automation: automation } }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      }, 'Council berhenti membuka diskusi otomatis saat OFF. Patroli Werkudara berhenti atau mulai di daemon Cybersec.');
    },
    'data-save-presence': function () {
      var presence = { idleToOrbSec: Number(val('prIdleOrb')), orbToNotchSec: Number(val('prOrbNotch')), notchHideSec: Number(val('prNotchHide')), characterSoundEnabled: val('prCharSound') === 'enabled', characterSoundVolume: Number(val('prCharVol')), morphMs: Number(val('prMorph')), reducedMotion: val('prMotion'), notchEnabled: val('prNotch') === 'enabled',
        notificationPrivacy: val('prPrivacy'), display: val('prDisplay'), position: val('prPosition'), voiceEnabled: val('prVoice') === 'on', displayName: val('prName'), salutation: val('prSalutation') };
      ownerAction('Save presence settings', '<pre style="font-size:11px;white-space:pre-wrap;">' + escapeHtml(JSON.stringify(presence, null, 1)) + '</pre>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { presence: presence } }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      }, 'Core validates every value; the presence surface picks it up within 5 s.');
    },
    'data-trust-plugin': function (key, el) {
      var trusted = el.getAttribute('data-trusted') === 'true';
      ownerAction(trusted ? 'Trust plugin' : 'Untrust plugin', '<p style="font-size:12.5px;">' + (trusted ? 'Trust' : 'Untrust') + ' plugin digest ' + mono(key) + '?</p>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'trust-plugin', cliSession: id, client: state.control.client, key: key, trusted: trusted }); }).then(function (r) { if (r.ok) loadSettings(); return r; });
      });
    },
    'data-memory-list': function () {
      state.workspace = val('memoryRootInput'); store('damar.control.workspace', state.workspace);
      controlSession().then(function (id) { return core.post('/api/r9/memory', { action: 'list', cliSession: id, client: state.control.client, root: state.workspace }); })
        .then(function (r) { state.memory = r; renderAll(); }, function (r) { state.memory = r && r.error ? r : { ok: false, error: 'CONTROL_SESSION_FAILED' }; renderAll(); });
    },
    'data-memory-add': function () {
      state.workspace = val('memoryRootInput');
      ownerAction('Add project memory', field('memText', 'Note (the agent follows it in this workspace)', '<textarea class="input-field" id="memText" style="width:100%;min-height:80px;"></textarea>'), function () {
        return controlSession().then(function (id) { return core.post('/api/r9/memory', { action: 'add', cliSession: id, client: state.control.client, root: state.workspace, text: val('memText') }); })
          .then(function (r) { if (r.ok) ACTIONS['data-memory-list'](); return r; });
      });
    },
    'data-forget-memory': function (id) {
      ownerAction('Forget project memory', '<p style="font-size:12.5px;">Forget note ' + mono(id) + '?</p>', function () {
        return controlSession().then(function (s) { return core.post('/api/r9/memory', { action: 'forget', cliSession: s, client: state.control.client, root: state.workspace, id: id }); })
          .then(function (r) { if (r.ok) ACTIONS['data-memory-list'](); return r; });
      });
    },
    'data-memory-search': function () {
      state.memoryQuery = val('memorySearchInput');
      state.memorySearch = state.memoryQuery;
      loadMemoryEntries();
    },
    'data-memory-entry-add': function () {
      ownerAction('Add memory…', memoryEntryForm(), function () {
        return core.post('/api/v1/console/memory/entries', { content: val('cmeContent'), type: val('cmeType') })
          .then(function (r) { if (r.ok) loadMemoryEntries(); return r; });
      });
    },
    'data-memory-entry-edit': function (id) {
      ownerAction('Edit memory…', memoryEntryForm(memoryEntryById(id)), function () {
        return core.patch('/api/v1/console/memory/entries/' + encodeURIComponent(id), { content: val('cmeContent'), type: val('cmeType') })
          .then(function (r) { if (r.ok) loadMemoryEntries(); return r; });
      });
    },
    'data-memory-entry-delete': function (id) {
      ownerAction('Delete memory', '<p style="font-size:12.5px;">' + escapeHtml(L('Delete this memory from Core?')) + '</p>', function () {
        return core.del('/api/v1/console/memory/entries/' + encodeURIComponent(id))
          .then(function (r) { if (r.ok) loadMemoryEntries(); return r; });
      });
    },
    'data-checkpoints': function (id) {
      (state.control.held[id] ? Promise.resolve(id) : holdSession(id)).then(function () { return core.post('/api/r9/checkpoints', { action: 'list', cliSession: id, client: state.control.client }); })
        .then(function (r) { state.checkpoints[id] = r; renderAll(); }, function (r) { state.checkpoints[id] = r && r.error ? r : { ok: false, error: 'ATTACH_FAILED' }; renderAll(); });
    },
    'data-undo': function (id) { checkpointRun(id, 'undo'); },
    'data-redo': function (id) { checkpointRun(id, 'redo'); },
    'data-cap-tab': function (t) { state.capabilityFilter = t; if (t === 'Skills' && !state.settings) loadSettings(); if (t === 'MCP' || t === 'Plugins') ensureKapabilitas(); renderAll(); },
    'data-kap-mcp-add': function () {
      ownerAction('Tambah server MCP',
        field('kmId', 'ID server (huruf kecil, angka, strip, atau garis bawah)', '<input type="text" class="input-field" id="kmId" style="width:100%;font-family:var(--font-mono);" maxlength="40" />') +
        field('kmCommand', 'Perintah (transport stdio: proses lokal yang dijalankan Core)', '<input type="text" class="input-field" id="kmCommand" style="width:100%;font-family:var(--font-mono);" />') +
        field('kmArgs', 'Argumen (pisahkan dengan spasi)', '<input type="text" class="input-field" id="kmArgs" style="width:100%;font-family:var(--font-mono);" />') +
        field('kmCwd', 'Direktori kerja (opsional)', '<input type="text" class="input-field" id="kmCwd" style="width:100%;font-family:var(--font-mono);" />') +
        field('kmEnv', 'Variabel lingkungan (opsional, satu KUNCI=nilai per baris; nilai disimpan Core dan tidak ditampilkan lagi)', '<textarea class="input-field" id="kmEnv" rows="3" style="width:100%;font-family:var(--font-mono);" autocomplete="off"></textarea>') +
        field('kmTools', 'Tool yang diizinkan (opsional, pisahkan dengan koma; kosong berarti semua tool server)', '<input type="text" class="input-field" id="kmTools" style="width:100%;font-family:var(--font-mono);" />') +
        '<div style="display:flex;justify-content:flex-end;margin-top:4px;">' + btn('Tes koneksi', 'id="kmTestBtn"') + '</div>' +
        '<div id="kmTestResult" style="font-size:12px;margin-top:8px;color:var(--text-secondary);"></div>',
        function () { return core.post('/api/r9/kapabilitas/mcp/save', { entry: kapMcpEntry() }).then(function (r) { if (r.ok) loadKapabilitas(); return r; }); },
        'Tes koneksi menjalankan handshake MCP sungguhan tanpa menyimpan apa pun. Simpan menulis entri ke registry MCP kanonis Core lalu menjalankan servernya.');
      var tb = document.getElementById('kmTestBtn');
      if (tb) tb.onclick = function () {
        var out = document.getElementById('kmTestResult'); if (out) out.textContent = L('Menghubungi server…');
        core.post('/api/r9/kapabilitas/mcp/test', { entry: kapMcpEntry() }).then(function (r) {
          if (!out) return;
          if (!r.ok) { out.textContent = describeFailure(r); return; }
          out.textContent = r.data.ok ? L('Koneksi berhasil. Tool yang dilaporkan server: ') + ((r.data.tools || []).join(', ') || '-') + ' (' + r.data.latencyMs + ' ms)' : L('Koneksi gagal: ') + r.data.error;
        }, function (e) { if (out) out.textContent = 'Control error: ' + String(e && e.message || e); });
      };
    },
    'data-kap-mcp-remove': function (id) {
      ownerAction('Hapus server MCP', '<p style="font-size:12.5px;">' + escapeHtml(L('Hapus server MCP')) + ' <strong>' + escapeHtml(id) + '</strong> ' + escapeHtml(L('dari registry Core? Server dihentikan dan toolnya hilang dari daftar tool.')) + '</p>', function () {
        return core.post('/api/r9/kapabilitas/mcp/remove', { id: id }).then(function (r) { if (r.ok) loadKapabilitas(); return r; });
      });
    },
    'data-kap-plugin-add': function () {
      ownerAction('Pasang plugin',
        field('kpSource', 'Sumber', '<select class="select-field" id="kpSource" style="width:100%;"><option value="folder">Folder lokal</option><option value="zip">Berkas zip</option><option value="git">URL git</option></select>') +
        field('kpPath', 'Jalur folder, jalur berkas zip, atau URL git', '<input type="text" class="input-field" id="kpPath" style="width:100%;font-family:var(--font-mono);" />'),
        function () { return core.post('/api/r9/kapabilitas/plugins/install', { source: val('kpSource'), path: val('kpPath') }).then(function (r) { if (r.ok) loadKapabilitas(); return r; }); },
        'Plugin divalidasi dengan validator loader Damar (manifest.json wajib berisi id, name, version, entry), disalin ke folder plugin pengguna, lalu dimuat langsung. Plugin yang tidak valid ditolak dengan alasannya.');
    },
    'data-kap-plugin-toggle': function (id, el) {
      var on = el.getAttribute('data-enabled') === 'true';
      ownerAction(on ? 'Nonaktifkan plugin' : 'Aktifkan plugin', '<p style="font-size:12.5px;">' + escapeHtml(L(on ? 'Lepas plugin ini dari sesi Core yang berjalan? Foldernya tetap terpasang dan plugin dimuat lagi saat Core dimulai ulang.' : 'Muat plugin ini ke sesi Core yang berjalan?')) + ' <strong>' + escapeHtml(id) + '</strong></p>', function () {
        return core.post('/api/r9/kapabilitas/plugins/enabled', { id: id, enabled: !on }).then(function (r) { if (r.ok) loadKapabilitas(); return r; });
      });
    },
    'data-kap-plugin-remove': function (id) {
      ownerAction('Hapus plugin', '<p style="font-size:12.5px;">' + escapeHtml(L('Hapus plugin')) + ' <strong>' + escapeHtml(id) + '</strong> ' + escapeHtml(L('dari folder plugin pengguna? Plugin dilepas dari sesi dan foldernya dihapus.')) + '</p>', function () {
        return core.post('/api/r9/kapabilitas/plugins/remove', { id: id }).then(function (r) { if (r.ok) loadKapabilitas(); return r; });
      });
    },
    'data-kap-skill-add': function () {
      ownerAction('Impor skill',
        field('ksSource', 'Sumber', '<select class="select-field" id="ksSource" style="width:100%;"><option value="folder">Folder lokal</option><option value="zip">Berkas zip</option></select>') +
        field('ksPath', 'Jalur folder atau berkas zip', '<input type="text" class="input-field" id="ksPath" style="width:100%;font-family:var(--font-mono);" />'),
        function () { return core.post('/api/r9/kapabilitas/skills/import', { source: val('ksSource'), path: val('ksPath') }).then(function (r) { if (r.ok) { loadKapabilitas(); loadSettings(); loadSkillsRegistry(); } return r; }); },
        'Folder skill wajib berisi SKILL.md dengan front matter (name, description, triggers). Skill disalin ke folder skill profil Core dan langsung terbaca di daftar skill.');
    },
    'data-kap-skill-toggle': function (name, el) {
      var on = el.getAttribute('data-enabled') === 'true';
      var st = state.settings; if (!st || !st.ok) return;
      var disabled = (st.data.skills.disabled || []).slice();
      disabled = on ? disabled.concat([name]) : disabled.filter(function (n) { return n !== name; });
      ownerAction(on ? 'Nonaktifkan skill' : 'Aktifkan skill', '<p style="font-size:12.5px;">' + escapeHtml(L(on ? 'Nonaktifkan skill ini untuk routing Core?' : 'Aktifkan kembali skill ini untuk routing Core?')) + ' <strong>' + escapeHtml(name) + '</strong></p>', function () {
        return controlSession().then(function (id) { return core.post('/api/r9/settings', { action: 'update', cliSession: id, client: state.control.client, values: { skills: { disabled: disabled } } }); }).then(function (r) { if (r.ok) { loadSettings(); loadKapabilitas(); loadSkillsRegistry(); } return r; });
      });
    },
    'data-kap-skill-remove': function (name) {
      ownerAction('Hapus skill', '<p style="font-size:12.5px;">' + escapeHtml(L('Hapus skill')) + ' <strong>' + escapeHtml(name) + '</strong> ' + escapeHtml(L('dari folder skill profil Core? Foldernya dihapus.')) + '</p>', function () {
        return core.post('/api/r9/kapabilitas/skills/remove', { name: name }).then(function (r) { if (r.ok) { loadKapabilitas(); loadSettings(); loadSkillsRegistry(); } return r; });
      });
    },
    'data-skills-search': function () {
      state.skillsQuery = val('skillsSearchInput');
      state.skillsOffset = 0;
      loadSkillsRegistry();
    },
    'data-skills-source': function (src) {
      state.skillsSource = src || 'all';
      state.skillsOffset = 0;
      loadSkillsRegistry();
    },
    'data-skills-page': function (off) {
      state.skillsOffset = Math.max(0, Number(off) || 0);
      loadSkillsRegistry();
    },
    'data-run-diagnostics': function () { refresh().then(renderAll); },
    'data-jump-view': function (v) { navigateTo(v); },
    // Provider steps are delegated to whatever the provider views expose: DamarControl.onboarding = { connect(), grant() }.
    'data-onboard': function (stepName) { var hook = root.DamarControl && root.DamarControl.onboarding; if (hook && typeof hook[stepName] === 'function') hook[stepName](helpers); else navigateTo('providers'); },
    'data-hide-onboarding': function () { state.onboardingHidden = true; store('damar.control.onboarding', 'hidden'); renderAll(); }
  };
  function checkpointRun(id, kind) {
    core.post('/api/r9/checkpoints', { action: 'preview', kind: kind, cliSession: id, client: state.control.client }).then(function (p) {
      if (!p.ok) return showToast(describeFailure(p));
      ownerAction(kind === 'undo' ? 'Undo last change' : 'Redo change', '<pre style="font-size:11px;white-space:pre-wrap;max-height:240px;overflow:auto;">' + escapeHtml(JSON.stringify(p.data, null, 1)) + '</pre>', function () {
        return core.post('/api/r9/checkpoints', { action: 'run', kind: kind, cliSession: id, client: state.control.client }).then(function (r) { if (r.ok) ACTIONS['data-checkpoints'](id); return r; });
      }, 'Core restores the listed files from its checkpoint ledger.');
    });
  }
  function openDelegate() {
    var runs = LIVE.d('runs'), workers = runs ? runs.workers : ['puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa'];
    ownerAction('Delegate Pandawa run', field('pwWorker', 'Pandawa worker', '<select class="select-field" id="pwWorker" style="width:100%;">' + workers.map(function (w) { return '<option value="' + escapeHtml(w) + '">' + escapeHtml(w) + '</option>'; }).join('') + '</select>') +
      field('pwTask', 'Task (max 2000 characters)', '<textarea class="input-field" id="pwTask" maxlength="2000" style="width:100%;min-height:90px;"></textarea>'),
    function () {
      var task = val('pwTask');
      return controlSession().then(function (id) { return core.post('/api/r9/pandawa/runs', { cliSession: id, requestId: newClientId().replace('ctl_', 'req_'), worker: val('pwWorker'), task: task }); });
    }, 'The run uses the active provider; Core refuses it when that provider is not executable.');
  }

  // ==========================================================================
  // 7. SHELL (prototype behaviour: sidebar, breadcrumbs, palette, dialogs, drawer, keyboard)
  // ==========================================================================
  var activeCc2Dialog = null, cc2DialogReturnFocus = null;
  function showToast(message) {
    var container = document.getElementById('toastContainer'); if (!container) return;
    var existing = container.querySelectorAll('.toast-item span');
    for (var i = 0; i < existing.length; i++) if (existing[i].textContent === String(message)) return;
    var el = document.createElement('div'); el.className = 'toast-item';
    el.innerHTML = '<span>' + escapeHtml(message) + '</span><button type="button" class="btn btn-ghost btn-sm" style="height:20px;padding:0 5px;" aria-label="Dismiss">✕</button>';
    el.querySelector('button').addEventListener('click', function () { if (el.parentNode) el.parentNode.removeChild(el); });
    container.appendChild(el); setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 4200);
  }
  function renderSidebar() {
    var navEl = document.getElementById('sidebarNavContainer'); if (!navEl) return;
    navEl.innerHTML = NAV_GROUPS.map(function (grp) {
      return '<div class="nav-group"><div class="nav-group-label">' + escapeHtml(L(grp.group)) + '</div>' + grp.items.map(function (item) {
        var b = item.badgeFn ? item.badgeFn() : null;
        return '<button type="button" class="nav-item' + (state.activeView === item.id ? ' active" aria-current="page' : '') + '" data-nav-id="' + item.id + '" title="' + escapeHtml(L(item.label)) + '"><span class="nav-item-left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">' + item.icon + '</svg><span class="nav-item-label">' + escapeHtml(L(item.label)) + '</span></span>' +
          (b !== null && b !== undefined ? '<span class="nav-item-badge' + (item.badgeClass ? ' ' + item.badgeClass : '') + '">' + escapeHtml(b) + '</span>' : '') + '</button>';
      }).join('') + '</div>';
    }).join('');
    Array.prototype.forEach.call(navEl.querySelectorAll('.nav-item'), function (b) {
      b.addEventListener('click', function () {
        var id = this.getAttribute('data-nav-id');
        if (id === 'skills') state.capabilityFilter = 'Skills'; else if (id === 'plugins') state.capabilityFilter = 'Plugins'; else if (id === 'mcp') state.capabilityFilter = 'MCP';
        navigateTo(id);
      });
    });
  }
  function updateHeader() {
    var groupName = 'Summary', label = 'Overview';
    NAV_GROUPS.forEach(function (g) { g.items.forEach(function (i) { if (i.id === state.activeView) { groupName = g.group; label = i.label; } }); });
    document.getElementById('breadcrumbGroup').textContent = L(groupName);
    document.getElementById('breadcrumbTitle').textContent = L(label);
    document.documentElement.lang = LANG;
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n]'), function (el) { el.textContent = L(el.getAttribute('data-i18n')); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-aria]'), function (el) { el.setAttribute('aria-label', L(el.getAttribute('data-i18n-aria'))); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-title]'), function (el) { el.setAttribute('title', L(el.getAttribute('data-i18n-title'))); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-placeholder]'), function (el) { el.setAttribute('placeholder', L(el.getAttribute('data-i18n-placeholder'))); });
    var lc = LIVE.d('lifecycle'), r = state.core.lifecycle;
    var st = lc ? lc.state.state : r ? (r.status === 401 ? 'UNAUTHORIZED' : 'UNREACHABLE') : 'CONNECTING';
    document.getElementById('runtimeTruthState').textContent = L(st);
    document.getElementById('runtimeTruthDot').className = 'status-dot ' + (st === 'READY' ? 'dot-healthy' : lc ? 'dot-simulated' : r ? 'dot-blocked' : 'dot-neutral');
    document.getElementById('runtimeTruthDetail').textContent = L('Owner session');
    document.getElementById('topbarPendingCount').textContent = lc ? String(lc.outstanding.pendingPermissions) : '–';
    document.getElementById('sidebarEndpointLabel').textContent = state.endpoint || '-';
  }
  function renderAll() {
    var shell = document.getElementById('dashboardShell');
    shell.classList.toggle('sidebar-collapsed', !!state.sidebarCollapsed);
    shell.classList.toggle('mobile-drawer-open', !!state.mobileDrawerOpen);
    renderSidebar(); updateHeader();
    var main = document.getElementById('mainWorkspaceContent');
    if (!state.credentialsPresent) main.innerHTML = pageHeader('DAMAR CONTROL', 'Kredensial Owner diperlukan', 'Buka Control dari Presence (ikon roda gigi) atau dari launcher Owner. Sesi yang sudah masuk bertahan selama sesi browser ini; halaman ini tidak pernah meminta atau menyimpan kredensial.');
    else main.innerHTML = renderView(state.activeView);
  }
  function navigateTo(viewId) {
    state.activeView = viewId; state.mobileDrawerOpen = false; state.formDirty = false;
    store('damar.control.view', viewId);
    if (viewId === 'models' || viewId === 'providers') refresh().then(renderAll);
    if (viewId === 'settings' && state.control.id && !state.settings) loadSettings();
    renderAll(); window.scrollTo({ top: 0, behavior: 'auto' });
    var main = document.getElementById('mainWorkspaceContent'); main.setAttribute('tabindex', '-1'); main.focus({ preventScroll: true });
  }
  function updateMobileSidebarInert() {
    var sidebar = document.getElementById('appSidebar');
    if (window.matchMedia('(max-width: 1024px)').matches && !state.mobileDrawerOpen) { sidebar.setAttribute('inert', ''); sidebar.setAttribute('aria-hidden', 'true'); }
    else { sidebar.removeAttribute('inert'); sidebar.removeAttribute('aria-hidden'); }
  }
  function openCc2Dialog(dialog, initialFocus) {
    if (activeCc2Dialog && activeCc2Dialog !== dialog) closeCc2Dialog(activeCc2Dialog, false);
    cc2DialogReturnFocus = document.activeElement; activeCc2Dialog = dialog;
    dialog.classList.add('open'); dialog.setAttribute('aria-hidden', 'false');
    var target = initialFocus || dialog.querySelector('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])');
    if (target) setTimeout(function () { if (activeCc2Dialog === dialog) target.focus(); }, 0);
  }
  function closeCc2Dialog(dialog, restoreFocus) {
    if (!dialog) return;
    dialog.classList.remove('open'); dialog.setAttribute('aria-hidden', 'true');
    if (activeCc2Dialog === dialog) {
      activeCc2Dialog = null; var t = cc2DialogReturnFocus; cc2DialogReturnFocus = null;
      if (restoreFocus !== false && t && t.isConnected && typeof t.focus === 'function') t.focus();
    }
  }
  function openInspectorDrawer(kicker, title, bodyHtml) {
    var dk = document.getElementById('drawerKicker'); if (dk) dk.style.display = 'none'; document.getElementById('drawerTitle').textContent = title;
    document.getElementById('drawerBodyContent').innerHTML = bodyHtml;
    openCc2Dialog(document.getElementById('detailDrawerBackdrop'), document.getElementById('closeDetailDrawerBtn'));
  }
  function renderCommandPaletteResults(query) {
    var box = document.getElementById('cmdPaletteResults'), q = String(query || '').toLowerCase().trim(), entries = [];
    NAV_GROUPS.forEach(function (g) { g.items.forEach(function (i) { entries.push({ label: L('Go to') + ' ' + i.label, cat: g.group, action: function () { navigateTo(i.id); } }); }); });
    entries.push({ label: L('Delegate Pandawa run'), cat: 'Action', action: openDelegate });
    entries.push({ label: L('Refresh from Core'), cat: 'Action', action: function () { refresh().then(renderAll); } });
    var sl = root.DAMAR_SUPPORT || {};
    if (sl.issues) entries.push({ label: L('Report a problem (GitHub Issues)'), cat: 'Help', action: function () { root.open(sl.issues, '_blank', 'noopener'); } });
    if (sl.discussions) entries.push({ label: L('Ask a question (GitHub Discussions)'), cat: 'Help', action: function () { root.open(sl.discussions, '_blank', 'noopener'); } });
    var matched = entries.filter(function (e) { return !q || e.label.toLowerCase().indexOf(q) !== -1 || e.cat.toLowerCase().indexOf(q) !== -1; });
    box.innerHTML = matched.map(function (m, i) { return '<button type="button" class="nav-item" data-cmd-idx="' + i + '" style="padding:9px 12px;"><span style="color:var(--text-ivory);">' + escapeHtml(m.label) + '</span><span class="badge badge-neutral">' + escapeHtml(L(m.cat)) + '</span></button>'; }).join('') ||
      '<div style="padding:18px;text-align:center;color:var(--text-muted);">' + escapeHtml(L('No matching commands.')) + '</div>';
    Array.prototype.forEach.call(box.querySelectorAll('[data-cmd-idx]'), function (b) {
      b.addEventListener('click', function () { var m = matched[parseInt(this.getAttribute('data-cmd-idx'), 10)]; closeCc2Dialog(document.getElementById('cmdPaletteBackdrop')); if (m) m.action(); });
    });
  }

  function syncCustomDraftFromDom() {
    if (typeof document === 'undefined') return;
    if (!state.picker.customDraft) state.picker.customDraft = { name: '', id: '', idTouched: false, baseUrl: '', model: '', remember: true, allowAll: true };
    var d = state.picker.customDraft;
    var nEl = document.getElementById('cpName'); if (nEl) d.name = nEl.value.trim();
    var iEl = document.getElementById('cpId'); if (iEl) d.id = iEl.value.trim();
    var bEl = document.getElementById('cpBaseUrl'); if (bEl) d.baseUrl = bEl.value.trim();
    var mEl = document.getElementById('cpModel'); if (mEl) d.model = mEl.value.trim();
    var rEl = document.getElementById('cpRemember'); if (rEl) d.remember = !!rEl.checked;
    var aEl = document.getElementById('cpAllowAll'); if (aEl) d.allowAll = !!aEl.checked;
  }

  function initGlobalEvents() {
    document.querySelector('.skip-link').addEventListener('click', function (e) { e.preventDefault(); var m = document.getElementById('mainWorkspaceContent'); m.setAttribute('tabindex', '-1'); m.focus(); });
    var brand = document.getElementById('brandHomeBtn');
    brand.addEventListener('click', function () { navigateTo('overview'); });
    brand.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigateTo('overview'); } });
    document.getElementById('sidebarCollapseBtn').addEventListener('click', function () { state.sidebarCollapsed = !state.sidebarCollapsed; store('damar.control.collapsed', state.sidebarCollapsed ? '1' : null); renderAll(); });
    document.getElementById('mobileMenuBtn').addEventListener('click', function () {
      state.mobileDrawerOpen = !state.mobileDrawerOpen; this.setAttribute('aria-expanded', String(state.mobileDrawerOpen)); renderAll(); updateMobileSidebarInert();
      if (state.mobileDrawerOpen) { var f = document.querySelector('#appSidebar .nav-item'); if (f) f.focus(); }
    });
    document.getElementById('openIdlePresenceSidebarBtn').addEventListener('click', function () {
      controlSession().then(function (id) { return core.post('/api/r9/presence/raise', { cliSession: id, client: state.control.client }); })
        .then(function (r) { showToast(r && r.ok ? 'Idle Presence ditampilkan.' : describeFailure(r)); }, function (r) { showToast(describeFailure(r)); });
    });
    document.getElementById('runtimeTruthBadgeBtn').addEventListener('click', function () { navigateTo('runtime'); });
    document.getElementById('topbarNotifBtn').addEventListener('click', function () { navigateTo('security'); });
    document.getElementById('topbarSettingsBtn').addEventListener('click', function () { navigateTo('settings'); });
    document.getElementById('topbarNewTaskBtn').addEventListener('click', openDelegate);
    var cmd = document.getElementById('cmdPaletteBackdrop'), cmdInput = document.getElementById('cmdPaletteSearchInput');
    function openCmd() { openCc2Dialog(cmd, cmdInput); cmdInput.value = ''; renderCommandPaletteResults(''); }
    document.getElementById('cmdPaletteTriggerBtn').addEventListener('click', openCmd);
    document.getElementById('closeCmdPaletteBtn').addEventListener('click', function () { closeCc2Dialog(cmd); });
    cmd.addEventListener('click', function (e) { if (e.target === cmd) closeCc2Dialog(cmd); });
    cmdInput.addEventListener('input', function () { renderCommandPaletteResults(this.value); });
    var act = document.getElementById('actionModalBackdrop');
    ['closeActionModalBtn', 'cancelActionModalBtn'].forEach(function (id) { document.getElementById(id).addEventListener('click', function () { closeCc2Dialog(act); }); });
    var drawer = document.getElementById('detailDrawerBackdrop');
    document.getElementById('closeDetailDrawerBtn').addEventListener('click', function () { closeCc2Dialog(drawer); });
    drawer.addEventListener('click', function (e) { if (e.target === drawer) closeCc2Dialog(drawer); });
    // Delegated actions inside the workspace (data-* attributes map to ACTIONS).
    document.getElementById('mainWorkspaceContent').addEventListener('click', function (e) {
      var el = e.target.closest('button, [data-jump-view]'); if (!el) return;
      if (el.id === 'pandawaCreateTaskBtn') return openDelegate();
      for (var name in ACTIONS) if (el.hasAttribute(name)) { ACTIONS[name](el.getAttribute(name), el); return; }
    });
    window.addEventListener('keydown', function (e) {
      if (activeCc2Dialog && e.key === 'Tab') {
        var stops = Array.prototype.slice.call(activeCc2Dialog.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter(function (el) { return el.getClientRects().length > 0; });
        if (!stops.length) { e.preventDefault(); return; }
        var first = stops[0], last = stops[stops.length - 1];
        if (e.shiftKey && (document.activeElement === first || !activeCc2Dialog.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || !activeCc2Dialog.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
        return;
      }
      if (activeCc2Dialog && e.key === 'Escape') { e.preventDefault(); closeCc2Dialog(activeCc2Dialog); return; }
      if (state.mobileDrawerOpen && e.key === 'Escape') { state.mobileDrawerOpen = false; var mb = document.getElementById('mobileMenuBtn'); mb.setAttribute('aria-expanded', 'false'); renderAll(); updateMobileSidebarInert(); mb.focus(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmd(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); state.sidebarCollapsed = !state.sidebarCollapsed; renderAll(); }
    });
    window.addEventListener('mousemove', function (e) {
      Array.prototype.forEach.call(document.querySelectorAll('.signal-tile, .panel, .cap-card, .provider-card, .model-meta-card, .damar-grid-card, .grafana-panel'), function (c) { var r = c.getBoundingClientRect(); c.style.setProperty('--mx', (e.clientX - r.left) + 'px'); c.style.setProperty('--my', (e.clientY - r.top) + 'px'); });
    });
    window.addEventListener('resize', updateMobileSidebarInert);
    // An edited, unsaved form is never replaced by the 5 s live refresh.
    ['input', 'change'].forEach(function (t) {
      document.getElementById('mainWorkspaceContent').addEventListener(t, function (e) {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
          state.formDirty = true;
          if (/^cp(Name|Id|BaseUrl|Model|Remember|AllowAll)$/.test(e.target.id || '')) syncCustomDraftFromDom();
        }
      });
    });
  }

  function boot() {
    var creds = parseFragment(root.location.hash);
    // Strip the credential from the address bar and history entry immediately.
    if (root.location.hash) root.history.replaceState(null, '', root.location.pathname);
    // Refresh survival (Owner 2026-11-28): the launcher credential is kept in
    // sessionStorage, scoped to this browser session, and re-presented on
    // reload, so a refresh no longer locks the Owner out of his own
    // dashboard. A fresh browser session holds nothing and still gets the
    // credential requirement; the protection itself is unchanged.
    try {
      if (creds.owner) root.sessionStorage.setItem('damar.control.creds', JSON.stringify({ owner: creds.owner, console: creds.console }));
      else { var savedCreds = JSON.parse(root.sessionStorage.getItem('damar.control.creds') || 'null'); if (savedCreds && savedCreds.owner) creds = { owner: savedCreds.owner, console: savedCreds.console || '', view: creds.view }; }
    } catch (e) {}
    state.credentialsPresent = !!creds.owner;
    state.endpoint = root.location.host;
    state.activeView = (VIEWS[creds.view] && creds.view) || load('damar.control.view') || 'overview';
    state.sidebarCollapsed = load('damar.control.collapsed') === '1';
    state.workspace = load('damar.control.workspace') || '';
    state.onboardingHidden = load('damar.control.onboarding') === 'hidden';
    state.control.client = load('damar.control.client') || newClientId(); store('damar.control.client', state.control.client);
    state.control.id = load('damar.control.session');
    core = createCore({
      owner: creds.owner,
      console: creds.console,
      onCredentialsRefreshed: function (fresh) {
        state.credentialsPresent = !!fresh.owner;
        try { root.sessionStorage.setItem('damar.control.creds', JSON.stringify({ owner: fresh.owner, console: fresh.console })); } catch (e) {}
      },
    });
    initGlobalEvents(); renderAll(); updateMobileSidebarInert();
    function startLivePolling() {
      refresh().then(renderAll);
      setInterval(heartbeat, 5000);
      // Live refresh; skipped while the Owner is typing or a dialog is open, so input is never clobbered.
      setInterval(function () {
        var a = document.activeElement;
        if (activeCc2Dialog || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
        refresh().then(function () { if (!state.formDirty) renderAll(); });
      }, 5000);
    }
    if (!state.credentialsPresent) {
      core.get('/api/r9/lifecycle').then(function (r) { if (r && r.ok) startLivePolling(); else renderAll(); });
      return;
    }
    startLivePolling();
  }

  // Extension point for separately shipped views (src/control/views/*.js, injected by serve.cjs after control.js):
  //   DamarControl.registerView('matadewa', { label, group, icon, render: helpers => html })
  // Replaces a built-in placeholder (e.g. an unavailable view) or appends a nav item to the named group.
  function registerView(id, def) {
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(id) || !def || typeof def.render !== 'function') throw Error('VIEW_INVALID');
    VIEWS[id] = function () { return def.render(helpers); };
    var found = false;
    NAV_GROUPS.forEach(function (g) { g.items.forEach(function (it) { if (it.id === id) { found = true; if (def.label) it.label = def.label; if (def.icon) it.icon = def.icon; delete it.badgeFn; } }); });
    if (!found) { var g = NAV_GROUPS.filter(function (x) { return x.group === def.group; })[0] || NAV_GROUPS.filter(function (x) { return x.group === 'Tools & Capabilities'; })[0] || NAV_GROUPS[0]; g.items.push({ id: id, label: def.label || id, icon: def.icon || '<circle cx="12" cy="12" r="9"/>' }); }
    if (typeof document !== 'undefined' && document.getElementById('dashboardShell')) renderAll();
  }
  var helpers = { escapeHtml: escapeHtml, statusBadgeHtml: statusBadgeHtml, pageHeader: pageHeader, panel: panel, table: table, cardTable: cardTable, cardGrid: cardGrid, gridCard: gridCard,
    grafanaStatPanel: grafanaStatPanel, grafanaGaugePanel: grafanaGaugePanel, grafanaTimeSeriesPanel: grafanaTimeSeriesPanel, grafanaBarGaugePanel: grafanaBarGaugePanel,
    kv: kv, kvList: kvList, mono: mono, btn: btn,
    get: function (route) { return core.get(route); }, post: function (route, body) { return core.post(route, body); }, refresh: function () { return refresh().then(renderAll); }, state: function () { return state; }, controlSession: function () { return controlSession(); } };
  root.DamarControl = root.DamarControl || {}; root.DamarControl.registerView = registerView;

  function setLanguage(l) { LANG = l === 'id' ? 'id' : 'en'; }
  var api = {
    setLanguage: setLanguage, L: L, ERRORS: ERRORS, registerView: registerView, grantRequest: grantRequest, redact: redact, escapeHtml: escapeHtml,
    parseFragment: parseFragment, createCore: createCore, describeFailure: describeFailure, renderView: renderView, statusBadgeHtml: statusBadgeHtml,
    logLine: logLine, deriveConnectionId: deriveConnectionId, resolveModelMetadata: resolveModelMetadata,
    cardGrid: cardGrid, gridCard: gridCard, cardTable: cardTable,
    grafanaStatPanel: grafanaStatPanel, grafanaGaugePanel: grafanaGaugePanel, grafanaTimeSeriesPanel: grafanaTimeSeriesPanel, grafanaBarGaugePanel: grafanaBarGaugePanel,
    READS: READS, UNAVAILABLE: UNAVAILABLE, VIEWS: Object.keys(VIEWS)
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (typeof document !== 'undefined') boot();
})(typeof window !== 'undefined' ? window : globalThis);
