# Natter

A private notebook that feels as close to paper as a screen can: open it, and you're on a blank page with the cursor already blinking. Everything you write is encrypted before it reaches your database.

It's built for one person, mostly on a phone (installable, works offline, takes shares from other Android apps) and sometimes on a computer.

## The two security levels

| | Level 1: signed in | Level 2: the quick lock |
|---|---|---|
| What opens it | Username + password | A PIN of **2–8 digits**, or your phone's fingerprint |
| How long it lasts | 30 days since you last used it (never more than 90) | 20 minutes with no typing or tapping |
| What happens when it runs out | You sign in again | The app locks. You stay signed in |
| While it's closed | | **You can still write new pages.** Old pages stay hidden |

Both levels are enforced by the server, not just the screen. A locked session can't read, list, edit, delete or export anything that existed before the lock. Five wrong PINs sign that device out and the password is needed again.

**About a short PIN.** 2 digits is 100 possibilities. It's safe enough only because of the limits above: someone holding your already-signed-in phone gets five guesses, then the device is signed out (about a 5% chance with 2 digits, 0.05% with 4). Use a longer PIN if the phone might be picked up by someone who'd try. The setup screen shows this number as you type.

## How your pages are protected

- Each page is encrypted with **AES-256-GCM** on the server before it is stored. Title, text, tags and source are all inside the encrypted blob. The database only holds ids, dates and the encrypted bytes.
- The key (`NOTES_KEYS`) lives in your host's settings, separate from the database. A copy of the database, a Neon backup or a leaked SQL dump is unreadable without it.
- The app checks, before every save, that it still has the key the data was written with. If the key is missing or wrong it refuses to write rather than silently saving under a different one.
- Passwords and PINs are stored as Argon2id hashes (the PIN hash also uses a server-side secret, `AUTH_PEPPER`).

**The trade-off you chose.** Because you wanted password reset to be possible, the *server* holds the key. Someone who got into both your hosting settings **and** your database could read your pages. If you ever want "nobody but me can read it, ever", that's a different design where forgetting the password loses everything.

## Try it on your computer (no Neon needed)

```bash
npm install
npm run keys:generate -- --local   # writes .env.local: random keys + an embedded local database
npm run db:migrate                 # creates the tables
npm run dev                        # open http://localhost:3000
```

The first screen asks for the **setup token**: it's `SETUP_TOKEN` in `.env.local`. It exists so a stranger can't claim a fresh install. It only matters until your account exists.

`keys:generate --local` refuses to overwrite an existing `.env.local`, because replacing `NOTES_KEYS` would make every saved page unreadable.

## Put it online (Neon + Vercel)

You do these steps yourself so no secret ever passes through anyone else.

1. **Neon.** Create a project. In *Connect*, copy two strings:
   - the **pooled** one (the host contains `-pooler`) → this becomes `DATABASE_URL`
   - the **direct** (unpooled) one → this becomes `DATABASE_URL_UNPOOLED`, used only to create tables.
