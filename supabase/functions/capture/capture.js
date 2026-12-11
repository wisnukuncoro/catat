// Capture endpoint for the iPhone Shortcut (Back Tap screenshot / dictation).
// POST /functions/v1/capture   header: x-catat-token: <personal token>
// body: JSON {"text": "...", "source": "screenshot" | "voice"}  or plain text.
// Replies with ONE short plain-text line that the Shortcut shows as a notification.
//
// Source file. `npm run build:edge` inlines the shared parser and writes index.ts,
// the single file you paste into the Supabase dashboard (or deploy with the CLI).

import { parseText, toDraft, validateDraft, draftToRow, formatRupiah } from '../../../web/js/parser.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, x-catat-token',
  'access-control-allow-methods': 'POST, OPTIONS',
};

function reply(status, message) {
  return new Response(message, { status, headers: { ...CORS, 'content-type': 'text/plain; charset=utf-8' } });
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Tiny PostgREST client using the service key (bypasses RLS, so every query filters by user_id). */
function restClient(env, fetchImpl) {
  const base = env.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/';
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: key, 'content-type': 'application/json' };
  if (key.startsWith('eyJ')) headers.authorization = 'Bearer ' + key; // legacy JWT key
  return async (method, path, body, extraHeaders = {}) => {
    const res = await fetchImpl(base + path, {
      method,
      headers: { ...headers, ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { ok: res.ok, status: res.status, data };
  };
}

async function readInput(req) {
  const type = (req.headers.get('content-type') || '').toLowerCase();
  const raw = await req.text();
  if (type.includes('application/json') || raw.trim().startsWith('{')) {
    try {
      const body = JSON.parse(raw);
      return { text: String(body.text ?? body.teks ?? ''), source: String(body.source ?? ''), ping: body.ping === true };
    } catch {
      return { text: raw, source: '' };
    }
  }
  if (type.includes('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams(raw);
    return { text: form.get('text') || '', source: form.get('source') || '' };
  }
  return { text: raw, source: '' };
}

const SOURCES = new Set(['screenshot', 'voice', 'manual']);
const enc = encodeURIComponent;

export async function handleCapture(req, env, fetchImpl = fetch, now = () => new Date()) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return reply(405, 'Gunakan POST.');
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return reply(500, 'Server belum dikonfigurasi.');

  const token = (req.headers.get('x-catat-token') || '').trim();
  if (token.length < 20) return reply(401, 'Token Catat tidak ada atau salah. Salin lagi dari Pengaturan › Shortcut.');

  let input;
  try {
    input = await readInput(req);
  } catch {
    return reply(400, 'Isi permintaan tidak terbaca.');
  }
  const text = input.text.replace(/\r\n/g, '\n').trim();
  if (!text && !input.ping) return reply(400, 'Tidak ada teks. Pastikan langkah "Ekstrak Teks dari Gambar" ada sebelum Catat.');
  if (text.length > 20000) return reply(400, 'Teks terlalu panjang.');
  const requested = SOURCES.has(input.source) ? input.source : '';

  const rest = restClient(env, fetchImpl);
  try {
    const hash = await sha256Hex(token);
    const tok = await rest('GET', `capture_tokens?select=user_id,tz_offset_minutes&token_hash=eq.${hash}`);
    if (!tok.ok) return reply(502, 'Database tidak bisa dihubungi. Coba lagi.');
    if (!Array.isArray(tok.data) || tok.data.length !== 1) {
      return reply(401, 'Token Catat tidak dikenal. Buat token baru di Pengaturan › Shortcut.');
    }
    const userId = tok.data[0].user_id;
    if (input.ping) return reply(200, 'Terhubung ✓');
    const tzOffsetMinutes = tok.data[0].tz_offset_minutes ?? 420;

    const [accRes, learnedRes] = await Promise.all([
      rest('GET', `accounts?select=id,name,type&user_id=eq.${userId}&order=sort_order.asc,created_at.asc`),
      rest('GET', `merchant_categories?select=merchant_key,category&user_id=eq.${userId}`),
    ]);
    if (!accRes.ok || !learnedRes.ok) return reply(502, 'Database tidak bisa dihubungi. Coba lagi.');
    const accounts = accRes.data;
    if (!accounts.length) return reply(200, 'Belum ada akun. Buka Catat dan tambahkan akun dulu.');
    const learned = Object.fromEntries(learnedRes.data.map((r) => [r.merchant_key, r.category]));

    const ctx = { accounts, learned, now: now(), tzOffsetMinutes };
    const parsed = parseText(text, ctx, requested);
    const source = requested || (parsed.kind === 'receipt' ? 'screenshot' : 'voice');
    const draft = toDraft(parsed, source, ctx);
    const problem = validateDraft(draft);

    if (draft.reference_number) {
      const dup = await rest('GET',
        `transactions?select=id&user_id=eq.${userId}&reference_number=eq.${enc(draft.reference_number)}&limit=1`);
      if (dup.ok && Array.isArray(dup.data) && dup.data.length) {
        return reply(200, 'Sudah pernah dicatat (No. Ref sama), tidak disimpan lagi.');
      }
    }

    if (!problem) {
      const row = { ...draftToRow(draft), user_id: userId };
      const ins = await rest('POST', 'transactions', row, { prefer: 'return=minimal' });
      if (ins.ok) {
        const account = accounts.find((a) => a.id === draft.account_id);
        const parts = [formatRupiah(draft.amount)];
        if (draft.note) parts.push(draft.note);
        else if (draft.type !== 'expense') parts.push(draft.type === 'income' ? 'Pemasukan' : 'Transfer');
        if (account) parts.push(account.name);
        const unsure = draft.uncertain.some((f) => f !== 'date');
        return reply(200, 'Tersimpan: ' + parts.join(' · ') + (unsure ? '. Cek lagi di Catat kalau ada yang salah.' : ''));
      }
      if (ins.status === 409 && ins.data && ins.data.code === '23505') {
        return reply(200, 'Sudah pernah dicatat (No. Ref sama), tidak disimpan lagi.');
      }
      // Anything else: keep it for review instead of losing it.
    }

    const reason = problem || 'Perlu dicek dulu';
    const inbox = await rest('POST', 'inbox', { user_id: userId, text, source, draft, reason }, { prefer: 'return=minimal' });
    if (!inbox.ok) return reply(502, 'Gagal menyimpan. Coba lagi.');
    return reply(200, `${reason}. Buka Catat untuk melengkapi.`);
  } catch (err) {
    return reply(500, 'Terjadi kesalahan: ' + (err && err.message ? err.message : String(err)));
  }
}

export function envFromDeno() {
  const get = (k) => (typeof Deno !== 'undefined' ? Deno.env.get(k) : undefined);
  let key = get('SUPABASE_SERVICE_ROLE_KEY');
  if (!key) {
    // Projects on the new API keys also expose SUPABASE_SECRET_KEYS = {"default": "sb_secret_..."}.
    try { key = JSON.parse(get('SUPABASE_SECRET_KEYS') || '{}').default; } catch { key = undefined; }
  }
  return { SUPABASE_URL: get('SUPABASE_URL'), SUPABASE_SERVICE_ROLE_KEY: key };
}

