# Installing Tuition Tracker on an Android phone

**`TuitionTracker.apk`** is included in this folder — copy it to your phone (WhatsApp to yourself,
USB cable, Google Drive) and tap it to install. If Android asks, allow *“Install unknown apps”* for
the app you opened it with.

> **One thing to understand first:** the records live in the Node.js server (`server.js`), and a phone
> can’t run that by itself. So the APK is a small native shell (WebView) that connects to your server.
> On first launch it asks for the server address. Two ways to have one:

---

## Version history

| Version | Notes |
| --- | --- |
| 1.1 | Fixes a startup crash (`ClassCastException: ScrollView cannot be cast to LinearLayout`) — the setup panel is a `ScrollView` but was held as a `LinearLayout`. Also: v1+v2+v3 signing, `minSdk 21`, and a startup error screen. |
| 1.0 | First build. |

Installs **over** v1.0 without uninstalling (same signing key).

---

## Easiest install: straight from your server

The server also hands out the APK, so the phone can download it directly:

1. Have the server running and reachable (see Step 1 below — e.g. `http://192.168.1.5:3000`
   on your Wi-Fi, or your hosted HTTPS URL).
2. On the **phone**, open **`<server address>/app.apk`** in Chrome, e.g.
   `http://192.168.1.5:3000/app.apk`.
3. Chrome downloads it → tap the download → **Install**. Allow *“Install unknown apps”* for Chrome
   or your Files app if Android asks.

This avoids USB/WhatsApp file-transfer problems entirely.

---

## Step 1 — put the server somewhere your phone can reach

### Option A: your computer on the same Wi-Fi (free, no signup)

```bash
cd tuition-tracker
node server.js        # prints: running on http://0.0.0.0:3000
```

Find your computer's local IP (`ipconfig` on Windows, `ip addr` on Linux, `ipconfig getifaddr en0` on
macOS — something like `192.168.1.5`), allow Node through the firewall if prompted, then enter in the app:

```
http://192.168.1.5:3000
```

The phone must be on the same Wi-Fi. The computer has to be on and running `node server.js` whenever
you use the app.

### Option B: a hosted server (works anywhere, recommended for daily use)

Deploy the same folder to any Node host — Render, Railway, Fly.io, a VPS — or a free tier:

