// Catat parser — turns spoken/typed sentences and receipt OCR text into a transaction draft.
// Pure ES module with no dependencies: used by the web app and by the Supabase Edge Function.
//
// Context: { accounts: [{id, name, type}], learned: {merchantKey: category}, now: Date, tzOffsetMinutes: 420 }
// Result:  { amount, type, accountId, destAccountId, category, note, merchant, date, referenceNumber,
//            institution, uncertain: string[] }   (uncertain ⊂ amount|account|destination|category|note|date)

export const CATEGORIES = ['food', 'transport', 'entertainment', 'others'];
export const TYPES = ['expense', 'income', 'transfer'];

// ---------------------------------------------------------------- text helpers

export function normalize(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9&\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}

const isWordChar = (c) => c !== undefined && /[a-z0-9]/i.test(c);

/** Whole-word (or whole-phrase) containment on lowercased text. */
export function containsWord(haystack, needle) {
  if (!needle) return false;
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i < 0) return false;
    if (!isWordChar(haystack[i - 1]) && !isWordChar(haystack[i + needle.length])) return true;
    from = i + 1;
  }
}

export const containsAny = (haystack, needles) => needles.some((n) => containsWord(haystack, n));

const capitalizeFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "SPBU 34.42120 CIAGEL-HO" → "spbu ciagel ho" (key for learned merchant → category). */
export function merchantKey(text) {
  if (!text) return null;
  const k = String(text).toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return k || null;
}

// ---------------------------------------------------------------- dictionaries

export const CATEGORY_KEYWORDS = {
  food: [
    'kopi', 'coffee', 'cafe', 'kafe', 'resto', 'restoran', 'restaurant', 'warung', 'warteg', 'bakso', 'mie',
    'mi ayam', 'nasi', 'makan', 'makanan', 'minum', 'minuman', 'lunch', 'dinner', 'breakfast', 'sarapan',
    'makan siang', 'makan malam', 'gofood', 'go food', 'grabfood', 'grab food', 'shopeefood', 'shopee food',
    'snack', 'jajan', 'juice', 'jus', 'teh', 'tea', 'boba', 'starbucks', 'janji jiwa', 'kenangan', 'mcd',
    'mcdonald', 'mcdonalds', 'kfc', 'burger', 'pizza', 'sate', 'soto', 'ayam', 'roti', 'bakery', 'martabak',
    'gorengan', 'depot', 'rumah makan', 'food', 'drink', 'seblak', 'padang', 'geprek', 'pecel', 'bubur',
    'kantin', 'chatime', 'hokben', 'solaria', 'richeese', 'es teh', 'kue', 'cake', 'dessert', 'groceries',
  ],
  transport: [
    'gojek', 'goride', 'go ride', 'gocar', 'go car', 'grab', 'grabbike', 'grabcar', 'grab ride', 'maxim',
    'uber', 'taxi', 'taksi', 'bluebird', 'ojek', 'ojol', 'krl', 'commuter', 'mrt', 'lrt', 'transjakarta',
    'busway', 'bus', 'kereta', 'parkir', 'parking', 'tol', 'toll', 'etoll', 'e-toll', 'spbu', 'pertamina',
    'shell', 'bensin', 'pertalite', 'pertamax', 'bbm', 'fuel', 'gas', 'bengkel', 'servis motor',
    'service motor', 'motor', 'ganti oli', 'pesawat', 'flight', 'ride', 'transport', 'transportasi', 'angkot',
  ],
  entertainment: [
    'bioskop', 'cinema', 'movie', 'movies', 'film', 'nonton', 'xxi', 'cgv', 'cinepolis', 'netflix', 'spotify',
    'youtube premium', 'disney', 'vidio', 'game', 'games', 'gaming', 'steam', 'playstation', 'nintendo',
    'konser', 'concert', 'karaoke', 'bowling', 'timezone', 'hiburan', 'entertainment', 'mobile legends',
  ],
};

/** Category of the longest matching keyword, or null. */
export function guessCategory(text) {
  const norm = normalize(text);
  let best = null;
  let bestLen = 0;
  for (const cat of ['food', 'transport', 'entertainment']) {
    for (const kw of CATEGORY_KEYWORDS[cat]) {
      if (kw.length > bestLen && containsWord(norm, kw)) {
        best = cat;
        bestLen = kw.length;
      }
    }
  }
  return best;
}

export const INSTITUTIONS = [
  ['cash', ['cash', 'tunai', 'kas', 'dompet', 'uang tunai']],
  ['bca', ['bca', 'mbca', 'm-bca', 'klikbca', 'mybca']],
  ['mandiri', ['mandiri', 'livin']],
  ['bri', ['bri', 'brimo']],
  ['bni', ['bni', 'wondr']],
  ['jago', ['jago', 'bank jago']],
  ['seabank', ['seabank', 'sea bank']],
  ['blu', ['blu', 'haloblu']],
  ['gopay', ['gopay', 'go pay', 'go-pay']],
  ['ovo', ['ovo']],
  ['dana', ['dana']],
  ['shopeepay', ['shopeepay', 'shopee pay', 'spay']],
  ['jenius', ['jenius']],
  ['cimb', ['cimb', 'octo']],
  ['permata', ['permata']],
  ['bsi', ['bsi']],
  ['linkaja', ['linkaja', 'link aja']],
];
const aliasList = (key) => (INSTITUTIONS.find(([k]) => k === key) || [null, []])[1];

