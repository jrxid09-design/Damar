// DAMAR Control, Finance view. Core-local ledger served by Core at
// GET /api/r9/finance (Owner only): real recorded entries and totals computed
// from those entries only. No external account is connected and no balance
// is invented; an empty ledger renders its honest empty state. Full CRUD:
// create and edit through the form, delete per entry, all through the Core
// API to the persisted ledger file (Control admin principle).
(function (root) {
  'use strict';
  var fin = { data: null, error: null, loading: false, lastLoad: 0, busy: false, notice: null, noticeOk: false, editId: null };
  var H = null;
  function esc(v) { return H.escapeHtml(v == null ? '' : String(v)); }
  function money(amount, currency) {
    try { return new Intl.NumberFormat('id-ID', { style: 'currency', currency: currency || 'IDR', maximumFractionDigits: 2 }).format(amount); }
    catch (e) { return (currency || 'IDR') + ' ' + amount; }
  }
  function load() {
    if (!H || fin.loading) return;
    fin.loading = true;
    H.get('/api/r9/finance').then(function (r) {
      fin.loading = false; fin.lastLoad = Date.now();
      if (r.ok && r.data) { fin.data = r.data; fin.error = null; } else fin.error = r.error || ('HTTP ' + r.status);
      if (H) H.refresh();
    });
  }
  function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
  function submit() {
    if (!H || fin.busy) return;
    var payload = { kind: val('finKind'), amount: Number(val('finAmount')), currency: val('finCurrency') || 'IDR',
      category: val('finCategory'), source: val('finSource'), note: val('finNote'), at: val('finDate') || undefined };
    fin.busy = true; fin.notice = null;
    var route = fin.editId ? '/api/r9/finance/entries/' + fin.editId + '/update' : '/api/r9/finance/entries';
    H.post(route, payload).then(function (r) {
      fin.busy = false;
      if (r.ok && r.data) { fin.data = r.data; fin.notice = fin.editId ? 'Entri diperbarui.' : 'Entri tersimpan.'; fin.noticeOk = true; fin.editId = null; }
      else { fin.notice = (r && r.error) || 'Gagal menyimpan.'; fin.noticeOk = false; }
      fin.lastLoad = 0; load(); if (H) H.refresh();
    });
  }
  function remove(id) {
    if (!H || fin.busy || !id) return;
    fin.busy = true;
    H.post('/api/r9/finance/entries/' + id + '/delete', {}).then(function (r) {
      fin.busy = false;
      if (r.ok && r.data) { fin.data = r.data; fin.notice = 'Entri dihapus.'; fin.noticeOk = true; if (fin.editId === id) fin.editId = null; }
      else { fin.notice = (r && r.error) || 'Gagal menghapus.'; fin.noticeOk = false; }
      fin.lastLoad = 0; load(); if (H) H.refresh();
    });
  }
  function edit(id) {
    var e = (fin.data && fin.data.entries || []).filter(function (x) { return x.id === id; })[0];
    if (!e) return;
    fin.editId = id;
    if (H) H.refresh();
    setTimeout(function () {
      var set = function (i, v) { var el = document.getElementById(i); if (el) el.value = v == null ? '' : v; };
      set('finKind', e.kind); set('finAmount', e.amount); set('finCurrency', e.currency);
      set('finCategory', e.category); set('finSource', e.source); set('finNote', e.note);
      set('finDate', e.at ? String(e.at).slice(0, 10) : '');
    }, 0);
  }
  var bound = false;
  function bind() {
    if (bound || typeof document === 'undefined') return;
    bound = true;
    document.addEventListener('click', function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-fin-action]') : null;
      if (!el) return;
      var a = el.getAttribute('data-fin-action'), id = el.getAttribute('data-fin-id');
      if (a === 'save') submit();
      else if (a === 'delete') remove(id);
      else if (a === 'edit') edit(id);
      else if (a === 'cancel-edit') { fin.editId = null; if (H) H.refresh(); }
    });
  }
  function formHtml() {
    var input = function (id, label, type, extra) {
      return '<label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">' + esc(label) +
        '<input id="' + id + '" type="' + type + '" class="input-field" ' + (extra || '') + '></label>';
    };
    return '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;">'
      + '<label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">Jenis<select id="finKind" class="input-field">'
      + '<option value="income">Masuk</option><option value="expense">Keluar</option><option value="note">Catatan</option></select></label>'
      + input('finAmount', 'Jumlah', 'number', 'min="0" step="any"')
      + input('finCurrency', 'Mata uang', 'text', 'value="IDR" maxlength="8"')
      + input('finDate', 'Tanggal', 'date')
      + input('finCategory', 'Kategori', 'text', 'maxlength="80"')
      + input('finSource', 'Sumber', 'text', 'maxlength="120"')
      + input('finNote', 'Catatan', 'text', 'maxlength="500"')
      + '</div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">'
      + H.btn(fin.editId ? 'Simpan perubahan' : 'Tambah entri', 'data-fin-action="save"', 'btn-primary')
      + (fin.editId ? H.btn('Batal edit', 'data-fin-action="cancel-edit"') : '')
      + '</div>'
      + (fin.notice ? '<div style="font-size:12px;margin-top:8px;color:' + (fin.noticeOk ? 'var(--text-secondary)' : 'var(--danger, #c0392b)') + ';">' + esc(fin.notice) + '</div>' : '');
  }
  function render(helpers) {
    H = helpers; bind();
    if (Date.now() - fin.lastLoad > 15000) load();
    var head = H.pageHeader('WORKSPACE · FINANCE', 'Finance', 'Buku kas lokal Core: entri asli yang dicatat owner, total hanya dari entri itu. Tidak ada rekening eksternal terhubung.');
    if (!fin.data) return head + H.panel('Finance', fin.error ? H.statusBadgeHtml('UNAVAILABLE', 'Core · ' + fin.error) : '<div style="font-size:12px;color:var(--text-muted);">Memuat dari Core…</div>', { span: 12 });
    var d = fin.data;
    var currencies = Object.keys(d.totals || {});
    var html = head + '<div class="grafana-grid">';
    if (!currencies.length) {
      html += H.grafanaStatPanel ? H.grafanaStatPanel({ span: 3, title: 'Entri ledger', value: '0', subtitle: 'Ledger kosong, belum ada saldo', source: 'CORE LEDGER' }) : '';
    }
    currencies.forEach(function (cur) {
      var t = d.totals[cur];
      var stat = function (title, v, tone) {
        return H.grafanaStatPanel ? H.grafanaStatPanel({ span: 3, title: title, value: money(v, cur), subtitle: t.count + ' entri ' + cur, source: 'CORE LEDGER', tone: tone || '' }) : '';
      };
      html += stat('Masuk ' + cur, t.income, 'ok') + stat('Keluar ' + cur, t.expense, 'warn') + stat('Net ' + cur, t.net, t.net >= 0 ? 'ok' : 'warn');
    });
    html += '</div><div class="workspace-grid-12">';
    html += H.panel(fin.editId ? 'Edit entri' : 'Catat entri', formHtml(), { span: 12 });
    var rows = (d.entries || []).map(function (e) {
      return [esc(e.at ? new Date(e.at).toLocaleDateString('id-ID') : '-'),
        esc(e.kind === 'income' ? 'Masuk' : e.kind === 'expense' ? 'Keluar' : 'Catatan'),
        esc(money(e.amount, e.currency)), esc(e.category || '-'), esc(e.source || '-'), esc(e.note || '-'),
        H.btn('Edit', 'data-fin-action="edit" data-fin-id="' + esc(e.id) + '"') + ' ' + H.btn('Hapus', 'data-fin-action="delete" data-fin-id="' + esc(e.id) + '"')];
    });
    html += H.panel('Entri ledger (' + (d.entryCount || 0) + ')',
      H.table(['Tanggal', 'Jenis', 'Jumlah', 'Kategori', 'Sumber', 'Catatan', 'Aksi'], rows,
        'Ledger masih kosong. Belum ada entri dan tidak ada saldo yang dikarang; catat entri pertama lewat formulir di atas.'),
      { span: 12, flush: true, badge: H.statusBadgeHtml('READY', 'Terhubung · ledger lokal') });
    return html + '</div>';
  }
  var def = { label: 'Finance', group: 'Damar Organs', icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M15 9.5c-.6-1-1.7-1.5-3-1.5-1.7 0-3 .9-3 2.2 0 3 6 1.6 6 4 0 1.3-1.3 2.3-3 2.3-1.4 0-2.6-.6-3.2-1.7"/>', render: render };
  if (root.DamarControl && root.DamarControl.registerView) root.DamarControl.registerView('finance', def);
  if (typeof module !== 'undefined' && module.exports) module.exports = { def: def, state: fin };
})(typeof window !== 'undefined' ? window : globalThis);
