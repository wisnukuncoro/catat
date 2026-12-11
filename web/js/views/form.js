// Transaction form used for confirming parsed drafts, manual entry and editing.
import { h, fill, icon, CATEGORY, TYPE, groupDigits, parseAmountInput, toLocalInput, haptic, formatRupiah, fmtDate } from '../ui.js';
import { validateDraft } from '../parser.js';
import { store } from '../store.js';

function accountIcon(type) {
  return icon(type === 'cash' ? 'cash' : type === 'ewallet' ? 'ewallet' : 'bank', 18);
}

/**
 * Renders the form into a container. Returns { el, draft() }.
 * options: { saveLabel, onSave(draft), onDelete?, sourceText?, excludeId?, autofocusAmount? }
 */
export function transactionForm(initial, options) {
  const d = { ...initial, uncertain: [...(initial.uncertain || [])] };
  const accounts = store.accounts;
  // Drafts can reference accounts that were deleted since (e.g. old inbox items).
  if (d.account_id && !accounts.some((a) => a.id === d.account_id)) {
    d.account_id = null;
    if (!d.uncertain.includes('account')) d.uncertain.push('account');
  }
  if (d.dest_account_id && !accounts.some((a) => a.id === d.dest_account_id)) d.dest_account_id = null;
  const el = h('form.txform', { novalidate: true, autocomplete: 'off' });

  const field = (name, title, ...content) => {
    const wrap = h('div.field', { 'data-field': name },
      h('div.field-title', h('span', title), h('span.check-again', icon('alert', 14), 'Cek lagi')),
      ...content);
    return wrap;
  };
  const clearFlag = (name) => {
    d.uncertain = d.uncertain.filter((f) => f !== name);
    refreshFlags();
  };
  function refreshFlags() {
    for (const f of el.querySelectorAll('.field')) f.classList.toggle('uncertain', d.uncertain.includes(f.dataset.field));
  }

  // ---- amount
  const amountInput = h('input.amount-input', {
    type: 'text', inputmode: 'numeric', placeholder: '0', 'aria-label': 'Nominal', value: groupDigits(d.amount),
    oninput: (e) => {
      const n = parseAmountInput(e.target.value);
      d.amount = n;
      const pos = e.target.value.length - e.target.selectionStart;
      e.target.value = groupDigits(n);
      const p = Math.max(0, e.target.value.length - pos);
      try { e.target.setSelectionRange(p, p); } catch { /* not focused */ }
      clearFlag('amount');
      update();
    },
  });
  const amountField = field('amount', 'Nominal', h('label.amount-row', h('span.rp', 'Rp'), amountInput));

  // ---- type
  const typeSeg = h('div.segmented', { role: 'tablist' });
  const typeField = field('type', 'Jenis', typeSeg);

  // ---- accounts
  const accountChips = h('div.chips');
  const accountField = field('account', 'Dari akun', accountChips);
  const destChips = h('div.chips');
  const destField = field('destination', 'Ke akun', destChips);

  // ---- category
  const catGrid = h('div.cat-grid');
  const catField = field('category', 'Kategori', catGrid);

  // ---- note
  const noteInput = h('input.text-input', {
    type: 'text', maxlength: 200, placeholder: 'Contoh: Kopi, Parkir, nama toko', value: d.note || '',
    'aria-label': 'Catatan',
    oninput: (e) => { d.note = e.target.value; clearFlag('note'); },
  });
  const noteField = field('note', 'Catatan / merchant', noteInput);

  // ---- date
  const dateInput = h('input.text-input', {
    type: 'datetime-local', value: toLocalInput(d.date), 'aria-label': 'Tanggal dan waktu',
    onchange: (e) => {
      const v = e.target.value ? new Date(e.target.value) : null;
      if (v && !Number.isNaN(v.getTime())) d.date = v.toISOString();
      clearFlag('date');
      update();
    },
  });
  const dateField = field('date', 'Tanggal & waktu', dateInput);

  const refLine = d.reference_number ? h('p.muted.small', icon('list', 14), ' No. Ref: ', d.reference_number) : null;
  const dupBox = h('div.dup-warning', { hidden: true });
  const message = h('p.validation');
  const saveBtn = h('button.btn.primary.save', { type: 'submit' }, options.saveLabel || 'Simpan');

  let sourceBox = null;
  if (options.sourceText) {
    sourceBox = h('details.source-text', h('summary', 'Teks terbaca'), h('pre', options.sourceText));
  }
  let deleteBtn = null;
  if (options.onDelete) {
    deleteBtn = h('button.btn.danger.ghost', { type: 'button', onclick: options.onDelete }, icon('trash', 18), ' Hapus transaksi');
  }

  fill(el, dupBox, amountField, typeField, accountField, destField, catField, noteField, dateField, refLine, sourceBox,
    deleteBtn, h('div.save-bar', message, saveBtn));

  function renderType() {
    typeSeg.replaceChildren(...Object.entries(TYPE).map(([key, label]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(d.type === key), class: d.type === key ? 'on' : '',
      onclick: () => {
        if (d.type === key) return;
        d.type = key;
        if (key === 'expense' && !d.category) d.category = d.guessed_category || 'others';
        if (key !== 'transfer') d.dest_account_id = null;
        haptic();
        update();
      },
    }, label)));
  }

  function chip(acc, selected, onPick) {
    return h('button.chip', { type: 'button', class: selected ? 'on' : '', 'aria-pressed': String(selected), onclick: onPick },
      accountIcon(acc.type), h('span', acc.name));
  }

  function renderAccounts() {
    accountField.querySelector('.field-title span').textContent = d.type === 'income' ? 'Masuk ke akun' : 'Dari akun';
    accountChips.replaceChildren(...accounts.map((a) => chip(a, d.account_id === a.id, () => {
      d.account_id = a.id;
      if (d.dest_account_id === a.id) d.dest_account_id = null;
      clearFlag('account');
      haptic();
      update();
    })));
    destField.hidden = d.type !== 'transfer';
    destChips.replaceChildren(...accounts.filter((a) => a.id !== d.account_id).map((a) => chip(a, d.dest_account_id === a.id, () => {
      d.dest_account_id = a.id;
      clearFlag('destination');
      haptic();
      update();
    })));
  }

  function renderCategories() {
    catField.hidden = d.type !== 'expense';
    catGrid.replaceChildren(...Object.entries(CATEGORY).map(([key, c]) => h('button.cat', {
      type: 'button', class: d.category === key ? 'on' : '', 'aria-pressed': String(d.category === key),
      style: { '--c': c.color },
      onclick: () => { d.category = key; clearFlag('category'); haptic(); update(); },
    }, icon(key, 20), h('span', c.label))));
  }

  function update() {
    renderType();
    renderAccounts();
    renderCategories();
    refreshFlags();
    const problem = validateDraft(d);
    message.textContent = problem || '';
    saveBtn.disabled = !!problem;
  }

  let dupToken = 0;
  async function checkDuplicate() {
    if (!d.reference_number) return;
    const mine = ++dupToken;
    const dup = await store.duplicateOf(d.reference_number, options.excludeId || null);
    if (mine !== dupToken || !dup) return;
    dupBox.hidden = false;
    dupBox.replaceChildren(icon('alert', 18), h('span',
      `Kemungkinan duplikat: No. Ref ini sudah dicatat (${formatRupiah(dup.amount)}, ${fmtDate(dup.date)}).`));
  }

  el.addEventListener('submit', (e) => {
    e.preventDefault();
    if (validateDraft(d)) return;
    saveBtn.disabled = true;
    haptic('success');
    options.onSave({ ...d, note: (d.note || '').trim() });
  });

  update();
  checkDuplicate();
  if (options.autofocusAmount && !d.amount) setTimeout(() => amountInput.focus(), 250);
  return { el, draft: () => d };
}
