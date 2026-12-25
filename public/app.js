'use strict';
/* Tuition Tracker — front-end (vanilla JS, no build step) */

/* ------------------------------------------------------------------ helpers */
const appEl = document.getElementById('app');
const printEl = document.getElementById('print-area');
const toastEl = document.getElementById('toasts');

const state = { session: null, settings: null, students: [], routeSeq: 0 };
const TOKEN_KEY = 'tt_token';
const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
const setToken = (t) => { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ } };
// Remembering the last username on this device is what lets a returning teacher
// log straight back into their old records instead of creating a second account.
const LAST_USER_KEY = 'tt_last_user';
const getLastUser = () => { try { return localStorage.getItem(LAST_USER_KEY) || ''; } catch { return ''; } };
const setLastUser = (u) => { try { u ? localStorage.setItem(LAST_USER_KEY, String(u).slice(0, 80)) : localStorage.removeItem(LAST_USER_KEY); } catch { /* private mode */ } };
let currentSheet = null;

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CURRENCY = () => (state.settings && state.settings.currency) || '₹';
function money(n) {
  const v = Number(n || 0);
  return CURRENCY() + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v);
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function monthLabel(m) {
  const mm = /^(\d{4})-(\d{2})$/.exec(String(m || ''));
  return mm ? `${MONTHS[Number(mm[2]) - 1]} ${mm[1]}` : String(m || '');
}
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function currentMonth() {
  return todayIso().slice(0, 7);
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(String(iso).length <= 10 ? `${iso}T00:00:00` : iso);
  if (isNaN(d)) return String(iso);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return String(iso);
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}
const statusLabel = { paid: 'Paid', due: 'Due', overdue: 'Overdue', upcoming: 'Upcoming' };
const pillFor = (status) => `<span class="pill ${status}">${statusLabel[status] || status}</span>`;

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  toastEl.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function api(path, { method = 'GET', body } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  const token = getToken();
  if (token) opts.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (res.status === 401 && !path.startsWith('/api/session') && !path.startsWith('/api/login') && !path.startsWith('/api/setup')) {
    setToken('');
    state.session.authed = false;
    renderAuth();
    throw new Error('Please sign in again.');
  }
  let data = {};
  try { data = await res.json(); } catch { /* non-json */ }
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.data = data;
    throw err;
  }
  return data;
}

async function copyText(text, label = 'Copied') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(`${label}: ${text}`, 'ok');
  } catch {
    toast('Select and copy the address manually: ' + text, 'err');
  }
}

async function downloadFile(url, filename) {
  try {
    const token = getToken();
    const res = await fetch(url, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Download failed (${res.status})`);
    }
    const blob = await res.blob();

    // Inside the Android app, hand the file to the native Downloads folder
    if (window.AndroidBridge && window.AndroidBridge.saveFile) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      const savedTo = window.AndroidBridge.saveFile(filename, blob.type || 'application/octet-stream', btoa(binary));
      toast(`Saved to ${savedTo}`, 'ok');
      return;
    }

    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Download started', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}

/* -------------------------------------------------------------------- icons */
const ICON = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.8V21h14V9.8"/><path d="M9.5 21v-6h5v6"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M2.8 20a6.2 6.2 0 0 1 12.4 0"/><path d="M16.5 5.3a3.2 3.2 0 0 1 0 5.9"/><path d="M18 14.4a6.2 6.2 0 0 1 3.2 5.6"/></svg>',
  rupee: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4h10"/><path d="M7 8.5h10"/><path d="M14 4c0 4-3 4.5-7 4.5"/><path d="M7.5 8.5c0 4.5 3.5 5 6.5 5H16l-6 6.5"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5 9 17l10.5-10.5"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  sms: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 12.5a7.5 7.5 0 0 1-7.5 7.5H8l-4.5 3v-4.6A7.5 7.5 0 0 1 11 4h2a7.5 7.5 0 0 1 7.5 7.5z"/></svg>',
  receipt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9.5 8h5M9.5 12h5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4 2.5 20h19z"/><path d="M12 10v4.5M12 17.4v.2"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.2"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 3h3l1.5 4-2 1.5a11 11 0 0 0 5 5L15.5 11l4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.2 2 2 0 0 1 6.5 3z"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.4-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.4l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11a2 2 0 1 1 0 4 1.7 1.7 0 0 0-1.6 0z"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h9l5 5v11H5z"/><path d="M14 4v5h5"/><path d="M8.5 13h7M8.5 16.5h4.5"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V4.5h5V7M6 7l1 13h10l1-13"/></svg>',
  print: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8V3h10v5"/><rect x="3.5" y="8" width="17" height="8" rx="2"/><path d="M7 13h10v8H7z"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="M8 8l4-4 4 4"/><path d="M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12"/><path d="M8 12l4 4 4-4"/><path d="M5 20h14"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4H5.5v16H9"/><path d="M14 8l4 4-4 4M18 12H9"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4l10-10-4-4L4 16z"/><path d="M13.5 5.5 18 10"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5.6 12 5.6 21.5 12 21.5 12 18 18.4 12 18.4 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4l16 16"/><path d="M9.6 5.9A9.7 9.7 0 0 1 12 5.6c6 0 9.5 6.4 9.5 6.4a17.4 17.4 0 0 1-2.6 3.4"/><path d="M6.2 8A16.7 16.7 0 0 0 2.5 12S6 18.4 12 18.4c1.4 0 2.7-.4 3.9-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="12" r="3.5"/><path d="M11.5 12H21l-1.6 3H17l-1.4 2.6"/><path d="M18 12v2.6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M15 6.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v8.5A1.5 1.5 0 0 0 5 15h1.5"/></svg>',
};

/* Hand a message to WhatsApp or the phone's own SMS app — the two ways to
   message a parent that cost nothing and need no provider.
   Inside the APK, https:// links stay in the WebView (MainActivity only passes
   non-http schemes to Android), so the native scheme has to be used there. */
function openShareTarget(kind, digits, text) {
  const enc = encodeURIComponent(text || '');
  const inApp = Boolean(window.AndroidBridge);
  const url = kind === 'whatsapp'
    ? (inApp ? `whatsapp://send?phone=${digits}&text=${enc}` : `https://wa.me/${digits}?text=${enc}`)
    : `sms:${digits}?body=${enc}`;
  try {
    if (inApp) window.location.href = url;
    else window.open(url, '_blank');
    toast(kind === 'whatsapp' ? 'Opening WhatsApp… no WhatsApp? Use Copy.' : 'Opening your Messages app…', 'ok');
  } catch {
    toast('Could not open it — copy the message instead.', 'err');
  }
}

/* ---------------------------------------------------------------- shell/nav */
const NAV = [
  { href: '#/dashboard', label: 'Home', icon: 'home' },
  { href: '#/students', label: 'Students', icon: 'users' },
  { href: '#/fees', label: 'Fees', icon: 'rupee' },
  { href: '#/attendance', label: 'Attendance', icon: 'check' },
  { href: '#/more', label: 'More', icon: 'more' },
];

function shell(contentHtml) {
  const hash = location.hash || '#/dashboard';
  const activeFor = (href) => {
    const base = href.replace('#/', '');
    return hash.startsWith(`#/${base}`) ? 'active' : '';
  };
  appEl.innerHTML = `
    <header class="topbar" id="topbar"></header>
    <main class="view" id="view">${contentHtml}</main>
    <nav class="navbar">
      ${NAV.map((n) => `<a href="${n.href}" class="${activeFor(n.href)}">${ICON[n.icon]}<span>${n.label}</span></a>`).join('')}
    </nav>`;
}

function setHeader({ title, sub = '', back = '' }) {
  const el = document.getElementById('topbar');
  if (!el) return;
  el.innerHTML = `
    ${back ? `<button class="icon-btn" data-nav="${back}" aria-label="Back">${ICON.back}</button>` : `<div class="logo">T</div>`}
    <div class="grow" style="min-width:0">
      <div class="title">${esc(title)}</div>
      ${sub ? `<div class="sub">${esc(sub)}</div>` : ''}
    </div>`;
  const btn = el.querySelector('[data-nav]');
  if (btn) btn.addEventListener('click', () => { location.hash = btn.dataset.nav; });
}

/* -------------------------------------------------------------------- auth */
/* The sign-in screen is a two-tab card:
     "Log in"      — a returning teacher signs in and gets their old records back.
     "New account" — offered only when this server has no account yet.
   authAccount is refreshed from /api/session and from the login/setup error
   payloads, so the tabs always reflect what the server actually holds. */
let authTab = '';
let authDraft = { username: '' };
let authLockUntil = 0;
let authLockTimer = null;
let authAccount = { hasAccount: false, usernameHint: '', accountCount: 0, hasRecords: false };

function syncAuthAccount(src) {
  if (!src || typeof src !== 'object') return;
  const hasAccount = typeof src.hasAccount === 'boolean'
    ? src.hasAccount
    : (typeof src.needsSetup === 'boolean' ? !src.needsSetup : undefined);
  if (hasAccount === undefined) return;
  authAccount = {
    hasAccount,
    usernameHint: String(src.usernameHint || ''),
    accountCount: Number(src.accountCount) || (hasAccount ? 1 : 0),
    hasRecords: Boolean(src.hasRecords),
  };
}

function hintLine() {
  if (!authAccount.hasAccount || !authAccount.usernameHint) return '';
  return `<div class="alert info">${ICON.info}<div>This server has ${authAccount.accountCount > 1 ? `${authAccount.accountCount} accounts` : 'one account'} — the username looks like <strong class="mono">${esc(authAccount.usernameHint)}</strong>. Sign in to open your previous records.</div></div>`;
}

function passwordField(autocomplete, placeholder) {
  return `
    <label class="field">
      <span class="lbl">Password</span>
      <span class="pw-wrap">
        <input id="auth-password" type="password" name="password" autocomplete="${autocomplete}" placeholder="${placeholder}" required />
        <button type="button" class="pw-toggle" id="pw-toggle" aria-label="Show password">${ICON.eye}</button>
      </span>
    </label>`;
}

function renderAuth(errorMsg = '', opts = {}) {
  if (opts.tab) authTab = opts.tab;
  if (!authTab) authTab = authAccount.hasAccount ? 'login' : 'setup';
  const isLogin = authTab === 'login';
  const locked = authLockUntil > Date.now();
  const typedUser = authDraft.username || getLastUser();

  let body = '';
  if (isLogin) {
    if (!authAccount.hasAccount) {
      body = `
        <div class="alert info" style="margin-top:16px">${ICON.info}<div>No account exists on this server yet. Your old records — if any — are still stored here; creating an account unlocks them and deletes nothing.</div></div>
        <button class="btn primary block" type="button" data-tab="setup" style="margin-top:14px">${ICON.plus}Create the first account</button>`;
    } else {
      body = `
        ${!typedUser ? hintLine() : ''}
        <form id="auth-form" class="stack" style="margin-top:${!typedUser && authAccount.usernameHint ? '16px' : '2px'}">
          <label class="field">
            <span class="lbl">Username</span>
            <input id="auth-username" type="text" name="username" value="${esc(typedUser)}" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="your username" required />
            ${getLastUser() ? '<span class="hint">Last used on this device. Any capitalisation or extra spaces are fine.</span>' : ''}
          </label>
          ${passwordField('current-password', 'Your password')}
          <button class="btn primary block" type="submit" style="margin-top:6px" ${locked ? 'disabled' : ''}>${locked ? 'Locked — try again shortly' : 'Log in and open my records'}</button>
          <div class="center" style="margin-top:2px"><button class="btn ghost sm" type="button" data-tab="setup">Never signed in here? Create a new account</button></div>
        </form>`;
    }
  } else if (authAccount.hasAccount) {
    body = `
      <div class="alert warn" style="margin-top:16px">${ICON.alert}<div>This server already has a teacher account, so a second one cannot be created from here — that would leave your old records locked behind the first login.</div></div>
      ${hintLine()}
      <button class="btn primary block" type="button" data-tab="login" style="margin-top:14px">${ICON.key}Go to Log in</button>`;
  } else {
    body = `
      ${authAccount.hasRecords ? `<div class="alert ok" style="margin-bottom:2px">${ICON.check}<div>Existing student, fee and attendance records were found on this server. Creating your account unlocks them — nothing is deleted.</div></div>` : ''}
      <form id="auth-form" class="stack" style="margin-top:2px">
        <label class="field"><span class="lbl">Your name</span><input type="text" name="name" autocomplete="name" placeholder="e.g. Sukdeb Karan" required /></label>
        <label class="field">
          <span class="lbl">Username</span>
          <input id="auth-username" type="text" name="username" value="${esc(typedUser)}" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="at least 3 characters" required />
        </label>
        ${passwordField('new-password', 'At least 8 characters')}
        <label class="field"><span class="lbl">Confirm password</span><input type="password" name="confirm" autocomplete="new-password" placeholder="Type it once more" required /></label>
        <button class="btn primary block" type="submit" style="margin-top:6px">Create account and open my records</button>
        <div class="center" style="margin-top:2px"><button class="btn ghost sm" type="button" data-tab="login">I already have an account — log in</button></div>
      </form>`;
  }

  appEl.innerHTML = `
  <div class="auth-wrap">
    <div class="auth-logo">T</div>
    <h1 style="font-size:1.5rem">Tuition Tracker</h1>
    <p class="muted small" style="margin-top:6px">${isLogin ? 'Sign in with the username and password you used before — your students, fees and attendance stay on this server.' : 'Create your teacher account to keep student and fee records private.'}</p>
    <div class="seg auth-tabs" role="tablist" aria-label="Account">
      <button type="button" role="tab" aria-selected="${isLogin}" class="${isLogin ? 'on' : ''}" data-tab="login">${ICON.key}<span>Log in</span></button>
      <button type="button" role="tab" aria-selected="${!isLogin}" class="${!isLogin ? 'on' : ''}" data-tab="setup">${ICON.plus}<span>New account</span></button>
    </div>
    ${errorMsg ? `<div class="alert error" style="margin-top:14px">${ICON.alert}<div>${esc(errorMsg)}</div>${locked ? '<div class="tiny" id="lock-count"></div>' : ''}</div>` : ''}
    ${body}
    <p class="tiny muted" style="margin-top:18px;text-align:center">Records are stored only on this server. ${isLogin ? 'Forgotten your password? Ask whoever administers this server to reset the data file.' : 'Nothing is deleted when an account is created.'}</p>
  </div>`;

  const tabs = appEl.querySelectorAll('.auth-tabs button, [data-tab]');
  tabs.forEach((btn) => btn.addEventListener('click', () => {
    const userEl = document.getElementById('auth-username');
    if (userEl) authDraft.username = userEl.value;
    renderAuth('', { tab: btn.dataset.tab });
  }));

  const pwBtn = document.getElementById('pw-toggle');
  if (pwBtn) {
    pwBtn.addEventListener('click', () => {
      const pw = document.getElementById('auth-password');
      const show = pw.type === 'password';
      pw.type = show ? 'text' : 'password';
      pwBtn.innerHTML = show ? ICON.eyeOff : ICON.eye;
      pwBtn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      pw.focus();
    });
  }

  if (locked) startLockCountdown();

  const form = document.getElementById('auth-form');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const username = String(fd.get('username') || '').trim();
    const password = String(fd.get('password') || '');
    const btn = form.querySelector('button[type=submit]');
    authDraft.username = username;
    btn.disabled = true;
    btn.textContent = isLogin ? 'Signing in…' : 'Creating account…';
    try {
      let result;
      if (isLogin) {
        result = await api('/api/login', { method: 'POST', body: { username, password } });
      } else {
        if (password !== String(fd.get('confirm') || '')) throw new Error('Passwords do not match.');
        result = await api('/api/setup', { method: 'POST', body: { name: fd.get('name'), username, password } });
      }
      if (result && result.token) setToken(result.token);
      setLastUser(username);
      authDraft = { username: '' };
      authLockUntil = 0;
      authTab = 'login';
      await boot();
      location.hash = '#/dashboard';
      toast(isLogin ? `Welcome back, ${result.teacherName || username}` : 'Account created — your records are ready', 'ok');
    } catch (err) {
      const d = err.data || {};
      syncAuthAccount(d);
      if (d.reason === 'locked') {
        // Trust the server's remaining lock time (a 3s floor avoids a 0:00 flash);
        // if the guess is ever short, the next attempt simply returns 429 again.
        authLockUntil = Date.now() + Math.max(3, Number(d.retryInSecs) || 600) * 1000;
        renderAuth(err.message, { tab: 'login' });
        return;
      }
      if (d.reason === 'account_exists') { renderAuth(err.message, { tab: 'login' }); return; }
      if (d.reason === 'no_account') { renderAuth(err.message, { tab: 'setup' }); return; }
      const extra = d.attemptsLeft !== undefined && d.attemptsLeft <= 3 && d.attemptsLeft > 0 ? ` (${d.attemptsLeft} attempt${d.attemptsLeft === 1 ? '' : 's'} left before a short lock)` : '';
      renderAuth(`${err.message}${extra}`, { tab: isLogin ? 'login' : 'setup' });
    }
  });
}