// Phrases a bank/e-wallet prints on its OWN receipts; checked first so the recipient's bank doesn't win.
// "dana" is deliberately absent ("dana masuk" is a common phrase).
const RECEIPT_SIGNATURES = [
  ['blu', ['no ref blu', 'haloblu', 'blu by bca', 'bca digital']],
  ['bca', ['m-bca', 'mybca', 'bca mobile', 'klikbca']],
  ['mandiri', ['livin', 'livin by mandiri']],
  ['bri', ['brimo']],
  ['bni', ['wondr', 'bni mobile']],
  ['jago', ['bank jago']],
  ['seabank', ['seabank']],
  ['gopay', ['gopay']],
  ['ovo', ['ovo']],
  ['shopeepay', ['shopeepay']],
  ['jenius', ['jenius']],
];

export const ONBOARDING_SUGGESTIONS = [
  ['BCA', 'bank'], ['Mandiri', 'bank'], ['BRI', 'bank'], ['BNI', 'bank'], ['Jago', 'bank'], ['SeaBank', 'bank'],
  ['blu', 'bank'], ['GoPay', 'ewallet'], ['OVO', 'ewallet'], ['DANA', 'ewallet'], ['ShopeePay', 'ewallet'],
];

export function institutionKey(account) {
  if (account.type === 'cash') return 'cash';
  const n = normalize(account.name);
  for (const [key, aliases] of INSTITUTIONS) {
    if (key !== 'cash' && aliases.some((a) => containsWord(n, a))) return key;
  }
  return null;
}

const cashAccount = (ctx) => ctx.accounts.find((a) => a.type === 'cash') || null;

// ---------------------------------------------------------------- amounts

const NUMERIC_TOKEN = /^\d[\d.,]*$/;
export const isNumericToken = (s) => NUMERIC_TOKEN.test(s);

/** "25.000"→25000, "1,5"→1.5, "25.000,00"→25000, "25,000.00"→25000, "55.000.00"→55000, "6000.00"→6000 */
export function parseNumericLiteral(raw) {
  let s = String(raw).replace(/ /g, '');
  if (!isNumericToken(s)) return null;
  s = s.replace(/[.,]+$/, '');
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  if (hasDot && hasComma) {
    const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    s = s.split(thou).join('');
    const i = s.lastIndexOf(dec);
    return Number(s.slice(0, i).split(dec).join('') + '.' + s.slice(i + 1));
  }
  if (hasDot || hasComma) {
    const parts = s.split(hasDot ? '.' : ',');
    if (parts.length > 2) {
      const last = parts[parts.length - 1];
      if (last.length === 2 && parts.slice(1, -1).every((p) => p.length === 3)) {
        return Number(parts.slice(0, -1).join('') + '.' + last);
      }
      return Number(parts.join(''));
    }
    const [intPart, frac] = parts;
    if (frac.length === 3) return Number(intPart + frac);
    return frac ? Number(intPart + '.' + frac) : Number(intPart);
  }
  return Number(s);
}

const UNITS = {
  nol: 0, kosong: 0, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9,
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const EXPANSIONS = {
  seratus: ['satu', 'ratus'], seribu: ['satu', 'ribu'], sejuta: ['satu', 'juta'], sepuluh: ['satu', 'puluh'],
  sebelas: ['satu', 'belas'], semiliar: ['satu', 'miliar'],
};
const MULTIPLIERS = {
  ribu: 1e3, rebu: 1e3, rb: 1e3, rbu: 1e3, k: 1e3, thousand: 1e3, thousands: 1e3,
  juta: 1e6, jt: 1e6, jta: 1e6, million: 1e6, millions: 1e6, mio: 1e6,
  miliar: 1e9, milyar: 1e9, billion: 1e9,
};
const ABBREVIATED = new Set(['rb', 'rbu', 'k', 'jt', 'jta', 'mio']);
const SCALES = new Set(['puluh', 'ratus', 'belas', 'hundred']);
const HALVES = new Set(['setengah', 'half']);
const DECIMAL_WORDS = new Set(['koma', 'point']);
const CURRENCY_WORDS = new Set(['rp', 'idr', 'rupiah']);
const has = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

/** Lowercases, splits "5rb"→["5","rb"], "rp25.000"→["rp","25.000"], expands "se-" words. */
export function tokenize(text) {
  const t = String(text)
    .toLowerCase()
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/[^a-z0-9.,\-\s]/g, ' ');
  const out = [];
  for (let tok of t.split(/\s+/)) {
    tok = isNumericToken(tok) ? tok.replace(/[.,]+$/, '') : tok.replace(/^[.,-]+|[.,-]+$/g, '');
    if (!tok) continue;
    if (has(EXPANSIONS, tok)) out.push(...EXPANSIONS[tok]);
    else out.push(tok);
  }
  return out;
}

