// Pengaturan: accounts, iPhone Shortcut token, learned categories, data & sign-out.
import { h, fill, icon, openSheet, toast, formatRupiah, ACCOUNT_TYPE, CATEGORY, confirmDialog, groupDigits, parseAmountInput } from '../ui.js';
import { api } from '../api.js';
import { store, CACHE_DAYS } from '../store.js';

function copyButton(getText, label = 'Salin') {
  return h('button.btn.small', { type: 'button', onclick: async () => {
    try {
      await navigator.clipboard.writeText(getText());
      toast('Disalin ✓', 'ok');
    } catch {
      toast('Tidak bisa menyalin, tahan teksnya untuk menyalin manual');
    }
  } }, icon('copy', 16), ' ', label);
}

export function openAccountEditor(account = null) {
  const a = account ? { ...account } : { name: '', type: 'bank', initial_balance: 0 };
  return openSheet(account ? 'Ubah akun' : 'Tambah akun', (close) => {
    const name = h('input.text-input', { type: 'text', maxlength: 40, value: a.name, placeholder: 'contoh: BCA, GoPay', 'aria-label': 'Nama akun' });
    const typeSel = h('div.segmented');
    const renderType = () => typeSel.replaceChildren(...Object.entries(ACCOUNT_TYPE).map(([k, l]) => h('button', {
      type: 'button', class: a.type === k ? 'on' : '', onclick: () => { a.type = k; renderType(); } }, l)));
    renderType();
    const bal = h('input.text-input', { type: 'text', inputmode: 'numeric', value: groupDigits(a.initial_balance || 0), 'aria-label': 'Saldo awal',
      oninput: (e) => { e.target.value = groupDigits(parseAmountInput(e.target.value) ?? 0); } });
    const err = h('p.validation');
    const save = h('button.btn.primary', { type: 'button', onclick: async () => {
      const n = name.value.trim();
      if (!n) { err.textContent = 'Isi nama akun'; return; }
      save.disabled = true;
      try {
        await store.saveAccount({ ...a, name: n, initial_balance: parseAmountInput(bal.value) || 0 });
        toast('Akun disimpan ✓', 'ok');
        close('saved');
      } catch (e) {
        err.textContent = e.message;
        save.disabled = false;
      }
    } }, 'Simpan');
    const del = account ? h('button.btn.danger.ghost', { type: 'button', onclick: async () => {
      if (!(await confirmDialog(`Hapus akun ${account.name}?`))) return;
      try {
        await store.deleteAccount(account.id);
        toast('Akun dihapus');
        close('deleted');
      } catch (e) {
        err.textContent = e.code === '23503' ? 'Akun ini masih dipakai transaksi. Hapus/ubah transaksinya dulu.' : e.message;
      }
    } }, icon('trash', 18), ' Hapus akun') : null;
    return h('div.form-stack',
      h('label.field', h('div.field-title', 'Nama'), name),
      h('div.field', h('div.field-title', 'Jenis'), typeSel),
      h('label.field', h('div.field-title', 'Saldo awal (Rp)'), bal),
      h('p.muted.small', 'Saldo awal = saldo saat mulai mencatat. Saldo sekarang dihitung otomatis.'),
      err, save, del);
  }, { full: false });
}

async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return 'ct_' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const endpointUrl = () => `${api.config.url}/functions/v1/capture`;