function startLockCountdown() {
  if (authLockTimer) clearInterval(authLockTimer);
  const tick = () => {
    const left = Math.ceil((authLockUntil - Date.now()) / 1000);
    const label = document.getElementById('lock-count');
    const btn = authTab === 'login' ? document.querySelector('#auth-form button[type=submit]') : null;
    if (left <= 0) {
      clearInterval(authLockTimer);
      authLockTimer = null;
      authLockUntil = 0;
      if (btn) { btn.disabled = false; btn.textContent = 'Log in and open my records'; }
      if (label) label.textContent = 'You can try again now.';
      return;
    }
    if (label) label.textContent = `Try again in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.`;
  };
  tick();
  authLockTimer = setInterval(tick, 1000);
}

/* ----------------------------------------------------------------- payment */
async function openPaymentSheet(feeId) {
  const { fee } = await api(`/api/fees/${feeId}`);
  sheet({
    title: 'Record payment',
    body: `
      <div class="row between" style="margin-bottom:12px">
        <div>
          <div class="strong">${esc(fee.studentName)}</div>
          <div class="tiny muted">${esc(fee.monthLabel)} · ${esc(fee.classSubject || 'Class not set')}</div>
        </div>
        <div class="right" style="text-align:right">
          <div class="strong mono">${money(fee.amount)}</div>
          ${pillFor(fee.status)}
        </div>
      </div>
      <form id="pay-form" class="stack">
        <div class="grid2">
          <label class="field"><span class="lbl">Amount received</span><input type="number" step="0.01" min="0" name="amount" value="${Number(fee.amount) || 0}" required /></label>
          <label class="field"><span class="lbl">Payment date</span><input type="date" name="paidAt" value="${todayIso()}" required /></label>
        </div>
        <label class="field"><span class="lbl">Payment method</span>
          <select name="method">
            ${(fee.methods || ['Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque', 'Other']).map((m) => `<option${m === 'Cash' ? ' selected' : ''}>${esc(m)}</option>`).join('')}
          </select>
        </label>
        <label class="field"><span class="lbl">Note (optional)</span><textarea name="note" placeholder="e.g. Paid by father, part payment pending">${esc(fee.note || '')}</textarea></label>
      </form>`,
    footer: `<div class="btn-row">
        <button class="btn" data-close>Cancel</button>
        <button class="btn primary" id="pay-save">Mark as paid</button>
      </div>`,
    onMount(root) {
      root.querySelector('#pay-save').addEventListener('click', async (ev) => {
        const form = root.querySelector('#pay-form');
        if (!form.reportValidity()) return;
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Saving…';
        const fd = new FormData(form);
        try {
          await api(`/api/fees/${feeId}`, {
            method: 'PATCH',
            body: { markPaid: true, amount: Number(fd.get('amount')), paidAt: fd.get('paidAt'), method: fd.get('method'), note: fd.get('note') },
          });
          toast('Payment recorded', 'ok');
          closeSheet();
          refresh();
          openSmsSheet(feeId, { afterPayment: true });
        } catch (err) {
          toast(err.message, 'err');
          btn.disabled = false;
          btn.textContent = 'Mark as paid';
        }
      });
    },
  });
}

