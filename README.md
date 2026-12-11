# Catat (web)

A fast personal expense logger that runs in Safari, with no App Store and no Developer Mode. Your data lives in **your own Supabase project**. A double **Back Tap** on the iPhone reads the receipt that's on screen (QRIS, transfer) and logs it in the background.

- **Web app** (`web/`): plain HTML/CSS/JS, about 46 KB gzipped, with no framework and no build step. It's hosted on GitHub Pages.
- **Database** (`supabase/schema.sql`): Postgres tables with Row Level Security, so every user sees only their own rows.
- **Capture endpoint** (`supabase/functions/capture`): an Edge Function the iPhone Shortcut sends text to. It reads the receipt or sentence, saves it, and replies with one line such as `Tersimpan: Rp 55.000 · SPBU · blu`.
- **Phone cache**: the last **30 days** of transactions are stored on the phone. The app opens instantly and works offline, and changes made offline are sent when you're back online. Older data is loaded from Supabase when you scroll back or step through earlier months.

## Setup (about 15 minutes, once)

### 1. Supabase

1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor → New query**, paste the contents of `supabase/schema.sql`, and click **Run**.
3. Create your user:
   - Go to **Authentication → Users → Add user → Create new user**, enter your email and password, and tick **Auto Confirm User**.
   - Then go to **Authentication → Sign In / Providers** and turn **off** "Allow new users to sign up", so nobody else can register.
4. Deploy the capture function:
   - Go to **Edge Functions → Deploy a new function → Via Editor**.
   - Name it **`capture`**.
   - Replace the sample code with the entire contents of `supabase/functions/capture/index.ts`, then click **Deploy**.
   - Open the function's **Details** and turn **off "Verify JWT" / "Enforce JWT verification"**, then save. The Shortcut authenticates with its own token instead.
   - If you use the CLI instead: `supabase functions deploy capture --no-verify-jwt`
5. Go to **Project Settings → API** (or **API Keys**) and copy the **Project URL** and the **anon / publishable** key. Never use the service_role or secret key in the app.

### 2. GitHub Pages

1. Create a GitHub repository and push this folder to its `main` branch.
2. In the repository, open **Settings → Pages → Source** and choose **GitHub Actions**. The workflow in `.github/workflows/pages.yml` then publishes `web/` to `https://<username>.github.io/<repo>/`.
3. Optional: put your Project URL and anon key in `web/config.js` so the app skips the "Hubungkan" (connect) screen. The anon key is designed to be public, because RLS protects your data.

### 3. iPhone

1. Open the Pages URL in Safari, then tap **Share → Add to Home Screen**. From then on, always open Catat from the Home Screen icon. On iOS, the Home Screen app and Safari keep separate storage.
2. Connect Supabase (if you didn't fill in `config.js`), sign in, and choose your accounts.
3. In Catat, go to **Pengaturan (Settings) → Shortcut iPhone → Buat token Shortcut**. Copy the token and the URL. Tap **Tes**; you should see "Terhubung ✓".
4. In the **Shortcuts** app, create a shortcut named **Catat Layar**:
   1. **Take Screenshot**
   2. **Extract Text from Image**, with input set to *Screenshot*
   3. **Get Contents of URL**:
      - URL: `https://<project>.supabase.co/functions/v1/capture`
      - Method: **POST**
      - Headers: `x-catat-token` = *your token*
      - Request Body: **JSON**, with `text` = *Text* (from step 2) and `source` = `screenshot`
   4. **Show Notification**, showing *Contents of URL*
5. Go to **Settings → Accessibility → Touch → Back Tap → Double Tap** and choose **Catat Layar**.

The screenshot is never saved to Photos: Take Screenshot passes the image straight to the next step.

What happens when you double-tap on a receipt:
- If the nominal, account and category were all read, it's saved and a notification confirms it.
- If something is missing, the notification says what. The transaction appears under **"perlu dicek"** (needs checking) the next time you open Catat.
- The same receipt twice (same No. Ref) is rejected as a duplicate.

Optional: a **Catat Suara** (voice) shortcut, with the steps **Dictate Text** → **Get Contents of URL** (`text` = Dictated Text, `source` = `voice`) → **Show Notification**. You can attach it to the Action Button. Example phrases: "kopi 25 ribu", "parkir 5rb pakai GoPay", "tarik tunai 500 ribu dari BCA".

## Inside the app

These are the app's screens and buttons, so the names below are the Indonesian labels you'll see.

- **Beranda** (Home):
  - total and per-account balances
  - a **month card** (from the 1st to the end of the month, with ‹ › to change months) showing Pengeluaran (spending), Pemasukan (income) and Selisih (difference)
  - **Hari ini / Kemarin / Kustom** (today / yesterday / custom range) with a per-category breakdown and the list of transactions
- **Tulis / Suara** (write / voice): type or dictate a sentence. It's read with Indonesian/English rules ("dua puluh lima ribu", "45k", "1,5 juta", "kemarin").
- **Tempel** (paste): pastes text from the clipboard, for example text copied with Live Text from a receipt photo.
- **Manual**: a form with a numeric keypad.
- **Riwayat** (history): grouped by day, with search and filters by type, account and category. "Muat 30 hari sebelumnya" loads the previous 30 days from the server.
- **Pengaturan** (settings): accounts and starting balances, the Shortcut token, remembered categories (if you change a guessed category, Catat remembers it for that merchant), sync and sign-out.

## Development & tests

```bash
npm install                 # only "pg", for tests
npm run build:edge          # rebuild supabase/functions/capture/index.ts after editing parser.js or capture.js
npm test                    # parser, database/RLS and Edge Function tests (needs local Postgres 16)
python3 tests/e2e/test_app.py --runs 3   # browser tests (Playwright + Chromium)
python3 tests/e2e/test_extra.py
```

The tests use real Postgres with a small Supabase stand-in (`tests/local/`): an `auth` schema, the `anon`, `authenticated` and `service_role` roles, a PostgREST-compatible gateway and fake GoTrue. Create the local database with:

```bash
sudo -u postgres psql -c "create database catat"
sudo -u postgres psql -d catat -f tests/local/supabase_stub.sql -f supabase/schema.sql
sudo -u postgres psql -d catat -c "alter role tester password 'tester'; grant select, insert, delete on auth.users to tester; grant all on all tables in schema public to tester"
```

The shared parser is `web/js/parser.js`. It's used by both the app and the Edge Function (`tools/build-edge.mjs` bundles it into `index.ts`).

## Troubleshooting

- **The Shortcut gets "401 Invalid JWT"**: "Verify JWT" is still on for the `capture` function. Turn it off.
- **"Token Catat tidak dikenal"** (token not recognised): create a new token in Pengaturan and paste it into the Shortcut header.
- **The amount isn't read**: the transaction lands in "perlu dicek" along with the text that was read. Fill in the nominal there, and send me that text so the parser can be improved.
- **The app shows old data**: tap the sync icon at the top of Beranda. Data also syncs automatically whenever the app opens.
