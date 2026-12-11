"""Extra browser checks: offline app shell (service worker), deep link, account rules, layout overflow,
small-screen sheets. Usage: python3 tests/e2e/test_extra.py [--shots DIR]"""
import os
import sys
import time
from playwright.sync_api import sync_playwright, expect

sys.path.insert(0, os.path.dirname(__file__))
from test_app import Server, Run, check, rest, login_token, SHOTS  # noqa: E402


def no_overflow(page, where):
    w = page.evaluate('[document.documentElement.scrollWidth, window.innerWidth]')
    check(w[0] <= w[1], f'horizontal overflow on {where}: {w}')


def main():
    server = Server()
    failures = 0
    with sync_playwright() as p:
        r = Run(p, server, {'width': 375, 'height': 667})
        page = r.page
        ua = server.users['a']
        try:
            page.goto(server.base + '/')
            page.get_by_label('Project URL').fill(server.base)
            page.get_by_label('API key').fill(server.anon)
            page.get_by_role('button', name='Hubungkan').click()
            page.get_by_label('Email').fill(ua['email'])
            page.get_by_label('Kata sandi').fill(ua['password'])
            page.get_by_label('Kata sandi').press('Enter')
            page.get_by_role('button', name='Mulai mencatat').click()
            expect(page.get_by_test_id('total-balance')).to_have_text('Rp 0')
            no_overflow(page, 'home')

            # deep link from a Shortcut "Open URL" fallback
            page.goto(server.base + '/#/tambah?teks=' + 'nasi%20padang%2032rb')
            sheet = r.sheet()
            expect(sheet.get_by_label('Nominal')).to_have_value('32.000')
            expect(sheet.locator('.cat.on')).to_contain_text('Makanan')
            time.sleep(0.5)  # sheet slide-in animation
            page.screenshot(path=os.path.join(SHOTS or '/tmp', 'deeplink-viewport.png'))
            box = sheet.get_by_role('button', name='Simpan').bounding_box()
            check(box and box['y'] + box['height'] <= 667, f'save button off-screen {box}')
            sheet.get_by_role('button', name='Simpan').click()
            r.wait_sheets_closed()
            check(page.url.endswith('#/'), page.url)
            expect(page.get_by_test_id('period-list')).to_contain_text('Nasi padang')

            # transfer form validation
            page.get_by_role('link', name='Pengaturan').click()
            page.get_by_role('button', name='Tambah akun').click()
            page.get_by_label('Nama akun').fill('Jago')
            page.get_by_label('Saldo awal').fill('500000')
            page.get_by_role('button', name='Simpan').click()
            r.wait_sheets_closed()
            expect(page.locator('[data-part="accounts"]')).to_contain_text('Jago')
            no_overflow(page, 'settings')
            page.get_by_role('link', name='Beranda').click()
            page.get_by_role('button', name='Catat manual').click()
            sheet = r.sheet()
            sheet.get_by_label('Nominal').fill('100000')
            sheet.get_by_role('tab', name='Transfer').click()
            expect(sheet.locator('.validation')).to_have_text('Pilih akun tujuan')
            expect(sheet.locator('[data-field="category"]')).to_be_hidden()
            sheet.locator('[data-field="destination"] .chip', has_text='Jago').click()
            sheet.get_by_role('button', name='Simpan').click()
            r.wait_sheets_closed()
            expect(page.get_by_test_id('total-balance')).to_have_text('Rp 468.000')
            expect(page.locator('.acc', has_text='Jago')).to_contain_text('Rp 600.000')

            # an account used by transactions cannot be deleted
            page.get_by_role('link', name='Pengaturan').click()
            page.locator('[data-part="accounts"] .list-item', has_text='Jago').click()
            page.get_by_role('button', name='Hapus akun').click()
            page.locator('section.sheet.open', has=page.get_by_role('heading', name='Konfirmasi')).get_by_role('button', name='Hapus', exact=True).click()
            expect(r.sheet().locator('.validation')).to_contain_text('masih dipakai')
            r.sheet().get_by_role('button', name='Batal').click()
            r.wait_sheets_closed()

            # history overflow + empty filter message
            page.get_by_role('link', name='Riwayat').click()
            no_overflow(page, 'history')
            page.get_by_label('Cari').fill('zzzz')
            expect(page.locator('.history-list')).to_contain_text('Tidak ada yang cocok')

            # offline app shell via service worker: full network loss, then reload
            page.get_by_role('link', name='Beranda').click()
            page.evaluate('navigator.serviceWorker.ready')
            page.wait_for_function('navigator.serviceWorker.controller !== null || (location.reload(), false)', timeout=10000)
            time.sleep(0.5)
            r.ctx.set_offline(True)
            page.reload()
            expect(page.get_by_test_id('period-list')).to_contain_text('Nasi padang')
            expect(page.locator('.pill')).to_contain_text('Offline')
            r.shot('offline-shell')
            r.ctx.set_offline(False)
            page.get_by_role('button', name='Sinkronkan').click()
            r.wait_synced()

            bad = [e for e in r.errors if 'Failed to load resource' not in e and 'ERR_INTERNET_DISCONNECTED' not in e]
            check(not bad, 'browser errors:\n' + '\n'.join(bad))
            print('PASS extra')
        except Exception:
            failures += 1
            import traceback
            traceback.print_exc()
            try:
                r.shot('EXTRA-FAILURE')
            except Exception:
                pass
            print('errors seen:', *r.errors, sep='\n  ')
        finally:
            r.close()
    server.stop()
    print('FAILURES:', failures)
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
