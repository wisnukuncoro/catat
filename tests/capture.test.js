// The Edge Function bundle (supabase/functions/capture/index.ts) end-to-end against real Postgres.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, sha256Hex, ROOT } from './helpers.mjs';

let ctx;
let ids;
const TOKEN_A = 'tokA_' + 'a1b2c3d4e5'.repeat(4);
const TOKEN_B = 'tokB_' + 'f6e5d4c3b2'.repeat(4);

const IKEA = `11.05 \\ !!!! 4G
<
Transaksi Berhasil
06 Des 2026 | 18:40:30 WIB
Total
RD 135.800,00
PRIS IF - IKEA ALAM SUTERA
TANGERANG
Tipe Transaksi QRIS
Kategori Shopping
No. Ref blu 5572 3045 7905
Detail
Punya masalah dengan transaksi ini?
Hubungi Tim haloblu`;

before(async () => {
  ctx = await setup();
  const { rest } = ctx;
  const accA = (await rest('a', 'POST', 'accounts', [
    { name: 'Cash', type: 'cash', sort_order: 0 }, { name: 'Blu', type: 'bank', sort_order: 1 },
    { name: 'BCA', type: 'bank', sort_order: 2 }])).data;
  const accB = (await rest('b', 'POST', 'accounts', [{ name: 'Cash', type: 'cash', sort_order: 0 }])).data;
  ids = { cashA: accA[0].id, bluA: accA[1].id, bcaA: accA[2].id, cashB: accB[0].id };
  await rest('a', 'POST', 'capture_tokens', { token_hash: await sha256Hex(TOKEN_A) });
  await rest('b', 'POST', 'capture_tokens', { token_hash: await sha256Hex(TOKEN_B), tz_offset_minutes: 480 });
});
after(async () => { await ctx.gw.close(); });

test('rejects missing / unknown tokens and empty text', async () => {
  const { capture } = ctx;
  assert.equal((await capture('', { text: IKEA })).status, 401);
  const unknown = await capture('x'.repeat(40), { text: IKEA });
  assert.equal(unknown.status, 401);
  assert.match(unknown.text, /Token Catat tidak dikenal/);
  const empty = await capture(TOKEN_A, { text: '   ' });
  assert.equal(empty.status, 400);
  const res = await fetch(`${ctx.gw.base}/functions/v1/capture`, { method: 'GET' });
  assert.equal(res.status, 405);
  const pre = await fetch(`${ctx.gw.base}/functions/v1/capture`, { method: 'OPTIONS' });
  assert.equal(pre.status, 204);
});

test('ping checks the token without saving anything', async () => {
  const ok = await ctx.capture(TOKEN_A, { ping: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.text, 'Terhubung ✓');
  const bad = await ctx.capture('z'.repeat(30), { ping: true });
  assert.equal(bad.status, 401);
});

test('real iPhone OCR of a blu QRIS receipt is saved silently', async () => {
  const { capture, rest } = ctx;
  const r = await capture(TOKEN_A, { text: IKEA, source: 'screenshot' });
  assert.equal(r.status, 200);
  assert.equal(r.text, 'Tersimpan: Rp 135.800 · IF - IKEA ALAM SUTERA · Blu');
  const rows = (await rest('a', 'GET', 'transactions?select=*&reference_number=eq.557230457905')).data;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 135800);
  assert.equal(rows[0].account_id, ids.bluA);
  assert.equal(rows[0].category, 'others');
  assert.equal(rows[0].source, 'screenshot');
  assert.equal(new Date(rows[0].date).toISOString(), '2026-12-06T11:40:30.000Z');
});

test('the same receipt twice is not saved again', async () => {
  const r = await ctx.capture(TOKEN_A, { text: IKEA });
  assert.equal(r.status, 200);
  assert.match(r.text, /Sudah pernah dicatat/);
  const rows = (await ctx.rest('a', 'GET', 'transactions?select=id&reference_number=eq.557230457905')).data;
  assert.equal(rows.length, 1);
});

test('plain-text body and dictation', async () => {
  const { capture, rest } = ctx;
  const plain = await capture(TOKEN_A, 'beli kopi dua puluh lima ribu', 'text/plain');
  assert.equal(plain.status, 200);
  assert.equal(plain.text, 'Tersimpan: Rp 25.000 · Beli kopi · Cash');
  const voice = await capture(TOKEN_A, { text: 'taxi 80 ribu pakai BCA', source: 'voice' });
  assert.equal(voice.text, 'Tersimpan: Rp 80.000 · Taxi · BCA');
  const rows = (await rest('a', 'GET', 'transactions?select=*&source=eq.voice&order=created_at.asc')).data;
  assert.equal(rows.length, 2); // plain text without "source" is auto-detected as a sentence
  assert.equal(rows[0].category, 'food');
  assert.equal(rows[1].category, 'transport');
  const transfer = await capture(TOKEN_A, { text: 'tarik tunai 500 ribu dari BCA', source: 'voice' });
  assert.equal(transfer.text, 'Tersimpan: Rp 500.000 · Tarik tunai · BCA');
});

