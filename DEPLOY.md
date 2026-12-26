# Getting a live server address

The phone app (and any browser) needs a URL that reaches your server from anywhere. That means
putting the server online. Four ways, easiest first.

| Option | Cost | Address stays the same? | Your records | Best for |
| --- | --- | --- | --- | --- |
| **A. Cloudflare Quick Tunnel** | Free | ❌ new URL each time you start it | stay on your PC ✅ | Trying it on your phone today |
| **B. Cloudflare named tunnel** | Free (+ a domain) | ✅ permanent | stay on your PC ✅ | Free + permanent, PC always on |
| **C. Fly.io** | ~$2–3 / month | ✅ permanent | on a persistent volume ✅ | **Recommended for daily use** |
| **D. Render** | Free to try, $7+/mo to be safe | ✅ permanent | ⚠️ **free tier loses data on restart** | Quick experiments only |
| **E. Your own VPS** | ~$4–5 / month | ✅ permanent | ✅ | Full control |

Never put real student records on a host whose disk is reset — see the Render warning in option D.

---

## A. Cloudflare Quick Tunnel — free, ~5 minutes, no account

Gives your local server a public HTTPS address and keeps the data on your own computer.

1. Keep the server running in one terminal:
   ```bash
   cd tuition-tracker
   npm ci   # one-time: installs hash-wasm (Argon2id password hashing)
   node server.js
   ```
2. Install `cloudflared` and open a **second** terminal:
   * **Windows:** download `cloudflared-windows-amd64.exe` from
     <https://github.com/cloudflare/cloudflared/releases>, rename it to `cloudflared.exe`, then:
     ```powershell
     .\cloudflared.exe tunnel --url http://localhost:3000
     ```
   * **macOS:** `brew install cloudflared && cloudflared tunnel --url http://localhost:3000`
   * **Linux:** `sudo apt install cloudflared` (or the `.deb` from the releases page), then
     `cloudflared tunnel --url http://localhost:3000`
3. It prints something like:
   ```
   https://quiet-marble-otter.trycloudflare.com
   ```
   That is your **live server address**. Type it into the phone app (or open it in any browser).
4. Want to keep strangers out? Add Cloudflare's built-in email gate (free, one-time PIN):
   ```bash
   cloudflared tunnel --url http://localhost:3000 --allowed-mail you@example.com
   ```
   Note: the PIN screen is a browser flow, so a phone **app** connecting directly would hit it —
   use this flag only when you'll open the app in a browser.

**Limits:** the URL changes every time you restart `cloudflared`, and it stops working when the
command or your PC stops. Cloudflare calls Quick Tunnels “for testing and development”. For a
permanent free address, use option B (named tunnel on a domain you own).

---

## B. Cloudflare named tunnel — free, permanent address

**→ Full click-by-click walkthrough with troubleshooting: [`DEPLOY-CLOUDFLARE-TUNNEL.md`](DEPLOY-CLOUDFLARE-TUNNEL.md)**

Needs a domain added to a free Cloudflare account. One-time setup:

```bash
cloudflared tunnel login                                   # pick your domain in the browser
cloudflared tunnel create tuition                          # creates a tunnel + credentials file
cloudflared tunnel route dns tuition tuition.example.com   # permanent hostname
cloudflared tunnel run --url http://localhost:3000 tuition
```

Then make it survive reboots: `sudo cloudflared service install` (Linux) or run it as a Windows
service/Task Scheduler entry. Your address is `https://tuition.example.com`, forever.

---

## C. Fly.io — recommended permanent host (~$2–3/month, persistent disk)

The repo already contains a `Dockerfile` and `fly.toml` (region `bom` = Mumbai).

```bash
# one-time
curl -L https://fly.io/install.sh | sh          # Windows: pwsh -Command "iwr https://fly.io/install.ps1 -useb | iex"
fly auth signup                                  # or: fly auth login
cd tuition-tracker
fly launch --copy-config --no-deploy             # pick a unique app name when asked
fly volumes create tuition_data --size 1 --region bom
fly deploy
fly open                                         # → https://<your-app>.fly.dev
```

