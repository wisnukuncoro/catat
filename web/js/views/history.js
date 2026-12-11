// Riwayat: all transactions grouped by day, with search and filters. Last 30 days come from the
// phone's cache; "Muat lebih lama" fetches older periods from Supabase.
import { h, fill, icon, formatRupiah, fmtDayHeader, CATEGORY, TYPE } from '../ui.js';
import { store, startOfDay, addDays, cacheStart } from '../store.js';
import { txRow } from './home.js';

const state = { q: '', type: '', account: '', category: '', from: null };

function matches(t) {
  if (state.type && t.type !== state.type) return false;
  if (state.account && t.account_id !== state.account && t.dest_account_id !== state.account) return false;
  if (state.category && t.category !== state.category) return false;
  if (state.q) {
    const q = state.q.toLowerCase();
    const acc = store.account(t.account_id);
    const hay = [t.note, acc && acc.name, CATEGORY[t.category] && CATEGORY[t.category].label, String(t.amount)].join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

let listEl = null;
let root = null;

function renderList() {
  if (!listEl) return;
  const from = state.from || cacheStart();
  const r = store.range(from, addDays(startOfDay(new Date()), 1));
  if (r.loading && !r.rows) { listEl.replaceChildren(h('p.empty', 'Memuat…')); return; }
  const rows = (r.rows || []).filter(matches);
  const groups = new Map();
  for (const t of rows) {
    const key = startOfDay(new Date(t.date)).getTime();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const blocks = [...groups.entries()].map(([day, items]) => {
    const spent = items.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    return h('section.day',
      h('h3.day-head', h('span', fmtDayHeader(day)), spent ? h('span.muted', '-' + formatRupiah(spent)) : null),
      h('div.tx-list', items.map((t) => txRow(t))));
  });
  fill(listEl,
    ...(blocks.length ? blocks : [h('p.empty', state.q || state.type || state.account || state.category
      ? 'Tidak ada yang cocok dengan filter.' : 'Belum ada transaksi.')]),
    r.error ? h('p.validation.center', 'Gagal memuat data lama: ' + r.error) : null,
    h('button.btn.ghost.more', { type: 'button', 'data-testid': 'load-older', onclick: () => {
      state.from = addDays(from, -30);
      renderList();
    } }, 'Muat 30 hari sebelumnya'),
    h('div.add-spacer'));
}

function select(label, value, options, onChange) {
  return h('select.filter', { 'aria-label': label, onchange: (e) => { onChange(e.target.value); renderList(); } },
    h('option', { value: '' }, label),
    options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
}

export function renderHistory(container) {
  if (root === container && listEl && container.contains(listEl)) { renderList(); return; }
  root = container;
  listEl = h('div.history-list');
  const search = h('input.text-input.search', {
    type: 'search', placeholder: 'Cari catatan, akun, nominal…', value: state.q, 'aria-label': 'Cari',
    oninput: (e) => { state.q = e.target.value.trim(); renderList(); },
  });
  fill(container,
    h('header.top', h('h1', 'Riwayat')),
    h('div.filters',
      h('label.search-wrap', icon('search', 18), search),
      h('div.filter-row',
        select('Jenis', state.type, Object.entries(TYPE), (v) => { state.type = v; }),
        select('Akun', state.account, store.accounts.map((a) => [a.id, a.name]), (v) => { state.account = v; }),
        select('Kategori', state.category, Object.entries(CATEGORY).map(([k, c]) => [k, c.label]), (v) => { state.category = v; }))),
    listEl);
  renderList();
}

export function resetHistoryView() { root = null; listEl = null; }
