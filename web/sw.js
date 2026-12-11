// Offline shell: app files are served network-first and cached, so Catat opens without internet.
// Supabase requests (other origin) are never cached here — the app keeps its own 30-day data cache.
const CACHE = 'catat-shell-v1';
const SHELL = ['./', 'index.html', 'app.css', 'config.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png',
  'js/app.js', 'js/api.js', 'js/store.js', 'js/ui.js', 'js/parser.js', 'js/views/home.js', 'js/views/history.js',
  'js/views/settings.js', 'js/views/start.js', 'js/views/entry.js', 'js/views/form.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      const hit = await cache.match(req, { ignoreSearch: true });
      return hit || (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
    }
  })());
});
