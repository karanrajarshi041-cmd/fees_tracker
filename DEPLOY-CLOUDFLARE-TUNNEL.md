# Cloudflare named tunnel — permanent free address, step by step

This gives your local Tuition Tracker a **permanent HTTPS address** (e.g. `https://tuition.yourdomain.com`)
that works from any phone or browser, while all records stay on your own computer. No port forwarding,
no public IP, no monthly fee.

There are two ways. **Method 1 (dashboard)** is easier — no config files. Method 2 (local config files)
is the classic route if you prefer files or the dashboard differs.

---

## Getting a domain name for free (or nearly free)

A Cloudflare **named tunnel needs a hostname inside a Cloudflare zone**, which means you must be able
to set that domain's **nameservers** to Cloudflare. That single rule decides which "free domain"
offers work:

| Offer | Free? | Works with a Cloudflare tunnel? | Notes |
| --- | --- | --- | --- |
| **eu.org** subdomain (`you.eu.org`) | ✅ forever | ✅ yes | On the Public Suffix List and allows NS delegation. **Manual approval, often 1–4 weeks**, occasionally longer. You hold the name. |
| **us.kg**, **DigitalPlat FreeDomain** (`you.dpdns.org`) | ✅ | ✅ usually | Same model, much newer / volunteer-run — verify it lets you delegate nameservers before relying on it. |
| **Free host subdomains** (`*.onrender.com`, `*.koyeb.app`, `*.pages.dev`) | ✅ | ❌ n/a | Only work if the app is *hosted there*. You can't point them at a tunnel from your PC. |
| **Freenom** (`.tk` `.cf` `.gq`) | ❌ | ❌ | Free tier is dead (paid since 2024, and unreliable since). Also carries a spam/phishing reputation — avoid. |
| **Cheap paid domain** (`.xyz`, `.top`, `.click`) | ~₹70–150 first year | ✅ yes | Renews at ₹800–1,500/yr. Most reliable option. |
| **`.in` / `.com`** | ❌ | ✅ yes | ₹899 / ₹1,479–1,699 per year at Indian registrars (2026 prices, before GST). |

**Why a free subdomain is genuinely fine here:** this app is for *you*, not the public. Parents never
see the address — they only receive SMS from your Twilio number. A long URL like
`tuition-sukdeb.eu.org` costs nothing and works exactly like a paid domain.

### Free path: eu.org + Cloudflare (the order matters)

1. **First** add the site to Cloudflare: <https://dash.cloudflare.com> → **Add a site** →
   enter the name you want (e.g. `tuition-sukdeb.eu.org`) → Free plan. Cloudflare shows two
   nameservers like `liz.ns.cloudflare.com` / `mark.ns.cloudflare.com`. **Copy them.**
2. Create a free account at <https://nic.eu.org> (verify your email), then **New Domain** →
   enter `tuition-sukdeb.eu.org` → paste those two Cloudflare nameservers → submit. It validates that
   the nameservers answer for the zone.
3. **Wait for approval** (manual, typically 1–4 weeks; it can be longer). You get an email.
4. Once approved, Cloudflare shows the zone as **Active** — now continue with the tunnel steps below.
   `https://tuition-sukdeb.eu.org` is yours permanently, free, no renewal.

Tips: apply for the exact name you'll use; don't use eu.org for anything you'd hate to lose (it's run
by volunteers, no contract); set Cloudflare's two nameservers *before* applying or the request errors.

### Nearly-free path (recommended if you want it today)

A `.xyz` with **6–9 digits only** (e.g. `482913756.xyz`) is the cheapest real domain — around
**$0.83–1/year at cost** via Cloudflare Registrar, renewing at the same price. Normal `.xyz`/`.top`/
`.click` names are ~₹70–150 for the first year. Cloudflare Registrar charges wholesale (no markup) and
requires you to use Cloudflare DNS — which is exactly what the tunnel needs. Buy, wait a few minutes
for the zone to activate, then follow the tunnel steps.

### GitHub — what it can and cannot give you

Short version: **GitHub cannot host this app and `*.github.io` cannot be used with a tunnel.** But if you
are a student, GitHub's Student Developer Pack hands you a *real* domain for a year, and that does work.