2. **Make your secrets.** `npm run keys:generate` prints `NOTES_KEYS`, `NOTES_KEY_ACTIVE`, `AUTH_PEPPER` and `SETUP_TOKEN`. **Copy `NOTES_KEYS` into your password manager right now** (see *If you lose the key*).
3. **Vercel.** Import the project and add these environment variables (mark the secrets *Sensitive*):

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | Neon pooled string |
   | `APP_ORIGIN` | your site's exact address, e.g. `https://notes.example.com` (no trailing slash) |
   | `NOTES_KEYS`, `NOTES_KEY_ACTIVE`, `AUTH_PEPPER`, `SETUP_TOKEN` | from step 2 |

   `APP_ORIGIN` must match the address you actually open. Requests from any other address are refused (that's the cross-site protection). Preview deployments have different addresses, so use the production one.
4. **Create the tables** once, from your computer, with the direct string for that single command:
   ```bash
   DATABASE_URL_UNPOOLED='postgres://…direct string…' npm run db:migrate
   ```
   (`vercel.json` already sets the build command to `npm run db:migrate && npm run build`, so every deploy creates or updates the tables itself, using `DATABASE_URL_UNPOOLED`.)
5. **Deploy**, open `https://your-site/setup`, and create your account. The next screen shows your 8 recovery codes and asks you to confirm you saved them and the key.
6. **On your phone**, open the site in Chrome → menu → *Install app* (or *Add to Home screen*).

Check that Vercel's terms cover personal use on the plan you pick. Neon's free plan scales the database to zero after a few minutes idle, so the first load after a quiet spell can take a second or two longer. Writing isn't affected: words are saved on your device first and sent when the server answers.

## Using it

- **Open → write.** There's no title, folder or save button. Pages save by themselves a moment after you stop typing, and the instant you leave the app.
- **Pages** is a timeline with search, `#tags` (type them in the text) and a random-page button.
- **Share to Natter (Android).** Select text in Chrome → *Share* → Natter. A new page opens with the quote, the page title and the link as its source, ready for your thoughts. The shared words go straight to your device and never appear in a web address.
- **Fingerprint.** *Settings → Lock → Add fingerprint unlock.* After that, the lock screen asks for your fingerprint first; the PIN pad is always still there.
- **No signal?** The app opens and takes new pages offline. They're kept in an encrypted store on the device and arrive when you're back online (within about 20 seconds). If a page is edited on two devices at once, the second is kept as a separate "conflict copy". Nothing is overwritten.
- **Deleting** moves a page to the trash for 30 days.
- **Devices.** *Settings → Devices* lists where you're signed in and lets you sign any of them out.

## Forgot your password?

- **With a recovery code:** on the sign-in screen choose *Forgot your password?*, then enter your username and one of your 8 codes. Each code works once.
- **Without one:** on your computer, put the same `DATABASE_URL` and `AUTH_PEPPER` as your site in `.env.local`, then run `npm run account:reset`. It shows your username, sets a new password (and PIN if you like), and signs out every device. It needs the database and the pepper, so it opens no new way in.

## Writing with the S-Pen

Turn on Samsung's *S Pen to text* (phone Settings → Advanced features → S Pen → S Pen to text) and write straight onto the page. When a sentence reaches the edge, carry on on the next row: it stays one line. For a new line on purpose, tap **↵** in the bottom bar (it appears while you use the pen) or Enter on Samsung's handwriting toolbar. Pasted text, the keyboard and voice typing keep their line breaks. You can switch this off in *Settings → Writing with the S-Pen*.

If writing doesn't behave, *Settings → Writing with the S-Pen → Pen check* lists exactly what the phone sends, with every letter shown as `a`.

## Backups

Your real backup is a file you keep, because Neon's free plan keeps only a short history (about 6 hours when this was written; check [Neon's plans page](https://neon.com/docs/introduction/plans) for the current number).

- *Settings → Backup & trash*: choose **Everything** (restorable), a **readable web page** or **Markdown**, enter your password, and tap **Download**. The password is asked every time, so someone holding your unlocked phone can't take the whole notebook.
- *Settings → Restore from a backup* puts the pages back with their original dates. It never changes a page that is already there, so restoring the same file twice is safe.
- The downloaded file is **readable text**, not encrypted. Keep it somewhere private.

## If you lose the key

Everything is encrypted with `NOTES_KEYS`. If it is lost or changed, the pages already in the database **cannot be read by anyone**, not by you, not by this app, and not with a recovery code. That's what makes the encryption real.

1. **You have a copy** (password manager, the note you made at setup): put the exact value back into your host's settings and redeploy. Nothing was lost.
2. **You don't, but you have a backup file:** start over with a fresh key and an empty database (a new Neon branch, or empty the tables), run `npm run keys:generate`, create your account on `/setup`, then use *Restore from a backup*.
3. **Neither:** the old pages are gone for good. The app will keep refusing to write new pages under a different key until you start over as in step 2, on purpose, so it can't quietly mix keys.

### Changing the key on purpose (rotation)

1. Add a second key to `NOTES_KEYS` **keeping the old one**: `{"1":"…","2":"…"}`, and set `NOTES_KEY_ACTIVE=2` (locally and on your host).
2. Run `npm run keys:rotate`. It first proves it can read every page, then re-encrypts them. If an old key is missing it changes nothing.
3. Only when it says `0 still on an older key`, and you have a fresh backup, remove the old key.

## Limits worth knowing

- **The lock is a deterrent, not a safe.** It stops someone who picks up your phone or sits down at your computer. It is not protection against someone who controls the server or has your password.
- **Android's app switcher.** Natter covers the screen the instant it's hidden, but a thumbnail in the recent-apps list is ultimately up to the phone's browser, so treat that as best-effort.
- **Spellcheck is off by default.** Chrome's *Enhanced spell check* sends what you type to Google, so it's opt-in (*Settings → Writing*).
- **Offline reading isn't included.** You can write offline, but old pages need a connection (and to be unlocked) to read.
- **Handwriting (S-Pen ink pages) isn't built yet.** The page format has room for it. Samsung's "write in a text box" converts pen strokes to text in ordinary text fields. Try it in the writing page on your phone to see whether it suits you.

## For developers

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | The app |
| `npm test` | 120+ unit and API tests (encryption, lock rules, sessions, restore, rotation, fingerprint challenges) |
| `npm run test:e2e` | Real Chrome, phone-sized: sign-up, lock, offline, share, fingerprint (virtual sensor), restore and more. Builds the app and uses a throwaway database |
| `npm run db:generate` / `db:migrate` | Schema changes (Drizzle) / apply them |
| `npm run keys:generate` / `keys:rotate` | See above |

Next.js 16 (App Router), React 19, Drizzle + `pg` (Neon over TCP), embedded PGlite for local dev and tests, `@node-rs/argon2`, `@simplewebauthn`. The security headers and a per-request Content-Security-Policy are set in `src/proxy.ts`: the app can only talk to itself, with no analytics or third-party scripts or fonts.

## Where the design comes from

- [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and [Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) cheat sheets; [OWASP: testing session timeout](https://owasp.org/www-project-web-security-testing-guide/latest/4-Web_Application_Security_Testing/06-Session_Management_Testing/07-Testing_Session_Timeout) (idle limits are enforced on the server).
- [Neon: connecting from Vercel](https://neon.com/docs/guides/vercel-connection-methods) (pooled string at runtime, direct string for migrations) and [Neon plans](https://neon.com/docs/introduction/plans).
- [Standard Notes: how its app lock works](https://www.standardnotes.org/help/79) (a lock deters people nearby; it isn't cryptography).
- [Web Share Target support](https://caniuse.com/wf-app-share-targets) (works on Android, not on iPhone).
- [Spell-checking leaks in Chrome and Edge](https://www.darkreading.com/application-security/spellchecking-google-chrome-microsoft-edge-browsers-leaks-passwords).
