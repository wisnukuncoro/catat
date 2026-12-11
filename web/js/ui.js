// Small DOM helpers, icons, formatting and shared widgets.
import { formatRupiah } from './parser.js';

export { formatRupiah };

/** h('div.card#id', {onclick, class, style, ...attrs}, ...children) */
export function h(tag, props, ...children) {
  const [, name = 'div', rest = ''] = /^([a-z0-9-]*)(.*)$/i.exec(tag);
  const el = document.createElement(name || 'div');
  for (const part of rest.match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith('--')) el.style.setProperty(sk, sv);
        else el.style[sk] = sv;
      }
    }
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

/** replaceChildren that skips null/false and flattens arrays. */
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

// ---------------------------------------------------------------- icons (inline SVG, stroke = currentColor)

const PATHS = {
  food: '<path d="M7 3v8a2 2 0 0 0 2 2v8M11 3v6M5 3v6a2 2 0 0 0 2 2M17 21V3c-2 1.5-3 4-3 7v3h3"/>',
  transport: '<path d="M5 17h14M6 17v2M18 17v2M4 13l2-6h12l2 6v4H4z"/><circle cx="8" cy="14.5" r=".6"/><circle cx="16" cy="14.5" r=".6"/>',
  entertainment: '<rect x="2.5" y="7" width="19" height="11" rx="5"/><path d="M7 11v3M5.5 12.5h3"/><circle cx="16" cy="11.5" r=".7"/><circle cx="17.5" cy="13.5" r=".7"/>',
  others: '<circle cx="6" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18" cy="12" r="1.2"/>',
  bank: '<path d="M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"/>',
  ewallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18M16 14.5h2"/>',
  cash: '<rect x="2.5" y="6.5" width="19" height="11" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 10v4M18 10v4"/>',
  income: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  expense: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  transfer: '<path d="M4 8h14l-3-3M20 16H6l3 3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  paste: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4h6v3H9z"/>',
  pen: '<path d="M4 20l4-1 11-11-3-3L5 16zM14 6l3 3"/>',
  home: '<path d="M3 11l9-7 9 7M5 10v10h14V10"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3.3 14H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>',
  left: '<path d="M15 5l-7 7 7 7"/>',
  right: '<path d="M9 5l7 7-7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4"/>',
  cloudOff: '<path d="M3 3l18 18M8 8a5 5 0 0 0-3.9 8.6A4 4 0 0 0 7 18h10M13.5 6.2A6 6 0 0 1 19 11a4 4 0 0 1 1.7 6.4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  alert: '<path d="M12 8v5M12 16.5h.01"/><circle cx="12" cy="12" r="9"/>',
  trash: '<path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5M5 5h14l2 8v6H3v-6z"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
};

export function icon(name, size = 20) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;
  return span;
}

// ---------------------------------------------------------------- domain labels

export const CATEGORY = {
  food: { label: 'Makanan & Minuman', short: 'Makan', color: 'var(--food)' },
  transport: { label: 'Transportasi', short: 'Transport', color: 'var(--transport)' },
  entertainment: { label: 'Hiburan', short: 'Hiburan', color: 'var(--fun)' },
  others: { label: 'Lainnya', short: 'Lainnya', color: 'var(--others)' },
};
export const TYPE = { expense: 'Pengeluaran', income: 'Pemasukan', transfer: 'Transfer' };
export const ACCOUNT_TYPE = { bank: 'Bank', ewallet: 'E-wallet', cash: 'Tunai' };
export const SOURCE = { screenshot: 'Screenshot', voice: 'Suara', manual: 'Manual' };

export function categoryIcon(cat, size = 18) {
  const c = CATEGORY[cat] || CATEGORY.others;
  return h('span.cat-icon', { style: { color: c.color, background: `color-mix(in srgb, ${c.color} 18%, transparent)` } }, icon(cat || 'others', size));
}

// ---------------------------------------------------------------- dates (Indonesian, device time zone)