/* --------------------------------------------------------------------- SMS */
async function openSmsSheet(feeId, { afterPayment = false } = {}) {
  let data;
  try {
    data = await api(`/api/fees/${feeId}/sms`);
  } catch (err) {
    toast(err.message, 'err');
    return;
  }
  const already = data.alreadySent;
  const setupList = (data.setup || []).map((s) => `<li>${esc(s)}</li>`).join('');

  const body = `
    ${afterPayment ? `<div class="alert ok" style="margin-bottom:12px">${ICON.check}<div>Payment saved. You can now send the confirmation message to the parent.</div></div>` : ''}
    ${already ? `<div class="alert warn" style="margin-bottom:12px">${ICON.alert}<div><strong>A message was already sent for this fee</strong> on ${esc(fmtDateTime(already.sentAt))}${already.error ? ` (latest error: ${esc(already.error)})` : ''}. Sending again will message the parent twice.</div></div>` : ''}
    <div class="row between" style="margin-bottom:10px">
      <div>
        <div class="tiny muted">To</div>
        <div class="strong">${esc(data.parentName || 'Parent name missing')}</div>
        <div class="small mono">${esc(data.to || 'No phone number')}</div>
      </div>
      <a class="btn sm" href="tel:${esc(data.to || '')}">${ICON.phone} Call</a>
    </div>
    <label class="field">
      <span class="lbl">Message (you can edit it)</span>
      <textarea id="sms-body" rows="6" style="min-height:120px">${esc(data.body)}</textarea>
      <span class="hint">Placeholders are already filled in from the student record and this fee.</span>
    </label>
    <div class="row between tiny muted" style="margin-top:6px">
      <span id="sms-count">${data.body.length} characters</span>
      <span>Kind: ${data.kind === 'paid' ? 'payment received' : 'payment reminder'}</span>
    </div>
    <div class="row wrap" style="margin-top:10px">
      <button class="btn sm" id="sms-copy">${ICON.copy} Copy text</button>
      ${data.waLink ? `<button class="btn sm" id="sms-whatsapp">${ICON.sms} Send on WhatsApp</button>` : ''}
      ${data.waLink ? `<button class="btn sm" id="sms-phoneapp">${ICON.phone} Use my SMS app</button>` : ''}
    </div>
    <p class="tiny muted" style="margin-top:6px">WhatsApp and “my SMS app” send from your own phone — free, and no Twilio account is involved.</p>
    ${data.toNeedsFixing || data.phoneLooksMissing ? `<div class="alert warn" style="margin-top:12px">${ICON.alert}<div>${data.phoneLooksMissing ? 'This student has no parent phone number, so nothing can be sent. Add it on the student page.' : `The stored number “${esc(data.to || '')}” is not a complete international number. Open the student and save it as +91 followed by 10 digits.`}</div></div>` : ''}
    ${!data.smsReady ? `<div class="alert error" style="margin-top:12px">${ICON.alert}<div><strong>${(state.settings && state.settings.smsProvider) === 'twilio' ? 'Twilio is saved, but these settings cannot send yet.' : 'SMS provider not connected — nothing can be sent through Twilio yet.'}</strong><ol>${setupList}</ol>${data.waLink ? 'Meanwhile: use <strong>Send on WhatsApp</strong> above, it needs no setup.' : ''}</div></div>` : ''}
    ${(data.smsBlocked || []).length ? `<div class="alert warn" style="margin-top:12px">${ICON.alert}<div><strong>${data.smsReady ? 'The send will fail until this is fixed' : 'What is still wrong with SMS'}</strong><ol>${data.smsBlocked.map((b) => `<li>${esc(b)}</li>`).join('')}</ol></div></div>` : ''}
  `;

  const footer = !data.smsReady
    ? `<div class="btn-row"><button class="btn" data-close>Close</button><button class="btn primary" id="sms-settings">SMS settings</button></div>`
    : `<div class="btn-row"><button class="btn" data-close>Don’t send</button><button class="btn primary" id="sms-send">${already ? 'Resend SMS' : 'Send SMS'}</button></div>`;

  sheet({
    title: already ? 'Message already sent' : 'Send message to parent',
    body,
    footer,
    onMount(root) {
      const ta = root.querySelector('#sms-body');
      const count = root.querySelector('#sms-count');
      ta.addEventListener('input', () => { count.textContent = `${ta.value.length} characters`; });
      const digits = String(data.to || '').replace(/\D/g, '');
      const copyBtn = root.querySelector('#sms-copy');
      if (copyBtn) copyBtn.addEventListener('click', () => copyText(ta.value.trim(), 'Message copied'));
      const waBtn = root.querySelector('#sms-whatsapp');
      if (waBtn) waBtn.addEventListener('click', () => openShareTarget('whatsapp', digits, ta.value.trim()));
      const smsAppBtn = root.querySelector('#sms-phoneapp');
      if (smsAppBtn) smsAppBtn.addEventListener('click', () => openShareTarget('sms', digits, ta.value.trim()));
      const settingsBtn = root.querySelector('#sms-settings');
      if (settingsBtn) settingsBtn.addEventListener('click', () => { closeSheet(); location.hash = '#/settings'; });
      const sendBtn = root.querySelector('#sms-send');
      if (sendBtn) {
        sendBtn.addEventListener('click', async () => {
          const text = ta.value.trim();
          if (!text) { toast('The message is empty.', 'err'); return; }
          const ok = await confirmSheet({
            title: already ? 'Send this message again?' : 'Send this SMS now?',
            danger: Boolean(already),
            messageHtml: `
              ${already ? `<div class="alert warn" style="margin-bottom:10px">${ICON.alert}<div>This parent already received a message on ${esc(fmtDateTime(already.sentAt))}.</div></div>` : ''}
              <div class="tiny muted">To ${esc(data.to)} · ${esc(data.parentName || 'Parent')}</div>
              <div class="card" style="margin-top:8px;background:#f8faff">${esc(text).replace(/\n/g, '<br>')}</div>
              <p class="tiny muted">There is no undo — the message goes out immediately.</p>`,
            confirmLabel: already ? 'Yes, resend' : 'Send SMS',
          });
          if (!ok) return;
          sendBtn.disabled = true;
          sendBtn.textContent = 'Sending…';
          try {
            const result = await api(`/api/fees/${feeId}/sms/send`, { method: 'POST', body: { body: text, resend: Boolean(already) } });
            closeSheet();
            refresh();
            if (result.ok) {
              showResultSheet({ ok: true, sms: result.sms, to: data.to });
            } else if (result.reason === 'not_configured') {
              showResultSheet({ ok: false, noteConfigured: true, sms: result.sms, setup: result.setup || [], blockers: result.blockers || [], waLink: result.waLink, digits });
            } else {
              showResultSheet({ ok: false, sms: result.sms, message: result.message, explain: result.explain, waLink: result.waLink, digits });
            }
          } catch (err) {
            const alreadySent = err.data && err.data.alreadySent;
            closeSheet();
            showResultSheet({ ok: false, message: err.message, duplicate: alreadySent });
          }
        });
      }
    },
  });
}

function showResultSheet({ ok, sms, message, duplicate, noteConfigured, setup = [], to, explain, waLink, digits, blockers = [] }) {
  const setupList = setup.map((s) => `<li>${esc(s)}</li>`).join('');
  const stepList = explain && explain.steps ? explain.steps.map((s) => `<li>${esc(s)}</li>`).join('') : '';
  const blockerList = blockers.map((b) => `<li>${esc(b)}</li>`).join('');
  // Twilio's more_info is an https:// link to its error page; only trust https here.
  const moreInfo = (sms && sms.moreInfo) || (explain && explain.moreInfo) || '';
  const info = String(moreInfo).startsWith('https://')
    ? `<a class="tiny" href="${esc(moreInfo)}" target="_blank" rel="noopener">What Twilio says about this error</a>` : '';
  const rawError = message || (sms && sms.error) || '';
  sheet({
    title: ok ? 'Message sent' : 'Message not sent',
    body: ok
      ? `<div class="alert ok">${ICON.check}<div><strong>Sent to ${esc((sms && sms.to) || to || 'parent')}</strong><br>at ${esc(fmtDateTime(sms && sms.sentAt))}${sms && sms.messageId ? `<br><span class="tiny">Message ID: ${esc(sms.messageId)}</span>` : ''}</div></div>
         <p class="tiny muted" style="margin-top:10px">Carrier delivery can take a minute. You can refresh the delivery status from the fee card if your provider reports an error later.</p>`
      : `<div class="alert error">${ICON.alert}<div><strong>${esc(noteConfigured ? 'SMS provider is not set up yet' : (explain && explain.message) || 'The message was not sent')}</strong>
          ${duplicate ? '<br>A message was already sent for this fee, so it was not sent twice.' : ''}
          ${rawError ? `<br><span class="tiny">${esc(rawError)}</span>` : ''}
        </div></div>
        ${stepList ? `<div class="alert info" style="margin-top:12px">${ICON.info}<div><strong>How to fix it</strong><ol>${stepList}</ol>${info}</div></div>` : ''}
        ${blockerList ? `<div class="alert warn" style="margin-top:12px">${ICON.alert}<div><strong>Settings still need</strong><ol>${blockerList}</ol></div></div>` : ''}
        ${setupList ? `<div class="alert warn" style="margin-top:12px">${ICON.info}<div><strong>How to finish SMS setup</strong><ol>${setupList}</ol></div></div>` : ''}
        ${waLink ? `<div class="card" style="margin-top:12px">
            <div class="strong small">Send it for free instead</div>
            <p class="tiny muted" style="margin-top:2px">This text goes out on your own phone — no Twilio account, no cost, no waiting.</p>
            <div class="row" style="margin-top:8px">
              <button class="btn sm primary" id="res-wa">${ICON.sms} WhatsApp</button>
              <button class="btn sm" id="res-smsapp">${ICON.phone} My SMS app</button>
              <button class="btn sm" id="res-copy">${ICON.copy} Copy</button>
            </div>
          </div>` : ''}
        <p class="tiny muted" style="margin-top:10px">This fee is marked <strong>not sent</strong>, so nothing is claimed as delivered.</p>`,
    footer: `<div class="btn-row">
        ${ok ? '' : `<button class="btn" id="go-settings">Settings</button>`}
        <button class="btn primary" data-close>Done</button>
      </div>`,
    onMount(root) {
      const b = root.querySelector('#go-settings');
      if (b) b.addEventListener('click', () => { closeSheet(); location.hash = '#/settings'; });
      const text = (sms && sms.body) || '';
      const wa = root.querySelector('#res-wa');
      if (wa) wa.addEventListener('click', () => openShareTarget('whatsapp', digits, text));
      const app = root.querySelector('#res-smsapp');
      if (app) app.addEventListener('click', () => openShareTarget('sms', digits, text));
      const cp = root.querySelector('#res-copy');
      if (cp) cp.addEventListener('click', () => copyText(text, 'Message copied'));
    },
  });
}

async function refreshSmsStatus(feeId) {
  try {
    const r = await api(`/api/fees/${feeId}/sms/status`, { method: 'POST' });
    toast(r.sms && r.sms.error ? r.sms.error : `Status: ${(r.sms && (r.sms.providerStatus || r.sms.status)) || 'unknown'}`, r.sms && r.sms.error ? 'err' : 'ok');
    refresh();
  } catch (err) {
    toast(err.message, 'err');
  }
}

/* ----------------------------------------------------------------- receipt */
function receiptHtml(fee, teacherName) {
  const receiptNo = String(fee.id || '').slice(-6).toUpperCase();
  return `
  <div class="receipt-sheet">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
      <div>
        <h1 style="font-size:1.15rem">${esc(teacherName || 'Tuition')}</h1>
        <div class="muted small">Tuition fee receipt</div>
      </div>
      <div style="text-align:right">
        <div class="tiny muted">Receipt no.</div>
        <div class="strong mono">${esc(receiptNo)}</div>
      </div>
    </div>
    <table>
      <tr><td>Student</td><td>${esc(fee.studentName)}</td></tr>
      <tr><td>Class / subject</td><td>${esc(fee.classSubject || '—')}</td></tr>
      <tr><td>Parent / guardian</td><td>${esc(fee.parentName || '—')}</td></tr>
      <tr><td>Fee month</td><td>${esc(fee.monthLabel || monthLabel(fee.month))}</td></tr>
      <tr><td>Status</td><td>${esc(statusLabel[fee.status] || fee.status)}</td></tr>
      <tr><td>Paid on</td><td>${esc(fmtDate(fee.paidAt))}</td></tr>
      <tr><td>Payment method</td><td>${esc(fee.method || '—')}</td></tr>
      ${fee.note ? `<tr><td>Note</td><td>${esc(fee.note)}</td></tr>` : ''}
      <tr><td class="strong">Amount received</td><td class="r-total">${esc(money(fee.amount))}</td></tr>
    </table>
    <p class="small" style="margin-top:16px">Received with thanks. — ${esc(teacherName || '')}</p>
    <p class="tiny muted" style="margin-top:4px">Generated on ${esc(fmtDate(todayIso()))}${fee.sms && fee.sms.status === 'sent' ? ` · Parent notified by SMS on ${esc(fmtDate(fee.sms.sentAt))}` : ''}</p>
  </div>`;
}

function receiptText(fee, teacherName) {
  return [
    `${teacherName || 'Tuition'} — Fee receipt`,
    `Student: ${fee.studentName}`,
    `Class: ${fee.classSubject || '—'}`,
    `Month: ${fee.monthLabel || monthLabel(fee.month)}`,
    `Amount: ${money(fee.amount)}`,
    `Paid on: ${fmtDate(fee.paidAt)} (${fee.method || '—'})`,
    `Status: ${statusLabel[fee.status] || fee.status}`,
    fee.note ? `Note: ${fee.note}` : '',
    `Receipt no: ${String(fee.id || '').slice(-6).toUpperCase()}`,
  ].filter(Boolean).join('\n');
}

