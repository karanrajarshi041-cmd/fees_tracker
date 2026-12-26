# Tuition Tracker

A small, phone-first app for a tuition teacher to manage students, monthly fees, attendance and
parent messages — with **real SMS sending** through Twilio.

Built as a single small Node.js app: one install step (`npm ci` — the only dependency is
`hash-wasm`, used for Argon2id password hashing), no build step, no database server.
Records live in `data/db.json` on the machine you run it on.

It runs in any browser, installs to an Android home screen as a PWA, and an Android APK
(`TuitionTracker.apk`, source in `android/`) is included — see **`BUILD-APK.md`**.

```bash
cd tuition-tracker
npm ci             # one-time: installs hash-wasm (Argon2id password hashing)
npm start          # or: node server.js
# open http://localhost:3000
```

Want a **live address** you can reach from your phone anywhere? See **`DEPLOY.md`** for the options
(free Cloudflare tunnel, Fly.io with a persistent volume, Render, your own VPS) and
**`DEPLOY-CLOUDFLARE-TUNNEL.md`** for the step-by-step free permanent-address route.

Node 18 or newer is required (it uses the built-in `fetch`).

---

## First run

1. Open the app — the sign-in card has two tabs: **Log in** and **New account**. On an empty server it
   opens on **New account** (there is no default password).
2. Enter your name, a username and a password of at least 8 characters. This is the only account and
   it protects all student and parent information.
3. You land on the dashboard. Add your first student, then open **Fees** — a fee record for each
   student is created automatically for the month you are looking at.

### Coming back later (or on another device/browser)

* Open the app and use the **Log in** tab with the username and password you created before. Records
  live in `data/db.json` on the server, never in the browser — signing in always shows the same,
  original data. Clearing site data or using a different phone does not lose anything.
* The last username used on that device is remembered, and the screen shows a masked reminder of the
  account that exists on the server (e.g. `su•••b`) so a returning teacher knows what to type.
* Usernames are matched ignoring capitalisation and surrounding spaces (`Sukdeb `, `SUKDEB` and
  `sukdeb` are the same account). Passwords are case-sensitive and are never trimmed.
* **New account** is deliberately refused once an account exists — creating a second login would leave
  the original records locked behind the first one. If the password is truly lost, reset it on the
  server (see *Protecting student data*).
* If `db.json` was restored or moved and contains students but no account, the **New account** tab
  says so and creating an account unlocks those records; nothing is deleted.

Want to click around with sample data first? `npm run seed` creates a teacher account
(`teacher` / `tuition1234`) plus four demo students, fees, attendance and a schedule.
Delete it all later with **Settings → Delete all records**.

---

## What's inside

**Students** — name, parent/guardian name and phone, monthly fee, class or subject, enrollment date
and free-text notes. Search by name, parent, phone or class; filter by class. Each student page shows
paid total, outstanding amount, attendance counts, full payment history and a notes feed.

**Fees** — one record per student per month with the status derived automatically:

| Status | Meaning |
| --- | --- |
| Paid | a payment date is recorded |
| Due | the current month, not yet paid |
| Overdue | any earlier month, not yet paid |
| Upcoming | a future month, not yet due |

Recording a payment captures the amount, payment date, method (Cash, UPI, Bank transfer, Card,
Cheque, Other) and an optional note. You can change the month being viewed at any time; older unpaid
months stay visible as Overdue until they are settled.

**Parent SMS** — marking a fee paid immediately offers the confirmation message, pre-filled from the
student record and that fee:

> Hello [Parent Name], we received [Amount] for [Student Name]’s tuition fees for [Month].
> Thank you. — Sukdeb Karan

The message is always shown in an editable box first, then a second confirmation dialog naming the
recipient, before anything is sent. Each fee remembers:

* whether the message was **sent**, **failed** (with the provider's error text) or never attempted,
* the exact time and the provider message ID,
* the delivered body, and the current carrier status (refreshable, e.g. `queued → delivered`).

**Duplicate protection** is enforced on the server, not just in the UI: once a fee's message has been
sent, a normal send attempt is rejected (HTTP 409) and the UI switches to an explicit
“Message already sent — Resend?” warning. Unpaid fees can also be sent a reminder message, using the
separate reminder template.

**Attendance** — pick a date, mark each student Present / Absent / Late (or “All present”). Saves on
every tap. Tap the same button again to clear a mark.

**Schedule & notes** — a weekly class timetable plus a feed of student notes.

**Reports** — month picker with collected/unpaid totals, breakdown by payment method, and
**Export CSV** (opens in Excel/Sheets, includes SMS status and errors) plus a printable report.
Every record exports as a JSON backup from **Settings → Your data**.

**Receipts** — every paid fee has a receipt with a receipt number and the SMS note; print it, save as
PDF, or share it as text through the phone's share sheet (WhatsApp, etc.).

**Settings** — teacher name (used as the SMS signature), currency symbol, SMS provider credentials,
the two message templates, password change, data export and “delete all records”.

---

## Connecting real SMS (Twilio)

Out of the box the app is in **no provider** mode: messages are never sent and never marked as sent.
If you try, it explains what is missing instead of pretending.

1. Create a Twilio account and get a sender number that can send SMS.
2. In the app open **Settings → SMS provider**, choose **Twilio**, and paste:
   * **Account SID** — starts with `AC…`, 34 characters
   * **Auth token**
   * **Sender number** in E.164 format, e.g. `+14155551234` — a number your Twilio account owns.
     A brand name such as `TUITION` is rejected here, because Twilio only accepts one through a
     **Messaging Service SID** (`MG…`, console → Messaging → Messaging Services). For India that
     service holds your DLT-registered sender ID; leave it blank if you use a real number.
   * **Country code for saved numbers** — default `+91`. Parents are typed as `98765 43210`; the
     app stores `+919876543210` so Twilio and WhatsApp always get a complete number.
3. Tap **Check Twilio connection**, then send yourself one with the **Test** box. The check proves
   the credentials; only the test proves a message can actually go out.

### When a message fails

Every failure now says what Twilio said, in plain words, with the steps that fix it — not
`(code 400)`:

| What you see | What it means | What to do |
| --- | --- | --- |
| “still a **Trial** account” / “No Twilio trial phone number is assigned” (572002) | Twilio blocks trial accounts from any number you have not verified | Add the parent under console → Messaging → Tools → **Verified Caller IDs**, or upgrade (add a payment method). No setting in this app can bypass it |
| “`8900654896` is not a Twilio sender” | Twilio **sells no Indian numbers**, so your own mobile number can never be a sender | Use a number listed under console → Phone Numbers → Active, or register a DLT sender ID in a Messaging Service and enter its `MG…` SID |
| “Sender number is not usable” (21606) | the From number is not owned by your account, or is a brand name | Use an Active number from console → Phone Numbers, or set a Messaging Service SID |
| “not a complete phone number” | the student's number is stored without a country code | Open the student and save the number; existing records are repaired automatically on the next send |
| “replied STOP” (21610) | the parent unsubscribed | Ask them to text START, or use WhatsApp |
| “no credit” / “insufficient balance” | prepaid balance exhausted | Top up, or use WhatsApp |
| “could not reach Twilio” | network problem at the moment of sending | Check console → Messaging → Logs before retrying, so you don't send twice |

**A failed message never marks the fee as paid and never claims delivery.** The message is stored
as `failed` with Twilio's error code, and the fee card shows it.

If the sender box holds something Twilio can never use, the app **refuses the send instead of
dialling Twilio** — no phantom "failed" entries, and Twilio is not billed its per-attempt fee. The
same list appears in Settings, in the message sheet, and on the failure screen.

### Free routes: WhatsApp, your own SMS app, Copy

Every message sheet has three extra buttons — **Send on WhatsApp**, **Use my SMS app**, **Copy
text** — and they appear on the failure screen too. They send from your own phone: nothing to
configure, nothing to pay for, no Twilio account involved. If you only message a handful of parents
a day, set **SMS provider = None** and use WhatsApp; the fee record keeps the message exactly as
before.

Notes:

* The auth token is stored server-side only and is never returned to the browser (the UI shows a
  masked hint).
* A message is marked **sent** only after Twilio accepts it and returns a message SID; a Twilio error
  is stored as a delivery error and shown on the fee card.
* The **reminder body uses `Rs 1,500`, not `₹1,500`, on purpose.** `₹` is not in the GSM-7 alphabet,
  and one non-GSM-7 character flips an SMS to UCS-2, shrinking a segment from 160 characters to 70 —
  the same reminder would then bill as three parts. Receipts and the screen still show `₹`. Keep the
  templates free of curly apostrophes (`’`) and em dashes for the same reason.
* Test suites live in `test/` — `npm run test:all` (see `test/README.md`). The end-to-end run uses a
  local fake Twilio, so it never sends a real message.
* For local testing against a Twilio-compatible endpoint you can set `TWILIO_API_BASE`
  (e.g. `TWILIO_API_BASE=http://127.0.0.1:4999 npm start`). Leave it unset in production.
* `PORT` and `HOST` environment variables override the defaults (`3000`, `0.0.0.0`).
* `DATA_DIR` sets where `db.json` is stored (default `./data`) — point it at a mounted volume when
  hosting, so records survive deploys.
* `GET /healthz` for uptime checks; `GET /app.apk` serves the Android build.

---

## Protecting student data

* Single teacher account; passwords hashed with **Argon2id** (19 MiB memory, 2 iterations — the
  OWASP minimum) and a fresh random per-password salt, stored as a one-way PHC string
  (`$argon2id$v=19$m=19456,t=2,p=1$…`). A thief who steals `data/db.json` cannot read the password
  back or brute-force it cheaply on a GPU — Argon2id is deliberately memory-hard. Accounts created
  before this change (old scrypt hashes) still sign in and are upgraded to Argon2id automatically
  on their next successful login. See `password.js`.
* `data/db.json` itself is written owner-only (`0600`) where the filesystem allows it, because it
  also contains parent phone numbers.
* Sessions are random 32-byte tokens, stored hashed server-side, valid 14 days, carried in an
  `HttpOnly`, `SameSite=Lax` cookie. The same token is also returned to the browser and sent as an
  `Authorization: Bearer` header so the app keeps working when cookies are blocked (embedded frames,
  some Safari setups). Changing the password signs out other sessions.
* Every API route except sign-in/setup/session-check requires a valid session; there is no public
  data endpoint.
* Login attempts are rate limited (8 tries per 10 minutes per client + username); the sign-in tab then
  counts the lock down and re-enables itself.
* `HIDE_USERNAME_HINT=1` removes the masked username reminder from the sign-in screen. `/api/session`
  is public, so by default it reveals that an account exists plus a mask such as `su•••b` (the teacher's
  display name was already public there before this change).
* No third-party scripts, fonts or analytics — the UI is plain HTML/CSS/JS served locally.

**Before using this with real families**, put it behind HTTPS (a reverse proxy such as Caddy or nginx,
or a host that terminates TLS) so the session cookie and passwords are not sent in clear text. Then
add `Secure` to the cookie in `createSession()` in `server.js`. Back up `data/db.json` — it contains
everything; **Settings → Export all records** produces the same content as a JSON download.

---

## Files

```
server.js              HTTP server, auth, storage, fee logic, Twilio integration
public/index.html      app shell
public/app.js          all views, sheets and client logic
public/styles.css      mobile-first design system
public/manifest.webmanifest, public/sw.js   installable PWA (icon, offline shell)
public/icon-*.png      app icons
seed.js                optional demo data
Dockerfile, fly.toml, render.yaml, deploy/   hosting configs (see DEPLOY.md)
android/               Android wrapper project (WebView shell) + build-apk.sh
TuitionTracker.apk     ready-to-install Android build
BUILD-APK.md           phone install / hosting / rebuild guide
test/                  unit, end-to-end (fake Twilio) and DOM tests — see test/README.md
data/db.json           your records (created on first write — keep it private, back it up)
```

Reset everything (students, fees, attendance, notes, account) by deleting `data/db.json` while the
app is stopped.