const fmt = (opts) => new Intl.DateTimeFormat('id-ID', opts);
const F = {
  time: fmt({ hour: '2-digit', minute: '2-digit', hour12: false }),
  dayMonth: fmt({ day: 'numeric', month: 'short' }),
  dayMonthYear: fmt({ day: 'numeric', month: 'short', year: 'numeric' }),
  weekdayLong: fmt({ weekday: 'long', day: 'numeric', month: 'long' }),
  monthYear: fmt({ month: 'long', year: 'numeric' }),
};
export const fmtTime = (d) => F.time.format(new Date(d)).replace(':', '.');
export const fmtDayMonth = (d) => F.dayMonth.format(new Date(d));
export const fmtDate = (d) => F.dayMonthYear.format(new Date(d));
export const fmtMonthYear = (d) => {
  const s = F.monthYear.format(new Date(d));
  return s[0].toUpperCase() + s.slice(1);
};
export function fmtDayHeader(d, now = new Date()) {
  const day = new Date(d);
  const t = new Date(now);
  t.setHours(0, 0, 0, 0);
  const x = new Date(day);
  x.setHours(0, 0, 0, 0);
  const diff = Math.round((t - x) / 86400000);
  if (diff === 0) return 'Hari ini';
  if (diff === 1) return 'Kemarin';
  const s = F.weekdayLong.format(day);
  return (s[0].toUpperCase() + s.slice(1)) + (day.getFullYear() !== t.getFullYear() ? ' ' + day.getFullYear() : '');
}

/** "2026-12-11T09:05" for <input type=datetime-local> in device time. */
export function toLocalInput(d) {
  const x = new Date(d);
  const p = (n) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`;
}
export function toDateInput(d) { return toLocalInput(d).slice(0, 10); }
export function fromDateInput(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** "25000" / "25.000" → 25000, "" → null */
export function parseAmountInput(s) {
  const digits = String(s).replace(/\D/g, '');
  if (!digits) return null;
  const n = Number(digits.slice(0, 13));
  return Number.isFinite(n) ? n : null;
}
export const groupDigits = (n) => (n === null || n === undefined ? '' : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'));

// ---------------------------------------------------------------- feedback

export function haptic(kind = 'light') {
  try { if (navigator.vibrate) navigator.vibrate(kind === 'success' ? [12, 40, 12] : 8); } catch { /* unsupported */ }
}

let toastTimer = null;
export function toast(message, kind = '') {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div#toast', { role: 'status', 'aria-live': 'polite' });
    document.body.append(el);
  }
  el.textContent = message;
  el.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 2600);
}

// ---------------------------------------------------------------- sheets (modal pages)

const sheets = [];

/** Opens a bottom sheet. build(close) returns its content. Returns { close, el }. */
export function openSheet(title, build, { onClose, full = true, actions } = {}) {
  const backdrop = h('div.backdrop');
  const sheet = h('section.sheet' + (full ? '.full' : ''), { role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  let closed = false;
  const close = (result) => {
    if (closed) return;
    closed = true;
    sheet.classList.remove('open');
    backdrop.classList.remove('open');
    const idx = sheets.indexOf(api);
    if (idx >= 0) sheets.splice(idx, 1);
    setTimeout(() => { sheet.remove(); backdrop.remove(); }, 220);
    document.body.classList.toggle('sheet-open', sheets.length > 0);
    if (onClose) onClose(result);
  };
  const api = { close, el: sheet };
  const header = h('header.sheet-head',
    h('button.link.sheet-cancel', { type: 'button', onclick: () => close() }, 'Batal'),
    h('h2', title),
    actions || h('span.spacer'));
  const body = h('div.sheet-body');
  sheet.append(header, body);
  backdrop.addEventListener('click', () => close());
  backdrop.style.zIndex = String(40 + sheets.length * 2);
  sheet.style.zIndex = String(41 + sheets.length * 2);
  document.body.append(backdrop, sheet);
  document.body.classList.add('sheet-open');
  sheets.push(api);
  const content = build(close, api);
  if (content) append(body, [content]);
  requestAnimationFrame(() => { backdrop.classList.add('open'); sheet.classList.add('open'); });
  return api;
}

export function closeAllSheets() {
  for (const s of [...sheets].reverse()) s.close();
}
export const sheetCount = () => sheets.length;

export function confirmDialog(message, { ok = 'Hapus', danger = true } = {}) {
  return new Promise((resolve) => {
    openSheet('Konfirmasi', (close) => h('div.confirm',
      h('p', message),
      h('button.btn' + (danger ? '.danger' : '.primary'), { type: 'button', onclick: () => close(true) }, ok),
    ), { full: false, onClose: (v) => resolve(v === true) });
  });
}
