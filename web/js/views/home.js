// Beranda: balances, monthly total, Hari ini / Kemarin / Kustom filter and its transactions.
import {
  h, fill, icon, formatRupiah, CATEGORY, categoryIcon, fmtTime, fmtDayMonth, fmtDate, fmtMonthYear, openSheet,
  toDateInput, fromDateInput, haptic, TYPE,
} from '../ui.js';
import { store, startOfDay, addDays, summarize, cacheStart } from '../store.js';
import { openEdit, openWrite, openManual, pasteFromClipboard, openInboxList } from './entry.js';

const state = {
  period: 'today',
  customStart: null,
  customEnd: null,   // inclusive day
  monthOffset: 0,
};

export function periodRange(period, now = new Date(), custom = state) {
  const today = startOfDay(now);
  if (period === 'yesterday') return [addDays(today, -1), today];
  if (period === 'custom' && custom.customStart && custom.customEnd) {
    return [startOfDay(custom.customStart), addDays(startOfDay(custom.customEnd), 1)];
  }
  return [today, addDays(today, 1)];
}

export function monthRange(offset, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  return [start, end];
}

function customLabel() {
  if (!state.customStart || !state.customEnd) return 'Kustom';
  const s = state.customStart;
  const e = state.customEnd;
  const thisYear = new Date().getFullYear();
  const end = e.getFullYear() === thisYear ? fmtDayMonth(e) : fmtDate(e);
  if (s.getTime() === e.getTime()) return end;
  if (s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth()) return `${s.getDate()}–${end}`;
  return `${s.getFullYear() === e.getFullYear() ? fmtDayMonth(s) : fmtDate(s)} – ${end}`;
}

export function txRow(t, { showDate = false } = {}) {
  const acc = store.account(t.account_id);
  const dest = store.account(t.dest_account_id);
  const title = t.note || (t.type === 'expense' ? CATEGORY[t.category || 'others'].label : TYPE[t.type]);
  const where = t.type === 'transfer' ? `${acc ? acc.name : '?'} → ${dest ? dest.name : '?'}` : (acc ? acc.name : '?');
  const when = showDate ? `${fmtDayMonth(t.date)}, ${fmtTime(t.date)}` : fmtTime(t.date);
  const lead = t.type === 'expense' ? categoryIcon(t.category)
    : h('span.cat-icon.' + t.type, icon(t.type === 'income' ? 'income' : 'transfer', 18));
  const sign = t.type === 'expense' ? '-' : t.type === 'income' ? '+' : '';
  return h('button.tx-row', { type: 'button', 'data-id': t.id, onclick: () => openEdit(t) },
    lead,
    h('span.tx-main', h('span.tx-title', title), h('span.tx-sub', `${where} · ${when}`)),
    h('span.tx-amount.' + t.type, sign + formatRupiah(t.amount).replace('Rp ', 'Rp ')));
}

function balanceCard() {
  const accounts = [...store.accounts].sort((a, b) => (a.type === 'cash' ? -1 : 0) - (b.type === 'cash' ? -1 : 0));
  return h('section.card.balance',
    h('p.label', 'Total saldo'),
    h('p.total', { 'data-testid': 'total-balance' }, formatRupiah(store.totalBalance)),
    h('div.accounts-strip', accounts.map((a) => h('div.acc' + (a.type === 'cash' ? '.cash' : ''),
      icon(a.type === 'cash' ? 'cash' : a.type === 'ewallet' ? 'ewallet' : 'bank', 16),
      h('span.acc-name', a.name),
      h('span.acc-bal', formatRupiah(store.balance(a.id)))))));
}

