"""End-to-end browser tests for the Catat web app (headless Chromium, iPhone-sized viewport).

Runs against tests/local/serve.mjs: real Postgres + RLS, PostgREST-compatible shim, fake GoTrue,
and the bundled capture Edge Function.   Usage:  python3 tests/e2e/test_app.py [--shots DIR] [--runs N]
"""
import json
import os
import subprocess
import sys
import time
import traceback
import urllib.request
from datetime import datetime, timedelta, timezone

from playwright.sync_api import sync_playwright, expect

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SHOTS = None
if '--shots' in sys.argv:
    SHOTS = sys.argv[sys.argv.index('--shots') + 1]
    os.makedirs(SHOTS, exist_ok=True)
RUNS = int(sys.argv[sys.argv.index('--runs') + 1]) if '--runs' in sys.argv else 1

IKEA = """11.05 \\ !!!! 4G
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
Hubungi Tim haloblu"""

JUICE = """Transaksi Berhasil
{date} | 09:06:48 WIB
Total
Rp 16.000,00
ORIS Unank Juice Depot
JAKARTA UTARA
Tipe Transaksi QRIS
Kategori Makanan & Minuman
No. Ref blu AAAA AAGI S6JM
Hubungi Tim haloblu"""

ID_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']


class Server:
    def __init__(self):
        self.proc = subprocess.Popen(['node', 'tests/local/serve.mjs', '0'], cwd=ROOT, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
        info = json.loads(self.proc.stdout.readline())
        self.base = info['base']
        self.anon = info['anonKey']
        self.users = info['users']

    def cmd(self, c):
        self.proc.stdin.write(c + '\n')
        self.proc.stdin.flush()
        return self.proc.stdout.readline().strip()

    def stop(self):
        self.proc.stdin.close()
        self.proc.wait(timeout=10)


def rest(server, token, method, path, body=None, prefer='return=representation'):
    req = urllib.request.Request(f'{server.base}/rest/v1/{path}', method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={'apikey': server.anon, 'authorization': f'Bearer {token}',
                                          'content-type': 'application/json', 'prefer': prefer})
    try:
        with urllib.request.urlopen(req) as r:
            t = r.read().decode()
            return r.status, (json.loads(t) if t else None)
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or 'null')


def login_token(server, email, password):
    req = urllib.request.Request(f'{server.base}/auth/v1/token?grant_type=password', method='POST',
                                 data=json.dumps({'email': email, 'password': password}).encode(),
                                 headers={'apikey': server.anon, 'content-type': 'application/json'})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())['access_token']


def capture(server, token, payload):
    req = urllib.request.Request(f'{server.base}/functions/v1/capture', method='POST', data=json.dumps(payload).encode(),
                                 headers={'x-catat-token': token, 'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


class Run:
    def __init__(self, p, server, viewport):
        self.server = server
        self.browser = p.chromium.launch()
        self.ctx = self.browser.new_context(viewport=viewport, device_scale_factor=2, is_mobile=True, has_touch=True,
                                            locale='id-ID', timezone_id='Asia/Jakarta')
        self.ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=server.base)
        self.page = self.ctx.new_page()
        self.errors = []
        self.page.on('pageerror', lambda e: self.errors.append(f'pageerror: {e}'))
        self.page.on('console', lambda m: self.errors.append(f'console.{m.type}: {m.text}') if m.type == 'error' else None)
        self.shot_n = 0

    def shot(self, name):
        if SHOTS:
            self.shot_n += 1
            self.page.screenshot(path=os.path.join(SHOTS, f'{self.shot_n:02d}-{name}.png'), full_page=True)

    def close(self):
        self.browser.close()

    # helpers
    def tap(self, selector_or_locator):
        loc = self.page.locator(selector_or_locator) if isinstance(selector_or_locator, str) else selector_or_locator
        loc.click()

    def sheet(self):
        return self.page.locator('section.sheet.open').last

    def wait_sheets_closed(self):
        self.page.wait_for_function("document.querySelectorAll('section.sheet').length === 0", timeout=5000)

    def text(self, testid):
        return self.page.get_by_test_id(testid).inner_text()

    def set_clipboard(self, text):
        self.page.evaluate('t => navigator.clipboard.writeText(t)', text)

    def wait_synced(self):
        self.page.wait_for_function("!document.querySelector('.icon-btn.spin') && !document.querySelector('.pill')", timeout=8000)


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)


