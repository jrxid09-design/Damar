// DAMAR Control, Norma view. The Owner's constitution served by Core at
// GET /api/r9/norma (Owner only): every norma shown in full, nothing hidden
// behind a summary. Full CRUD through the Core API to the persisted profile
// store: create, edit, toggle enabled, delete, reset to the ratified seed.
// Edits apply on Damar's next turn, no Core restart needed.
(function (root) {
  'use strict';
  var st = { data: null, error: null, loading: false, lastLoad: 0, busy: false, notice: null, noticeOk: false, editId: null };
  var H = null;
  function esc(v) { return H.escapeHtml(v == null ? '' : String(v)); }
  function load() {
    if (!H || st.loading) return;
    st.loading = true;
    H.get('/api/r9/norma').then(function (r) {
      st.loading = false; st.lastLoad = Date.now();
      if (r.ok && r.data) { st.data = r.data; st.error = null; } else st.error = r.error || ('HTTP ' + r.status);
      if (H) H.refresh();
    });
  }
  function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
  function act(route, payload, okText) {
    if (!H || st.busy) return;
    st.busy = true; st.notice = null;
    H.post(route, payload).then(function (r) {
      st.busy = false;
      if (r.ok && r.data) { st.data = r.data; st.notice = okText; st.noticeOk = true; st.editId = null; }
      else { st.notice = (r && r.error) || 'Gagal.'; st.noticeOk = false; }
      st.lastLoad = 0; load(); if (H) H.refresh();
    });
  }
  function submit() {
    var payload = { title: val('normaTitle'), textFirstPerson: val('normaText'),
      enabled: document.getElementById('normaEnabled') ? document.getElementById('normaEnabled').checked : true };
    if (!st.editId && val('normaId')) payload.id = val('normaId');
    act(st.editId ? '/api/r9/norma/norms/' + encodeURIComponent(st.editId) + '/update' : '/api/r9/norma/norms',
      payload, st.editId ? 'Norma diperbarui, berlaku giliran berikutnya.' : 'Norma ditambahkan, berlaku giliran berikutnya.');
  }
  function find(id) { return (st.data && st.data.norms || []).filter(function (n) { return n.id === id; })[0]; }
  function edit(id) {
    var n = find(id); if (!n) return;
    st.editId = id;
    st.draft = { title: n.title, textFirstPerson: n.textFirstPerson, enabled: n.enabled !== false };
    Promise.resolve(H.refresh()).then(function () {
      var t = document.getElementById('normaTitle'); if (t && st.editId === id) t.focus();
    });
  }
  var bound = false;
  function bind() {
    if (bound || typeof document === 'undefined') return;
    bound = true;
    document.addEventListener('input', function (ev) {
      if (!st.editId || !st.draft) return;
      var el = ev.target;
      if (el.id === 'normaTitle') st.draft.title = el.value;
      if (el.id === 'normaText') st.draft.textFirstPerson = el.value;
      if (el.id === 'normaEnabled') st.draft.enabled = el.checked;
    });
    document.addEventListener('click', function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-norma-action]') : null;
      if (!el) return;
      var a = el.getAttribute('data-norma-action'), id = el.getAttribute('data-norma-id');
      if (a === 'save') submit();
      else if (a === 'edit') edit(id);
      else if (a === 'cancel-edit') { st.editId = null; if (H) H.refresh(); }
      else if (a === 'delete') act('/api/r9/norma/norms/' + encodeURIComponent(id) + '/delete', {}, 'Norma ' + id + ' dihapus.');
      else if (a === 'toggle') { var n = find(id); if (n) act('/api/r9/norma/norms/' + encodeURIComponent(id) + '/update', { enabled: n.enabled === false }, 'Norma ' + id + (n.enabled === false ? ' diaktifkan.' : ' dinonaktifkan.')); }
      else if (a === 'reset') act('/api/r9/norma/reset', {}, 'Norma dikembalikan ke konstitusi ratifikasi.');
    });
  }
  function formHtml() {
    var draft = (st.editId && (st.draft || find(st.editId))) || {};
    var field = 'display:flex;flex-direction:column;gap:4px;font-size:12px;';
    return '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;">'
      + (st.editId ? '' : '<label style="' + field + '">ID (opsional, mis. N-15)<input id="normaId" type="text" class="input-field" maxlength="32"></label>')
      + '<label style="' + field + '">Judul<input id="normaTitle" type="text" class="input-field" maxlength="160" value="' + esc(draft.title) + '"></label>'
      + '<label style="' + field + 'justify-content:flex-end;"><span><input id="normaEnabled" type="checkbox"' + (draft.enabled === false ? '' : ' checked') + '> Aktif di konteks Damar</span></label>'
      + '</div>'
      + '<label style="' + field + 'margin-top:10px;">Isi norma (orang pertama)<textarea id="normaText" class="input-field" rows="7" maxlength="8000" style="resize:vertical;">' + esc(draft.textFirstPerson) + '</textarea></label>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">'
      + H.btn(st.editId ? 'Simpan perubahan ' + st.editId : 'Tambah norma', 'data-norma-action="save"', 'btn-primary')
      + (st.editId ? H.btn('Batal edit', 'data-norma-action="cancel-edit"') : '')
      + H.btn('Reset ke ratifikasi', 'data-norma-action="reset"')
      + '</div>'
      + (st.notice ? '<div style="font-size:12px;margin-top:8px;color:' + (st.noticeOk ? 'var(--text-secondary)' : 'var(--danger, #c0392b)') + ';">' + esc(st.notice) + '</div>' : '');
  }
  function cardHtml(n) {
    var on = n.enabled !== false;
    return '<div style="border:1px solid var(--border, rgba(127,127,127,.25));border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px;' + (on ? '' : 'opacity:.55;') + '">'
      + '<div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline;flex-wrap:wrap;">'
      + '<strong style="font-size:13px;">' + esc(n.id) + ' · ' + esc(n.title) + '</strong>'
      + H.statusBadgeHtml(on ? 'READY' : 'UNAVAILABLE', on ? 'Aktif' : 'Nonaktif')
      + '</div>'
      + '<div style="font-size:12px;line-height:1.55;white-space:pre-wrap;color:var(--text-secondary);">' + esc(n.textFirstPerson) + '</div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;">'
      + H.btn('Edit', 'data-norma-action="edit" data-norma-id="' + esc(n.id) + '"')
      + H.btn(on ? 'Nonaktifkan' : 'Aktifkan', 'data-norma-action="toggle" data-norma-id="' + esc(n.id) + '"')
      + H.btn('Hapus', 'data-norma-action="delete" data-norma-id="' + esc(n.id) + '"')
      + '</div></div>';
  }
  function render(helpers) {
    H = helpers; bind();
    if (Date.now() - st.lastLoad > 15000) load();
    var head = H.pageHeader('WORKSPACE · NORMA', 'Norma', 'Konstitusi Damar yang bisa kamu atur sendiri. Norma aktif masuk konteks tiap giliran; perubahan berlaku giliran berikutnya tanpa restart.');
    if (!st.data) return head + H.panel('Norma', st.error ? H.statusBadgeHtml('UNAVAILABLE', 'Core · ' + st.error) : '<div style="font-size:12px;color:var(--text-muted);">Memuat dari Core…</div>', { span: 12 });
    var d = st.data;
    var html = head + '<div class="grafana-grid">';
    if (H.grafanaStatPanel) {
      html += H.grafanaStatPanel({ span: 3, title: 'Norma aktif', value: String(d.enabledCount || 0) + ' / ' + String(d.count || 0), subtitle: d.customized ? 'Sudah disesuaikan owner' : 'Konstitusi ratifikasi bawaan', source: 'CORE NORMA', tone: 'ok' });
      html += H.grafanaStatPanel({ span: 3, title: 'Ratifikasi', value: esc(d.seedStatus || '-'), subtitle: esc((d.ratifiedBy || '') + ' ' + (d.ratifiedAt || '')), source: 'SEED' });
      html += H.grafanaStatPanel({ span: 3, title: 'Lantai beku', value: esc((d.frozenFloors || []).join(' · ') || '-'), subtitle: 'Penanda lantai tetap berlaku', source: 'CORE NORMA' });
    }
    html += '</div><div class="workspace-grid-12">';
    html += H.panel(st.editId ? 'Edit norma ' + st.editId : 'Tambah norma', formHtml(), { span: 12 });
    var cards = (d.norms || []).map(cardHtml).join('');
    html += H.panel('Isi Norma (' + (d.count || 0) + ')',
      cards ? '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;">' + cards + '</div>'
        : '<div style="font-size:12px;color:var(--text-muted);">Belum ada norma. Tambah lewat formulir di atas atau reset ke ratifikasi.</div>',
      { span: 12, badge: H.statusBadgeHtml('READY', 'Tersimpan di profil · CRUD penuh') });
    return html + '</div>';
  }
  var def = { label: 'Norma', group: 'Damar Mind', icon: '<path d="M12 3v18M5 7l7-4 7 4M5 7v6a3.5 3.5 0 0 0 7 0V7M12 7v6a3.5 3.5 0 0 0 7 0V7"/>', render: render };
  if (root.DamarControl && root.DamarControl.registerView) root.DamarControl.registerView('norma', def);
  if (typeof module !== 'undefined' && module.exports) module.exports = { def: def, state: st };
})(typeof window !== 'undefined' ? window : globalThis);