function openReceiptSheet(fee) {
  const teacherName = (state.settings && state.settings.teacherName) || '';
  sheet({
    title: 'Payment receipt',
    body: `<div class="card" style="margin:0">${receiptHtml(fee, teacherName)}</div>`,
    footer: `<div class="btn-row">
        <button class="btn" id="rc-share">${ICON.share} Share</button>
        <button class="btn primary" id="rc-print">${ICON.print} Print / PDF</button>
      </div>`,
    onMount(root) {
      root.querySelector('#rc-print').addEventListener('click', () => {
        printEl.innerHTML = receiptHtml(fee, teacherName);
        window.print();
      });
      root.querySelector('#rc-share').addEventListener('click', async () => {
        const text = receiptText(fee, teacherName);
        try {
          if (window.AndroidBridge && window.AndroidBridge.shareText) {
            window.AndroidBridge.shareText(text);
            return;
          }
          if (navigator.share) {
            await navigator.share({ title: `Fee receipt — ${fee.studentName}`, text });
          } else if (navigator.clipboard) {
            await navigator.clipboard.writeText(text);
            toast('Receipt copied to clipboard', 'ok');
          } else {
            throw new Error('Sharing not supported');
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          toast('Could not share — select the text and copy it manually.', 'err');
        }
      });
    },
  });
}

/* ------------------------------------------------------------------ sheet */
function sheet({ title, body, footer = '', onMount }) {
  closeSheet();
  const wrap = document.createElement('div');
  wrap.className = 'sheet-backdrop';
  wrap.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheet-head">
        <h2 class="grow">${esc(title)}</h2>
        <button class="icon-btn" data-close aria-label="Close">${ICON.x}</button>
      </div>
      <div class="sheet-body">${body}</div>
      ${footer ? `<div class="sheet-foot">${footer}</div>` : ''}
    </div>`;
  document.body.appendChild(wrap);
  currentSheet = wrap;
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap || e.target.closest('[data-close]')) closeSheet();
  });
  document.body.style.overflow = 'hidden';
  if (onMount) onMount(wrap);
  return wrap;
}
function closeSheet() {
  if (currentSheet) {
    currentSheet.remove();
    currentSheet = null;
  }
  document.body.style.overflow = '';
}
function confirmSheet({ title, messageHtml, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } closeSheet(); };
    sheet({
      title,
      body: messageHtml,
      footer: `<div class="btn-row">
          <button class="btn" id="cf-no">Cancel</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" id="cf-yes">${esc(confirmLabel)}</button>
        </div>`,
      onMount(root) {
        root.querySelector('#cf-no').addEventListener('click', () => done(false));
        root.querySelector('#cf-yes').addEventListener('click', () => done(true));
        root.addEventListener('click', (e) => {
          if (e.target.closest('[data-close]') || e.target === root) done(false);
        });
      },
    });
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && currentSheet) {
    currentSheet.querySelectorAll('[data-close]').forEach(() => {});
    closeSheet();
  }
});

/* ------------------------------------------------------------------ views */
async function viewDashboard(seq) {
  shell('<div class="empty">Loading…</div>');
  const d = await api('/api/dashboard');
  if (seq !== state.routeSeq) return;
  setHeader({ title: 'Dashboard', sub: `${d.monthLabel} · ${d.teacherName}` });
  const s = d.stats;
  const view = document.getElementById('view');
  view.innerHTML = `
    ${!d.smsReady ? `<div class="alert warn" style="margin-bottom:12px">${ICON.alert}<div><strong>Parent SMS is not connected.</strong> Payment messages will not be sent until you add an SMS provider in Settings. <a href="#/settings">Set it up</a></div></div>` : ''}
    <div class="grid2" style="gap:10px">
      <div class="stat">
        <div class="k">Total students</div>
        <div class="v">${s.totalStudents}</div>
        <div class="m">${d.attendanceToday.marked} marked today</div>
      </div>
      <div class="stat">
        <div class="k">Collected ${esc(d.monthLabel)}</div>
        <div class="v mono" style="color:var(--paid)">${money(s.collected)}</div>
        <div class="m">${s.collectedCount} of ${s.collectedCount + s.unpaidCount} fees</div>
      </div>
      <div class="stat">
        <div class="k">Unpaid (this month)</div>
        <div class="v mono" style="color:var(--due)">${money(s.unpaidAmount)}</div>
        <div class="m">${s.unpaidCount} fee${s.unpaidCount === 1 ? '' : 's'} due</div>
      </div>
      <div class="stat">
        <div class="k">Overdue</div>
        <div class="v mono" style="color:var(--overdue)">${money(s.overdueAmount)}</div>
        <div class="m">${s.overdueCount} older fee${s.overdueCount === 1 ? '' : 's'}</div>
      </div>
    </div>

    <div class="section-title">Quick actions</div>
    <div class="grid2" style="gap:10px">
      <a class="btn" href="#/students/new">${ICON.plus} Add student</a>
      <a class="btn" href="#/attendance">${ICON.check} Attendance</a>
      <a class="btn" href="#/fees">${ICON.rupee} Fees</a>
      <a class="btn" href="#/reports">${ICON.chart} Reports</a>
    </div>

    <div class="section-title">Needs attention</div>
    <div class="card flush">
      ${d.dueList.length === 0
        ? `<div class="empty"><div class="big">✓</div>No pending fees. Everyone is up to date.</div>`
        : d.dueList.map((f) => `
          <div class="list-item" data-fee="${esc(f.id)}">
            <div class="avatar">${esc(initials(f.studentName))}</div>
            <div class="grow">
              <div class="strong truncate">${esc(f.studentName)}</div>
              <div class="tiny muted">${esc(f.monthLabel)} · ${esc(f.classSubject || '—')}</div>
            </div>
            <div style="text-align:right">
              <div class="strong mono">${money(f.amount)}</div>
              ${pillFor(f.status)}
            </div>
          </div>`).join('')}
    </div>

    <div class="section-title">Recent payments</div>
    <div class="card flush">
      ${d.recentPayments.length === 0
        ? `<div class="empty">No payments recorded yet.</div>`
        : d.recentPayments.map((f) => `
          <button class="list-item" data-receipt="${esc(f.id)}">
            <div class="avatar sm" style="background:var(--paid-bg);color:var(--paid)">${ICON.receipt}</div>
            <div class="grow">
              <div class="strong truncate">${esc(f.studentName)}</div>
              <div class="tiny muted">${esc(f.monthLabel)} · ${esc(f.method || 'Cash')} · ${esc(fmtDate(f.paidAt))}</div>
            </div>
            <div class="strong mono" style="color:var(--paid)">${money(f.amount)}</div>
          </button>`).join('')}
    </div>
    <div class="fab-space"></div>`;

  view.querySelectorAll('[data-fee]').forEach((el) =>
    el.addEventListener('click', () => openFeeActions(el.dataset.fee)));
  view.querySelectorAll('[data-receipt]').forEach((el) =>
    el.addEventListener('click', async () => {
      const { fee } = await api(`/api/fees/${el.dataset.receipt}`);
      openReceiptSheet(fee);
    }));
}

async function openFeeActions(feeId) {
  const { fee } = await api(`/api/fees/${feeId}`);
  const isPaid = fee.status === 'paid';
  sheet({
    title: fee.studentName,
    body: `
      <div class="row between" style="margin-bottom:6px">
        <div>
          <div class="tiny muted">${esc(fee.monthLabel)} fee</div>
          <div class="strong" style="font-size:1.3rem">${money(fee.amount)}</div>
        </div>
        <div>${pillFor(fee.status)}</div>
      </div>
      <div class="kv"><span class="k">Parent</span><span class="v">${esc(fee.parentName || '—')}</span></div>
      <div class="kv"><span class="k">Phone</span><span class="v mono">${esc(fee.parentPhone || '—')}</span></div>
      <div class="kv"><span class="k">Paid on</span><span class="v">${esc(fmtDate(fee.paidAt))}</span></div>
      <div class="kv"><span class="k">Method</span><span class="v">${esc(fee.method || '—')}</span></div>
      ${fee.note ? `<div class="kv"><span class="k">Note</span><span class="v">${esc(fee.note)}</span></div>` : ''}
      <div class="kv"><span class="k">Parent SMS</span><span class="v">${smsStatusHtml(fee)}</span></div>
      <div class="stack" style="margin-top:14px">
        ${isPaid
          ? `<button class="btn block" id="a-receipt">${ICON.receipt} View receipt</button>
             <button class="btn block primary" id="a-sms">${ICON.sms} ${fee.sms && fee.sms.status === 'sent' ? 'SMS details / resend' : 'Send payment message'}</button>`
          : `<button class="btn block primary" id="a-pay">${ICON.check} Mark as paid</button>
             <button class="btn block" id="a-remind">${ICON.sms} Send reminder SMS</button>`}
      </div>`,
    footer: `<div class="btn-row"><button class="btn" data-close>Close</button></div>`,
    onMount(root) {
      const q = (id) => root.querySelector(id);
      if (q('#a-receipt')) q('#a-receipt').addEventListener('click', () => { closeSheet(); openReceiptSheet(fee); });
      if (q('#a-sms')) q('#a-sms').addEventListener('click', () => { closeSheet(); openSmsSheet(fee.id); });
      if (q('#a-pay')) q('#a-pay').addEventListener('click', () => { closeSheet(); openPaymentSheet(fee.id); });
      if (q('#a-remind')) q('#a-remind').addEventListener('click', () => { closeSheet(); openSmsSheet(fee.id); });
    },
  });
}

function smsStatusHtml(fee) {
  const sms = fee.sms;
  if (!sms) return '<span class="pill sms-none">Not sent</span>';
  if (sms.status === 'sent') return `<span class="pill sms-ok">Sent ${esc(fmtDateTime(sms.sentAt))}</span>`;
  return `<span class="pill sms-fail">Not sent</span>`;
}

let studentFilter = { q: '', cls: '' };

async function viewStudents(seq) {
  shell('<div class="empty">Loading…</div>');
  const { students } = await api('/api/students');
  state.students = students;
  if (seq !== state.routeSeq) return;
  setHeader({ title: 'Students', sub: `${students.length} enrolled` });
  const classes = [...new Set(students.map((s) => s.classSubject).filter(Boolean))].sort();
  const matching = students.filter((s) => {
    const q = studentFilter.q.trim().toLowerCase();
    const hitQ = !q || s.name.toLowerCase().includes(q) || (s.parentName || '').toLowerCase().includes(q) || (s.parentPhone || '').includes(q) || (s.classSubject || '').toLowerCase().includes(q);
    const hitC = !studentFilter.cls || s.classSubject === studentFilter.cls;
    return hitQ && hitC;
  });
  const view = document.getElementById('view');
  view.innerHTML = `
    <div class="row" style="gap:8px;margin-bottom:10px">
      <div class="grow" style="position:relative">
        <input type="search" id="st-q" placeholder="Search name, parent, phone, class" value="${esc(studentFilter.q)}" style="padding-left:38px" />
        <span style="position:absolute;left:12px;top:12px;color:var(--muted);width:18px;height:18px">${ICON.search}</span>
      </div>
    </div>
    ${classes.length > 1 ? `<div class="chips" style="margin-bottom:10px">
      <button class="chip ${!studentFilter.cls ? 'active' : ''}" data-cls="">All classes</button>
      ${classes.map((c) => `<button class="chip ${studentFilter.cls === c ? 'active' : ''}" data-cls="${esc(c)}">${esc(c)}</button>`).join('')}
    </div>` : ''}
    <div class="card flush">
      ${matching.length === 0
        ? `<div class="empty"><div class="big">👥</div>${students.length === 0 ? 'No students yet. Add your first student to start tracking fees.' : 'No students match your search.'}</div>`
        : matching.map((s) => `
          <button class="list-item" data-student="${esc(s.id)}">
            <div class="avatar">${esc(initials(s.name))}</div>
            <div class="grow">
              <div class="strong truncate">${esc(s.name)}</div>
              <div class="tiny muted truncate">${esc(s.classSubject || 'Class not set')}${s.parentName ? ` · ${esc(s.parentName)}` : ''}</div>
            </div>
            <div style="text-align:right">
              <div class="small strong mono">${money(s.monthlyFee)}</div>
              <div class="tiny muted">per month</div>
            </div>
          </button>`).join('')}
    </div>
    <a class="btn primary block" href="#/students/new" style="margin-top:12px">${ICON.plus} Add student</a>
    <div class="fab-space"></div>`;

  const q = view.querySelector('#st-q');
  q.addEventListener('input', () => {
    studentFilter.q = q.value;
    clearTimeout(q._t);
    q._t = setTimeout(() => { refresh({ keepFocus: 'st-q' }); }, 220);
  });
  view.querySelectorAll('[data-cls]').forEach((c) =>
    c.addEventListener('click', () => { studentFilter.cls = c.dataset.cls; refresh(); }));
  view.querySelectorAll('[data-student]').forEach((el) =>
    el.addEventListener('click', () => { location.hash = `#/students/${el.dataset.student}`; }));
}

async function viewStudentForm(seq, id) {
  shell('<div class="empty">Loading…</div>');
  let student = { name: '', parentName: '', parentPhone: '', monthlyFee: '', classSubject: '', enrollmentDate: todayIso(), notes: '' };
  if (id) {
    const r = await api(`/api/students/${id}`);
    student = r.student;
  }
  if (seq !== state.routeSeq) return;
  setHeader({ title: id ? 'Edit student' : 'New student', sub: id ? student.name : 'Add a student record', back: id ? `#/students/${id}` : '#/students' });
  const view = document.getElementById('view');
  view.innerHTML = `
    <form id="st-form" class="stack">
      <div class="card">
        <label class="field" style="margin-bottom:10px"><span class="lbl">Student name *</span>
          <input type="text" name="name" value="${esc(student.name)}" placeholder="Full name" required autocomplete="off" /></label>
        <div class="grid2" style="margin-bottom:10px">
          <label class="field"><span class="lbl">Parent / guardian name</span>
            <input type="text" name="parentName" value="${esc(student.parentName)}" placeholder="Parent name" autocomplete="off" /></label>
          <label class="field"><span class="lbl">Parent phone</span>
            <input type="tel" name="parentPhone" value="${esc(student.parentPhone)}" placeholder="98765 43210" autocomplete="off" />
            <span class="hint">Local digits are fine — the country code (${esc((state.settings && state.settings.defaultCountryCode) || '+91')}) is added automatically on save.</span></label>
        </div>
        <div class="grid2" style="margin-bottom:10px">
          <label class="field"><span class="lbl">Monthly fee (${esc(CURRENCY())})</span>
            <input type="number" name="monthlyFee" min="0" step="1" value="${student.monthlyFee === '' ? '' : Number(student.monthlyFee)}" placeholder="1500" /></label>
          <label class="field"><span class="lbl">Enrollment date</span>
            <input type="date" name="enrollmentDate" value="${esc(student.enrollmentDate || todayIso())}" /></label>
        </div>
        <label class="field" style="margin-bottom:10px"><span class="lbl">Class / subject</span>
          <input type="text" name="classSubject" value="${esc(student.classSubject)}" placeholder="e.g. Class 10 — Maths & Science" autocomplete="off" /></label>
        <label class="field"><span class="lbl">Notes</span>
          <textarea name="notes" placeholder="Anything to remember: timings, syllabus, fee arrangement…">${esc(student.notes)}</textarea></label>
      </div>
      <button class="btn primary block" type="submit">${id ? 'Save changes' : 'Add student'}</button>
      ${id ? `<button class="btn danger block" type="button" id="st-del">${ICON.trash} Delete student</button>` : ''}
    </form>`;

  view.querySelector('#st-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const payload = {
      name: fd.get('name'),
      parentName: fd.get('parentName'),
      parentPhone: fd.get('parentPhone'),
      monthlyFee: fd.get('monthlyFee') === '' ? 0 : Number(fd.get('monthlyFee')),
      classSubject: fd.get('classSubject'),
      enrollmentDate: fd.get('enrollmentDate') || todayIso(),
      notes: fd.get('notes'),
    };
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      if (id) {
        await api(`/api/students/${id}`, { method: 'PATCH', body: payload });
        toast('Student updated', 'ok');
        location.hash = `#/students/${id}`;
      } else {
        const r = await api('/api/students', { method: 'POST', body: payload });
        toast('Student added', 'ok');
        location.hash = `#/students/${r.student.id}`;
      }
      refresh();
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
    }
  });

  const del = view.querySelector('#st-del');
  if (del) del.addEventListener('click', async () => {
    const ok = await confirmSheet({
      title: 'Delete student?',
      danger: true,
      confirmLabel: 'Delete permanently',
      messageHtml: `<p>This removes <strong>${esc(student.name)}</strong> along with their fee records, attendance and notes. This cannot be undone.</p>`,
    });
    if (!ok) return;
    try {
      await api(`/api/students/${id}`, { method: 'DELETE' });
      toast('Student deleted', 'ok');
      location.hash = '#/students';
    } catch (err) { toast(err.message, 'err'); }
  });
}

