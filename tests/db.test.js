// Schema, RLS and RPC tests on real Postgres 16 (supabase/schema.sql + tests/local/supabase_stub.sql).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, sha256Hex } from './helpers.mjs';

let ctx;
before(async () => { ctx = await setup(); });
after(async () => { await ctx.gw.close(); });

const tx = (over) => ({ date: '2026-12-11T04:00:00Z', amount: 10000, type: 'expense', category: 'food', note: 'kopi', dest_account_id: null, ...over });

test('accounts: insert defaults user_id from the JWT; other users cannot see or touch them', async () => {
  const { rest, users } = ctx;
  const a = await rest('a', 'POST', 'accounts', { name: 'Cash', type: 'cash', initial_balance: 50000 });
  assert.equal(a.status, 201);
  assert.equal(a.data[0].user_id, users.a.id);
  const id = a.data[0].id;

  const seenByB = await rest('b', 'GET', 'accounts?select=*');
  assert.deepEqual(seenByB.data, []);
  const patchByB = await rest('b', 'PATCH', `accounts?id=eq.${id}`, { name: 'hacked' });
  assert.deepEqual(patchByB.data, []);
  const delByB = await rest('b', 'DELETE', `accounts?id=eq.${id}`);
  assert.deepEqual(delByB.data, []);
  const still = await rest('a', 'GET', `accounts?id=eq.${id}&select=name`);
  assert.equal(still.data[0].name, 'Cash');

  // B cannot create rows owned by A.
  const spoof = await rest('b', 'POST', 'accounts', { name: 'X', type: 'bank', user_id: users.a.id });
  assert.equal(spoof.status, 403);
});

test('anon key alone cannot read or write anything', async () => {
  const r = await ctx.rest('anon', 'GET', 'accounts?select=*');
  assert.equal(r.status, 403);
  const w = await ctx.rest('anon', 'POST', 'accounts', { name: 'X', type: 'bank' });
  assert.equal(w.status, 403);
  const b = await ctx.rest('anon', 'POST', 'rpc/account_balances', {});
  assert.equal(b.status, 403);
});

test('transactions: constraints, cross-user account references, duplicates', async () => {
  const { rest } = ctx;
  const [cashA, bluA] = (await rest('a', 'POST', 'accounts', [
    { name: 'Dompet', type: 'cash', sort_order: 0 }, { name: 'blu', type: 'bank', sort_order: 1 }])).data;
  const [bcaB] = (await rest('b', 'POST', 'accounts', [{ name: 'BCA', type: 'bank' }])).data;

  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: cashA.id }))).status, 201);
  // invalid shapes
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: cashA.id, amount: 0 }))).status, 400);
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: cashA.id, category: null }))).status, 400);
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: cashA.id, type: 'transfer', category: null }))).status, 400);
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: cashA.id, type: 'transfer', category: null, dest_account_id: cashA.id }))).status, 400);
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: cashA.id, type: 'income', category: 'food' }))).status, 400);
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: cashA.id, note: 'x'.repeat(201) }))).status, 400);
  // A cannot book on B's account, not even as transfer destination
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: bcaB.id }))).status, 409);
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: cashA.id, type: 'transfer', category: null, dest_account_id: bcaB.id }))).status, 409);
  // duplicate reference numbers per user
  assert.equal((await rest('a', 'POST', 'transactions', tx({ account_id: bluA.id, reference_number: 'AAAAAAGIS6JM' }))).status, 201);
  const dup = await rest('a', 'POST', 'transactions', tx({ account_id: bluA.id, reference_number: 'AAAAAAGIS6JM' }));
  assert.equal(dup.status, 409);
  assert.equal(dup.data.code, '23505');
  assert.equal((await rest('b', 'POST', 'transactions', tx({ account_id: bcaB.id, reference_number: 'AAAAAAGIS6JM' }))).status, 201);
  // B sees only own transactions
  const bTx = await rest('b', 'GET', 'transactions?select=id');
  assert.equal(bTx.data.length, 1);
});

