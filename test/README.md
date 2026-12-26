# Tests

Four suites, no paid services and no internet needed. All of them run against a
throwaway `DATA_DIR`, so none of them can touch a real `data/db.json`.

| Command | What it covers | Needs |
| --- | --- | --- |
| `npm test` | `sms-helpers.test.js` — phone normalisation, sender validation, every Twilio error explanation, template rendering. `password.test.js` — Argon2id hashing (PHC format, salting, tamper/malformed rejection), legacy scrypt verification, and the live-server migration of an old account to Argon2id on login | Node 18+; `npm ci` first (for `hash-wasm`) |
| `npm run test:e2e` | `sms-e2e.sh` — the whole HTTP path: sign in, save a student, patch settings, preview, send, rate limits, malformed URLs | Node + `curl` |
| `npm run test:ui` | `ui-sms.test.js` — the message sheet and Settings screen in a DOM | `npm i -D jsdom` |
| `npm run test:all` | all three | both of the above |

`node --test test/` (a bare directory) does not resolve in every Node version —
always name the file, which is what `package.json` does.

`test:ui` skips with a one-line notice when jsdom is absent, because jsdom is a
dev-only extra. If jsdom is installed somewhere else, point the test at it:
`JSDOM_PATH=/path/to/node_modules/jsdom node test/ui-sms.test.js`.

## `fake-twilio.js`

`test/sms-e2e.sh` starts `test/fake-twilio.js` on port 39300 and boots the app with
`TWILIO_API_BASE` pointed at it. The mock picks its behaviour from the prefix of
the Account SID you save in Settings, so a test can walk the app through every
kind of refusal a real Twilio account gives:

| Account SID starts with | What the mock does |
| --- | --- |
| `ACtrial` | account `type: "test"`; sends fail with code **21612** (trial / unverified number) |
| `ACfull` | account `type: "full"`; sends **succeed** |
| `ACbadfrom` | sends fail with code **21606** (bad sender number) |
| `ACauth` | sends fail with code **20003** (bad credentials) |
| `ACnone` | sends fail with code **20024** (no balance) |
| `AC572` | account `type: "test"`; sends fail with code **572002** — Twilio's wording for a trial account with no eligible sender number, which contains no "trial account" phrase |

Because the failure text comes from the mock and not from the app, the e2e run
proves the app *surfaces* what Twilio actually said — the thing that used to be
reduced to a useless `(code 400)`.

Ports: override with `APP_PORT` / `TW_PORT` if 39300/39310 are busy.

## Adding a case

- Rule of thumb: assert on what the teacher's phone receives (JSON fields, DOM
  text), not on internals.
- The e2e helpers are `has`, `hasnt`, `eq` — `has '<substring>' "$(out)" "label"`.
- Anything that must not regress: a failed send must leave `paidAt` null and
  `sms.status` `"failed"`; `/%` must answer 400 and leave the server alive.
- Passwords: a stolen `db.json` must never contain a plaintext password or a
  fast hash — new accounts and migrated legacy accounts store only an
  `$argon2id$…` PHC string (see `password.test.js`).