1. Push this folder to a GitHub repo.
2. On [Render](https://render.com) → **New → Web Service** → pick the repo.
3. Build command: *(none)* · Start command: `node server.js` · Environment: `PORT` is provided
   automatically.
4. You get an HTTPS URL such as `https://tuition-tracker.onrender.com` — enter that in the app.

HTTPS is strongly recommended here: with HTTPS the password, session and parent details are
encrypted in transit. (See the security notes in `README.md`.)

---

## Step 2 — install and connect

1. Install `TuitionTracker.apk`.
2. Open it, type the server address (e.g. `http://192.168.1.5:3000` or your HTTPS URL), tap **Connect**.
3. Sign in with the teacher account you created on the server — the same records as the browser.
4. **Long-press the screen** any time to change the server address. The address is shown again
   automatically if the server can’t be reached.

### What the native shell adds beyond the browser tab

| Feature | Behaviour in the APK |
| --- | --- |
| Receipt printing | Android print dialog → real printer or **Save as PDF** |
| Share receipt | Android share sheet (WhatsApp, Gmail, …) |
| CSV / JSON export | Saved to your phone’s **Downloads** folder |
| Phone number in a student record | `tel:` link opens the dialer |
| Back button | Goes back inside the app instead of closing it |

---

## Prefer not to install an APK at all?

The web app is a **PWA** (manifest + service worker included). Open the server URL in Chrome on the
phone → menu → **“Add to Home screen”**. You get the same icon, a full-screen window with no browser
chrome, and it survives being offline for the app shell. This is the fewest-steps option and updates
itself automatically. Some browsers don’t support the receipt “Share” sheet there — the APK does.

---

## Rebuilding the APK

### With Android Studio (easiest if you want to change the code)

1. **File → Open** → select the `android/` folder (not the app folder).
2. Let Gradle sync (it downloads the Android Gradle Plugin).
3. **Build → Build Bundle(s)/APK(s) → Build APK(s)** → the APK is
   `android/app/build/outputs/apk/debug/app-debug.apk`.
4. Install with `adb install -r app-debug.apk` or copy it to the phone.

### Without Gradle (command line, what produced the included APK)

Requires JDK 11+ and Android SDK build-tools 34:

```bash
cd android
ANDROID_HOME=~/Android/Sdk ./build-apk.sh      # → android/TuitionTracker.apk
```

This uses `aapt2 → javac → d8 → zipalign → apksigner` directly — fast (~5 s) and no Gradle download.

### Making a release build (for the Play Store)

A debug-signed APK is fine for your own phone, but the Play Store wants a release build signed with
your own key, uploaded as an `.aab`:

```bash
keytool -genkeypair -keystore my-release-key.jks -alias tuition \
        -keyalg RSA -keysize 2048 -validity 10000
# then in Android Studio: Build → Generate Signed Bundle / APK → Android App Bundle
```

Keep `my-release-key.jks` and its passwords safe — every future update must be signed with the same
key. Also note: apps distributed via Play must not ship a hard-coded private server credential; this
app doesn’t (each teacher signs in to their own server, and the Twilio token stays server-side).

### Changing the app name, icon or server

* Name: `android/app/src/main/res/values/strings.xml` → `app_name`
* Icon: replace `res/mipmap-*/ic_launcher.png` (and `res/drawable/ic_launcher_foreground.xml` for
  Android 8+ adaptive icons)
* Default address pre-filled at first launch: edit `serverUrl` handling in
  `MainActivity.java` (`prefs.getString("server_url", "")` → return your URL instead of `""`).

---

## If the APK won’t open or won’t install

The build fixes the two most common causes: it is now signed with **v1 + v2 + v3** schemes
(older and stricter installers accept it) and supports **Android 5.0+** (`minSdk 21`).

| What you see | What it means / fix |
| --- | --- |
| Tapping the file does nothing, or “Can’t open file” | The file arrived as something else (some chat apps rename/compress it) or the viewer can’t run it. Open `<server>/app.apk` **in Chrome on the phone** instead, or rename the download back to `TuitionTracker.apk`. |
| “For your security, your phone is not allowed to install unknown apps” | Settings → Apps → Special access → **Install unknown apps** → allow for the app you’re installing from (Chrome / Files). |
| “App not installed” / “package appears to be invalid” | An older copy with a **different signing key** is already installed — uninstall the old one first. Also check free storage (needs ~1 MB). |
| “There was a problem parsing the package” | Download is truncated or was renamed (e.g. `.zip` → `.apk`). Re-download from `<server>/app.apk` and check the size is **~74 KB**. |
| Installs, but closes immediately | The app now catches startup failures and **prints the reason on screen** — send me that text and I’ll fix it. (Earlier builds closed silently; this one can’t.) |
| Opens, then “Can’t reach the server” | Wrong address, phone on mobile data instead of the same Wi-Fi, server not running, or the firewall blocking port 3000. Test the URL in the phone’s browser first. |
| White/blank page but server is up | Open the server URL in Chrome on the phone — if it fails there too, it’s the server; if it works, tell me and I’ll adjust the WebView settings. |
| Login forgotten after a while | Sessions last 14 days or until app data is cleared. Sign in again. |
| Works, but SMS fails | Twilio isn’t configured **on the server** — in-app Settings → SMS provider. |
| Want a fresh start | Long-press → *Clear saved address*; on the server, **Settings → Delete all records**. |

Still stuck? Open Chrome on the phone, visit `chrome://inspect` from a computer, or simply tell me
the exact error text — that is usually enough to pinpoint it.