function tokenKind(tokens, i, inPhrase) {
  const tok = tokens[i];
  const next = tokens[i + 1];
  if (isNumericToken(tok)) return 'number';
  if (has(UNITS, tok)) return 'unit';
  if (HALVES.has(tok)) return 'half';
  if ((tok === 'a' || tok === 'an') && next !== undefined &&
      ((has(MULTIPLIERS, next) && !ABBREVIATED.has(next)) || next === 'hundred')) return 'article';
  if (!inPhrase) return null; // multipliers/scales never start a phrase
  if (has(MULTIPLIERS, tok)) return 'multiplier';
  if (SCALES.has(tok)) return 'scale';
  if (next !== undefined && (has(UNITS, next) || isNumericToken(next))) {
    if (DECIMAL_WORDS.has(tok)) return 'decimal';
    if (tok === 'dan' || tok === 'and') return 'connector';
  }
  return null;
}

function evaluate(tokens) {
  let total = 0, current = 0, last = 0, lastMultiplier = 0;
  let pendingDecimal = false, hasMultiplier = false, prevNumeric = false;
  for (const tok of tokens) {
    if (isNumericToken(tok)) {
      const v = parseNumericLiteral(tok);
      if (v !== null && !Number.isNaN(v)) {
        if (prevNumeric && /^\d{3}$/.test(tok)) { current = current * 1000 + v; last = v; } // "25 000"
        else if (pendingDecimal) { current += v / 10 ** tok.length; pendingDecimal = false; }
        else { current += v; last = v; }
        prevNumeric = true;
        continue;
      }
    }
    prevNumeric = false;
    if (has(UNITS, tok)) {
      const v = UNITS[tok];
      if (pendingDecimal) { current += v / 10; pendingDecimal = false; } else { current += v; last = v; }
    } else if (tok === 'a' || tok === 'an') {
      if (current === 0) { current = 1; last = 1; }
    } else if (HALVES.has(tok)) {
      current += 0.5; last = 0.5;
    } else if (tok === 'belas') {
      current = current - last + (last + 10); last += 10;
    } else if (tok === 'puluh') {
      current = current - last + last * 10; last *= 10;
    } else if (tok === 'ratus' || tok === 'hundred') {
      const base = last === 0 ? 1 : last;
      current = current - last + base * 100; last = base * 100;
    } else if (DECIMAL_WORDS.has(tok)) {
      pendingDecimal = true;
    } else if (has(MULTIPLIERS, tok)) {
      const m = MULTIPLIERS[tok];
      if (current === 0) current = 1;
      total += current * m;
      current = 0; last = 0; lastMultiplier = m; hasMultiplier = true;
    }
  }
  if (current > 0 && lastMultiplier >= 1e6 && current < 1000) current *= 1000; // "sejuta dua ratus"
  return { value: total + current, hasMultiplier };
}

function phraseScore(p) {
  if (p.hasMultiplier || p.hasCurrency) return 2;
  return p.value >= 1000 ? 1 : 0;
}

export function amountPhrases(tokens) {
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    if (tokenKind(tokens, i, false) === null) { i += 1; continue; }
    let j = i;
    while (j < tokens.length && tokenKind(tokens, j, j > i) !== null) j += 1;
    const { value, hasMultiplier } = evaluate(tokens.slice(i, j));
    const hasCurrency = (i > 0 && CURRENCY_WORDS.has(tokens[i - 1])) || (j < tokens.length && CURRENCY_WORDS.has(tokens[j]));
    const p = { start: i, end: j, value, hasMultiplier, hasCurrency };
    p.score = phraseScore(p);
    out.push(p);
    i = j;
  }
  return out;
}

export function bestAmount(tokens) {
  let best = null;
  for (const p of amountPhrases(tokens)) {
    if (!(p.value > 0)) continue;
    if (!best || p.score > best.score || (p.score === best.score && p.value > best.value)) best = p;
  }
  return best;
}

/** Amount in a short free-form string ("lima belas ribu" → 15000), or null. */
export function amountIn(text) {
  const p = bestAmount(tokenize(text));
  return p ? Math.round(p.value) : null;
}

// ---------------------------------------------------------------- result helpers

function newResult() {
  return {
    amount: null, type: 'expense', accountId: null, destAccountId: null, category: null, note: null,
    merchant: null, date: null, referenceNumber: null, institution: null, uncertain: new Set(),
  };
}

function finish(r) {
  return { ...r, uncertain: [...r.uncertain] };
}

const DAY_MS = 86400000;

// ---------------------------------------------------------------- voice / typed sentences

const SOURCE_PREPS = new Set(['dari', 'from']);
const DEST_PREPS = new Set(['ke', 'to', 'into', 'masuk']);
const FILLER = new Set(['pakai', 'pake', 'pakek', 'via', 'dengan', 'with', 'using', 'by', 'lewat', 'dari', 'from',
  'ke', 'to', 'into', 'rp', 'idr', 'rupiah', 'use', 'on', 'buat', 'untuk', 'for']);