| GitHub thing | Works as your tunnel address? | Why |
| --- | --- | --- |
| `yourname.github.io` (GitHub Pages) | ❌ | GitHub owns the `github.io` zone; you cannot set its nameservers to Cloudflare, and `*.cfargotunnel.com` only resolves inside your own Cloudflare zone. Pages is also static-only — no Node, no Twilio SMS. |
| GitHub Pages as the host | ❌ | Static files only. The tuition tracker needs `server.js` running for logins, fees and SMS. |
| GitHub Actions | ❌ | Jobs are killed after a few hours and every run gets a new machine. No permanent server, no stored data. |
| GitHub Codespaces | ❌ | Free hours, but the box sleeps, the forwarded URL changes, and your data lives in a throwaway container. |
| **GitHub Student Developer Pack → Namecheap** | ✅ | One **.me** domain free for 1 year, in your name, full nameserver control → set it to Cloudflare and the tunnel works. |
| **GitHub Student Developer Pack → Name.com** | ✅ | One free domain from `.dev`, `.app`, `.live`, `.studio`, `.software` (25+ endings) for 1 year. Needs a card on file (not charged). |
| **GitHub Student Developer Pack → .TECH** | ✅ | One free `.tech` for 1 year. |

**How to get the student pack** (free): <https://education.github.com/pack> → *Start an application* →
prove you are enrolled (school/college ID showing a current date, class schedule, transcript, or an
enrolment letter). Approved usually in a few days. Then claim **one** domain — each offer can only be
redeemed once, so pick the name you want to keep.

Two cautions:
- **Teachers are not eligible.** You must be enrolled in a degree- or diploma-granting course yourself.
- It is **free for the first year only**. Renewal prices vary a lot (.me has been listed anywhere from
  ~₹450 to ~₹2,300/year), so check the cart before the free year ends. You can transfer the domain to
  Cloudflare Registrar later at normal transfer price to keep it cheap.

### Free subdomains that *do* allow Cloudflare delegation

If you want zero payment and zero waiting, these volunteer registries let you delegate nameservers
(unlike `github.io`, `afraid.org` or `duckdns.org`):

- **`yourname.is-a.dev`** — free, applied for by opening a pull request on GitHub. NS delegation to
  Cloudflare is allowed but needs a special review from the maintainer, so say in the PR that you are
  publishing a Cloudflare Tunnel service. Not guaranteed, but it is legitimate and free.
- **`yourname.us.kg` / DigitalPlat `*.dpdns.org`** — free, but verify nameserver delegation is still
  permitted before you rely on it.

Anything that only gives you a `CNAME`/`A` record (afraid.org, DuckDNS, No-IP) **cannot** point at a
tunnel — the tunnel's target record is only resolvable from inside Cloudflare.

### Using GitHub for what it *is* good at: backing up your code