async function viewStudent(seq, id) {
  shell('<div class="empty">Loading…</div>');
  const r = await api(`/api/students/${id}`);
  if (seq !== state.routeSeq) return;
  const { student, fees, notes, summary } = r;
  setHeader({ title: student.name, sub: student.classSubject || 'Student record', back: '#/students' });
  const view = document.getElementById('view');
  view.innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:12px">
        <div class="avatar" style="width:48px;height:48px;font-size:1.1rem">${esc(initials(student.name))}</div>
        <div class="grow">
          <div class="strong" style="font-size:1.1rem">${esc(student.name)}</div>
          <div class="tiny muted">${esc(student.classSubject || 'Class not set')} · ${money(student.monthlyFee)}/month</div>
        </div>
        <a class="icon-btn" href="#/students/${esc(student.id)}/edit" aria-label="Edit">${ICON.edit}</a>
      </div>
      <div class="kv"><span class="k">Parent / guardian</span><span class="v">${esc(student.parentName || '—')}</span></div>
      <div class="kv"><span class="k">Phone</span><span class="v">${student.parentPhone ? `<a href="tel:${esc(student.parentPhone)}">${esc(student.parentPhone)}</a>` : '—'}</span></div>
      <div class="kv"><span class="k">Enrolled</span><span class="v">${esc(fmtDate(student.enrollmentDate))}</span></div>
      ${student.notes ? `<div class="kv"><span class="k">Notes</span><span class="v">${esc(student.notes)}</span></div>` : ''}
    </div>

    <div class="grid2" style="gap:10px">
      <div class="stat"><div class="k">Paid so far</div><div class="v mono" style="color:var(--paid)">${money(summary.paidTotal)}</div></div>
      <div class="stat"><div class="k">Outstanding</div><div class="v mono" style="color:var(--overdue)">${money(summary.outstanding)}</div></div>
    </div>
    <div class="small muted center" style="margin:8px 0 0">Attendance: ${summary.present} present · ${summary.absent} absent · ${summary.late} late</div>

    <div class="section-title">Payment history</div>
    <div class="card flush">
      ${fees.length === 0
        ? `<div class="empty">No fee records yet. Open the Fees tab to create them.</div>`
        : fees.map((f) => `
          <div class="list-item" data-fee="${esc(f.id)}">
            <div class="grow">
              <div class="strong">${esc(f.monthLabel)}</div>
              <div class="tiny muted">${f.paidAt ? `${esc(f.method || 'Cash')} · ${esc(fmtDate(f.paidAt))}` : 'Not paid yet'}${f.sms && f.sms.status === 'sent' ? ' · SMS sent' : ''}</div>
            </div>
            <div style="text-align:right">
              <div class="strong mono">${money(f.amount)}</div>
              ${pillFor(f.status)}
            </div>
          </div>`).join('')}
    </div>

    <div class="section-title">Student notes</div>
    <div class="card">
      <form id="note-form" class="stack">
        <textarea name="text" placeholder="Add a note about ${esc(student.name)} (progress, homework, behaviour…)" style="min-height:70px"></textarea>
        <button class="btn block" type="submit">Add note</button>
      </form>
      <div class="divider"></div>
      ${notes.length === 0 ? `<div class="tiny muted">No notes yet.</div>` : notes.map((n) => `
        <div class="row" style="align-items:flex-start;padding:6px 0">
          <div class="grow">
            <div class="small">${esc(n.text).replace(/\n/g, '<br>')}</div>
            <div class="tiny muted">${esc(fmtDateTime(n.createdAt))}</div>
          </div>
          <button class="icon-btn" data-note-del="${esc(n.id)}" aria-label="Delete note">${ICON.trash}</button>
        </div>`).join('')}
    </div>
    <a class="btn block" href="#/fees">Open fees</a>
    <div class="fab-space"></div>`;

  view.querySelectorAll('[data-fee]').forEach((el) => el.addEventListener('click', () => openFeeActions(el.dataset.fee)));
  view.querySelector('#note-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ta = e.currentTarget.querySelector('textarea');
    if (!ta.value.trim()) return;
    try {
      await api('/api/notes', { method: 'POST', body: { studentId: student.id, text: ta.value } });
      toast('Note added', 'ok');
      refresh();
    } catch (err) { toast(err.message, 'err'); }
  });
  view.querySelectorAll('[data-note-del]').forEach((b) => b.addEventListener('click', async () => {
    const ok = await confirmSheet({ title: 'Delete this note?', messageHtml: '<p>The note will be removed permanently.</p>', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    await api(`/api/notes/${b.dataset.noteDel}`, { method: 'DELETE' });
    toast('Note deleted', 'ok');
    refresh();
  }));
}

const feeFilter = { month: currentMonth(), status: 'all', q: '' };

async function viewFees(seq) {
  shell('<div class="empty">Loading…</div>');
  const data = await api(`/api/fees?month=${encodeURIComponent(feeFilter.month)}&status=all`);
  if (seq !== state.routeSeq) return;
  setHeader({ title: 'Fees', sub: data.monthLabel });
  const q = feeFilter.q.trim().toLowerCase();
  let list = data.fees;
  if (feeFilter.status !== 'all') list = list.filter((f) => f.status === feeFilter.status);
  if (q) list = list.filter((f) => f.studentName.toLowerCase().includes(q) || (f.classSubject || '').toLowerCase().includes(q) || (f.parentName || '').toLowerCase().includes(q));
  const c = data.counts;
  const collected = data.fees.filter((f) => f.status === 'paid').reduce((t, f) => t + Number(f.amount), 0);
  const pending = data.fees.filter((f) => f.status !== 'paid' && f.status !== 'upcoming').reduce((t, f) => t + Number(f.amount), 0);

  const view = document.getElementById('view');
  view.innerHTML = `
    <div class="row" style="gap:8px;margin-bottom:10px">
      <label class="field grow" style="margin:0"><span class="lbl">Month</span>
        <input type="month" id="fee-month" value="${esc(feeFilter.month)}" /></label>
      <div style="width:120px"><span class="lbl" style="display:block;font-size:.78rem;font-weight:600;color:var(--ink-soft);margin:0 0 5px 2px">Collected</span>
        <div class="strong mono" style="min-height:44px;display:flex;align-items:center;color:var(--paid)">${money(collected)}</div></div>
    </div>
    <div class="chips" style="margin-bottom:10px">
      <button class="chip ${feeFilter.status === 'all' ? 'active' : ''}" data-status="all">All ${c.all}</button>
      <button class="chip ${feeFilter.status === 'paid' ? 'active' : ''}" data-status="paid">Paid ${c.paid}</button>
      <button class="chip ${feeFilter.status === 'due' ? 'active' : ''}" data-status="due">Due ${c.due}</button>
      <button class="chip ${feeFilter.status === 'overdue' ? 'active' : ''}" data-status="overdue">Overdue ${c.overdue}</button>
      ${c.upcoming ? `<button class="chip ${feeFilter.status === 'upcoming' ? 'active' : ''}" data-status="upcoming">Upcoming ${c.upcoming}</button>` : ''}
    </div>
    <input type="search" id="fee-q" placeholder="Search student" value="${esc(feeFilter.q)}" style="margin-bottom:10px" />
    <div class="small muted" style="margin:0 4px 8px">Pending this month: <strong class="mono" style="color:var(--overdue)">${money(pending)}</strong></div>
    <div class="card flush">
      ${list.length === 0
        ? `<div class="empty"><div class="big">₹</div>No fee records for this filter.</div>`
        : list.map((f) => `
          <div style="padding:12px 14px;border-bottom:1px solid var(--line)">
            <div class="row" style="align-items:flex-start">
              <div class="grow" style="min-width:0" data-fee="${esc(f.id)}">
                <div class="strong truncate">${esc(f.studentName)}</div>
                <div class="tiny muted truncate">${esc(f.classSubject || '—')}${f.paidAt ? ` · ${esc(f.method || 'Cash')} ${esc(fmtDate(f.paidAt))}` : ''}</div>
              </div>
              <div style="text-align:right">
                <div class="strong mono">${money(f.amount)}</div>
                ${pillFor(f.status)}
              </div>
            </div>
            <div class="row" style="gap:6px;margin-top:9px;flex-wrap:wrap">
              ${f.status === 'paid'
                ? `<button class="btn sm" data-act="receipt" data-id="${esc(f.id)}">${ICON.receipt} Receipt</button>
                   <button class="btn sm" data-act="sms" data-id="${esc(f.id)}">${ICON.sms} ${f.sms && f.sms.status === 'sent' ? 'SMS sent' : 'Send SMS'}</button>
                   ${f.sms && f.sms.status === 'sent' ? `<button class="btn sm" data-act="refresh" data-id="${esc(f.id)}">Refresh status</button>` : ''}`
                : `<button class="btn sm primary" data-act="pay" data-id="${esc(f.id)}">${ICON.check} Mark paid</button>
                   <button class="btn sm" data-act="sms" data-id="${esc(f.id)}">${ICON.sms} Reminder</button>`}
            </div>
            ${f.sms && f.sms.status === 'failed' && f.sms.error ? `<div class="tiny" style="color:var(--overdue);margin-top:6px">SMS error: ${esc(f.sms.error)}</div>` : ''}
            ${f.sms && f.sms.status === 'sent' ? `<div class="tiny" style="color:var(--paid);margin-top:6px">SMS sent ${esc(fmtDateTime(f.sms.sentAt))}${f.sms.providerStatus ? ` · ${esc(f.sms.providerStatus)}` : ''}</div>` : ''}
          </div>`).join('')}
    </div>
    <div class="fab-space"></div>`;

  view.querySelector('#fee-month').addEventListener('change', (e) => { feeFilter.month = e.target.value || currentMonth(); refresh(); });
  const search = view.querySelector('#fee-q');
  search.addEventListener('input', () => {
    feeFilter.q = search.value;
    clearTimeout(search._t);
    search._t = setTimeout(() => refresh({ keepFocus: 'fee-q' }), 220);
  });
  view.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => { feeFilter.status = b.dataset.status; refresh(); }));
  view.querySelectorAll('[data-fee]').forEach((el) => el.addEventListener('click', () => openFeeActions(el.dataset.fee)));
  view.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const id = b.dataset.id;
    if (b.dataset.act === 'pay') return openPaymentSheet(id);
    if (b.dataset.act === 'sms') return openSmsSheet(id);
    if (b.dataset.act === 'receipt') {
      const { fee } = await api(`/api/fees/${id}`);
      return openReceiptSheet(fee);
    }
    if (b.dataset.act === 'refresh') return refreshSmsStatus(id);
  }));
}

const attState = { date: todayIso(), dirty: false };

async function viewAttendance(seq) {
  shell('<div class="empty">Loading…</div>');
  const data = await api(`/api/attendance?date=${encodeURIComponent(attState.date)}`);
  if (seq !== state.routeSeq) return;
  setHeader({ title: 'Attendance', sub: fmtDate(data.date) });
  const counts = { present: 0, absent: 0, late: 0, '': 0 };
  data.roster.forEach((r) => { counts[r.status || ''] += 1; });
  const view = document.getElementById('view');
  view.innerHTML = `
    <div class="card">
      <div class="row" style="gap:8px">
        <label class="field grow" style="margin:0"><span class="lbl">Date</span>
          <input type="date" id="att-date" value="${esc(attState.date)}" /></label>
        <button class="btn" id="att-all" style="margin-top:20px">${ICON.check} All present</button>
      </div>
      <div class="row between small" style="margin-top:10px">
        <span class="pill paid">${counts.present} present</span>
        <span class="pill overdue">${counts.absent} absent</span>
        <span class="pill due">${counts.late} late</span>
        <span class="pill neutral">${counts['']} unmarked</span>
      </div>
    </div>
    <div class="card flush">
      ${data.roster.length === 0
        ? `<div class="empty"><div class="big">👥</div>Add students first to mark attendance.</div>`
        : data.roster.map((r) => `
          <div style="padding:10px 13px;border-bottom:1px solid var(--line)">
            <div class="row between" style="margin-bottom:7px">
              <div class="grow" style="min-width:0">
                <div class="strong truncate">${esc(r.name)}</div>
                <div class="tiny muted truncate">${esc(r.classSubject || '—')}</div>
              </div>
              <span class="tiny muted" data-status-label="${esc(r.studentId)}">${r.status ? r.status : 'not marked'}</span>
            </div>
            <div class="seg" data-seg="${esc(r.studentId)}">
              <button data-st="present" class="present ${r.status === 'present' ? 'on' : ''}">Present</button>
              <button data-st="absent" class="absent ${r.status === 'absent' ? 'on' : ''}">Absent</button>
              <button data-st="late" class="late ${r.status === 'late' ? 'on' : ''}">Late</button>
            </div>
          </div>`).join('')}
    </div>
    <p class="tiny muted center" style="margin-top:10px">Attendance saves automatically as you tap.</p>
    <div class="fab-space"></div>`;

  view.querySelector('#att-date').addEventListener('change', (e) => {
    attState.date = e.target.value || todayIso();
    refresh();
  });
  view.querySelector('#att-all').addEventListener('click', async () => {
    const records = data.roster.map((r) => ({ studentId: r.studentId, status: 'present' }));
    await api('/api/attendance', { method: 'POST', body: { date: attState.date, records } });
    toast('All marked present', 'ok');
    refresh();
  });
  view.querySelectorAll('[data-seg]').forEach((seg) => {
    seg.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', async () => {
      const studentId = seg.dataset.seg;
      const current = seg.querySelector('.on');
      const status = current && current.dataset.st === btn.dataset.st ? '' : btn.dataset.st;
      try {
        await api('/api/attendance', { method: 'POST', body: { date: attState.date, records: [{ studentId, status }] } });
        seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === btn && Boolean(status)));
        const label = view.querySelector(`[data-status-label="${studentId}"]`);
        if (label) label.textContent = status || 'not marked';
      } catch (err) { toast(err.message, 'err'); }
    }));
  });
}

async function viewSchedule(seq) {
  shell('<div class="empty">Loading…</div>');
  const [sched, notesData] = await Promise.all([api('/api/schedule'), api('/api/notes')]);
  if (seq !== state.routeSeq) return;
  setHeader({ title: 'Schedule & notes', sub: 'Weekly class plan' });
  const byDay = DAYS.map((d, i) => ({ day: d, idx: i, items: sched.schedule.filter((s) => Number(s.dayOfWeek) === i) }));
  const studentName = (id) => (sched.students.find((s) => s.id === id) || {}).name || '';
  const view = document.getElementById('view');
  view.innerHTML = `
    <button class="btn primary block" id="add-class">${ICON.plus} Add class to schedule</button>
    <div class="section-title">Weekly schedule</div>
    ${sched.schedule.length === 0 ? `<div class="card empty">No classes added yet.</div>` : byDay.filter((d) => d.items.length).map((d) => `
      <div class="card">
        <h3 style="margin-bottom:8px">${d.day}</h3>
        ${d.items.map((it) => `
          <div class="row" style="padding:7px 0;border-top:1px solid var(--line)">
            <div style="width:64px" class="small strong mono">${esc(it.time || '—')}</div>
            <div class="grow">
              <div class="small strong">${esc(it.title)}</div>
              <div class="tiny muted">${esc(studentName(it.studentId) || 'All students')}${it.note ? ` · ${esc(it.note)}` : ''}</div>
            </div>
            <button class="icon-btn" data-del-class="${esc(it.id)}" aria-label="Remove">${ICON.trash}</button>
          </div>`).join('')}
      </div>`).join('')}

    <div class="section-title">Student notes</div>
    <div class="card">
      ${notesData.notes.length === 0 ? `<div class="tiny muted">No notes yet. Add notes from a student's page.</div>` : notesData.notes.slice(0, 12).map((n) => `
        <div style="padding:8px 0;border-bottom:1px solid var(--line)">
          <div class="small strong">${esc(n.studentName)}</div>
          <div class="small">${esc(n.text).replace(/\n/g, '<br>')}</div>
          <div class="tiny muted">${esc(fmtDateTime(n.createdAt))}</div>
        </div>`).join('')}
    </div>
    <div class="fab-space"></div>`;

  view.querySelector('#add-class').addEventListener('click', () => {
    sheet({
      title: 'Add class to schedule',
      body: `<form id="cls-form" class="stack">
        <label class="field"><span class="lbl">Class / subject *</span><input type="text" name="title" placeholder="e.g. Class 10 Maths" required /></label>
        <div class="grid2">
          <label class="field"><span class="lbl">Day</span><select name="dayOfWeek">${DAYS.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></label>
          <label class="field"><span class="lbl">Time</span><input type="time" name="time" value="17:00" /></label>
        </div>
        <label class="field"><span class="lbl">Student (optional)</span><select name="studentId"><option value="">All students</option>${sched.students.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></label>
        <label class="field"><span class="lbl">Note</span><input type="text" name="note" placeholder="Room, topic, duration…" /></label>
      </form>`,
      footer: `<div class="btn-row"><button class="btn" data-close>Cancel</button><button class="btn primary" id="cls-save">Add class</button></div>`,
      onMount(root) {
        root.querySelector('#cls-save').addEventListener('click', async () => {
          const form = root.querySelector('#cls-form');
          if (!form.reportValidity()) return;
          const fd = new FormData(form);
          try {
            await api('/api/schedule', {
              method: 'POST',
              body: { title: fd.get('title'), dayOfWeek: Number(fd.get('dayOfWeek')), time: fd.get('time'), studentId: fd.get('studentId'), note: fd.get('note') },
            });
            closeSheet();
            toast('Class added', 'ok');
            refresh();
          } catch (err) { toast(err.message, 'err'); }
        });
      },
    });
  });
  view.querySelectorAll('[data-del-class]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/schedule/${b.dataset.delClass}`, { method: 'DELETE' });
    toast('Removed', 'ok');
    refresh();
  }));
}