function shortcutGuide(token) {
  const tokenText = token || '(token kamu)';
  const step = (n, title, ...body) => h('li', h('strong', title), ...body);
  return h('div.guide',
    h('h4', 'Shortcut "Catat Layar" (Back Tap)'),
    h('ol',
      step(1, 'Take Screenshot'),
      step(2, 'Extract Text from Image', h('span.muted', ' — input: Screenshot')),
      step(3, 'Get Contents of URL', h('ul.small',
        h('li', 'URL: ', h('code', endpointUrl())),
        h('li', 'Method: ', h('code', 'POST')),
        h('li', 'Headers: ', h('code', 'x-catat-token'), ' = ', h('code', tokenText)),
        h('li', 'Request Body: JSON → ', h('code', 'text'), ' = Text (hasil langkah 2), ', h('code', 'source'), ' = ', h('code', 'screenshot')))),
      step(4, 'Show Notification', h('span.muted', ' — isi: Contents of URL'))),
    h('p.small', 'Lalu: Settings › Accessibility › Touch › Back Tap › Double Tap › pilih "Catat Layar". Screenshot tidak disimpan ke galeri.'),
    h('h4', 'Shortcut "Catat Suara" (opsional)'),
    h('ol',
      step(1, 'Dictate Text', h('span.muted', ' — bahasa: Indonesian')),
      step(2, 'Get Contents of URL', h('span.muted', ' — sama seperti di atas, tapi '), h('code', 'text'), ' = Dictated Text, ', h('code', 'source'), ' = ', h('code', 'voice')),
      step(3, 'Show Notification')),
    h('p.small.muted', 'Bisa dipasang di Action Button atau Triple Tap. Untuk screenshot lama di galeri: Select Photos → Extract Text from Image → Get Contents of URL.'));
}

function shortcutSection() {
  const box = h('div.shortcut-box');
  const status = h('p.muted.small', 'Memeriksa token…');
  let token = null;

  const render = () => {
    fill(box,
      status,
      token ? h('div.token',
        h('p.small', 'Token baru (hanya ditampilkan sekali — simpan di Shortcut):'),
        h('code.token-value', { 'data-testid': 'token' }, token),
        h('div.row', copyButton(() => token, 'Salin token'), copyButton(endpointUrl, 'Salin URL'),
          h('button.btn.small', { type: 'button', onclick: test }, icon('check', 16), ' Tes'))) : null,
      h('div.row',
        h('button.btn' + (token ? '' : '.primary'), { type: 'button', onclick: create }, token ? 'Buat token lain' : 'Buat token Shortcut'),
        token ? null : copyButton(endpointUrl, 'Salin URL')),
      shortcutGuide(token));
  };

  async function refreshStatus() {
    try {
      const rows = await api.select('capture_tokens?select=created_at');
      status.textContent = rows.length ? `Token aktif sejak ${new Date(rows[0].created_at).toLocaleDateString('id-ID')}. Token lama tetap berlaku sampai kamu buat yang baru.` : 'Belum ada token. Buat dulu untuk menghubungkan Shortcut.';
    } catch {
      status.textContent = 'Status token tidak bisa dicek (offline?).';
    }
  }

  async function create() {
    if (token === null) {
      const rows = await api.select('capture_tokens?select=created_at').catch(() => []);
      if (rows.length && !(await confirmDialog('Buat token baru? Shortcut yang memakai token lama berhenti bekerja.', { ok: 'Buat baru', danger: false }))) return;
    }
    try {
      const t = newToken();
      await api.insert('capture_tokens', [{ user_id: api.user.id, token_hash: await sha256Hex(t), tz_offset_minutes: -new Date().getTimezoneOffset() }], { upsert: 'user_id' });
      token = t;
      status.textContent = 'Token dibuat ✓';
      render();
    } catch (e) {
      toast(e.message);
    }
  }

  async function test() {
    try {
      const r = await api.capture(token, { ping: true });
      if (r.status === 200) toast(r.text, 'ok');
      else if (r.status === 404) toast('Fungsi "capture" belum di-deploy di Supabase');
      else if (r.status === 401 && /jwt/i.test(r.text)) toast('Matikan "Verify JWT" untuk fungsi capture');
      else toast(r.text || `Gagal (${r.status})`);
    } catch (e) {
      toast(e.message);
    }
  }

  render();
  refreshStatus();
  return box;
}

function accountsCard() {
  return h('section.card.list-card', { 'data-part': 'accounts' },
    h('h3', 'Akun'),
    store.accounts.map((a) => h('button.list-item', { type: 'button', onclick: () => openAccountEditor(a) },
      icon(a.type === 'cash' ? 'cash' : a.type === 'ewallet' ? 'ewallet' : 'bank', 20),
      h('span.grow', h('span', a.name), h('span.muted.small', ' · ' + ACCOUNT_TYPE[a.type])),
      h('span.muted', formatRupiah(store.balance(a.id))), icon('right', 16))),
    h('button.list-item.add', { type: 'button', onclick: () => openAccountEditor() }, icon('plus', 20), h('span.grow', 'Tambah akun')));
}

