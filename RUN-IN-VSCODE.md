# Running Tuition Tracker in VS Code

You only need **Node.js 18 or newer**, one one-time `npm ci` (installs `hash-wasm` for Argon2id password hashing), no build step, no database to set up.

## 1. Get the code open

1. Download `tuition-tracker.zip` and **unzip it** (right-click → Extract All / `unzip tuition-tracker.zip`).
2. In VS Code: **File → Open Folder…** → choose the `tuition-tracker` folder
   (the one containing `server.js`). Opening the folder — not a single file — is what makes
   the built-in terminal and the debug config work.

## 2. Check Node is installed

Open a terminal in VS Code (**Ctrl + `** on Windows/Linux, **⌘ + `** on macOS) and run:

```bash
node --version
```

You should see `v18.x` or higher. If the command is not found, install the LTS build from
<https://nodejs.org>, then reopen VS Code so it picks up the new `PATH`.

## 3. Start the app

Two identical ways — pick either:

**Option A — debug with F5 (recommended)**
Press **F5**. The included `.vscode/launch.json` starts `server.js` in the integrated terminal and
attaches the debugger, so breakpoints in `server.js` work.

**Option B — terminal**

```bash
npm ci           # one-time only: installs the Argon2id hashing library
npm start        # or: node server.js
```

Either way you should see:

```
Tuition Tracker running on http://0.0.0.0:3000
SMS provider: none (not configured)
```

## 4. Open it in the browser

* Ctrl/Cmd + click the `http://0.0.0.0:3000` link in the terminal, or
* go to <http://localhost:3000>, or
* inside VS Code: **Ctrl+Shift+P → “Simple Browser: Show” → `http://localhost:3000`**
  (handy on a phone-width panel; press `F1` → Toggle Developer Tools to emulate a phone).

The first screen asks you to **create your account** (name, username, password of 8+ characters).
Then add a student and open the Fees tab.

## 5. Stopping, restarting, editing

* **Stop the server:** click in the terminal and press **Ctrl + C** (or the red stop button if you
  launched with F5).
* **Front-end changes** (`public/*.html`, `app.js`, `styles.css`): just reload the browser — no restart.
* **Server changes** (`server.js`): stop and start again (Ctrl + C, then F5 / `npm start`).
* If you use F5 with a breakpoint, remember the app will look “frozen” while it is paused.

## Common problems

| Message | Fix |
| --- | --- |
| `Error: listen EADDRINUSE :::3000` | Something already uses port 3000 (often an earlier run). Stop it, or start on another port: `PORT=3100 npm start` (macOS/Linux) / `$env:PORT=3100; npm start` (PowerShell). |
| `node: command not found` | Node.js isn’t installed or not on `PATH` — install the LTS from nodejs.org and restart VS Code. |
| Page loads but buttons do nothing | You opened `public/index.html` directly (file://) or via the **Live Server** extension. It must be served by `node server.js` — the API lives there. |
| Signed in, then logged out on restart | Sessions live in `data/db.json`; deleting that file wipes the account and all records. |
| `npm start` says “Missing script” | You’re in the wrong folder — the terminal must be inside `tuition-tracker` (see `package.json`). |

## Where your data is

Everything is stored in `data/db.json` (created on first save). It contains parent phone numbers and
password hashes, so:

* don’t commit it to a public Git repo — add `data/` to `.gitignore`:
  ```bash
  echo "data/" >> .gitignore
  ```
* back it up, or use **Settings → Export all records** for a JSON copy;
* **Settings → Delete all records** clears students/fees/attendance/notes but keeps your account.

## Sending real SMS

Nothing is sent until a provider is connected: **Settings → SMS provider → Twilio** → paste Account
SID, Auth token and sender number (E.164, e.g. `+14155551234`) → **Check Twilio connection** → save.
Until then a failed attempt is recorded as *not sent*, never as delivered. Details and caveats
(trial-account verification, HTTPS) are in `README.md`.
