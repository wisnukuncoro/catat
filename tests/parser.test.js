import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseSentence, parseReceipt, parseText, parseNumericLiteral, amountIn, cleanMerchant, merchantKey, guessCategory,
  institutionKey, normalizeOCRLine, looksLikeReceipt,
} from '../web/js/parser.js';

const F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url)));
const ACC = [
  { id: 'cash', name: 'Cash', type: 'cash' }, { id: 'bca', name: 'BCA', type: 'bank' },
  { id: 'mandiri', name: 'Mandiri', type: 'bank' }, { id: 'jago', name: 'Jago', type: 'bank' },
  { id: 'blu', name: 'blu', type: 'bank' }, { id: 'gopay', name: 'GoPay', type: 'ewallet' },
  { id: 'ovo', name: 'OVO', type: 'ewallet' }, { id: 'dana', name: 'DANA', type: 'ewallet' },
];
// 11 Dec 2026 11:08 WIB
const NOW = new Date(Date.UTC(2026, 11, 11, 4, 8));
const ctx = (extra = {}) => ({ accounts: ACC, learned: {}, now: NOW, tzOffsetMinutes: 420, ...extra });

/** Date → [y, m, d, h, mi, s] in WIB. */
function wib(date) {
  const d = new Date(date.getTime() + 420 * 60000);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()];
}

test('28 spoken/typed sentences', () => {
  assert.ok(F.voice.length >= 28);
  for (const [text, amount, type, acc, dest, cat] of F.voice) {
    const p = parseSentence(text, ctx());
    assert.deepEqual([p.amount, p.type, p.accountId, p.destAccountId, p.category], [amount, type, acc, dest, cat], text);
  }
});

test('8 receipt fixtures (blu, m-BCA, GoPay)', () => {
  for (const [name, text] of Object.entries(F.receipts)) {
    const p = parseReceipt(text, ctx());
    const [amount, acc, cat, merchant, ref, dt] = F.expect[name];
    assert.equal(p.amount, amount, `${name} amount`);
    assert.equal(p.accountId, acc, `${name} account`);
    assert.equal(p.category, cat, `${name} category`);
    assert.equal(p.merchant, merchant, `${name} merchant`);
    assert.equal(p.referenceNumber, ref, `${name} ref`);
    assert.ok(!p.uncertain.includes('date'), `${name} date found`);
    assert.deepEqual(wib(p.date), dt, `${name} date`);
  }
});