test('unreadable screenshots go to the inbox with the reason', async () => {
  const { capture, rest } = ctx;
  const r = await capture(TOKEN_A, { text: 'Transaksi Berhasil\nDetail\nHubungi Tim haloblu\nNo. Ref blu QQQQ WWWW EEEE', source: 'screenshot' });
  assert.equal(r.status, 200);
  assert.equal(r.text, 'Isi nominal dulu. Buka Catat untuk melengkapi.');
  const inbox = (await rest('a', 'GET', 'inbox?select=*')).data;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].draft.account_id, ids.bluA);
  assert.equal(inbox[0].draft.reference_number, 'QQQQWWWWEEEE');
  assert.ok(inbox[0].draft.uncertain.includes('amount'));
  assert.equal(inbox[0].reason, 'Isi nominal dulu');
  // B never sees A's inbox
  assert.deepEqual((await rest('b', 'GET', 'inbox?select=*')).data, []);
});

test("receipt from a bank the user doesn't have goes to the inbox (no account)", async () => {
  const r = await ctx.capture(TOKEN_A, { text: 'BRImo\nTransaksi Berhasil\nTotal\nRp 12.000\nWarung Sate\n10 Des 2026 12:00 WIB' });
  assert.equal(r.text, 'Pilih akun. Buka Catat untuk melengkapi.');
});

test('uncertain-but-complete drafts are saved with a hint', async () => {
  const r = await ctx.capture(TOKEN_A, { text: 'Berhasil\nToko Serba Ada\nRp 42.000\nhaloblu' });
  assert.equal(r.status, 200);
  assert.match(r.text, /^Tersimpan: Rp 42\.000 · .* · Blu\. Cek lagi di Catat/);
});

test('tokens are per user: B writes only to B, with B\'s time zone', async () => {
  const { capture, rest } = ctx;
  const r = await capture(TOKEN_B, { text: 'Total\nRp 10.000\nKopi Senja\n01 Des 2026 10:00' });
  assert.match(r.text, /^Tersimpan: Rp 10\.000 · Kopi Senja · Cash/);
  const rowsB = (await rest('b', 'GET', 'transactions?select=*')).data;
  assert.equal(rowsB.length, 1);
  assert.equal(rowsB[0].account_id, ids.cashB);
  assert.equal(new Date(rowsB[0].date).toISOString(), '2026-12-01T02:00:00.000Z'); // 10:00 at UTC+8
  const rowsA = (await rest('a', 'GET', 'transactions?select=id&note=eq.Kopi Senja')).data;
  assert.equal(rowsA.length, 0);
});

test('learned categories are applied', async () => {
  const { capture, rest } = ctx;
  await rest('a', 'POST', 'merchant_categories', { merchant_key: 'warung sate', category: 'entertainment' });
  const r = await capture(TOKEN_A, { text: 'haloblu\nTotal\nRp 15.000\nWarung Sate\n10 Des 2026 12:00 WIB\nNo. Ref blu 1111 2222 3333' });
  assert.match(r.text, /^Tersimpan: Rp 15\.000 · Warung Sate · Blu/);
  const row = (await rest('a', 'GET', 'transactions?select=category&reference_number=eq.111122223333')).data[0];
  assert.equal(row.category, 'entertainment');
});

test('user with no accounts gets a helpful message', async () => {
  const { rest, capture } = ctx;
  await rest('b', 'DELETE', `transactions?account_id=eq.${ids.cashB}`);
  await rest('b', 'DELETE', `accounts?id=eq.${ids.cashB}`);
  const r = await capture(TOKEN_B, { text: 'kopi 10rb', source: 'voice' });
  assert.equal(r.text, 'Belum ada akun. Buka Catat dan tambahkan akun dulu.');
});

test('the generated index.ts is the bundle (no imports) and boots with Deno.serve', async () => {
  const src = readFileSync(ROOT + 'supabase/functions/capture/index.ts', 'utf8');
  assert.ok(!/^\s*import\s/m.test(src));
  assert.ok(!/^\s*export\s/m.test(src));
  let handler = null;
  const env = { SUPABASE_URL: ctx.gw.base, SUPABASE_SERVICE_ROLE_KEY: undefined,
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: (await import('./helpers.mjs')).SERVICE_KEY }) };
  globalThis.Deno = { serve: (fn) => { handler = fn; }, env: { get: (k) => env[k] } };
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync(ROOT + 'tests/.build', { recursive: true });
  writeFileSync(ROOT + 'tests/.build/index-as-module.mjs', src);
  await import(ROOT + 'tests/.build/index-as-module.mjs?' + Date.now());
  assert.equal(typeof handler, 'function');
  const res = await handler(new Request('http://x/capture', {
    method: 'POST', headers: { 'x-catat-token': TOKEN_A, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'parkir 5rb', source: 'voice' }) }));
  assert.equal(await res.text(), 'Tersimpan: Rp 5.000 · Parkir · Cash');
  delete globalThis.Deno;
});