async function viewReports(seq) {
  shell('<div class="empty">Loading…</div>');
  if (!feeFilter.month) feeFilter.month = currentMonth();
  const data = await api(`/api/fees?month=${encodeURIComponent(feeFilter.month)}&status=all`);
  if (seq !== state.routeSeq) return;
  setHeader({ title: 'Reports', sub: data.monthLabel });
  const rows = data.fees;
  const sum = (arr) => arr.reduce((t, f) => t + Number(f.amount), 0);
  const paid = rows.filter((f) => f.status === 'paid');
  const unpaid = rows.filter((f) => f.status === 'due' || f.status === 'overdue');
  const byMethod = {};
  paid.forEach((f) => { const k = f.method || 'Cash'; byMethod[k] = (byMethod[k] || 0) + Number(f.amount); });
  const view = document.getElementById('view');
  view.innerHTML = `
    <label class="field" style="margin-bottom:12px"><span class="lbl">Report month</span>
      <input type="month" id="rep-month" value="${esc(feeFilter.month)}" /></label>
    <div class="grid2" style="gap:10px">
      <div class="stat"><div class="k">Collected</div><div class="v mono" style="color:var(--paid)">${money(sum(paid))}</div><div class="m">${paid.length} payment${paid.length === 1 ? '' : 's'}</div></div>
      <div class="stat"><div class="k">Unpaid</div><div class="v mono" style="color:var(--overdue)">${money(sum(unpaid))}</div><div class="m">${unpaid.length} fee${unpaid.length === 1 ? '' : 's'}</div></div>
    </div>
    <div class="card" style="margin-top:12px">
      <div class="row between" style="margin-bottom:8px"><h3>Payment methods</h3></div>
      ${Object.keys(byMethod).length === 0 ? '<div class="tiny muted">No payments yet this month.</div>' : Object.entries(byMethod).map(([k, v]) => `<div class="kv"><span class="k">${esc(k)}</span><span class="v mono">${money(v)}</span></div>`).join('')}
    </div>
    <div class="section-title">All fees — ${esc(data.monthLabel)}</div>
    <div class="card flush">
      ${rows.length === 0 ? `<div class="empty">No fee records for this month.</div>` : rows.map((f) => `
        <div class="list-item" style="cursor:default">
          <div class="grow" style="min-width:0">
            <div class="small strong truncate">${esc(f.studentName)}</div>
            <div class="tiny muted truncate">${esc(f.status === 'paid' ? `${f.method || 'Cash'} · ${fmtDate(f.paidAt)}` : 'Pending')}</div>
          </div>
          <div class="strong mono small">${money(f.amount)}</div>
          ${pillFor(f.status)}
        </div>`).join('')}
    </div>
    <div class="stack" style="margin-top:12px">
      <button class="btn primary block" id="rep-csv">${ICON.download} Export CSV for ${esc(data.monthLabel)}</button>
      <button class="btn block" id="rep-print">${ICON.print} Print report</button>
      <button class="btn block" id="rep-json">${ICON.download} Export all records (JSON backup)</button>
    </div>
    <div class="fab-space"></div>`;

  view.querySelector('#rep-month').addEventListener('change', (e) => { feeFilter.month = e.target.value || currentMonth(); refresh(); });
  view.querySelector('#rep-csv').addEventListener('click', () =>
    downloadFile(`/api/reports/fees.csv?month=${encodeURIComponent(feeFilter.month)}`, `tuition-fees-${feeFilter.month}.csv`));
  view.querySelector('#rep-json').addEventListener('click', () =>
    downloadFile('/api/export', `tuition-tracker-export-${todayIso()}.json`));
  view.querySelector('#rep-print').addEventListener('click', () => {
    printEl.innerHTML = `
      <div class="receipt-sheet">
        <h1>${esc((state.settings && state.settings.teacherName) || 'Tuition')} — fee report</h1>
        <div class="muted">${esc(data.monthLabel)} · printed ${esc(fmtDate(todayIso()))}</div>
        <table>
          <tr><td>Collected</td><td>${money(sum(paid))}</td></tr>
          <tr><td>Unpaid</td><td>${money(sum(unpaid))}</td></tr>
          <tr><td>Total expected</td><td>${money(sum(paid) + sum(unpaid))}</td></tr>
        </table>
        <table>
          <tr><td><strong>Student</strong></td><td><strong>Amount</strong></td></tr>
          ${rows.map((f) => `<tr><td>${esc(f.studentName)} — ${esc(statusLabel[f.status] || f.status)}</td><td>${money(f.amount)}</td></tr>`).join('')}
        </table>
      </div>`;
    window.print();
  });
}