* The volume is mounted at `/data`, and `DATA_DIR=/data` is already set in `fly.toml`, so
  `db.json` survives deploys and restarts.
* Back up by downloading `/api/export` from the app (Settings → Your data), or
  `fly ssh console -C "cat /data/db.json" > backup.json`.
* Update later with `fly deploy`; data stays.

---

## D. Render — free is fine to *try*, not to *keep* records

Render gives a permanent `https://…onrender.com` address in a couple of clicks, but per Render's own
docs: **free web services have an ephemeral filesystem** — any file written is lost on redeploy,
restart or spin-down (and free services spin down after 15 minutes of inactivity, taking ~1 minute
to wake). Free instances also **cannot** attach a persistent disk.

If you use it anyway:
1. Push this folder to GitHub.
2. Render → **New → Web Service** → your repo → Language: *Node*.
3. Build command: `npm ci --omit=dev` · Start command: `node server.js` · Plan: **Free**.
4. Health check path: `/healthz` (or paste the `render.yaml` blueprint).
5. **Export your records regularly** (Settings → Export all records) — otherwise a restart can wipe them.

To keep data, switch the service to **Starter ($7/mo)** and add a disk mounted at `/var/data`
with `DATA_DIR=/var/data`. `render.yaml` already contains that (commented) config.

---

## E. Your own VPS (DigitalOcean, Hetzner, Linode… ~$4–5/month)

```bash
# on the server (Ubuntu/Debian), as a user named tuition
sudo apt update && sudo apt install -y nodejs caddy
sudo mkdir -p /opt/tuition-tracker /var/lib/tuition-tracker
sudo chown -R tuition:tuition /opt/tuition-tracker /var/lib/tuition-tracker
# copy server.js, public/, package.json into /opt/tuition-tracker
sudo cp deploy/tuition-tracker.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now tuition-tracker
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile     # edit the domain first
sudo systemctl reload caddy                        # HTTPS is automatic
```

Records live in `/var/lib/tuition-tracker/db.json` (outside the code folder, so updates never touch
them). Point your domain's A record at the server's IP first.

---

## After deploying — three things to do

1. **Enter the address in the phone app.** Open the APK → type `https://your-address` → **Connect**.
   (Long-press to change it later.) The same URL works in any browser, and supports
   *Add to Home screen*.
2. **Create your teacher account** on first visit — do this immediately, since anyone who finds the
   URL before you do could claim it.
3. **Set the SMS provider** in Settings (Twilio SID, token, sender number — or a Messaging Service
   SID for an Indian DLT sender ID) and then **send yourself a test message** from that same screen.
   A green “Connected” only proves the credentials: a **Trial** account still refuses every parent
   number you have not verified, and only the test reveals that. If you would rather not pay per SMS,
   leave the provider on **None** and use the WhatsApp / Copy buttons on the message screen — they
   cost nothing and need no setup. See *Connecting real SMS* in README.md.

## Backups (do this monthly)

* **Settings → Export all records** → JSON file (contains everything).
* Or copy `db.json` off the server / volume.
* Keep a copy somewhere that is not the server itself.

## Security checklist

* ✅ Serve over **HTTPS** — the app marks the session cookie `Secure` automatically when it detects
  HTTPS via `X-Forwarded-Proto` (Fly, Render, Caddy all send it).
* ✅ Use a long password (12+ characters) for the teacher account.
* ✅ Never commit `data/` or `db.json` to a public repo — it holds parent phone numbers and password
  hashes. `.gitignore` in the repo covers `android/local.properties`; add `data/` yourself if you fork.
* ✅ The Twilio auth token lives only on the server and is never sent back to the browser.
* ✅ If the URL leaks, change the password (**Settings → Security**) — that signs out every other
  session.

## Quick reference: what each thing is

| Value | Where it comes from |
| --- | --- |
| `PORT` | Set by the host; defaults to `3000` |
| `DATA_DIR` | Where `db.json` lives; defaults to `./data`. Point it at the mounted volume |
| `/healthz` | Returns `{"ok":true}` — use it as the platform health check |
| `/app.apk` | Download URL for the Android app |
| Settings → *Phone app (Android)* | Shows the exact address to type into the app |
