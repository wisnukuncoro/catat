// Local cache (last 30 days) + offline outbox + sync with Supabase.
import { api, LS, ApiError } from './api.js';
import { draftToRow, merchantKey } from './parser.js';

export const CACHE_DAYS = 30;

export function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
export function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
/** Oldest day kept on the phone: start of the day 30 days ago (local time). */
export function cacheStart(now = new Date()) {
  return addDays(startOfDay(now), -CACHE_DAYS);
}

const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

/** Balance change caused by one transaction: { accountId: delta }. */
export function effect(tx) {
  if (!tx) return {};
  if (tx.type === 'income') return { [tx.account_id]: tx.amount };
  if (tx.type === 'expense') return { [tx.account_id]: -tx.amount };
  if (tx.type === 'transfer') return { [tx.account_id]: -tx.amount, [tx.dest_account_id]: tx.amount };
  return {};
}

export function summarize(rows) {
  const out = { expense: 0, income: 0, count: 0, byCategory: { food: 0, transport: 0, entertainment: 0, others: 0 } };
  for (const t of rows) {
    out.count += 1;
    if (t.type === 'expense') {
      out.expense += t.amount;
      out.byCategory[t.category || 'others'] += t.amount;
    } else if (t.type === 'income') {
      out.income += t.amount;
    }
  }
  return out;
}

const byDateDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.created_at || '') < (b.created_at || '') ? 1 : -1);
const time = (iso) => new Date(iso).getTime();

const listeners = new Set();
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
let emitQueued = false;
function emit() {
  if (emitQueued) return;
  emitQueued = true;
  queueMicrotask(() => {
    emitQueued = false;
    for (const fn of [...listeners]) fn();
  });
}