test('account_balances: initial + income − expense ± transfers, per user', async () => {
  const { rest } = ctx;
  const [c, bank] = (await rest('b', 'POST', 'accounts', [
    { name: 'Cash', type: 'cash', initial_balance: 100000 }, { name: 'Mandiri', type: 'bank', initial_balance: 1000000 }])).data;
  const mixed = await rest('b', 'POST', 'transactions', [{ ...tx({ account_id: c.id }), extra: 1 }, tx({ account_id: c.id })]);
  assert.equal(mixed.status, 400); // PostgREST requires identical keys in bulk inserts
  const ins = await rest('b', 'POST', 'transactions', [
    tx({ account_id: c.id, amount: 25000 }),
    tx({ account_id: bank.id, type: 'income', category: null, amount: 500000 }),
    tx({ account_id: bank.id, type: 'transfer', category: null, dest_account_id: c.id, amount: 200000 }),
  ]);
  assert.equal(ins.status, 201);
  const bal = Object.fromEntries((await rest('b', 'POST', 'rpc/account_balances', {})).data.map((r) => [r.account_id, r.balance]));
  assert.equal(bal[c.id], 100000 - 25000 + 200000);
  assert.equal(bal[bank.id], 1000000 + 500000 - 200000);
  const balA = (await rest('a', 'POST', 'rpc/account_balances', {})).data;
  assert.ok(balA.every((r) => r.account_id !== c.id && r.account_id !== bank.id));
  assert.equal(typeof balA[0].balance, 'number');
});

test('used accounts cannot be deleted; unused can', async () => {
  const { rest } = ctx;
  const [used, unused] = (await rest('a', 'POST', 'accounts', [{ name: 'Jago', type: 'bank' }, { name: 'OVO', type: 'ewallet' }])).data;
  await rest('a', 'POST', 'transactions', tx({ account_id: used.id }));
  const del = await rest('a', 'DELETE', `accounts?id=eq.${used.id}`);
  assert.equal(del.status, 409);
  assert.equal(del.data.code, '23503');
  const ok = await rest('a', 'DELETE', `accounts?id=eq.${unused.id}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.length, 1);
});

test('updated_at changes on update; filters, order and limit work', async () => {
  const { rest } = ctx;
  const [acc] = (await rest('a', 'POST', 'accounts', [{ name: 'GoPay', type: 'ewallet' }])).data;
  const [t] = (await rest('a', 'POST', 'transactions', tx({ account_id: acc.id, date: '2026-01-05T00:00:00Z' }))).data;
  await new Promise((r) => setTimeout(r, 20));
  const [u] = (await rest('a', 'PATCH', `transactions?id=eq.${t.id}`, { note: 'baru' })).data;
  assert.ok(new Date(u.updated_at) > new Date(t.updated_at));
  const ranged = await rest('a', 'GET', 'transactions?select=id,date&date=gte.2026-01-01T00:00:00Z&date=lt.2026-02-01T00:00:00Z&order=date.desc&limit=5');
  assert.deepEqual(ranged.data.map((r) => r.id), [t.id]);
  assert.match(u.date, /^2026-01-05T00:00:00\+00:00$/); // PostgREST timestamp format
});

test('capture tokens and learned categories', async () => {
  const { rest, users } = ctx;
  const hash = await sha256Hex('x'.repeat(32));
  assert.equal((await rest('a', 'POST', 'capture_tokens', { token_hash: 'nothex' })).status, 400);
  assert.equal((await rest('a', 'POST', 'capture_tokens', { token_hash: hash })).status, 201);
  // replacing the token: upsert on user_id
  const hash2 = await sha256Hex('y'.repeat(32));
  const up = await rest('a', 'POST', 'capture_tokens?on_conflict=user_id', { user_id: users.a.id, token_hash: hash2 },
    'return=representation,resolution=merge-duplicates');
  assert.equal(up.status, 201);
  assert.equal((await rest('a', 'GET', 'capture_tokens?select=token_hash')).data[0].token_hash, hash2);
  assert.deepEqual((await rest('b', 'GET', 'capture_tokens?select=*')).data, []);

  const m1 = await rest('a', 'POST', 'merchant_categories?on_conflict=user_id,merchant_key',
    { merchant_key: 'shaynala laundry', category: 'others' }, 'return=representation,resolution=merge-duplicates');
  assert.equal(m1.status, 201);
  await rest('a', 'POST', 'merchant_categories?on_conflict=user_id,merchant_key',
    { merchant_key: 'shaynala laundry', category: 'entertainment' }, 'return=representation,resolution=merge-duplicates');
  const rows = (await rest('a', 'GET', 'merchant_categories?select=*')).data;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].category, 'entertainment');
});
