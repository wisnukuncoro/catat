// Catat web app — boot, routing and tab bar.
import { api } from './api.js';
import { store, subscribe } from './store.js';
import { h, icon, toast, closeAllSheets } from './ui.js';
import { renderHome, addBar } from './views/home.js';
import { renderHistory, resetHistoryView } from './views/history.js';
import { renderSettings } from './views/settings.js';
import { renderSetup, renderLogin, renderOnboarding } from './views/start.js';
import { draftFromText, openConfirm } from './views/entry.js';

const app = document.getElementById('app');
const TABS = [
  ['home', '#/', 'Beranda', 'home'],
  ['history', '#/riwayat', 'Riwayat', 'list'],
  ['settings', '#/pengaturan', 'Pengaturan', 'gear'],
];

let current = null;   // current tab key
let main = null;
let unsubscribe = null;
let pendingText = null;

function tabFromHash() {
  const path = location.hash.replace(/^#\/?/, '').split('?')[0];
  if (path === 'riwayat') return 'history';
  if (path === 'pengaturan') return 'settings';
  return 'home';
}

/** "#/tambah?teks=..." (from a Shortcut "Open URL") pre-fills a transaction. */
function takeDeepLink() {
  const m = /^#\/?tambah\?(.*)$/.exec(location.hash);
  if (!m) return;
  const params = new URLSearchParams(m[1]);
  const text = params.get('teks') || params.get('text');
  if (text) pendingText = { text, source: params.get('source') || undefined };
  history.replaceState(null, '', '#/');
}

function renderTab(refresh = false) {
  if (!main) return;
  if (current === 'home') renderHome(main);
  else if (current === 'history') renderHistory(main);
  else if (current === 'settings') renderSettings(main, { refresh });
}

function showMain() {
  const tabbar = h('nav.tabbar', { 'aria-label': 'Navigasi' });
  main = h('main.page');
  const bar = addBar();
  app.replaceChildren(main, bar, tabbar);

  const paintTabs = () => {
    tabbar.replaceChildren(...TABS.map(([key, href, label, ic]) => h('a.tab', {
      href, class: current === key ? 'on' : '', 'aria-current': current === key ? 'page' : null,
    }, icon(ic, 22), h('span', label))));
    bar.hidden = current !== 'home';
  };
  const navigate = () => {
    takeDeepLink();
    const next = tabFromHash();
    if (next !== current) {
      current = next;
      resetHistoryView();
      window.scrollTo(0, 0);
    }
    paintTabs();
    renderTab();
    if (pendingText) {
      const { text, source } = pendingText;
      pendingText = null;
      openConfirm(draftFromText(text, source), { sourceText: text.includes('\n') ? text : undefined });
    }
  };
  window.onhashchange = navigate;
  if (unsubscribe) unsubscribe();
  unsubscribe = subscribe(() => {
    if (store.loaded && !store.accounts.length && !store.outbox.length && store.status === 'idle') { boot(); return; }
    renderTab(true);
  });
  current = null;
  navigate();
}

function loadingScreen(message = 'Memuat…') {
  app.replaceChildren(h('main.auth', h('div.auth-card.center', h('div.logo', 'Rp'), h('p.muted', message))));
}

function offlineFirstRun(err) {
  app.replaceChildren(h('main.auth', h('div.auth-card.center',
    h('div.logo', 'Rp'),
    h('p', 'Tidak bisa memuat data.'),
    h('p.muted.small', err || 'Periksa koneksi internet.'),
    h('button.btn.primary', { type: 'button', onclick: () => boot() }, 'Coba lagi'))));
}

export async function boot() {
  closeAllSheets();
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  main = null;
  api.load();
  takeDeepLink();
  if (!api.configured) { renderSetup(app, boot); return; }
  if (!api.signedIn) { renderLogin(app, boot); return; }
  if (store.userId !== api.user.id) store.init(api.user.id);

  if (!store.loaded) {
    loadingScreen();
    await store.sync({ force: true });
    if (!api.signedIn) { boot(); return; }
    if (!store.loaded) { offlineFirstRun(store.lastError); return; }
  } else {
    store.sync();
  }
  if (!store.accounts.length) {
    renderOnboarding(app, () => boot());
    return;
  }
  showMain();
}

// ---------------------------------------------------------------- global wiring

api.onSignedOut = () => {
  store.clear();
  history.replaceState(null, '', '#/');
  toast('Sesi berakhir, silakan masuk lagi');
  boot();
};
store.onSignedOut = api.onSignedOut;
store.onRejected = (err) => toast(err.message);

window.addEventListener('catat:signout', async (e) => {
  await api.signOut();
  store.clear();
  history.replaceState(null, '', '#/');
  if (e.detail && e.detail.forgetConfig) api.forgetConfig();
  boot();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && api.signedIn && store.userId) store.sync();
});
window.addEventListener('online', () => { if (api.signedIn && store.userId) store.sync(); });
window.addEventListener('pageshow', (e) => { if (e.persisted && api.signedIn && store.userId) store.sync(); });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

boot();