export const store = {
  userId: null,
  accounts: [],
  balances: {},
  txs: [],          // transactions with date >= cacheStart(), newest first
  learned: {},
  inbox: [],
  syncedAt: null,
  outbox: [],
  status: 'idle',   // idle | syncing | offline | error
  lastError: '',
  ranges: new Map(), // "start|end" → { rows, loading, error }
  loaded: false,

  // ------------------------------------------------------------ persistence

  init(userId) {
    this.userId = userId;
    const c = LS.get('cache.' + userId) || {};
    this.accounts = c.accounts || [];
    this.balances = c.balances || {};
    this.txs = c.txs || [];
    this.learned = c.learned || {};
    this.inbox = c.inbox || [];
    this.syncedAt = c.syncedAt || null;
    this.outbox = LS.get('outbox.' + userId) || [];
    this.ranges.clear();
    this.loaded = !!c.syncedAt;
    this.prune();
    emit();
  },

  persist() {
    if (!this.userId) return;
    LS.set('cache.' + this.userId, {
      accounts: this.accounts, balances: this.balances, txs: this.txs, learned: this.learned,
      inbox: this.inbox, syncedAt: this.syncedAt,
    });
    LS.set('outbox.' + this.userId, this.outbox);
  },

  clear() {
    if (this.userId) {
      LS.remove('cache.' + this.userId);
      LS.remove('outbox.' + this.userId);
    }
    Object.assign(this, { userId: null, accounts: [], balances: {}, txs: [], learned: {}, inbox: [], syncedAt: null,
      outbox: [], status: 'idle', lastError: '', loaded: false });
    this.ranges.clear();
  },

  /** Drop cached transactions older than the 30-day window. */
  prune() {
    const start = cacheStart().getTime();
    this.txs = this.txs.filter((t) => time(t.date) >= start).sort(byDateDesc);
  },

  // ------------------------------------------------------------ lookups

  account(id) { return this.accounts.find((a) => a.id === id) || null; },
  get cash() { return this.accounts.find((a) => a.type === 'cash') || null; },
  get totalBalance() { return this.accounts.reduce((s, a) => s + (this.balances[a.id] ?? a.initial_balance ?? 0), 0); },
  balance(id) {
    const a = this.account(id);
    return this.balances[id] ?? (a ? a.initial_balance : 0);
  },
  parsingContext() {
    return {
      accounts: this.accounts.map((a) => ({ id: a.id, name: a.name, type: a.type })),
      learned: this.learned,
      now: new Date(),
      tzOffsetMinutes: -new Date().getTimezoneOffset(),
    };
  },
  findTx(id) {
    const local = this.txs.find((t) => t.id === id);
    if (local) return local;
    for (const r of this.ranges.values()) {
      const hit = r.rows && r.rows.find((t) => t.id === id);
      if (hit) return hit;
    }
    return null;
  },
  get pendingCount() { return this.outbox.length; },

  /**
   * Transactions with start <= date < end. Served from the cache when the range is inside the
   * 30-day window; otherwise fetched once from Supabase (returns { loading: true } meanwhile).
   */
  range(start, end) {
    const s = start.getTime();
    const e = end.getTime();
    if (s >= cacheStart().getTime()) {
      return { rows: this.txs.filter((t) => time(t.date) >= s && time(t.date) < e), loading: false, error: '' };
    }
    const key = `${s}|${e}`;
    const hit = this.ranges.get(key);
    if (hit && !(hit.error && Date.now() - hit.errorAt > 10000)) return hit;
    const entry = { rows: null, loading: true, error: '', errorAt: 0, start: s, end: e };
    this.ranges.set(key, entry);
    this.fetchRange(start, end)
      .then((rows) => { entry.rows = rows; })
      .catch((err) => { entry.error = err.message; entry.errorAt = Date.now(); entry.rows = null; })
      .finally(() => {
        entry.loading = false;
        emit();
      });
    return entry;
  },

  async fetchRange(start, end) {
    const rows = await api.select(`transactions?select=*&date=gte.${start.toISOString()}&date=lt.${end.toISOString()}&order=date.desc,created_at.desc&limit=5000`);
    return rows;
  },

  // ------------------------------------------------------------ writes (optimistic + outbox)

  applyEffect(tx, sign) {
    for (const [acc, delta] of Object.entries(effect(tx))) {
      const base = this.balances[acc] ?? (this.account(acc) ? this.account(acc).initial_balance : 0);
      this.balances[acc] = base + sign * delta;
    }
  },

  placeLocal(row) {
    this.txs = this.txs.filter((t) => t.id !== row.id);
    if (time(row.date) >= cacheStart().getTime()) {
      this.txs.push(row);
      this.txs.sort(byDateDesc);
    }
    const t = time(row.date);
    for (const r of this.ranges.values()) {
      if (!r.rows) continue;
      r.rows = r.rows.filter((x) => x.id !== row.id);
      if (t >= r.start && t < r.end) {
        r.rows.push(row);
        r.rows.sort(byDateDesc);
      }
    }
  },

  queue(op) {
    this.outbox.push({ ...op, at: Date.now() });
    this.persist();
    emit();
    this.flushSoon();
  },

  addTransaction(draft) {
    const now = new Date().toISOString();
    const row = { id: uuid(), ...draftToRow(draft), created_at: now, updated_at: now };
    this.placeLocal(row);
    this.applyEffect(row, +1);
    this.queue({ op: 'insert', table: 'transactions', row: { id: row.id, ...draftToRow(draft) } });
    this.rememberCategory(draft);
    return row;
  },

  updateTransaction(id, draft) {
    const old = this.findTx(id);
    const patch = draftToRow(draft);
    const row = { ...(old || {}), id, ...patch, updated_at: new Date().toISOString() };
    if (old) this.applyEffect(old, -1);
    this.applyEffect(row, +1);
    this.placeLocal(row);
    this.queue({ op: 'update', table: 'transactions', filter: `id=eq.${id}`, patch });
    this.rememberCategory(draft);
    return row;
  },

  deleteTransaction(id) {
    const old = this.findTx(id);
    if (old) this.applyEffect(old, -1);
    this.txs = this.txs.filter((t) => t.id !== id);
    for (const r of this.ranges.values()) if (r.rows) r.rows = r.rows.filter((t) => t.id !== id);
    this.queue({ op: 'delete', table: 'transactions', filter: `id=eq.${id}` });
  },

  /** Remember "merchant → category" when the user picked a different category than guessed. */
  rememberCategory(draft) {
    if (draft.type !== 'expense' || !draft.category || !draft.guessed_category) return;
    if (draft.category === draft.guessed_category) return;
    const key = merchantKey(draft.note);
    if (!key || this.learned[key] === draft.category) return;
    this.learned[key] = draft.category;
    this.queue({ op: 'upsert', table: 'merchant_categories', onConflict: 'user_id,merchant_key',
      row: { user_id: this.userId, merchant_key: key, category: draft.category } });
  },

  forgetCategory(key) {
    delete this.learned[key];
    this.queue({ op: 'delete', table: 'merchant_categories', filter: `merchant_key=eq.${encodeURIComponent(key)}` });
  },

  resolveInbox(id, draft) {
    this.inbox = this.inbox.filter((i) => i.id !== id);
    const row = this.addTransaction(draft);
    this.queue({ op: 'delete', table: 'inbox', filter: `id=eq.${id}` });
    return row;
  },

  discardInbox(id) {
    this.inbox = this.inbox.filter((i) => i.id !== id);
    this.queue({ op: 'delete', table: 'inbox', filter: `id=eq.${id}` });
  },

  /** Possible duplicate: same reference number already recorded (cache first, then server). */
  async duplicateOf(referenceNumber, excludeId = null) {
    if (!referenceNumber) return null;
    const local = this.txs.find((t) => t.reference_number === referenceNumber && t.id !== excludeId);
    if (local) return local;
    try {
      const rows = await api.select(`transactions?select=id,date,amount,note&reference_number=eq.${encodeURIComponent(referenceNumber)}&limit=1`);
      return rows.find((r) => r.id !== excludeId) || null;
    } catch {
      return null;
    }
  },

  // ------------------------------------------------------------ accounts (online only)

  async saveAccount(account) {
    const row = {
      name: account.name.trim(), type: account.type, initial_balance: Math.round(account.initial_balance || 0),
      sort_order: account.sort_order ?? this.accounts.length,
    };
    if (account.id) await api.update('accounts', `id=eq.${account.id}`, row);
    else await api.insert('accounts', [row]);
    await this.sync({ force: true });
  },

  async addAccounts(list) {
    const rows = list.map((a, i) => ({ name: a.name.trim(), type: a.type, initial_balance: Math.round(a.initial_balance || 0),
      sort_order: this.accounts.length + i }));
    await api.insert('accounts', rows);
    await this.sync({ force: true });
  },

  async deleteAccount(id) {
    await api.remove('accounts', `id=eq.${id}`);
    await this.sync({ force: true });
  },

  // ------------------------------------------------------------ sync

  _flushTimer: null,
  flushSoon() {
    clearTimeout(this._flushTimer);
    this._flushTimer = setTimeout(() => { this.sync().catch(() => {}); }, 30);
  },

  async flush() {
    while (this.outbox.length) {
      const op = this.outbox[0];
      try {
        if (op.op === 'insert') {
          await api.request('POST', `${op.table}?on_conflict=id`, { body: [op.row], prefer: 'return=minimal,resolution=ignore-duplicates' });
        } else if (op.op === 'upsert') {
          await api.insert(op.table, [op.row], { upsert: op.onConflict });
        } else if (op.op === 'update') {
          await api.update(op.table, op.filter, op.patch);
        } else if (op.op === 'delete') {
          await api.remove(op.table, op.filter);
        }
        this.outbox.shift();
        this.persist();
      } catch (err) {
        const retryable = err.network || err.status === 401 || err.status === 408 || err.status === 429 || err.status >= 500;
        if (retryable) throw err;
        // The server refused this change (e.g. duplicate receipt): drop it; the next fetch restores the truth.
        this.outbox.shift();
        this.persist();
        this.lastError = err.message;
        if (this.onRejected) this.onRejected(err, op);
      }
    }
  },

  _syncing: null,
  async sync({ force = false } = {}) {
    if (!api.signedIn) return;
    if (this._syncing) {
      if (!force) return this._syncing;
      await this._syncing.catch(() => {});
    }
    this._syncing = (async () => {
      this.status = 'syncing';
      emit();
      try {
        await this.flush();
        const start = cacheStart().toISOString();
        const [accounts, balances, txs, learned, inbox] = await Promise.all([
          api.select('accounts?select=*&order=sort_order.asc,created_at.asc'),
          api.rpc('account_balances'),
          api.select(`transactions?select=*&date=gte.${start}&order=date.desc,created_at.desc&limit=5000`),
          api.select('merchant_categories?select=merchant_key,category'),
          api.select('inbox?select=*&order=created_at.desc&limit=50'),
        ]);
        if (this.outbox.length) { // a change was made while fetching; the next sync picks it up
          this.status = 'idle';
          return;
        }
        this.accounts = accounts;
        this.balances = Object.fromEntries(balances.map((b) => [b.account_id, b.balance]));
        this.txs = txs;
        this.learned = Object.fromEntries(learned.map((l) => [l.merchant_key, l.category]));
        this.inbox = inbox;
        this.syncedAt = new Date().toISOString();
        this.loaded = true;
        this.ranges.clear();
        this.prune();
        this.persist();
        this.status = 'idle';
        this.lastError = '';
      } catch (err) {
        this.status = err.network ? 'offline' : 'error';
        if (!err.network) this.lastError = err.message;
        if (err.status === 401 && !api.signedIn && this.onSignedOut) this.onSignedOut();
        if (!(err instanceof ApiError)) console.error(err);
      } finally {
        emit();
      }
    })();
    try {
      await this._syncing;
    } finally {
      this._syncing = null;
    }
    if (this.outbox.length && this.status === 'idle') this.flushSoon();
  },
};
