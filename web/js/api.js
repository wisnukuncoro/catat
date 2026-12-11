// Minimal Supabase client (Auth + PostgREST) over fetch — no SDK, keeps the app light.

const LS = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem('catat.' + key);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem('catat.' + key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
  },
  remove(key) {
    try { localStorage.removeItem('catat.' + key); } catch { /* ignore */ }
  },
};
export { LS };

export class ApiError extends Error {
  constructor(message, { status = 0, code = '', network = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.network = network;
  }
}

const TIMEOUT_MS = 15000;

async function timedFetch(url, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (e) {
    throw new ApiError('Tidak ada koneksi', { network: true });
  } finally {
    clearTimeout(timer);
  }
}

async function readBody(res) {
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

function friendlyError(status, body) {
  const code = (body && body.code) || '';
  const msg = (body && (body.msg || body.error_description || body.message)) || '';
  if (code === '23505') return 'Sudah pernah dicatat (No. Ref sama)';
  if (code === '23503') return 'Akun ini masih dipakai transaksi';
  if (code === '23514') return 'Data tidak valid';
  if (/invalid login credentials/i.test(msg)) return 'Email atau kata sandi salah';
  if (/email not confirmed/i.test(msg)) return 'Email belum dikonfirmasi';
  if (status === 401 || status === 403) return 'Sesi berakhir, silakan masuk lagi';
  if (status >= 500) return 'Server sedang bermasalah, coba lagi';
  return msg || `Gagal (${status})`;
}

export function normalizeUrl(url) {
  let u = String(url || '').trim().replace(/\/+$/, '');
  if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u;
  return u.replace(/\/(rest|auth)\/v1$/, '');
}

export const api = {
  config: null,
  session: null,
  onSignedOut: null,

  load() {
    const preset = (typeof window !== 'undefined' && window.CATAT_CONFIG) || {};
    const saved = LS.get('config');
    this.config = saved && saved.url ? saved : (preset.url && preset.key ? { url: normalizeUrl(preset.url), key: preset.key } : null);
    this.session = LS.get('session');
  },

  get user() { return this.session && this.session.user; },
  get configured() { return !!(this.config && this.config.url && this.config.key); },
  get signedIn() { return !!(this.session && this.session.access_token && this.session.user); },

  async saveConfig(url, key) {
    const cfg = { url: normalizeUrl(url), key: String(key || '').trim() };
    let host = '';
    try { host = new URL(cfg.url).hostname; } catch { host = ''; }
    if (!host || /\s/.test(cfg.url) || !(host.includes('.') || host === 'localhost')) {
      throw new ApiError('URL proyek tidak valid (contoh: https://abcd.supabase.co)');
    }
    if (cfg.key.length < 20) throw new ApiError('Kunci API terlalu pendek');
    const res = await timedFetch(`${cfg.url}/auth/v1/settings`, { headers: { apikey: cfg.key } });
    if (res.status === 401 || res.status === 403) throw new ApiError('Kunci API ditolak. Pakai "anon" / "publishable" key.');
    if (!res.ok) throw new ApiError(`URL proyek tidak merespons (${res.status})`);
    this.config = cfg;
    LS.set('config', cfg);
  },

  forgetConfig() {
    this.config = null;
    LS.remove('config');
  },

  storeSession(data) {
    const expiresAt = data.expires_at || Math.floor(Date.now() / 1000) + (data.expires_in || 3600);
    this.session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: expiresAt,
      user: { id: data.user.id, email: data.user.email },
    };
    LS.set('session', this.session);
  },

  async signIn(email, password) {
    const res = await timedFetch(`${this.config.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: this.config.key, 'content-type': 'application/json' },
      body: JSON.stringify({ email: String(email).trim(), password }),
    });
    const body = await readBody(res);
    if (!res.ok) throw new ApiError(friendlyError(res.status, body), { status: res.status });
    this.storeSession(body);
    return this.session.user;
  },

  async signOut() {
    const s = this.session;
    this.session = null;
    LS.remove('session');
    if (s && this.config) {
      timedFetch(`${this.config.url}/auth/v1/logout`, {
        method: 'POST', headers: { apikey: this.config.key, authorization: `Bearer ${s.access_token}` },
      }).catch(() => {});
    }
  },

  _refreshing: null,
  async refresh() {
    if (this._refreshing) return this._refreshing;
    this._refreshing = (async () => {
      const s = this.session;
      if (!s || !s.refresh_token) throw new ApiError('Sesi berakhir', { status: 401 });
      const res = await timedFetch(`${this.config.url}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: this.config.key, 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: s.refresh_token }),
      });
      const body = await readBody(res);
      if (!res.ok) {
        if (res.status >= 400 && res.status < 500) {
          await this.signOut();
          if (this.onSignedOut) this.onSignedOut();
        }
        throw new ApiError(friendlyError(res.status, body), { status: res.status || 401 });
      }
      this.storeSession(body);
    })();
    try {
      await this._refreshing;
    } finally {
      this._refreshing = null;
    }
  },

  async request(method, path, { body, prefer, retry = true } = {}) {
    if (!this.signedIn) throw new ApiError('Belum masuk', { status: 401 });
    if (this.session.expires_at - 60 < Date.now() / 1000) await this.refresh();
    const headers = {
      apikey: this.config.key,
      authorization: `Bearer ${this.session.access_token}`,
      'content-type': 'application/json',
    };
    if (prefer) headers.prefer = prefer;
    const res = await timedFetch(`${this.config.url}/rest/v1/${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await readBody(res);
    if (res.status === 401 && retry) {
      await this.refresh();
      return this.request(method, path, { body, prefer, retry: false });
    }
    if (!res.ok) {
      throw new ApiError(friendlyError(res.status, data), { status: res.status, code: (data && data.code) || '' });
    }
    return data;
  },

  select(path) { return this.request('GET', path); },
  insert(table, rows, { upsert = '', returning = false } = {}) {
    const prefer = [returning ? 'return=representation' : 'return=minimal'];
    if (upsert) prefer.push('resolution=merge-duplicates');
    const q = upsert ? `?on_conflict=${upsert}` : '';
    return this.request('POST', table + q, { body: rows, prefer: prefer.join(',') });
  },
  update(table, filter, patch) {
    return this.request('PATCH', `${table}?${filter}`, { body: patch, prefer: 'return=minimal' });
  },
  remove(table, filter) {
    return this.request('DELETE', `${table}?${filter}`, { prefer: 'return=minimal' });
  },
  rpc(fn, args = {}) { return this.request('POST', `rpc/${fn}`, { body: args }); },

  /** Calls the capture Edge Function (used by Settings → "Tes koneksi"). */
  async capture(token, payload) {
    const res = await timedFetch(`${this.config.url}/functions/v1/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-catat-token': token },
      body: JSON.stringify(payload),
    });
    return { status: res.status, text: await res.text() };
  },
};