async function viewMore(seq) {
  if (seq !== state.routeSeq) return;
  shell('');
  setHeader({ title: 'More', sub: (state.settings && state.settings.teacherName) || '' });
  const view = document.getElementById('view');
  view.innerHTML = `
    <div class="card flush">
      <a class="list-item" href="#/schedule"><div class="avatar sm">${ICON.calendar}</div><div class="grow"><div class="strong">Class schedule & notes</div><div class="tiny muted">Weekly timetable and student notes</div></div></a>
      <a class="list-item" href="#/reports"><div class="avatar sm">${ICON.chart}</div><div class="grow"><div class="strong">Reports</div><div class="tiny muted">Monthly fee report and CSV export</div></div></a>
      <a class="list-item" href="#/settings"><div class="avatar sm">${ICON.gear}</div><div class="grow"><div class="strong">Settings</div><div class="tiny muted">Teacher name, SMS provider, message templates</div></div></a>
    </div>
    <div class="section-title">Account</div>
    <div class="card flush">
      <button class="list-item" id="signout"><div class="avatar sm" style="color:var(--overdue);background:var(--overdue-bg)">${ICON.logout}</div><div class="grow"><div class="strong">Sign out</div><div class="tiny muted">Record ${esc((state.session && state.session.teacherName) || '')}</div></div></button>
    </div>
    <p class="tiny muted center">Tuition Tracker · records stay on this server</p>
    <div class="fab-space"></div>`;
  view.querySelector('#signout').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST' }); } catch { /* already signed out */ }
    setToken('');
    state.session = { authed: false, needsSetup: false };
    state.settings = null;
    authTab = 'login';        // a signed-out teacher lands back on the Log in tab
    renderAuth();
  });
}