const WITHDRAW_KW = ['tarik tunai', 'tarik uang', 'ambil uang', 'tarik', 'withdraw', 'withdrawal', 'ambil di atm', 'atm'];
const TOPUP_KW = ['top up', 'topup', 'isi saldo', 'isi ulang saldo'];
const TRANSFER_KW = ['transfer', 'pindah', 'pindahin', 'move', 'kirim'];
const INCOME_KW = ['gajian', 'gaji', 'terima', 'nerima', 'dapat', 'dapet', 'pemasukan', 'income', 'salary',
  'received', 'receive', 'bonus', 'thr', 'refund', 'cashback', 'dibayar', 'uang masuk', 'transfer masuk', 'jual',
  'sold', 'paid me', 'got paid'];
const YESTERDAY = new Set(['kemarin', 'kemaren', 'yesterday']);

function findMentions(tokens, accounts) {
  const cands = [];
  for (const acc of accounts) {
    const nameToks = tokenize(acc.name);
    if (nameToks.length) cands.push([nameToks, acc]);
    const key = institutionKey(acc);
    if (key) for (const alias of aliasList(key)) cands.push([tokenize(alias), acc]);
  }
  cands.sort((a, b) => b[0].join(' ').length - a[0].join(' ').length);
  const used = new Set();
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (used.has(i)) continue;
    for (const [ctoks, acc] of cands) {
      const len = ctoks.length;
      if (!len || i + len > tokens.length) continue;
      let ok = true;
      for (let k = 0; k < len; k += 1) if (tokens[i + k] !== ctoks[k] || used.has(i + k)) { ok = false; break; }
      if (ok) {
        out.push({ start: i, length: len, account: acc });
        for (let k = 0; k < len; k += 1) used.add(i + k);
        break;
      }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export function parseSentence(text, ctx) {
  const r = newResult();
  r.date = new Date(ctx.now.getTime());
  const tokens = tokenize(text);
  const joined = tokens.join(' ');
  const removed = new Set();

  const phrase = bestAmount(tokens);
  if (phrase) {
    r.amount = Math.round(phrase.value);
    for (let k = phrase.start; k < phrase.end; k += 1) removed.add(k);
    for (const k of [phrase.start - 1, phrase.end]) {
      if (k >= 0 && k < tokens.length && CURRENCY_WORDS.has(tokens[k])) removed.add(k);
    }
    if (phrase.score < 2 && phrase.value < 1000) r.uncertain.add('amount');
  } else {
    r.uncertain.add('amount');
  }

  tokens.forEach((t, i) => {
    if (YESTERDAY.has(t) && !removed.has(i)) {
      r.date = new Date(ctx.now.getTime() - DAY_MS);
      removed.add(i);
    }
  });

  // "tunai" in "tarik tunai" is the action, not the Cash account.
  const mentionTokens = tokens.map((t, i) => (t === 'tunai' && tokens[i - 1] === 'tarik' ? '\u0000' : t));
  const mentions = findMentions(mentionTokens, ctx.accounts).filter((m) => {
    for (let k = m.start; k < m.start + m.length; k += 1) if (removed.has(k)) return false;
    return true;
  });
  const role = (m) => {
    const prev = m.start > 0 ? tokens[m.start - 1] : '';
    if (SOURCE_PREPS.has(prev)) return 'source';
    if (DEST_PREPS.has(prev)) return 'destination';
    return 'use';
  };
  const distinct = [];
  for (const m of mentions) if (!distinct.some((d) => d.account.id === m.account.id)) distinct.push(m);

  const cash = cashAccount(ctx);
  if (containsAny(joined, WITHDRAW_KW)) {
    r.type = 'transfer';
    const source = distinct.find((m) => !cash || m.account.id !== cash.id);
    r.accountId = source ? source.account.id : null;
    r.destAccountId = cash ? cash.id : null;
    if (!source) r.uncertain.add('account');
  } else if (containsAny(joined, TOPUP_KW) && distinct.length) {
    r.type = 'transfer';
    const source = distinct.find((m) => role(m) === 'source');
    const dest = distinct.find((m) => !source || m.account.id !== source.account.id);
    r.accountId = source ? source.account.id : null;
    r.destAccountId = dest ? dest.account.id : null;
    if (!source) r.uncertain.add('account');
    if (!dest) r.uncertain.add('destination');
  } else if (containsAny(joined, TRANSFER_KW) && distinct.length >= 2) {
    r.type = 'transfer';
    const source = distinct.find((m) => role(m) === 'source') || distinct[0];
    const dest = distinct.find((m) => role(m) === 'destination' && m.account.id !== source.account.id) ||
      distinct.find((m) => m.account.id !== source.account.id);
    r.accountId = source.account.id;
    r.destAccountId = dest ? dest.account.id : null;
  } else {
    r.type = containsAny(joined, INCOME_KW) ? 'income' : 'expense';
    r.accountId = distinct.length ? distinct[0].account.id : (cash ? cash.id : null);
    if (!r.accountId) r.uncertain.add('account');
  }

  for (const m of mentions) {
    for (let k = m.start; k < m.start + m.length; k += 1) removed.add(k);
    if (m.start > 0 && FILLER.has(tokens[m.start - 1])) removed.add(m.start - 1);
  }
  const noteToks = tokens.filter((_, i) => !removed.has(i));
  while (noteToks.length && FILLER.has(noteToks[noteToks.length - 1])) noteToks.pop();
  while (noteToks.length && FILLER.has(noteToks[0])) noteToks.shift();
  const note = noteToks.join(' ');
  r.note = note ? capitalizeFirst(note) : null;

  if (r.type === 'expense') {
    const key = merchantKey(r.note);
    if (key && ctx.learned && has(ctx.learned, key)) r.category = ctx.learned[key];
    else {
      const guessed = guessCategory(text);
      r.category = guessed || 'others';
      if (!guessed) r.uncertain.add('category');
    }
  }
  return finish(r);
}

// ---------------------------------------------------------------- receipts (OCR text)

const AMOUNT_LABELS = ['total bayar', 'total pembayaran', 'total transaksi', 'jumlah transfer', 'nominal transfer',
  'total', 'nominal', 'jumlah', 'amount', 'nilai transaksi', 'grand total', 'dibayar'];
const NON_AMOUNT_LABELS = ['biaya', 'admin', 'fee', 'saldo', 'balance', 'diskon', 'discount', 'cashback', 'poin'];
const INCOME_RECEIPT_KW = ['uang masuk', 'dana masuk', 'transfer masuk', 'terima uang', 'received from', 'incoming'];
const RECEIPT_CATEGORY_LABELS = [
  ['food', ['makanan', 'minuman', 'food', 'kuliner']],
  ['transport', ['transportasi', 'transport', 'transportation', 'bensin']],
  ['entertainment', ['hiburan', 'entertainment']],
  ['others', ['shopping', 'belanja', 'tagihan', 'lainnya', 'others', 'kesehatan', 'pendidikan', 'laundry']],
];
const STANDALONE_CATEGORY_LABELS = {
  'makanan&minuman': 'food', transportasi: 'transport', hiburan: 'entertainment', shopping: 'others', belanja: 'others',
};
const LOGO_TOKENS = new Set(['bca', 'bri', 'bni', 'mandiri', 'qris', 'gopay', 'ovo', 'dana']);
const MONTHS = {
  jan: 1, januari: 1, january: 1, feb: 2, februari: 2, february: 2, mar: 3, maret: 3, march: 3, apr: 4,
  april: 4, mei: 5, may: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7, agu: 8, agt: 8, ags: 8,
  agustus: 8, aug: 8, august: 8, sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, november: 11, des: 12, desember: 12, dec: 12, december: 12,
};

const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
// OCR often reads the small "Rp" as "RD", "Ro", "Rv", "Re", "Rb".
const RX = {
  currencyAmount: new RegExp(String.raw`(?:\b(?:rp|idr)\b|\brp(?=\d)|^r[pvoedb]\b)\.?\s*(` + NUM + ')', 'i'),
  bareAmount: new RegExp('^(' + NUM + ')$'),
  thousandsGroup: /[.,]\d{3}/,
  twoDecimals: /[.,]\d{2}$/,
  trailingNumber: new RegExp('(' + NUM + String.raw`)\s*$`),
  embeddedAmount: /(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?)(?!\d)/,
  currencyPrefix: /^(?:rp|idr|r[pvoedb])\b/i,
  lonelyCurrency: /^(r[pvoedb]|idr)\.?$/i,
  statusBarTime: /^\d{1,2}[.:]\d{2}\b/,
  textDate: /(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-]+(\d{4})/,
  numericDate: /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/,
  time: /\b(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\b/,
  referenceLabel: new RegExp(String.raw`\b(no\.?\s*ref(?:erensi)?|nomor\s+referensi|reference(?:\s+(?:no\.?|number))?|` +
    String.raw`ref\.?\s*no\.?|id\s+transaksi|transaction\s+id|no\.?\s*transaksi|kode\s+ref|rrn|no\.?\s*resi)`, 'i'),
  referenceValueToken: /^[A-Z0-9-]+$/,
  referenceNextLine: /^[A-Z0-9][A-Z0-9 -]{5,40}$/,
  groupedReference: /^((?:[A-Z0-9]{4} ){2,4}[A-Z0-9]{2,4})(?=$|\s)/,
  accountNumber: /\d{4}[\s-]?\d{3,}/,
  merchantLabel: /^(merchant|nama merchant|penerima|nama penerima|tujuan|ke|to|recipient|toko|dibayar ke|paid to)\b\s*[:-]?\s*(.*)$/i,
  categoryLabel: /^kategori\s*[:-]?\s*(.+)$/i,
  hasLetters: /[A-Za-z]{2}/,
  dateLike: /\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}/,
  logoLike: /^[^\sA-Za-z]?[A-Za-z0-9]?RIS[,.]?$/i,
  noiseLine: new RegExp('^(transaksi berhasil|pembayaran berhasil|transfer berhasil|berhasil|payment successful|detail|' +
    'tipe transaksi.*|kategori.*|qris|bi-fast|bi fast|punya masalah.*|hubungi.*|qr code standar.*|' +
    'bagikan|share|selesai|done|kembali|total|nominal|jumlah)$', 'i'),
  splitNumber: /(\d)\s*([.,])\s*(\d)/g,
};

/** Smooths OCR quirks: odd dots/commas/spaces and numbers split by spaces ("55. 000 ,00"). */
export function normalizeOCRLine(line) {
  let l = String(line);
  const odd = [[' ', ' '], [' ', ' '], [' ', ' '], [' ', ' '], ['·', '.'], ['‧', '.'],
    ['∙', '.'], ['•', '.'], ['٫', ','], ['，', ','], ['．', '.']];
  for (const [a, b] of odd) l = l.split(a).join(b);
  l = l.replace(RX.splitNumber, '$1$2$3').replace(RX.splitNumber, '$1$2$3');
  return l.trim();
}

export function prepareLines(text) {
  const raw = String(text).split(/\r?\n/).map(normalizeOCRLine).filter(Boolean);
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (RX.lonelyCurrency.test(raw[i]) && i + 1 < raw.length && /^\d/.test(raw[i + 1])) {
      out.push(raw[i] + ' ' + raw[i + 1]); // "Rp" / "135.800,00" on two lines
      i += 1;
    } else {
      out.push(raw[i]);
    }
  }
  return out;
}

function isLabelLine(line, labels) {
  const n = normalize(line);
  return labels.some((l) => n === l || n.startsWith(l + ' '));
}

function moneyInLine(line, requireCurrency) {
  const l = line.trim();
  let m = RX.currencyAmount.exec(l);
  if (m) {
    const v = parseNumericLiteral(m[1]);
    if (v !== null) return { value: v, hasCurrency: true };
  }
  if (requireCurrency) return null;
  m = RX.bareAmount.exec(l);
  if (!m) return null;
  if (!(RX.thousandsGroup.test(l) || RX.twoDecimals.test(l))) return null;
  const v = parseNumericLiteral(m[1]);
  return v === null ? null : { value: v, hasCurrency: false };
}

function findAmount(lines, r) {
  let best = null;
  lines.forEach((line, idx) => {
    const n = normalize(line);
    if (containsAny(n, NON_AMOUNT_LABELS)) return;
    if (idx < 3 && RX.statusBarTime.test(line) && !RX.currencyAmount.test(line)) return;
    const labelHere = containsAny(n, AMOUNT_LABELS);
    let afterLabel = false;
    for (let k = Math.max(0, idx - 2); k < idx; k += 1) if (isLabelLine(lines[k], AMOUNT_LABELS)) afterLabel = true;
    let found = moneyInLine(line, !afterLabel && !labelHere);
    if (!found && labelHere) {
      const m = RX.trailingNumber.exec(line);
      if (m && RX.thousandsGroup.test(m[1])) {
        const v = parseNumericLiteral(m[1]);
        if (v !== null) found = { value: v, hasCurrency: false }; // "Total 55.000"
      }
    }
    if (!found || !(found.value > 0)) return;
    const score = (labelHere || afterLabel ? 3 : 0) + (found.hasCurrency ? 2 : 0);
    if (!best || score > best.score || (score === best.score && found.value > best.value)) {
      best = { score, value: found.value, index: idx };
    }
  });
  if (!best) {
    // Last resort: the largest Rupiah-looking number anywhere ("55.000,00" inside a messy row).
    lines.forEach((line, idx) => {
      const n = normalize(line);
      if (containsAny(n, NON_AMOUNT_LABELS) || RX.referenceLabel.test(line) || RX.dateLike.test(line)) return;
      const m = RX.embeddedAmount.exec(line);
      if (!m) return;
      const v = parseNumericLiteral(m[1]);
      if (v !== null && v >= 100 && (!best || v > best.value)) best = { score: 0, value: v, index: idx };
    });
  }
  if (!best) {
    r.uncertain.add('amount');
    return null;
  }
  r.amount = Math.round(best.value);
  if (best.score < 3) r.uncertain.add('amount');
  return best.index;
}

function zoneOffsetMinutes(lowerAll, fallback) {
  if (containsWord(lowerAll, 'wita')) return 480;
  if (containsWord(lowerAll, 'wib')) return 420;
  if (containsWord(lowerAll, 'wit')) return 540;
  return fallback;
}

function findDate(lines, lowerAll, ctx) {
  const offset = zoneOffsetMinutes(lowerAll, ctx.tzOffsetMinutes ?? 420);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    let ymd = null;
    let matchEnd = 0;
    let m = RX.textDate.exec(line);
    if (m && has(MONTHS, m[2].toLowerCase())) {
      ymd = [Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1])];
      matchEnd = m.index + m[0].length;
    } else {
      m = RX.numericDate.exec(line);
      if (m) {
        let y = Number(m[3]);
        if (y < 100) y += 2000;
        ymd = [y, Number(m[2]), Number(m[1])];
        matchEnd = m.index + m[0].length;
      }
    }
    if (!ymd) continue;
    const [y, mo, d] = ymd;
    let hms = [0, 0, 0];
    for (const cand of [line.slice(matchEnd), ...lines.slice(idx + 1, idx + 3)]) {
      const t = RX.time.exec(cand);
      if (t) { hms = [Number(t[1]), Number(t[2]), Number(t[3] || 0)]; break; }
    }
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hms[0] > 23 || hms[1] > 59 || hms[2] > 59) continue;
    const utc = Date.UTC(y, mo - 1, d, hms[0], hms[1], hms[2]);
    const check = new Date(utc);
    if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) continue; // 31 Feb etc.
    return new Date(utc - offset * 60000);
  }
  return null;
}