function learnedCard() {
  const learned = Object.entries(store.learned).sort((a, b) => a[0].localeCompare(b[0]));
  return h('section.card.list-card', { 'data-part': 'learned' },
    h('h3', 'Kategori yang diingat'),
    learned.length ? learned.map(([k, c]) => h('div.list-item',
      h('span.grow', k), h('span.muted.small', CATEGORY[c] ? CATEGORY[c].label : c),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Lupakan', onclick: () => store.forgetCategory(k) }, icon('close', 16))))
      : h('p.muted.small', 'Saat kamu mengganti kategori tebakan, Catat mengingatnya untuk merchant itu.'));
}

function dataCard() {
  return h('section.card', { 'data-part': 'data' },
    h('h3', 'Data'),
    h('p.small', `Disimpan di HP: ${CACHE_DAYS} hari terakhir (${store.txs.length} transaksi) agar cepat & bisa dibuka offline. Semua data ada di Supabase.`),
    h('p.small.muted', store.syncedAt ? `Sinkron terakhir: ${new Date(store.syncedAt).toLocaleString('id-ID')}` : 'Belum pernah sinkron.'),
    store.pendingCount ? h('p.small.warn', `${store.pendingCount} perubahan menunggu koneksi.`) : null,
    h('div.row',
      h('button.btn.small', { type: 'button', onclick: async () => {
        await store.sync({ force: true });
        toast(store.status === 'idle' ? 'Tersinkron ✓' : 'Gagal sinkron', store.status === 'idle' ? 'ok' : '');
      } }, icon('sync', 16), ' Sinkronkan')));
}

let mounted = null;

/** Full render on navigation; on data changes only the live parts are replaced (keeps the token box). */
export function renderSettings(container, { refresh = false } = {}) {
  if (refresh && mounted === container && container.querySelector('[data-part="accounts"]')) {
    for (const [part, build] of [['accounts', accountsCard], ['learned', learnedCard], ['data', dataCard]]) {
      const old = container.querySelector(`[data-part="${part}"]`);
      if (old) old.replaceWith(build());
    }
    return;
  }
  mounted = container;
  fill(container,
    h('header.top', h('h1', 'Pengaturan')),
    accountsCard(),
    h('section.card',
      h('h3', 'Shortcut iPhone (Back Tap)'),
      h('p.small.muted', 'Ketuk dua kali bagian belakang iPhone saat bukti transaksi tampil → tercatat otomatis.'),
      shortcutSection()),
    learnedCard(),
    dataCard(),
    h('section.card',
      h('h3', 'Akun Catat'),
      h('p.small', api.user ? api.user.email : ''),
      h('p.small.muted', 'Supabase: ' + (api.config ? api.config.url : '')),
      h('div.row',
        h('button.btn.small', { type: 'button', onclick: async () => {
          const msg = store.pendingCount ? `Ada ${store.pendingCount} perubahan yang belum terkirim dan akan hilang. Tetap keluar?` : 'Keluar dari Catat di perangkat ini?';
          if (!(await confirmDialog(msg, { ok: 'Keluar' }))) return;
          window.dispatchEvent(new CustomEvent('catat:signout'));
        } }, 'Keluar'),
        h('button.btn.small.ghost', { type: 'button', onclick: async () => {
          if (!(await confirmDialog('Ganti proyek Supabase? Kamu akan keluar.', { ok: 'Ganti' }))) return;
          window.dispatchEvent(new CustomEvent('catat:signout', { detail: { forgetConfig: true } }));
        } }, 'Ganti proyek'))),
    h('p.center.muted.small', 'Catat · data milikmu, di Supabase-mu sendiri.'),
    h('div.add-spacer'));
}