function monthCard() {
  const [start, end] = monthRange(state.monthOffset);
  const lastDay = new Date(end.getTime() - 1).getDate();
  const r = store.range(start, end);
  const sum = r.rows ? summarize(r.rows) : null;
  const value = (n) => (sum ? formatRupiah(n) : r.error ? '—' : '…');
  const net = sum ? sum.income - sum.expense : 0;
  return h('section.card.month', { 'data-testid': 'month-card' },
    h('div.month-head',
      h('button.icon-btn', { type: 'button', 'aria-label': 'Bulan sebelumnya', onclick: () => { state.monthOffset -= 1; haptic(); rerender(); } }, icon('left', 20)),
      h('div.month-title', h('strong', fmtMonthYear(start)),
        h('span.muted.small', `1 – ${lastDay} ${fmtDayMonth(start).split(' ')[1] || ''}`.trim())),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Bulan berikutnya', disabled: state.monthOffset >= 0,
        onclick: () => { state.monthOffset = Math.min(0, state.monthOffset + 1); haptic(); rerender(); } }, icon('right', 20))),
    h('div.month-stats',
      h('div', h('span.muted.small', 'Pengeluaran'), h('strong.expense', { 'data-testid': 'month-expense' }, value(sum ? sum.expense : 0))),
      h('div', h('span.muted.small', 'Pemasukan'), h('strong.income', { 'data-testid': 'month-income' }, value(sum ? sum.income : 0)))),
    h('div.month-net', h('span.muted.small', 'Selisih bulan ini'), h('strong', { 'data-testid': 'month-net', class: net >= 0 ? 'income' : 'expense' },
      sum ? (net > 0 ? '+' : '') + formatRupiah(net) : value(0))),
    r.error ? h('p.muted.small', 'Tidak bisa memuat bulan ini (offline?).') : null);
}

function periodPicker() {
  const chip = (key, label) => h('button.chip', {
    type: 'button', class: state.period === key ? 'on' : '', 'aria-pressed': String(state.period === key),
    onclick: () => {
      if (key === 'custom') { openCustomRange(); return; }
      state.period = key;
      haptic();
      rerender();
    },
  }, key === 'custom' ? icon('calendar', 16) : null, label);
  return h('div.period-picker', { role: 'group', 'aria-label': 'Periode' },
    chip('today', 'Hari ini'), chip('yesterday', 'Kemarin'), chip('custom', state.period === 'custom' ? customLabel() : 'Kustom'));
}

function periodCard(rows, title) {
  const sum = summarize(rows);
  const max = Math.max(1, ...Object.values(sum.byCategory));
  const cats = Object.entries(sum.byCategory).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  return h('section.card.period', { 'data-testid': 'period-card' },
    h('span.muted', 'Pengeluaran ' + (state.period === 'custom' ? 'periode ini' : title)),
    h('p.period-total', { 'data-testid': 'period-expense' }, formatRupiah(sum.expense)),
    sum.income ? h('p.small.period-income', 'Pemasukan ', h('span.income', '+' + formatRupiah(sum.income))) : null,
    cats.length ? h('div.bars', cats.map(([cat, v]) => h('div.bar-row',
      h('span.bar-label', icon(cat, 14), CATEGORY[cat].short),
      h('span.bar', h('span.bar-fill', { style: { width: `${Math.max(4, (v / max) * 100)}%`, background: CATEGORY[cat].color } })),
      h('span.bar-value', formatRupiah(v))))) : null);
}