function findReference(lines) {
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const m = RX.referenceLabel.exec(line);
    if (!m) continue;
    const rest = line.slice(m.index + m[0].length);
    const parts = [];
    for (const token of rest.split(/[ :#]+/).filter(Boolean)) {
      const isValue = RX.referenceValueToken.test(token) && (parts.length > 0 || /\d/.test(token) || token.length >= 3);
      if (isValue) parts.push(token);
      else if (parts.length) break;
    }
    let cand = parts.join('').replace(/-/g, '');
    if (cand.length < 6 && idx + 1 < lines.length && RX.referenceNextLine.test(lines[idx + 1])) {
      cand = lines[idx + 1].replace(/[ -]/g, '');
    }
    if (cand.length >= 6) return cand.toUpperCase();
  }
  for (const line of lines) {
    const m = RX.groupedReference.exec(line);
    if (m) return m[1].replace(/ /g, '');
  }
  return null;
}

function detectInstitution(lines) {
  // Lines with an account number usually describe the RECIPIENT ("BCA - 7772 7525 82").
  const cands = lines.filter((l) => !RX.accountNumber.test(l) || RX.referenceLabel.test(l)).map(normalize);
  for (const [key, phrases] of RECEIPT_SIGNATURES) {
    if (cands.some((l) => phrases.some((p) => containsWord(l, normalize(p))))) return { key, certain: true };
  }
  for (const [key, aliases] of INSTITUTIONS) {
    if (key === 'cash') continue;
    if (cands.some((l) => aliases.some((a) => containsWord(l, a)))) return { key, certain: false };
  }
  return { key: null, certain: false };
}

export function cleanMerchant(line) {
  const l = String(line).trim();
  if (!l || RX.noiseLine.test(l) || !RX.hasLetters.test(l)) return null;
  if (moneyInLine(l, false) || RX.currencyPrefix.test(l)) return null;
  if (RX.dateLike.test(l)) return null;
  const tokens = l.split(' ').filter(Boolean);
  while (tokens.length > 1) {
    const bare = tokens[0].replace(/^[,.]+|[,.]+$/g, '').toLowerCase();
    if (RX.logoLike.test(tokens[0]) || LOGO_TOKENS.has(bare)) tokens.shift();
    else break;
  }
  const out = tokens.join(' ').replace(/^[ ,.-]+|[ ,.-]+$/g, '');
  if (!out || RX.noiseLine.test(out) || RX.logoLike.test(out) || LOGO_TOKENS.has(out.toLowerCase())) return null;
  return out;
}

function findMerchant(lines, anchorIndex) {
  for (let idx = 0; idx < lines.length; idx += 1) {
    const m = RX.merchantLabel.exec(lines[idx]);
    if (!m) continue;
    let value = (m[2] || '').trim();
    if (!value && idx + 1 < lines.length) value = lines[idx + 1];
    if (RX.hasLetters.test(value)) return cleanMerchant(value) || value;
  }
  if (anchorIndex === null || anchorIndex === undefined || anchorIndex < 0) return null;
  for (const line of lines.slice(anchorIndex + 1, anchorIndex + 5)) {
    const cleaned = cleanMerchant(line);
    if (cleaned) return cleaned;
  }
  return null;
}

function receiptCategory(lines) {
  for (const line of lines) {
    const m = RX.categoryLabel.exec(line);
    if (m) {
      const n = normalize(m[1]);
      for (const [cat, words] of RECEIPT_CATEGORY_LABELS) if (words.some((w) => containsWord(n, w))) return cat;
    } else {
      const compact = normalize(line).replace(/& /g, '&').replace(/ &/g, '&');
      if (has(STANDALONE_CATEGORY_LABELS, compact)) return STANDALONE_CATEGORY_LABELS[compact];
    }
  }
  return null;
}

export function parseReceipt(text, ctx) {
  const r = newResult();
  const lines = prepareLines(text);
  const lowerAll = lines.join('\n').toLowerCase();

  const amountIndex = findAmount(lines, r);

  const date = findDate(lines, lowerAll, ctx);
  if (date) r.date = date;
  else { r.date = new Date(ctx.now.getTime()); r.uncertain.add('date'); }

  r.referenceNumber = findReference(lines);

  const inst = detectInstitution(lines);
  r.institution = inst.key;
  const acc = inst.key ? ctx.accounts.find((a) => institutionKey(a) === inst.key) : null;
  if (acc) {
    r.accountId = acc.id;
    if (!inst.certain) r.uncertain.add('account');
  } else {
    r.uncertain.add('account');
  }

  const labelIndex = lines.findIndex((l) => isLabelLine(l, AMOUNT_LABELS));
  const merchant = findMerchant(lines, amountIndex ?? (labelIndex >= 0 ? labelIndex : null));
  r.merchant = merchant;
  r.note = merchant;
  if (!merchant) r.uncertain.add('note');

  if (containsAny(lowerAll, INCOME_RECEIPT_KW)) r.type = 'income';

  if (r.type === 'expense') {
    const key = merchantKey(merchant);
    const fromReceipt = receiptCategory(lines);
    const guessed = merchant ? guessCategory(merchant) : null;
    if (key && ctx.learned && has(ctx.learned, key)) r.category = ctx.learned[key];
    else if (fromReceipt) r.category = fromReceipt;
    else if (guessed) r.category = guessed;
    else { r.category = 'others'; r.uncertain.add('category'); }
  }
  return finish(r);
}

/** Heuristic: does this look like receipt OCR rather than a typed/spoken sentence? */
export function looksLikeReceipt(text) {
  const s = String(text);
  const lines = s.split(/\r?\n/).filter((l) => l.trim());
  const lower = s.toLowerCase();
  const markers = ['transaksi berhasil', 'no. ref', 'no ref', 'qris', 'total', 'referensi', 'berhasil', 'nominal',
    'transfer berhasil', 'payment successful', 'transaction id'];
  return lines.length >= 4 || markers.filter((m) => lower.includes(m)).length >= 2;
}

/** Entry point: picks the receipt parser for OCR text and the sentence parser otherwise. */
export function parseText(text, ctx, source) {
  const kind = source === 'screenshot' || (source !== 'voice' && looksLikeReceipt(text)) ? 'receipt' : 'sentence';
  const result = kind === 'receipt' ? parseReceipt(text, ctx) : parseSentence(text, ctx);
  return { ...result, kind };
}

// ---------------------------------------------------------------- drafts (shared by app + capture endpoint)

/** "Rp 25.000" (negative: "-Rp 25.000"). */
export function formatRupiah(value) {
  const n = Math.round(Number(value) || 0);
  const s = Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (n < 0 ? '-Rp ' : 'Rp ') + s;
}

/** Parser result → editable draft whose keys match the transactions table. */
export function toDraft(result, source, ctx) {
  const type = result.type || 'expense';
  let accountId = result.accountId || null;
  const uncertain = new Set(result.uncertain || []);
  if (!accountId && source === 'voice') {
    const cash = ctx && cashAccount(ctx);
    accountId = cash ? cash.id : null;
  }
  if (!accountId && ctx && ctx.accounts.length === 1) {
    accountId = ctx.accounts[0].id; // only one account: it must be this one
    uncertain.add('account');
  }
  if (!result.amount) uncertain.add('amount');
  if (!accountId) uncertain.add('account');
  const category = type === 'expense' ? (result.category || 'others') : null;
  return {
    amount: result.amount || null,
    type,
    account_id: accountId,
    dest_account_id: type === 'transfer' ? (result.destAccountId || null) : null,
    category,
    note: (result.merchant || result.note || '').slice(0, 200),
    date: (result.date instanceof Date ? result.date : new Date(result.date || Date.now())).toISOString(),
    source: source || 'manual',
    reference_number: result.referenceNumber || null,
    uncertain: [...uncertain],
    guessed_category: category,
  };
}

/** Why a draft can't be saved yet, or null when it's complete. */
export function validateDraft(d) {
  if (!d || !Number.isInteger(d.amount) || d.amount <= 0) return 'Isi nominal dulu';
  if (d.amount >= 1e12) return 'Nominal terlalu besar';
  if (!d.account_id) return 'Pilih akun';
  if (d.type === 'expense' && !d.category) return 'Pilih kategori';
  if (d.type === 'transfer') {
    if (!d.dest_account_id) return 'Pilih akun tujuan';
    if (d.dest_account_id === d.account_id) return 'Akun asal dan tujuan harus berbeda';
  }
  if (!d.date || Number.isNaN(new Date(d.date).getTime())) return 'Tanggal tidak valid';
  return null;
}

/** Row for the transactions table (drops UI-only fields). */
export function draftToRow(d) {
  return {
    date: new Date(d.date).toISOString(),
    amount: d.amount,
    type: d.type,
    account_id: d.account_id,
    dest_account_id: d.type === 'transfer' ? d.dest_account_id : null,
    category: d.type === 'expense' ? d.category : null,
    note: (d.note || '').trim().slice(0, 200),
    source: d.source || 'manual',
    reference_number: d.reference_number || null,
  };
}
