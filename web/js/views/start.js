// First run: connect Supabase project → sign in → add accounts.
import { h, icon, toast, groupDigits, parseAmountInput } from '../ui.js';
import { api } from '../api.js';
import { store } from '../store.js';
import { ONBOARDING_SUGGESTIONS } from '../parser.js';

export function renderSetup(container, onDone) {
  const url = h('input.text-input', { type: 'url', placeholder: 'https://xxxx.supabase.co', 'aria-label': 'Project URL', autocapitalize: 'off', spellcheck: false });
  const key = h('input.text-input', { type: 'text', placeholder: 'anon / publishable key', 'aria-label': 'API key', autocapitalize: 'off', spellcheck: false });
  const err = h('p.validation');
  const btn = h('button.btn.primary', { type: 'submit' }, 'Hubungkan');
  const form = h('form.auth-card', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Menghubungkan…';
    try {
      await api.saveConfig(url.value, key.value);
      onDone();
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Hubungkan';
    }
  } },
  h('div.logo', 'Rp'), h('h1', 'Catat'),
  h('p.muted', 'Hubungkan ke proyek Supabase-mu (Project Settings › API).'),
  h('label.field', h('div.field-title', 'Project URL'), url),
  h('label.field', h('div.field-title', 'Anon / publishable key'), key),
  err, btn);
  container.replaceChildren(h('main.auth', form));
}

export function renderLogin(container, onDone) {
  const email = h('input.text-input', { type: 'email', autocomplete: 'username', placeholder: 'email', 'aria-label': 'Email', autocapitalize: 'off' });
  const pass = h('input.text-input', { type: 'password', autocomplete: 'current-password', placeholder: 'kata sandi', 'aria-label': 'Kata sandi' });
  const err = h('p.validation');
  const btn = h('button.btn.primary', { type: 'submit' }, 'Masuk');
  const form = h('form.auth-card', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (!email.value.trim() || !pass.value) { err.textContent = 'Isi email dan kata sandi'; return; }
    btn.disabled = true;
    btn.textContent = 'Masuk…';
    try {
      await api.signIn(email.value, pass.value);
      onDone();
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
      btn.textContent = 'Masuk';
    }
  } },
  h('div.logo', 'Rp'), h('h1', 'Masuk'),
  h('p.muted.small', api.config ? api.config.url.replace(/^https?:\/\//, '') : ''),
  h('label.field', h('div.field-title', 'Email'), email),
  h('label.field', h('div.field-title', 'Kata sandi'), pass),
  err, btn,
  h('button.link.small', { type: 'button', onclick: () => { api.forgetConfig(); onDone(); } }, 'Ganti proyek Supabase'));
  container.replaceChildren(h('main.auth', form));
}

export function renderOnboarding(container, onDone) {
  const picked = new Map([['Cash', { name: 'Cash', type: 'cash', initial_balance: 0 }]]);
  const list = h('div.onb-list');
  const chips = h('div.chips.wrap');
  const custom = h('input.text-input', { type: 'text', maxlength: 40, placeholder: 'Akun lain (contoh: Bank Jago)', 'aria-label': 'Nama akun lain' });
  const err = h('p.validation');
  const start = h('button.btn.primary', { type: 'button' }, 'Mulai mencatat');

  function render() {
    chips.replaceChildren(...ONBOARDING_SUGGESTIONS.map(([name, type]) => h('button.chip', {
      type: 'button', class: picked.has(name) ? 'on' : '', 'aria-pressed': String(picked.has(name)),
      onclick: () => { if (picked.has(name)) picked.delete(name); else picked.set(name, { name, type, initial_balance: 0 }); render(); },
    }, icon(type === 'ewallet' ? 'ewallet' : 'bank', 16), name)));
    list.replaceChildren(...[...picked.values()].map((a) => h('div.onb-row',
      icon(a.type === 'cash' ? 'cash' : a.type === 'ewallet' ? 'ewallet' : 'bank', 18),
      h('span.grow', a.name),
      h('input.text-input.small', { type: 'text', inputmode: 'numeric', placeholder: 'Saldo awal', value: a.initial_balance ? groupDigits(a.initial_balance) : '',
        'aria-label': `Saldo awal ${a.name}`,
        oninput: (e) => { a.initial_balance = parseAmountInput(e.target.value) || 0; e.target.value = a.initial_balance ? groupDigits(a.initial_balance) : ''; } }),
      a.type === 'cash' ? null : h('button.icon-btn', { type: 'button', 'aria-label': 'Hapus', onclick: () => { picked.delete(a.name); render(); } }, icon('close', 16)))));
  }

  start.addEventListener('click', async () => {
    const extra = custom.value.trim();
    if (extra && !picked.has(extra)) picked.set(extra, { name: extra, type: 'bank', initial_balance: 0 });
    start.disabled = true;
    start.textContent = 'Menyimpan…';
    try {
      await store.addAccounts([...picked.values()]);
      if (!store.accounts.length) throw new Error('Akun belum tersimpan, coba lagi');
      onDone();
    } catch (e) {
      err.textContent = e.message;
      start.disabled = false;
      start.textContent = 'Mulai mencatat';
      toast(e.message);
    }
  });

  render();
  container.replaceChildren(h('main.auth', h('div.auth-card',
    h('h1', 'Akun kamu'),
    h('p.muted', 'Pilih akun yang kamu pakai. Cash sudah ditambahkan. Saldo awal boleh dikosongkan.'),
    chips, list, custom, err, start)));
}
