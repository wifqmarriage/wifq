# Wifq

Two people answer questions in private, a few of them only for the boy or only for the girl (some required, the rest optional). One shares a 6-character code, the other
enters it, the first approves, and both see how well they match, overall and in each category. No answer is ever shown.

## Run it

    npm start        # http://localhost:4600, needs Node 24 or newer
    npm test

Without WhatsApp settings it runs in test mode: only this computer can open it and the
sign-in code is shown on the page. Use made-up people only. To play both sides at once, open
one person at http://localhost:4600 and the other at http://127.0.0.1:4600.

## Rules in the code

- Codes: 6 characters without O, 0, I, 1. They change every 24 hours or on request; the old one stops at once.
- 5 wrong codes lock guessing for an hour. The other side must approve every match.
- One result per pair. It never changes when answers do.
- An unmet "Must match" halves the score. The ends show as "95%+" and "Up to 5%".
- Category results are in steps of 10, stop at 90%+, and are hidden under 4 shared questions, so they cannot be traced to one answer. An unmet "Must match" is mentioned without naming its category.
- One WhatsApp number can hold up to 6 people (a parent with several children), 3 new ones a day. Each has their own answers, code and matches. People on one number cannot be matched with each other. Unused profiles are deleted after 180 days.
- If a man answers that he is married now, her family is told before they approve and again with the result. It is the only answer ever passed on, and he is told so before he answers.
- Blocking works between two numbers, so it covers everyone on both. The blocked family is not told: they see "Not approved", or the same words as for a wrong code.
- Name, number, place, answers and messages are encrypted (AES-256-GCM, one key per person).
  Not encrypted: gender, code, percentages, dates and who matched whom (random ids). Blocked and stopped numbers are kept only in scrambled form.
- Each answer decides what is asked next (`lib/logic.mjs`). `docs/QUESTIONS.md` lists every question and rule; run `node tools/list.mjs` after changing them.
- Questions: `lib/questions.mjs`. Scoring: `lib/score.mjs`. Only questions both people answered count.
- Facts ("About you") are judged by which answers each person accepts, so they can score differently each way.
- Religious topics were checked against the public pages of the Nisf app (nisfapp.com), in our own words.
- A married man who is not accepted by her always halves the result. Families should still ask directly.
- Skin colour, body type and caste are left out on purpose.

## Reports

People can report a match. Read the reports on the machine where the server runs:

    node tools/reports.mjs                 # newest first
    node tools/reports.mjs stop ab12cd34   # stop the reported number
    node tools/reports.mjs allow ab12cd34  # let it back in

It shows the reason, the words written and the message that was sent, never a name or number. Reports are deleted
after 180 days. Someone must read them often once real people use Wifq.

## Languages

English and Malayalam. All Malayalam is in `public/ml.js`, looked up by the English text; a missing text shows in English.
After changing a question or a page text, run `npm test`: it names what has no Malayalam yet. Page texts go through `L()` in
`public/app.js`. The privacy page has both languages in one file. A good Malayalam speaker and a scholar should read `ml.js` before real use.

## Name and logo

- Wifq (وفق, "in agreement"), called Mizan before. The logo files are in `brand/wifq-final`.
- `tools/icons.mjs` draws the app icons. The result picture is the two leaves of the logo: the better the match, the more they cover each other.
- `lib/vault.mjs` and `lib/push.mjs` still use the word `mizan` to make the encryption keys. Never change it: stored profiles could no longer be read.

## Settings and notifications

- The app has four tabs: Home, Matches, Answers and Settings. The look (iOS glass, light and dark) is all in `public/style.css`.
- Settings: notifications, pause matching, correct details, light or dark, language, people on this number, unblock, sign out other devices, download or delete everything.
- Notifications are web push with no content (`lib/push.mjs`, `public/sw.js`). The words are always the same, and the
  same for "approved" and "not approved". The signing key comes from `MASTER_KEY`. iPhones need the site on the Home Screen first.

## Phone apps

Android and iPhone apps are in `apps/`; see `apps/README.md`. They show this website, so changes here show there at once.
`GET /api/news` is only for them.

## Going online

`render.yaml` sets up one small paid Render server in Singapore with a permanent disk. Any other host works if it has Node 24+,
HTTPS and a permanent disk. For a free test without a disk, see "A free test on Vercel" below.

| Setting | What it is |
| --- | --- |
| `NODE_ENV=production` | Online mode |
| `MASTER_KEY` | 32 bytes as 64 hex or 44 base64 characters. **Keep a copy somewhere safe: losing it loses every profile.** |
| `DB_PATH` | A file on the permanent disk |
| `CONTACT` | Email people can write to. Shown on `/privacy` and given to push services; needed for notifications and for real use |
| `PREVIEW_PASSWORD` | 12+ characters. Without WhatsApp, the whole site stays behind this password and shows sign-in codes on the page. Made-up people only |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_TEMPLATE`, `WHATSAPP_LANG` | Real sign-in codes (an approved authentication template with a copy-code button). Once set, the password is no longer asked |
| `IP_HEADER` or `TRUST_PROXY=1` | How the proxy passes on the visitor's address. After the first deploy, check that this is right: if not, all visitors share one request limit |

Before real families use it: use a fresh database (not the preview's), send a real WhatsApp code, have `/privacy` checked by a lawyer, get an outside
security review, and test restoring a backup.

## A free test on Vercel

For a test with made-up people. Vercel's free plan is for personal, non-commercial use only, so it is not for the real launch.
Vercel keeps no files, so the data goes to a free Turso database. `lib/db.mjs` has both kinds of storage; `npm test` runs every test on both,
with a stand-in for Turso (`test/turso.mjs`).

1. Make a free account at vercel.com. In this folder run `npx vercel` once and answer its questions: it creates the project. The page says "not set up yet".
2. In Vercel open the project, then Storage, and add **Turso Cloud** (free plan, Mumbai if offered) to it. This fills in `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
3. Run `node tools/vercel-secrets.mjs`. It makes these three, saves them in Vercel, and keeps your copy in `secrets/vercel-test.txt`
   (or add them by hand in Settings, Environment Variables, for Production):
   - `MASTER_KEY`: what `openssl rand -hex 32` prints. **Keep a copy somewhere safe. Never use the one from another copy of Wifq.**
   - `PREVIEW_PASSWORD`: a long random password, 12+ characters. Everyone in the test needs it.
   - `CRON_SECRET`: another long random text, 16+ characters. Without it the daily clean-up does not run.
4. Run `npx vercel --prod`. Open the address and type the password.
5. To let someone in without typing it, `node tools/share-link.mjs | pbcopy` copies a link that opens the site and is remembered on
   that phone for 30 days (`lib/gate.mjs`). Whoever has the link gets in. Changing `PREVIEW_PASSWORD` ends every link.

`.vercelignore` lets only the site's own files go up, never `data/`, `secrets/` or `.env`. The server runs in Mumbai (`regions` in `vercel.json`);
if the database is somewhere else, change this to match, or every page is slow. The download page has no app files there.
To read reports, run `tools/reports.mjs` with the same `TURSO_*` and `MASTER_KEY` settings.