// Exact text Apple's OCR produced on the user's iPhone.
const IPHONE_IKEA = `11.05 \\ !!!! 4G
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
const IPHONE_JUICE = `11.04 \\ !!!! 4G
<
Transaksi Berhasil
11 Des 2026 | 09:06:48 WIB
Total
Rp 16.000,00
ORIS Unank Juice Depot
JAKARTA UTARA
Tipe Transaksi QRIS
Kategori Makanan & Minuman
No. Ref blu AAAA AAGI S6JM
Detail
Punya masalah dengan transaksi ini?
Hubungi Tim haloblu`;

test('real iPhone OCR: "Rp" read as "RD", logo read as "PRIS"/"ORIS"', () => {
  const ikea = parseReceipt(IPHONE_IKEA, ctx());
  assert.equal(ikea.amount, 135800);
  assert.equal(ikea.merchant, 'IF - IKEA ALAM SUTERA');
  assert.equal(ikea.accountId, 'blu');
  assert.equal(ikea.category, 'others');
  assert.equal(ikea.referenceNumber, '557230457905');
  assert.ok(!ikea.uncertain.includes('amount'));
  assert.deepEqual(wib(ikea.date), [2026, 12, 6, 18, 40, 30]);

  const juice = parseReceipt(IPHONE_JUICE, ctx());
  assert.equal(juice.amount, 16000);
  assert.equal(juice.merchant, 'Unank Juice Depot');
  assert.equal(juice.category, 'food');
  assert.equal(juice.referenceNumber, 'AAAAAAGIS6JM');
});

test('OCR currency misreads and split numbers', () => {
  const base = (amountLine) => `Transaksi Berhasil\n09 Nov 2026 | 18:23:51 WIB\nTotal\n${amountLine}\nQRIS SPBU 34.42120 CIAGEL-HO\nNo. Ref blu 2234 3119 2644`;
  for (const line of ['Rp 55.000,00', 'RD 55.000,00', 'Ro 55.000,00', 'Rv 55.000,00', 'Rb 55.000,00', 'Rp55.000,00',
    'Rp 55. 000 ,00', 'Rp 55 000,00'.replace(' ', '.'), 'Rp 55‧000,00', 'IDR 55,000.00', '55.000,00',
    'Rp\n55.000,00', 'RD\n55.000,00', 'Rp 55.000.00']) {
    const p = parseReceipt(base(line), ctx());
    assert.equal(p.amount, 55000, line);
    assert.equal(p.merchant, 'SPBU 34.42120 CIAGEL-HO', line);
    assert.equal(p.category, 'transport', line);
  }
});

test('one Vision observation per line ("55.000" / "Rp" / ",00" split)', () => {
  const t = '11.06\n4G\n31\nTransaksi Berhasil\n09 Nov 2026 | 18:23:51 WIB\nTotal\n55.000\nRp\n,00\nLRIS\nQRIS SPBU 34.42120 CIAGEL-HO\nSERANG\nTipe Transaksi\nQRIS\nKategori\nTransportasi\nNo. Ref blu\n2234 3119 2644\nDetail';
  const p = parseReceipt(t, ctx());
  assert.equal(p.amount, 55000);
  assert.equal(p.merchant, 'SPBU 34.42120 CIAGEL-HO');
  assert.equal(p.referenceNumber, '223431192644');
});

test('fallback amount when no label is present', () => {
  const p = parseReceipt('Berhasil\nSPBU PERTAMINA\n55.000,00\n09 Nov 2026 18:23', ctx());
  assert.equal(p.amount, 55000);
  assert.ok(p.uncertain.includes('amount'));
});

test('fees, balances and status-bar times are never the amount', () => {
  const t = '09.41\nTransfer Berhasil\n10 Des 2026 17:10 WIB\nNominal\nRp 100.000\nBiaya Admin Rp 2.500\nSaldo Rp 5.000.000\nNo. Ref 1234567890';
  const p = parseReceipt(t, ctx());
  assert.equal(p.amount, 100000);
});

test('no recognisable amount → null and flagged', () => {
  const p = parseReceipt('Transaksi Berhasil\nDetail\nHubungi Tim haloblu\nNo. Ref blu AAAA BBBB CCCC', ctx());
  assert.equal(p.amount, null);
  assert.ok(p.uncertain.includes('amount'));
  assert.equal(p.accountId, 'blu');
});

test('receipt with no date uses now and flags it', () => {
  const p = parseReceipt('Total\nRp 10.000\nWarung Bu Sri', ctx());
  assert.equal(p.date.getTime(), NOW.getTime());
  assert.ok(p.uncertain.includes('date'));
  assert.equal(p.merchant, 'Warung Bu Sri');
  assert.equal(p.category, 'food');
});

test('WITA/WIT time zones', () => {
  const p = parseReceipt('Total\nRp 10.000\nToko A\n01 Des 2026 10:00 WITA', ctx());
  assert.equal(p.date.toISOString(), '2026-12-01T02:00:00.000Z');
  const q = parseReceipt('Total\nRp 10.000\nToko A\n01 Des 2026 10:00 WIT', ctx());
  assert.equal(q.date.toISOString(), '2026-12-01T01:00:00.000Z');
});

test('invalid calendar dates are skipped', () => {
  const p = parseReceipt('Total\nRp 10.000\nToko A\n31 Feb 2026 10:00', ctx());
  assert.ok(p.uncertain.includes('date'));
});

test('income receipts', () => {
  const p = parseReceipt('Uang Masuk\nRp 1.500.000\nDari BUDI\n02 Des 2026 08:00 WIB', ctx());
  assert.equal(p.type, 'income');
  assert.equal(p.amount, 1500000);
  assert.equal(p.category, null);
});

test('learned merchant category overrides keywords', () => {
  const p = parseReceipt(F.receipts.laundry, ctx({ learned: { 'shaynala laundry': 'entertainment' } }));
  assert.equal(p.category, 'entertainment');
  const v = parseSentence('beli kopi 20 ribu', ctx({ learned: { 'beli kopi': 'others' } }));
  assert.equal(v.category, 'others');
});

test('"kemarin" / "yesterday" sets yesterday and is removed from the note', () => {
  const p = parseSentence('kemarin makan bakso 20rb', ctx());
  assert.equal(p.amount, 20000);
  assert.equal(p.note, 'Makan bakso');
  assert.equal(p.date.getTime(), NOW.getTime() - 86400000);
  const q = parseSentence('taxi yesterday 80k with BCA', ctx());
  assert.equal(q.accountId, 'bca');
  assert.equal(q.date.getTime(), NOW.getTime() - 86400000);
  const r = parseSentence('kopi 20rb', ctx());
  assert.equal(r.date.getTime(), NOW.getTime());
});

test('sentence notes and flags', () => {
  const p = parseSentence('nonton bioskop 50 ribu pakai BCA', ctx());
  assert.equal(p.note, 'Nonton bioskop');
  const q = parseSentence('beli 2 kopi', ctx());
  assert.equal(q.amount, 2);
  assert.ok(q.uncertain.includes('amount'));
  const r = parseSentence('halo', ctx());
  assert.equal(r.amount, null);
  assert.ok(r.uncertain.includes('amount'));
  assert.equal(r.accountId, 'cash');
});

test('no cash account → account flagged', () => {
  const p = parseSentence('kopi 20rb', ctx({ accounts: ACC.filter((a) => a.type !== 'cash') }));
  assert.equal(p.accountId, null);
  assert.ok(p.uncertain.includes('account'));
});

test('amount words and formats', () => {
  const cases = [
    ['dua puluh lima ribu', 25000], ['seratus ribu', 100000], ['seribu', 1000], ['sejuta', 1000000],
    ['satu setengah juta', 1500000], ['setengah juta', 500000], ['lima belas ribu', 15000], ['sebelas ribu', 11000],
    ['dua ratus lima puluh ribu', 250000], ['tiga juta dua ratus ribu', 3200000], ['5rb', 5000], ['45k', 45000],
    ['1,5 juta', 1500000], ['2.5jt', 2500000], ['Rp 25.000', 25000], ['IDR 25,000.00', 25000], ['25 000', 25000],
    ['twenty five thousand', 25000], ['one hundred twenty thousand', 120000], ['a million', 1000000],
    ['half a million', 500000], ['two point five million', 2500000], ['sejuta dua ratus', 1200000],
    ['1 juta 250 ribu', 1250000], ['seratus dua puluh tiga ribu empat ratus', 123400], ['10 ribu', 10000],
    ['delapan ratus rb', 800000], ['ninety nine thousand', 99000], ['satu miliar', 1000000000],
  ];
  for (const [text, v] of cases) assert.equal(amountIn(text), v, text);
});

test('numeric literals', () => {
  for (const [s, v] of [['25.000', 25000], ['25.000,00', 25000], ['25,000.00', 25000], ['55.000.00', 55000],
    ['1,5', 1.5], ['1.250.000', 1250000], ['6000.00', 6000], ['25,000', 25000], ['1.250.000,50', 1250000.5],
    ['7', 7], ['abc', null]]) {
    assert.equal(parseNumericLiteral(s), v, s);
  }
});

test('merchant cleaning', () => {
  assert.equal(cleanMerchant('QRIS SPBU 34.42120 CIAGEL-HO'), 'SPBU 34.42120 CIAGEL-HO');
  assert.equal(cleanMerchant('BRIS, Shaynala Laundry'), 'Shaynala Laundry');
  assert.equal(cleanMerchant('LRIS'), null);
  assert.equal(cleanMerchant('Rp 55.000'), null);
  assert.equal(cleanMerchant('RD 135.800,00'), null);
  assert.equal(cleanMerchant('Transaksi Berhasil'), null);
  assert.equal(cleanMerchant('06 Des 2026 | 18:40'), null);
  assert.equal(merchantKey('SPBU 34.42120 CIAGEL-HO'), 'spbu ciagel ho');
  assert.equal(merchantKey('123'), null);
});

test('categories and institutions', () => {
  assert.equal(guessCategory('GrabFood order'), 'food'); // longest keyword wins over "grab"
  assert.equal(guessCategory('Grab ride'), 'transport');
  assert.equal(guessCategory('Netflix'), 'entertainment');
  assert.equal(guessCategory('Apotek'), null);
  assert.equal(institutionKey({ name: 'BCA Utama', type: 'bank' }), 'bca');
  assert.equal(institutionKey({ name: 'Dompet', type: 'cash' }), 'cash');
  assert.equal(institutionKey({ name: 'Tabungan', type: 'bank' }), null);
});

test('recipient bank on BI-FAST receipt is not the source account', () => {
  const p = parseReceipt(F.receipts.bifast, ctx());
  assert.equal(p.accountId, 'blu');
});

test('parseText routing', () => {
  assert.equal(parseText(IPHONE_IKEA, ctx()).kind, 'receipt');
  assert.equal(parseText('kopi 20rb', ctx()).kind, 'sentence');
  assert.equal(parseText('total 20rb', ctx(), 'voice').kind, 'sentence');
  assert.equal(parseText('Rp 20.000', ctx(), 'screenshot').kind, 'receipt');
  assert.ok(looksLikeReceipt(F.receipts.gopay_en));
});

test('normalizeOCRLine', () => {
  assert.equal(normalizeOCRLine('Rp 55. 000 ,00'), 'Rp 55.000,00');
  assert.equal(normalizeOCRLine(' 1 . 250 . 000 '), '1.250.000');
});

test('fuzz: parsers never throw and return sane shapes', () => {
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789 .,:-/|\n\tRpIDRrbjtkTotalWIB';
  const words = ['rp', 'ribu', 'juta', 'total', 'kopi', 'dari', 'ke', 'BCA', 'blu', 'Rp', '55.000,00', 'koma', 'setengah',
    'Transaksi Berhasil', 'No. Ref', '12/12/2026', 'tarik', 'tunai', 'top up', '\n', 'a', 'hundred', 'kemarin'];
  for (let i = 0; i < 3000; i += 1) {
    let s = '';
    const n = Math.floor(rand() * 40);
    for (let k = 0; k < n; k += 1) s += rand() < 0.5 ? alphabet[Math.floor(rand() * alphabet.length)] : ' ' + words[Math.floor(rand() * words.length)];
    for (const fn of [parseSentence, parseReceipt]) {
      const p = fn(s, ctx());
      assert.ok(p.amount === null || (Number.isInteger(p.amount) && p.amount >= 0), `amount for ${JSON.stringify(s)}`);
      assert.ok(['expense', 'income', 'transfer'].includes(p.type));
      assert.ok(p.date instanceof Date && !Number.isNaN(p.date.getTime()));
      assert.ok(Array.isArray(p.uncertain));
    }
  }
});