def rp(n):
    s = f'{abs(n):,}'.replace(',', '.')
    return ('-Rp ' if n < 0 else 'Rp ') + s


def scenario(p, server, viewport):
    r = Run(p, server, viewport)
    page = r.page
    ua = server.users['a']
    try:
        # ---------------------------------------------------------------- setup + login
        page.goto(server.base + '/')
        expect(page.get_by_role('heading', name='Catat')).to_be_visible()
        r.shot('setup')
        page.get_by_label('Project URL').fill('not a url')
        page.get_by_label('API key').fill(server.anon)
        page.get_by_role('button', name='Hubungkan').click()
        expect(page.locator('.validation')).to_contain_text('URL proyek')
        page.get_by_label('Project URL').fill(server.base + '/')
        page.get_by_role('button', name='Hubungkan').click()
        expect(page.get_by_role('heading', name='Masuk')).to_be_visible()

        page.get_by_label('Email').fill(ua['email'])
        page.get_by_label('Kata sandi').fill('salah')
        page.get_by_role('button', name='Masuk').click()
        expect(page.locator('.validation')).to_have_text('Email atau kata sandi salah')
        page.get_by_label('Kata sandi').fill(ua['password'])
        page.get_by_role('button', name='Masuk').click()

        # ---------------------------------------------------------------- onboarding
        expect(page.get_by_role('heading', name='Akun kamu')).to_be_visible()
        for name in ['blu', 'BCA', 'GoPay']:
            page.locator('.chips .chip', has_text=name).first.click()
        page.get_by_label('Saldo awal Cash').fill('100000')
        page.get_by_label('Saldo awal BCA').fill('1.000.000')
        r.shot('onboarding')
        page.get_by_role('button', name='Mulai mencatat').click()

        # ---------------------------------------------------------------- home
        expect(page.get_by_role('heading', name='Catat')).to_be_visible()
        expect(page.get_by_test_id('total-balance')).to_have_text('Rp 1.100.000')
        expect(page.locator('.acc', has_text='Cash')).to_contain_text('Rp 100.000')
        expect(page.locator('.empty')).to_contain_text('Belum ada transaksi hari ini')
        now = datetime.now(timezone(timedelta(hours=7)))
        expect(page.get_by_test_id('month-card')).to_contain_text(f'1 – ')
        r.shot('home-empty')

        # manual entry
        page.get_by_role('button', name='Catat manual').click()
        sheet = r.sheet()
        expect(sheet.get_by_role('button', name='Simpan')).to_be_disabled()
        sheet.get_by_label('Nominal').fill('25000')
        expect(sheet.get_by_label('Nominal')).to_have_value('25.000')
        expect(sheet.locator('.validation')).to_have_text('Pilih kategori')
        sheet.locator('.cat', has_text='Makanan').click()
        sheet.get_by_label('Catatan').fill('Kopi susu')
        r.shot('manual-form')
        sheet.get_by_role('button', name='Simpan').click()
        r.wait_sheets_closed()
        expect(page.get_by_test_id('period-list')).to_contain_text('Kopi susu')
        expect(page.get_by_test_id('total-balance')).to_have_text('Rp 1.075.000')
        expect(page.get_by_test_id('period-expense')).to_have_text('Rp 25.000')
        expect(page.get_by_test_id('month-expense')).to_have_text('Rp 25.000')
        r.wait_synced()

        # write/dictate path
        page.get_by_role('button', name='Tulis / Suara').click()
        sheet = r.sheet()
        sheet.get_by_label('Transaksi').fill('parkir 5rb pakai GoPay')
        expect(sheet.locator('.preview-line')).to_have_text('Rp 5.000 · Transportasi · GoPay')
        sheet.get_by_role('button', name='Lanjut').click()
        sheet = r.sheet()
        expect(sheet.get_by_label('Nominal')).to_have_value('5.000')
        expect(sheet.get_by_label('Catatan')).to_have_value('Parkir')
        expect(sheet.locator('.chip.on')).to_have_text('GoPay')
        sheet.get_by_role('button', name='Simpan').click()
        r.wait_sheets_closed()
        expect(page.get_by_test_id('period-list')).to_contain_text('Parkir')
        expect(page.locator('.acc', has_text='GoPay')).to_contain_text('-Rp 5.000')

        # income + transfer through text
        for text in ['gajian 2 juta ke BCA', 'tarik tunai 300rb dari BCA', 'kemarin bakso 20rb']:
            page.get_by_role('button', name='Tulis / Suara').click()
            r.sheet().get_by_label('Transaksi').fill(text)
            r.sheet().get_by_label('Transaksi').press('Enter')
            r.sheet().get_by_role('button', name='Simpan').click()
            r.wait_sheets_closed()
        r.wait_synced()
        # balances: cash 100k-25k+300k-20k ; bca 1jt+2jt-300k ; gopay -5k
        expect(page.locator('.acc', has_text='Cash')).to_contain_text('Rp 355.000')
        expect(page.locator('.acc', has_text='BCA')).to_contain_text('Rp 2.700.000')
        expect(page.get_by_test_id('total-balance')).to_have_text('Rp 3.050.000')
        expect(page.get_by_test_id('period-list')).not_to_contain_text('Bakso')
        expect(page.get_by_test_id('period-list')).to_contain_text('Tarik tunai')
        expect(page.get_by_test_id('period-expense')).to_have_text('Rp 30.000')

        # yesterday filter
        page.get_by_role('button', name='Kemarin').click()
        expect(page.get_by_test_id('period-list')).to_contain_text('Bakso')
        expect(page.get_by_test_id('period-list')).not_to_contain_text('Kopi susu')
        expect(page.get_by_test_id('period-expense')).to_have_text('Rp 20.000')
        r.shot('home-yesterday')

        # custom range: 7 days
        page.get_by_role('button', name='Kustom').click()
        r.sheet().get_by_role('button', name='7 hari').click()
        r.sheet().get_by_role('button', name='Terapkan').click()
        r.wait_sheets_closed()
        expect(page.get_by_test_id('period-expense')).to_have_text('Rp 50.000')
        expect(page.get_by_test_id('period-list')).to_contain_text('Bakso')
        expect(page.get_by_test_id('period-list')).to_contain_text('Kopi susu')
        expect(page.locator('.period-picker .chip.on')).to_contain_text('–')
        expect(page.locator('.period-picker .chip.on')).not_to_contain_text('Kustom')
        r.shot('home-custom')
        page.get_by_role('button', name='Hari ini').click()

        # month totals (income counted, transfer not)
        if now.day >= 2:  # "kemarin" is in this month
            expect(page.get_by_test_id('month-expense')).to_have_text('Rp 50.000')
        expect(page.get_by_test_id('month-income')).to_have_text('Rp 2.000.000')

        # edit + delete
        page.get_by_test_id('period-list').locator('.tx-row', has_text='Kopi susu').click()
        sheet = r.sheet()
        expect(sheet.get_by_role('heading', name='Ubah transaksi')).to_be_visible()
        sheet.get_by_label('Nominal').fill('30000')
        sheet.locator('.cat', has_text='Hiburan').click()
        sheet.get_by_role('button', name='Simpan perubahan').click()
        r.wait_sheets_closed()
        expect(page.get_by_test_id('period-list').locator('.tx-row', has_text='Kopi susu')).to_contain_text('Rp 30.000')
        expect(page.locator('.acc', has_text='Cash')).to_contain_text('Rp 350.000')
        page.get_by_test_id('period-list').locator('.tx-row', has_text='Parkir').click()
        r.sheet().get_by_role('button', name='Hapus transaksi').click()
        confirm = page.locator('section.sheet.open', has=page.get_by_role('heading', name='Konfirmasi'))
        confirm.get_by_role('button', name='Hapus', exact=True).click()
        r.wait_sheets_closed()
        expect(page.get_by_test_id('period-list')).not_to_contain_text('Parkir')
        expect(page.locator('.acc', has_text='GoPay')).to_contain_text('Rp 0')
        r.wait_synced()

        # learned category (Kopi susu: guessed food, user picked Hiburan)
        token_a = login_token(server, ua['email'], ua['password'])
        status, learned = rest(server, token_a, 'GET', 'merchant_categories?select=*')
        check(any(l['merchant_key'] == 'kopi susu' and l['category'] == 'entertainment' for l in learned), f'learned {learned}')

        # server state matches
        status, rows = rest(server, token_a, 'GET', 'transactions?select=amount,type,note&order=date.desc')
        check(sorted(x['amount'] for x in rows) == sorted([30000, 2000000, 300000, 20000]), f'server rows {rows}')

        # paste OCR text (Live Text) → receipt parser
        r.set_clipboard(IKEA)
        page.get_by_role('button', name='Tempel').click()
        sheet = r.sheet()
        expect(sheet.get_by_label('Nominal')).to_have_value('135.800')
        expect(sheet.get_by_label('Catatan')).to_have_value('IF - IKEA ALAM SUTERA')
        expect(sheet.locator('.chip.on').first).to_have_text('blu')
        expect(sheet.locator('.cat.on')).to_contain_text('Lainnya')
        expect(sheet).to_contain_text('No. Ref: 557230457905')
        r.shot('paste-receipt')
        sheet.get_by_role('button', name='Simpan').click()
        r.wait_sheets_closed()
        r.wait_synced()
        # receipt dated 6 Dec 2026 → visible in history, not today (unless today is that day)
        r.set_clipboard(IKEA)
        page.get_by_role('button', name='Tempel').click()
        expect(r.sheet().locator('.dup-warning')).to_contain_text('Kemungkinan duplikat')
        r.sheet().get_by_role('button', name='Batal').click()
        r.wait_sheets_closed()

        # ---------------------------------------------------------------- shortcut token + capture endpoint
        page.get_by_role('link', name='Pengaturan').click()
        expect(page.get_by_role('heading', name='Pengaturan')).to_be_visible()
        page.get_by_role('button', name='Buat token Shortcut').click()
        token = page.get_by_test_id('token').inner_text()
        check(token.startswith('ct_') and len(token) > 30, 'token ' + token)
        expect(page.locator('.guide')).to_contain_text('/functions/v1/capture')
        page.get_by_role('button', name='Tes').click()
        expect(page.locator('#toast')).to_have_text('Terhubung ✓')
        r.shot('settings-token')
        # data refresh must not wipe the one-time token box
        page.locator('[data-part="data"]').get_by_role('button', name='Sinkronkan').click()
        expect(page.get_by_test_id('token')).to_have_text(token)

        today = now.strftime('%d') + ' ' + ID_MONTHS[now.month - 1] + ' ' + str(now.year)
        st, msg = capture(server, token, {'text': JUICE.format(date=today), 'source': 'screenshot'})
        check(st == 200 and msg == 'Tersimpan: Rp 16.000 · Unank Juice Depot · blu', f'capture {st} {msg}')
        st, msg = capture(server, token, {'text': 'Transaksi Berhasil\nDetail\nNo. Ref blu QQQQ WWWW EEEE\nhaloblu', 'source': 'screenshot'})
        check(msg == 'Isi nominal dulu. Buka Catat untuk melengkapi.', msg)

        page.get_by_role('link', name='Beranda').click()
        page.get_by_role('button', name='Sinkronkan').click()
        r.wait_synced()
        expect(page.get_by_test_id('period-list')).to_contain_text('Unank Juice Depot')
        expect(page.get_by_test_id('inbox-banner')).to_contain_text('1 transaksi dari Shortcut perlu dicek')
        page.get_by_test_id('inbox-banner').click()
        r.sheet().locator('.inbox-open').first.click()
        sheet = r.sheet()
        expect(sheet.get_by_role('heading', name='Perlu dicek')).to_be_visible()
        expect(sheet.locator('.field[data-field="amount"]')).to_have_class('field uncertain')
        sheet.get_by_label('Nominal').fill('12000')
        sheet.get_by_label('Catatan').fill('Fotokopi')
        sheet.get_by_role('button', name='Simpan').click()
        page.wait_for_function("document.querySelectorAll('section.sheet').length === 0", timeout=5000)
        r.wait_synced()
        expect(page.get_by_test_id('inbox-banner')).to_have_count(0)
        status, inbox = rest(server, token_a, 'GET', 'inbox?select=id')
        check(inbox == [], f'inbox not emptied {inbox}')

        # ---------------------------------------------------------------- history + older data from server
        old_date = (now - timedelta(days=45)).astimezone(timezone.utc).isoformat()
        accs = rest(server, token_a, 'GET', 'accounts?select=id,name')[1]
        cash_id = next(a['id'] for a in accs if a['name'] == 'Cash')
        rest(server, token_a, 'POST', 'transactions', [{'date': old_date, 'amount': 77000, 'type': 'expense',
                                                        'category': 'others', 'note': 'Transaksi lama', 'account_id': cash_id,
                                                        'dest_account_id': None}])
        page.get_by_role('link', name='Riwayat').click()
        expect(page.get_by_role('heading', name='Riwayat')).to_be_visible()
        expect(page.locator('.history-list')).to_contain_text('Unank Juice Depot')
        expect(page.locator('.history-list')).not_to_contain_text('Transaksi lama')
        page.get_by_label('Cari').fill('ikea')
        expect(page.locator('.history-list .tx-row')).to_have_count(1)
        page.get_by_label('Cari').fill('')
        page.get_by_test_id('load-older').click()
        page.get_by_test_id('load-older').click()
        expect(page.locator('.history-list')).to_contain_text('Transaksi lama')
        page.locator('select[aria-label="Jenis"]').select_option('income')
        expect(page.locator('.history-list .tx-row')).to_have_count(1)
        r.shot('history')

        # month navigation back two months reaches the old transaction (fetched from server)
        page.get_by_role('link', name='Beranda').click()
        months_back = (now.year - (now - timedelta(days=45)).year) * 12 + now.month - (now - timedelta(days=45)).month
        for _ in range(months_back):
            page.get_by_role('button', name='Bulan sebelumnya').click()
        expect(page.get_by_test_id('month-expense')).to_contain_text('77.000')
        expect(page.get_by_role('button', name='Bulan berikutnya')).to_be_enabled()
        for _ in range(months_back):
            page.get_by_role('button', name='Bulan berikutnya').click()
        expect(page.get_by_role('button', name='Bulan berikutnya')).to_be_disabled()

        # cache holds only 30 days
        cached = page.evaluate(f"JSON.parse(localStorage.getItem('catat.cache.{ua['id']}')).txs.map(t => t.note)")
        check('Transaksi lama' not in cached and 'Unank Juice Depot' in cached, f'cache {cached}')

        # ---------------------------------------------------------------- offline
        server.cmd('offline')
        page.get_by_role('button', name='Catat manual').click()
        sheet = r.sheet()
        sheet.get_by_label('Nominal').fill('8000')
        sheet.locator('.cat', has_text='Transportasi').click()
        sheet.get_by_label('Catatan').fill('Angkot offline')
        sheet.get_by_role('button', name='Simpan').click()
        r.wait_sheets_closed()
        expect(page.locator('.pill')).to_contain_text('1 belum terkirim')
        page.reload()
        expect(page.get_by_test_id('period-list')).to_contain_text('Angkot offline')
        expect(page.locator('.pill')).to_contain_text('belum terkirim')
        r.shot('offline')
        server.cmd('online')
        page.get_by_role('button', name='Sinkronkan').click()
        r.wait_synced()
        status, rows = rest(server, token_a, 'GET', 'transactions?select=note&note=eq.Angkot%20offline')
        check(len(rows) == 1, f'offline row not synced {rows}')

        # ---------------------------------------------------------------- isolation: user B sees nothing of A
        page.get_by_role('link', name='Pengaturan').click()
        page.get_by_role('button', name='Keluar').click()
        page.locator('section.sheet.open', has=page.get_by_role('heading', name='Konfirmasi')).get_by_role('button', name='Keluar').click()
        expect(page.get_by_role('heading', name='Masuk')).to_be_visible()
        check(page.evaluate(f"localStorage.getItem('catat.cache.{ua['id']}')") is None, 'cache not cleared on sign-out')
        ub = server.users['b']
        page.get_by_label('Email').fill(ub['email'])
        page.get_by_label('Kata sandi').fill(ub['password'])
        page.get_by_role('button', name='Masuk').click()
        expect(page.get_by_role('heading', name='Akun kamu')).to_be_visible()
        page.get_by_role('button', name='Mulai mencatat').click()
        expect(page.get_by_test_id('total-balance')).to_have_text('Rp 0')
        page.get_by_role('link', name='Riwayat').click()
        expect(page.locator('.history-list')).to_contain_text('Belum ada transaksi')

        # ---------------------------------------------------------------- short-lived session refresh
        page.get_by_role('link', name='Pengaturan').click()
        page.get_by_role('button', name='Keluar').click()
        page.locator('section.sheet.open', has=page.get_by_role('heading', name='Konfirmasi')).get_by_role('button', name='Keluar').click()
        us = server.users['short']
        page.get_by_label('Email').fill(us['email'])
        page.get_by_label('Kata sandi').fill(us['password'])
        page.get_by_role('button', name='Masuk').click()
        page.get_by_role('button', name='Mulai mencatat').click()
        expect(page.get_by_test_id('total-balance')).to_be_visible()
        time.sleep(11)  # access token is now inside the refresh margin
        page.get_by_role('button', name='Tulis / Suara').click()
        r.sheet().get_by_label('Transaksi').fill('kopi 10rb')
        r.sheet().get_by_role('button', name='Lanjut').click()
        r.sheet().get_by_role('button', name='Simpan').click()
        r.wait_sheets_closed()
        r.wait_synced()
        tok_short = login_token(server, us['email'], us['password'])
        status, rows = rest(server, tok_short, 'GET', 'transactions?select=amount')
        check([x['amount'] for x in rows] == [10000], f'short session rows {rows}')

        bad = [e for e in r.errors if 'Failed to load resource' not in e]
        check(not bad, 'browser errors:\n' + '\n'.join(bad))
    except Exception:
        try:
            r.shot('FAILURE')
        except Exception:
            pass
        print('errors seen:', *r.errors, sep='\n  ')
        raise
    finally:
        r.close()


def main():
    viewports = [{'width': 390, 'height': 844}, {'width': 375, 'height': 667}, {'width': 430, 'height': 932}]
    failures = 0
    with sync_playwright() as p:
        for i in range(RUNS):
            vp = viewports[i % len(viewports)]
            server = Server()
            t0 = time.time()
            try:
                scenario(p, server, vp)
                print(f'PASS run {i + 1} viewport {vp["width"]}x{vp["height"]} in {time.time() - t0:.1f}s')
            except Exception:
                failures += 1
                print(f'FAIL run {i + 1} viewport {vp["width"]}x{vp["height"]}')
                traceback.print_exc()
            finally:
                server.stop()
    print('FAILURES:', failures)
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