Keep the project in a **private** repository so a dead laptop doesn't cost you the app. A `.gitignore`
is already included that keeps `data/` (your real students' names, phone numbers and payments) and the
`*.apk`/build output out of the repo:

```bash
cd path\to\tuition-tracker
git init
git add .
git commit -m "Tuition Tracker"
git remote add origin https://github.com/YOUR-NAME/tuition-tracker.git
git push -u origin main
```

Your records stay on your PC and in your own backups — never in a public repo.

---

## Before you start

| Requirement | Notes |
| --- | --- |
| A domain name | Free options exist — see the table above (eu.org, us.kg/DigitalPlat) — or ~₹70–150 first year for a cheap `.xyz`/`.top`. You don't have to buy it from Cloudflare. |
| The domain added to a **free Cloudflare account** | Add site → change the nameservers at your registrar to the two Cloudflare gives you → wait for “Active” (15 min–24 h). |
| Windows / macOS / Linux PC that stays on | This is your server. It must be awake while the phone app is used. |
| Tuition Tracker installed | `cd tuition-tracker && node server.js` works locally at <http://localhost:3000>. |
| Outbound UDP/TCP 7844 allowed | Cloudflare's tunnel port. Normal home Wi-Fi allows it; strict office firewalls may not. |

> **Do this first:** confirm <http://localhost:3000> opens and you can sign in **on the PC**, before
> touching Cloudflare. If that doesn't work, the tunnel can't work either.

---

# Method 1 — Dashboard (recommended, ~10 minutes)

### Step 1 — Install cloudflared

* **Windows (PowerShell as Administrator):**
  ```powershell
  winget install --id Cloudflare.cloudflared
  ```
  or download `cloudflared-windows-amd64.exe` from
  <https://github.com/cloudflare/cloudflared/releases>, rename it `cloudflared.exe`, and put it in
  `C:\Cloudflared\bin` (then add that folder to PATH).
* **macOS:** `brew install cloudflared`
* **Linux (Debian/Ubuntu):**
  ```bash
  sudo mkdir -p --mode=0755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
  sudo apt update && sudo apt install cloudflared
  ```

Check it: `cloudflared --version`

### Step 2 — Create the tunnel in the dashboard

1. Open <https://one.dash.cloudflare.com> → **Networks → Tunnels**.
2. **Create a tunnel** → choose **Cloudflared** → **Next**.
3. Name it `tuition-tracker` → **Save tunnel**.

### Step 3 — Run the connector on your PC

1. On the next screen choose your operating system (e.g. **Windows** / **Debian**).
2. Copy the command it shows. For Windows it looks like:
   ```powershell
   cloudflared.exe service install eyJhIjoi...veryLongToken...
   ```
   For Linux/macOS something like `sudo cloudflared service install eyJ...` or a
   `docker run ... tunnel --token eyJ...` line.
3. Run it **as Administrator / with sudo**. It installs cloudflared as a background service that
   starts automatically at boot — no terminal to keep open.
4. Back in the dashboard the tunnel should turn **Healthy** within ~30 seconds. Click **Next**.

> The long `eyJ...` string is the tunnel token. Treat it like a password: it can connect to your
> tunnel. Don't paste it in chats or commit it to Git.

### Step 4 — Publish the hostname

On the **Public Hostname** tab → **Add a public hostname**:

| Field | Value |
| --- | --- |
| Subdomain | `tuition` |
| Domain | `yourdomain.com` (pick from the list) |
| Path | *(leave empty)* |
| Service → Type | `HTTP` |
| Service → URL | `localhost:3000` |

**Save hostname.** Cloudflare automatically creates the DNS record
(`tuition.yourdomain.com → <tunnel-id>.cfargotunnel.com`, orange-cloud proxied) and issues the
HTTPS certificate at its edge. Your PC needs no certificate.

### Step 5 — Test it

On the **PC**, visit `https://tuition.yourdomain.com` — the Tuition Tracker sign-in / setup screen
should appear. Then try it on the **phone's browser**. If both work, the tunnel is done.

### Step 6 — Create your teacher account right now

The address is now public to anyone who knows it. Open the URL and create the account immediately —
until you do, the first visitor could claim it. Use a long password (12+ chars).

### Step 7 — Enter the address in the Android app

Open the APK → type `https://tuition.yourdomain.com` → **Connect** → sign in.
(Long-press the screen in the app any time to change it later.)

### Step 8 — Make sure `node server.js` is always running

The tunnel only forwards to `localhost:3000`. If the app isn't running you'll see **502 Bad Gateway**.

**Windows (Task Scheduler):**
1. Create `C:\tuition-tracker\start.bat` containing:
   ```bat
   @echo off
   cd /d C:\tuition-tracker
   node server.js
   ```
2. Task Scheduler → **Create Task** (not “Basic”):
   * General: name `Tuition Tracker`, tick **Run whether user is logged on or not**.
   * Triggers: **New → At startup** (optionally delay 30 seconds).
   * Actions: **New → Start a program** → `C:\tuition-tracker\start.bat`.
   * Settings: tick **Restart the task if it fails**, every 1 minute.
3. Run it once and check the task's status is *Running*; `curl http://localhost:3000/healthz` should
   answer `{"ok":true,...}`.

**Linux:** the repo ships `deploy/tuition-tracker.service`
(`sudo cp deploy/tuition-tracker.service /etc/systemd/system/ && sudo systemctl enable --now tuition-tracker`).
**macOS:** `launchd` or simply leave a Terminal window running.

### Step 9 — Stop the PC from sleeping

Windows: Settings → System → Power → **Screen and sleep** → set *Sleep* to **Never** (or set the
power plan to High performance). A sleeping PC = 502 errors.

### Optional — keep strangers out entirely (free)

Even with sign-in, you can hide the login page behind an email gate:

1. Cloudflare dashboard → **Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Application name `Tuition Tracker`, domain `tuition.yourdomain.com`.
3. Policy: **Action = Allow**, **Include → Emails** → your email address. Save.
4. Now visitors must receive a one-time PIN to even see the page.

⚠️ Caveat: the PIN screen is a browser flow. **The Android app would hit it and cannot pass it**, so
either use the app on the LAN and Access only in browsers, or skip Access and rely on the app's own
strong password.

---

# Method 2 — Local config files (classic)

Use this if you prefer everything in files, or your dashboard looks different.

### Step 1 — Log in (opens a browser, pick your domain)

```bash
cloudflared tunnel login          # creates ~/.cloudflared/cert.pem
```

### Step 2 — Create the tunnel

```bash
cloudflared tunnel create tuition-tracker
```
It prints a **tunnel ID** (UUID) and writes `~/.cloudflared/<TUNNEL-ID>.json` — the credentials file.
Keep it private.

### Step 3 — Point a hostname at the tunnel

```bash
cloudflared tunnel route dns tuition-tracker tuition.yourdomain.com
```
This creates the CNAME record. (Skipping this is the #1 reason a hostname “doesn't work”.)

### Step 4 — Write the config file

`~/.cloudflared/config.yml` — on Windows: `%USERPROFILE%\.cloudflared\config.yml`
(template also in `deploy/cloudflared-config.yml`):

```yaml
tunnel: <TUNNEL-ID>
credentials-file: /home/YOU/.cloudflared/<TUNNEL-ID>.json   # Windows: C:\Users\YOU\.cloudflared\<TUNNEL-ID>.json

ingress:
  - hostname: tuition.yourdomain.com
    service: http://localhost:3000
  - service: http_status:404      # MUST be the last rule
```

The `http_status:404` catch-all must be **last**, otherwise cloudflared refuses to start.

### Step 5 — Validate and test in the foreground

```bash
cloudflared tunnel ingress validate
cloudflared tunnel run tuition-tracker
```
Watch for `Registered tunnel connection`. Visit `https://tuition.yourdomain.com`, then `Ctrl+C`.

### Step 6 — Install as a service so it survives reboots

**Linux/macOS:**
```bash
sudo cloudflared service install
sudo systemctl enable --now cloudflared      # macOS: launchd, no systemctl needed
```

**Windows** — the service reads its config from the *system* profile, not yours:
```powershell
mkdir C:\Windows\System32\config\systemprofile\.cloudflared
copy C:\Users\%USERNAME%\.cloudflared\cert.pem        C:\Windows\System32\config\systemprofile\.cloudflared\
copy C:\Users\%USERNAME%\.cloudflared\<TUNNEL-ID>.json C:\Windows\System32\config\systemprofile\.cloudflared\
copy C:\Users\%USERNAME%\.cloudflared\config.yml      C:\Windows\System32\config\systemprofile\.cloudflared\

cloudflared.exe service install
sc start cloudflared
```
If the service won't start, check the registry value
`HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\Cloudflared` → `ImagePath` points at
`cloudflared.exe --config=C:\Windows\System32\config\systemprofile\.cloudflared\config.yml tunnel run`
(no stray quotes/spaces), then `sc stop cloudflared && sc start cloudflared`. Logs:
`C:\Cloudflared\cloudflared.log`.

Then repeat Method 1's **Step 6–9** (create the account, set the APK address, keep the app running,
prevent sleep).

---

# Verifying & troubleshooting

```bash
# 1. Is the app up locally?
curl http://localhost:3000/healthz              → {"ok":true,...}

# 2. Is a tunnel connector running?
cloudflared tunnel list                          → your tunnel listed
cloudflared tunnel info tuition-tracker           → connections shown
```

| Symptom | Cause / fix |
| --- | --- |
| **502 Bad Gateway** or Cloudflare error **1033** | 502 → the app isn't running (or wrong port). 1033 → the tunnel isn't connected. Run both. |
| Domain doesn't resolve at all | The `route dns` step was skipped, or the DNS record points elsewhere. Check DNS in the dashboard for a CNAME to `<id>.cfargotunnel.com`. |
| `cloudflared tunnel login` shows “no domains” | Domain not added / still *Pending* / logged into another Cloudflare account. |
| Tunnel service won't start (Windows) | Config must live in `C:\Windows\System32\config\systemprofile\.cloudflared\`; check the registry `ImagePath`. |
| Every path returns 404 | A `http_status:404` rule sits **above** your hostname rule. Move it last and restart the service (config isn't hot-reloaded). |
| Works on PC, fails on phone | Phone on the same Wi-Fi with a stale LAN address saved in the app — long-press and enter the HTTPS address. |
| Login works, then session drops | HTTPS is required for the `Secure` cookie the app sets behind a proxy; make sure you're using `https://` (not http). |
| Parent SMS not sending | Connect Twilio in **Settings → SMS provider**; the tunnel has nothing to do with SMS. |

# Day-to-day notes

* **Address is permanent** — it never changes, unlike a Quick Tunnel. Bookmark it on the phone.
* **Records stay on your PC** in `tuition-tracker/data/db.json`. Back up with
  **Settings → Export all records** (or copy that file). A dead hard disk loses everything.
* **Updating the app** = replace `server.js` / `public/` and restart the app process. The tunnel and
  your data are untouched.
* **PC must stay on** while you use the app on the phone. If that becomes annoying, move the server to
  a small VPS or Fly.io (`DEPLOY.md`) and point the same hostname at it.