async function viewSettings(seq) {
  shell('<div class="empty">Loading…</div>');
  const [{ settings, setupInstructions: setup }, serverInfo] = await Promise.all([
    api('/api/settings'),
    api('/api/server-info').catch(() => ({ lanAddresses: [], apkAvailable: false })),
  ]);
  state.settings = settings;
  if (seq !== state.routeSeq) return;
  setHeader({ title: 'Settings', sub: 'Teacher, SMS and templates' });
  const isTwilio = settings.smsProvider === 'twilio';
  const view = document.getElementById('view');
  view.innerHTML = `
    <form id="set-form" class="stack">
      <div class="card">
        <h3 style="margin-bottom:10px">Teacher</h3>
        <label class="field" style="margin-bottom:10px"><span class="lbl">Your name (used as the SMS signature)</span>
          <input type="text" name="teacherName" value="${esc(settings.teacherName)}" required /></label>
        <label class="field"><span class="lbl">Currency symbol</span>
          <input type="text" name="currency" value="${esc(settings.currency)}" maxlength="4" /></label>
      </div>

      <div class="card">
        <h3 style="margin-bottom:6px">Phone app (Android)</h3>
        <p class="tiny muted" style="margin-bottom:10px">In the phone app’s first screen, enter one of these addresses and tap <strong>Connect</strong>.</p>
        <div class="tiny muted">This address, as you opened it now</div>
        <div class="row" style="gap:8px;margin:4px 0 10px">
          <code class="grow small" style="word-break:break-all;background:#f4f6fb;border:1px solid var(--line);border-radius:9px;padding:8px 10px">${esc(location.origin)}</code>
          <button type="button" class="btn sm" data-copy="${esc(location.origin)}">Copy</button>
        </div>
        ${(serverInfo.lanAddresses || []).length ? `
          <div class="tiny muted">On the same Wi-Fi as this computer</div>
          ${serverInfo.lanAddresses.map((a) => `
            <div class="row" style="gap:8px;margin:4px 0 8px">
              <code class="grow small" style="word-break:break-all;background:#f4f6fb;border:1px solid var(--line);border-radius:9px;padding:8px 10px">${esc(a)}</code>
              <button type="button" class="btn sm" data-copy="${esc(a)}">Copy</button>
            </div>`).join('')}
        ` : ''}
        ${serverInfo.apkAvailable ? `<a class="btn block" href="/app.apk" download style="margin-top:8px">${ICON.download} Download the Android app (APK)</a>` : ''}
        <p class="tiny muted" style="margin-top:8px">Hosting it somewhere? Use that HTTPS address instead (e.g. <code>https://tuition.example.com</code>). Long-press the screen in the app to change it later.</p>
      </div>

      <div class="card">
        <h3 style="margin-bottom:10px">SMS provider</h3>
        <label class="field"><span class="lbl">Provider</span>
          <select name="smsProvider" id="sms-provider">
            <option value="none" ${!isTwilio ? 'selected' : ''}>None — messages are never sent</option>
            <option value="twilio" ${isTwilio ? 'selected' : ''}>Twilio (real SMS)</option>
          </select>
          <span class="hint">Messages are only ever marked “sent” when the provider confirms it.</span>
        </label>
        <div id="twilio-box" style="display:${isTwilio ? 'block' : 'none'};margin-top:10px">
          <label class="field" style="margin-bottom:10px"><span class="lbl">Account SID</span>
            <input type="text" name="accountSid" value="${esc(settings.twilio.accountSid)}" placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" autocapitalize="none" /></label>
          <label class="field" style="margin-bottom:10px"><span class="lbl">Auth token</span>
            <input type="password" name="authToken" placeholder="${settings.twilio.hasAuthToken ? esc(settings.twilio.authTokenMasked) + ' (saved — leave blank to keep)' : 'Paste your auth token'}" autocomplete="off" />
            <span class="hint">Stored on the server only; it is never sent back to the browser.</span></label>
          <label class="field" style="margin-bottom:10px"><span class="lbl">Sender number (E.164)</span>
            <input type="tel" name="fromNumber" value="${esc(settings.twilio.fromNumber)}" placeholder="+14155551234" />
            <span class="hint">A number your Twilio account owns. Your own mobile number or a brand name such as TUITION will be rejected.</span></label>
          <label class="field" style="margin-bottom:10px"><span class="lbl">Messaging Service SID (optional)</span>
            <input type="text" name="messagingServiceSid" value="${esc(settings.twilio.messagingServiceSid || '')}" placeholder="MGxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" autocapitalize="none" />
            <span class="hint">Needed for an Indian alphanumeric sender ID (DLT-registered brand name). Console → Messaging → Messaging Services. If set, it is used instead of the sender number above.</span></label>
          <div class="row" style="gap:8px;margin-bottom:10px">
            <label class="field grow"><span class="lbl">Country code for saved numbers</span>
              <input type="text" name="defaultCountryCode" value="${esc(settings.defaultCountryCode || '+91')}" maxlength="4" placeholder="+91" />
              <span class="hint">Parent numbers typed as “98765 43210” are saved with this prefix.</span></label>
          </div>
          <div class="row" style="gap:8px;align-items:flex-end;margin-bottom:10px">
            <label class="field grow"><span class="lbl">Send a test message to</span>
              <input type="tel" name="testPhone" placeholder="+919876543210" /></label>
            <button class="btn" type="button" id="test-sms">Test</button>
          </div>
          <button class="btn block" type="button" id="verify-sms">Check Twilio connection</button>
          ${(settings.smsBlocked || []).length ? `<div class="alert warn" style="margin-bottom:10px">${ICON.alert}<div><strong>Still needed</strong><ol>${settings.smsBlocked.map((b) => `<li>${esc(b)}</li>`).join('')}</ol></div></div>` : ''}
          <div id="verify-out" style="margin-top:8px"></div>
        </div>
        ${!settings.smsReady ? `<div class="alert warn" style="margin-top:10px">${ICON.alert}<div><strong>SMS setup needed.</strong> Parents won’t receive messages until a provider is connected.<ol>${setup.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div></div>` : `<div class="alert ok" style="margin-top:10px">${ICON.check}<div>SMS provider connected. Payment messages will be sent and their delivery status recorded.</div></div>`}
      </div>

      <div class="card">
        <h3 style="margin-bottom:10px">Message templates</h3>
        <p class="tiny muted" style="margin-bottom:10px">Placeholders: <code>{parent_name}</code> <code>{student_name}</code> <code>{amount}</code> <code>{month}</code> <code>{teacher_name}</code> <code>{class_subject}</code></p>
        <label class="field" style="margin-bottom:12px"><span class="lbl">Payment received message</span>
          <textarea name="tplPaid" rows="4">${esc(settings.templates.paid)}</textarea></label>
        <label class="field"><span class="lbl">Payment reminder message</span>
          <textarea name="tplReminder" rows="4">${esc(settings.templates.reminder)}</textarea></label>
      </div>

      <button class="btn primary block" type="submit">Save settings</button>
    </form>

    <div class="section-title">Security</div>
    <div class="card">
      <form id="pw-form" class="stack">
        <label class="field"><span class="lbl">Current password</span><input type="password" name="currentPassword" autocomplete="current-password" required /></label>
        <label class="field"><span class="lbl">New password (min 8 characters)</span><input type="password" name="newPassword" autocomplete="new-password" required /></label>
        <button class="btn block" type="submit">Change password</button>
      </form>
    </div>

    <div class="section-title">Your data</div>
    <div class="card stack">
      <button class="btn block" id="data-export">${ICON.download} Export all records</button>
      <button class="btn danger block" id="wipe">${ICON.trash} Delete all records</button>
      <p class="tiny muted">Deleting removes every student, fee, attendance and note record. Your account and settings stay.</p>
      ${window.AndroidBridge ? `<p class="tiny muted">Running inside the Android app — exports are saved to your phone's Downloads folder.</p>` : ''}
    </div>
    <div class="fab-space"></div>`;

  const form = view.querySelector('#set-form');
  view.querySelectorAll('[data-copy]').forEach((b) =>
    b.addEventListener('click', () => copyText(b.dataset.copy, 'Address copied')));
  view.querySelector('#sms-provider').addEventListener('change', (e) => {
    view.querySelector('#twilio-box').style.display = e.target.value === 'twilio' ? 'block' : 'none';
  });

  view.querySelector('#verify-sms').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const out = view.querySelector('#verify-out');
    btn.disabled = true;
    btn.textContent = 'Checking…';
    // save current SMS fields first so the server checks what the teacher typed
    const fd = new FormData(form);
    try {
      await api('/api/settings', {
        method: 'PATCH',
        body: {
          smsProvider: 'twilio',
          defaultCountryCode: fd.get('defaultCountryCode') || '+91',
          twilio: {
            accountSid: fd.get('accountSid'),
            fromNumber: fd.get('fromNumber'),
            messagingServiceSid: fd.get('messagingServiceSid'),
            authToken: fd.get('authToken') || undefined,
          },
        },
      });
      const r = await api('/api/settings/verify-sms', { method: 'POST' });
      state.settings = r.settings || state.settings;
      const blockers = (r.blockers || []).map((b) => `<li>${esc(b)}</li>`).join('');
      out.innerHTML = `<div class="alert ${r.account.isTrial ? 'warn' : 'ok'}">${r.account.isTrial ? ICON.alert : ICON.check}<div>
          <strong>${r.account.isTrial ? 'Connected — but this is a Trial account' : `Connected to “${esc(r.account.name || '')}”`}</strong>
          ${r.account.isTrial ? `<br>Status: ${esc(r.account.status || '')}. Only numbers you verified in the Twilio console can receive messages.` : ''}
          ${r.warning ? `<br>${esc(r.warning)}` : ''}
          ${blockers ? `<br><span class="tiny">Also needed: ${blockers}</span>` : ''}
        </div></div>
        ${!blockers && !r.account.isTrial ? `<p class="tiny muted" style="margin-top:6px">Credentials are valid and a sender is configured. Send a test below to confirm a real message arrives.</p>` : ''}`;
    } catch (err) {
      const e = err.data && err.data.explain;
      out.innerHTML = `<div class="alert error">${ICON.alert}<div><strong>${esc((e && e.message) || err.message)}</strong>${err.data && err.data.blockers ? `<ol>${err.data.blockers.map((b) => `<li>${esc(b)}</li>`).join('')}</ol>` : ''}</div></div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Check Twilio connection';
    }
  });

  const testBtn = view.querySelector('#test-sms');
  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      const out = view.querySelector('#verify-out');
      const to = (form.querySelector('[name=testPhone]').value || '').trim();
      if (!to) { toast('Type the number to test with first.', 'err'); return; }
      testBtn.disabled = true;
      testBtn.textContent = 'Sending…';
      try {
        const r = await api('/api/settings/test-sms', { method: 'POST', body: { to } });
        const e = r.explain;
        out.innerHTML = r.ok
          ? `<div class="alert ok">${ICON.check}<div><strong>Test accepted</strong><br>${esc(r.to)} — provider status: ${esc(r.providerStatus || 'queued')}${r.messageId ? `<br><span class="tiny">Message ID: ${esc(r.messageId)}</span>` : ''}</div></div>`
          : `<div class="alert error">${ICON.alert}<div><strong>${esc((e && e.message) || r.message || 'The test message was not sent')}</strong><br><span class="tiny">${esc(r.message || '')}</span>${e && e.steps ? `<ol>${e.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}${String(r.moreInfo || '').startsWith('https://') ? `<a class="tiny" href="${esc(r.moreInfo)}" target="_blank" rel="noopener">What Twilio says about this error</a>` : ''}</div></div>`;
      } catch (err) {
        // The server refuses a test before dialling Twilio when the sender is
        // unusable, and returns the list of what is wrong. Show the list.
        const b = (err.data && err.data.blockers) || [];
        out.innerHTML = `<div class="alert error">${ICON.alert}<div><strong>${esc(err.message)}</strong>${b.length ? `<ol>${b.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}</div></div>`;
      } finally {
        testBtn.disabled = false;
        testBtn.textContent = 'Test';
      }
    });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const r = await api('/api/settings', {
        method: 'PATCH',
        body: {
          teacherName: fd.get('teacherName'),
          currency: fd.get('currency') || '₹',
          smsProvider: fd.get('smsProvider'),
          defaultCountryCode: fd.get('defaultCountryCode') || '+91',
          twilio: {
            accountSid: fd.get('accountSid') || '',
            fromNumber: fd.get('fromNumber') || '',
            messagingServiceSid: fd.get('messagingServiceSid') || '',
            authToken: fd.get('authToken') || undefined,
          },
          templates: { paid: fd.get('tplPaid'), reminder: fd.get('tplReminder') },
        },
      });
      state.settings = r.settings;
      toast('Settings saved', 'ok');
      refresh();
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
    }
  });

  view.querySelector('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api('/api/account/password', { method: 'POST', body: { currentPassword: fd.get('currentPassword'), newPassword: fd.get('newPassword') } });
      toast('Password changed', 'ok');
      e.currentTarget.reset();
    } catch (err) { toast(err.message, 'err'); }
  });

  view.querySelector('#data-export').addEventListener('click', () =>
    downloadFile('/api/export', `tuition-tracker-export-${todayIso()}.json`));

  view.querySelector('#wipe').addEventListener('click', () => {
    sheet({
      title: 'Delete all records',
      body: `<div class="alert error" style="margin-bottom:12px">${ICON.alert}<div>This erases every student, fee, attendance and note record. It cannot be undone.</div></div>
        <label class="field"><span class="lbl">Confirm with your password</span><input type="password" id="wipe-pw" autocomplete="current-password" /></label>`,
      footer: `<div class="btn-row"><button class="btn" data-close>Cancel</button><button class="btn danger" id="wipe-go">Delete everything</button></div>`,
      onMount(root) {
        root.querySelector('#wipe-go').addEventListener('click', async () => {
          const pw = root.querySelector('#wipe-pw').value;
          try {
            await api('/api/data', { method: 'DELETE', body: { password: pw } });
            closeSheet();
            toast('All records deleted', 'ok');
            refresh();
          } catch (err) { toast(err.message, 'err'); }
        });
      },
    });
  });
}

/* ------------------------------------------------------------------ router */
const routes = [
  [/^\/?$/, () => viewDashboard],
  [/^\/dashboard$/, () => viewDashboard],
  [/^\/students$/, () => viewStudents],
  [/^\/students\/new$/, () => (seq) => viewStudentForm(seq, null)],
  [/^\/students\/([\w-]+)\/edit$/, (m) => (seq) => viewStudentForm(seq, m[1])],
  [/^\/students\/([\w-]+)$/, (m) => (seq) => viewStudent(seq, m[1])],
  [/^\/fees$/, () => viewFees],
  [/^\/attendance$/, () => viewAttendance],
  [/^\/schedule$/, () => viewSchedule],
  [/^\/reports$/, () => viewReports],
  [/^\/more$/, () => viewMore],
  [/^\/settings$/, () => viewSettings],
];

async function refresh({ keepFocus } = {}) {
  const selFocus = keepFocus ? document.activeElement : null;
  await render();
  if (keepFocus) {
    const el = document.getElementById(keepFocus);
    if (el) {
      el.focus();
      if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length);
      else if (selFocus) { /* noop */ }
    }
  }
}

async function render() {
  if (!state.session || !state.session.authed) return renderAuth();
  const path = (location.hash || '#/dashboard').replace(/^#/, '');
  const seq = ++state.routeSeq;
  let viewFn = null;
  for (const [re, fn] of routes) {
    const m = re.exec(path);
    if (m) { viewFn = fn(m); break; }
  }
  if (typeof viewFn !== 'function') viewFn = viewDashboard;
  try {
    await viewFn(seq);
  } catch (err) {
    if (seq !== state.routeSeq) return;
    const view = document.getElementById('view');
    if (view) view.innerHTML = `<div class="alert error">${ICON.alert}<div>${esc(err.message)}</div></div>`;
  }
}

/* -------------------------------------------------------------------- boot */
async function boot() {
  const s = await api('/api/session');
  state.session = s;
  syncAuthAccount(s);
  if (!s.authed) {
    state.settings = null;
    return renderAuth();
  }
  if (authLockTimer) { clearInterval(authLockTimer); authLockTimer = null; }
  authLockUntil = 0;
  try {
    const r = await api('/api/settings');
    state.settings = r.settings;
  } catch { /* ignore */ }
  return render();
}

window.addEventListener('hashchange', () => { closeSheet(); render(); });

(async function start() {
  try {
    await boot();
  } catch (err) {
    appEl.innerHTML = `<div class="auth-wrap"><div class="alert error">${ICON.alert}<div>Could not reach the server: ${esc(err.message)}</div></div></div>`;
  }
})();