function openCustomRange() {
  const today = startOfDay(new Date());
  let from = state.customStart || addDays(today, -6);
  let to = state.customEnd || today;
  openSheet('Rentang tanggal', (close) => {
    const fromIn = h('input.text-input', { type: 'date', value: toDateInput(from), max: toDateInput(today), 'aria-label': 'Dari' });
    const toIn = h('input.text-input', { type: 'date', value: toDateInput(to), max: toDateInput(today), 'aria-label': 'Sampai' });
    const err = h('p.validation');
    const quick = (label, f) => h('button.chip.small', { type: 'button', onclick: () => {
      const [a, b] = f();
      fromIn.value = toDateInput(a);
      toIn.value = toDateInput(b);
    } }, label);
    const apply = h('button.btn.primary', { type: 'button', onclick: () => {
      if (!fromIn.value || !toIn.value) { err.textContent = 'Isi kedua tanggal'; return; }
      from = fromDateInput(fromIn.value);
      to = fromDateInput(toIn.value);
      if (from > to) [from, to] = [to, from];
      state.customStart = from;
      state.customEnd = to;
      state.period = 'custom';
      close('ok');
      rerender();
    } }, 'Terapkan');
    return h('div.range-form',
      h('label.field', h('div.field-title', 'Dari'), fromIn),
      h('label.field', h('div.field-title', 'Sampai'), toIn),
      h('div.chips', quick('7 hari', () => [addDays(today, -6), today]), quick('30 hari', () => [addDays(today, -29), today]),
        quick('Bulan ini', () => [new Date(today.getFullYear(), today.getMonth(), 1), today]),
        quick('Bulan lalu', () => [new Date(today.getFullYear(), today.getMonth() - 1, 1), new Date(today.getFullYear(), today.getMonth(), 0)])),
      err, apply);
  }, { full: false });
}

function syncPill() {
  if (store.pendingCount) return h('span.pill.warn', { title: 'Menunggu koneksi' }, icon('cloudOff', 14), ` ${store.pendingCount} belum terkirim`);
  if (store.status === 'offline') return h('span.pill.warn', icon('cloudOff', 14), ' Offline');
  if (store.status === 'error') return h('span.pill.warn', { title: store.lastError }, icon('alert', 14), ' Gagal sinkron');
  return null;
}

let root = null;
export function rerender() {
  if (root) renderHome(root);
}

export function renderHome(container) {
  root = container;
  const scrollY = window.scrollY;
  const [start, end] = periodRange(state.period);
  const r = store.range(start, end);
  const title = state.period === 'today' ? 'hari ini' : state.period === 'yesterday' ? 'kemarin' : customLabel();
  const rows = r.rows || [];
  const showDate = state.period === 'custom' && (end - start) > 86400000;

  const list = r.loading ? h('p.empty', 'Memuat…')
    : r.error ? h('p.empty', 'Tidak bisa memuat (offline?). ' + r.error)
      : rows.length ? h('div.tx-list', { 'data-testid': 'period-list' }, rows.map((t) => txRow(t, { showDate })))
        : h('div.empty', h('p', `Belum ada transaksi ${title}.`), h('p.muted.small', 'Ketuk + di bawah untuk mencatat.'));

  fill(container,
    h('header.top',
      h('h1', 'Catat'),
      h('div.top-right', syncPill(),
        h('button.icon-btn', { type: 'button', 'aria-label': 'Sinkronkan', class: store.status === 'syncing' ? 'spin' : '',
          onclick: () => store.sync({ force: true }) }, icon('sync', 20)))),
    store.inbox.length ? h('button.inbox-banner', { type: 'button', onclick: () => openInboxList(), 'data-testid': 'inbox-banner' },
      icon('inbox', 20), h('span', `${store.inbox.length} transaksi dari Shortcut perlu dicek`), icon('right', 18)) : null,
    balanceCard(),
    monthCard(),
    periodPicker(),
    r.rows ? periodCard(rows, title) : null,
    h('h3.section-title', `Transaksi ${title}`),
    list,
    start < cacheStart() && r.rows ? h('p.muted.small.center', 'Data lama diambil dari server.') : null,
    h('div.add-spacer'));
  window.scrollTo(0, scrollY);
}

export function addBar() {
  return h('nav.add-bar', { 'aria-label': 'Tambah transaksi' },
    h('button.add-btn', { type: 'button', onclick: () => openWrite() }, icon('mic', 22), h('span', 'Tulis / Suara')),
    h('button.add-btn', { type: 'button', onclick: () => pasteFromClipboard() }, icon('paste', 22), h('span', 'Tempel')),
    h('button.add-btn.primary', { type: 'button', onclick: () => openManual(), 'aria-label': 'Catat manual' }, icon('plus', 24), h('span', 'Manual')));
}

export const homeState = state;
