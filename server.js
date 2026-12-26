'use strict';
/**
 * Tuition Tracker — Node.js server.
 *  - JSON file storage (data/db.json)
 *  - Cookie + Argon2id based sign-in (single teacher account)
 *  - Student / fee / attendance / schedule / notes records
 *  - Real SMS sending through Twilio (only if credentials are configured)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { hashPassword, verifyPassword, needsRehash, burnKdf } = require('./password.js');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_DAYS = 14;

/* ------------------------------------------------------------------ utils */
const nowIso = () => new Date().toISOString();
const uid = (p = '') => p + crypto.randomBytes(9).toString('hex');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/* Password hashing lives in password.js (Argon2id, with legacy scrypt
   verification so existing accounts keep working). */

function currentMonth(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function todayIso(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function monthLabel(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!m) return String(month || '');
  return `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}`;
}
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

function money(amount, currency = '₹') {
  return `${currency}${amountDigits(amount)}`;
}

function amountDigits(amount) {
  const n = Number(amount || 0);
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
}

/* The rupee sign is NOT in the GSM-7 alphabet, and it is the single most
   expensive character in this app: one of them flips the whole SMS to UCS-2 and
   a segment shrinks from 160 characters to 70, so the same reminder bills as
   three parts on Twilio and on every Indian gateway. Receipts keep the pretty
   symbol; text messages use an ASCII one. */
const SMS_CURRENCY = { '₹': 'Rs ', '€': 'EUR', '£': 'GBP', '৳': 'BDT ', '₨': 'PKR ' };

function smsMoney(amount, currency = '₹') {
  const sym = String(currency || '');
  if (/^[\x20-\x7e]*$/.test(sym)) return `${sym}${amountDigits(amount)}`; // already SMS-safe
  const mapped = SMS_CURRENCY[sym.trim()] || sym.replace(/[^\x20-\x7e]/g, '');
  return `${mapped}${amountDigits(amount)}`;
}
const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const str = (v, max = 2000) => String(v ?? '').slice(0, max);

/* ---------------------------------------------------------------- storage */
const DEFAULT_SETTINGS = {
  teacherName: 'Sukdeb Karan',
  currency: '₹',
  // Parents are typed as local numbers ("98765 43210"); this is what we prefix
  // so Twilio / wa.me always receive E.164. Change it if you serve another country.
  defaultCountryCode: '+91',
  smsProvider: 'none', // 'none' | 'twilio'
  twilio: { accountSid: '', authToken: '', fromNumber: '', messagingServiceSid: '' },
  // Templates use plain ASCII on purpose: one character outside GSM-7 (a curly
  // apostrophe, an em dash) switches the whole SMS to UCS-2 and cuts a segment
  // from 160 characters to 70 — the same message then bills as three parts.
  templates: {
    paid:
      "Hello {parent_name}, we received {amount} for {student_name}'s tuition fees for {month}. Thank you. {teacher_name}",
    reminder:
      "Hello {parent_name}, a gentle reminder that {student_name}'s tuition fees of {amount} for {month} are still pending. Thank you. {teacher_name}",
  },
};

function freshDb() {
  return {
    meta: { version: 1, createdAt: nowIso() },
    users: [],
    sessions: [],
    students: [],
    fees: [],
    attendance: [],
    schedule: [],
    notes: [],
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
  };
}

let db = freshDb();
let writeTimer = null;

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      db = Object.assign(freshDb(), parsed);
      db.settings = deepMerge(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), parsed.settings || {});
      for (const k of ['users', 'sessions', 'students', 'fees', 'attendance', 'schedule', 'notes']) {
        if (!Array.isArray(db[k])) db[k] = [];
      }
    }
  } catch (err) {
    console.error('Could not read database, starting fresh:', err.message);
    db = freshDb();
  }
}
function deepMerge(base, extra) {
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      deepMerge(base[k], v);
    } else if (v !== undefined) {
      base[k] = v;
    }
  }
  return base;
}
function saveDb() {
  // debounce + atomic write
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(flushDb, 30);
}
function flushDb() {
  if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DB_FILE + '.tmp';
    // 0600: the file holds password hashes and parent phone numbers — keep it
    // readable only by the account running this server.
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, DB_FILE);
    try { fs.chmodSync(DB_FILE, 0o600); } catch { /* Windows / odd filesystems */ }
  } catch (err) {
    console.error('Failed to save database:', err.message);
  }
}

/* ------------------------------------------------------------ http helpers */
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}
const fail = (res, status, message, extra = {}) => sendJson(res, status, { ok: false, error: message, ...extra });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error('Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/* ------------------------------------------------------------------- auth */
const loginAttempts = new Map(); // key -> {count, until}
const LOGIN_MAX_ATTEMPTS = 8;

function requestToken(req) {
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return parseCookies(req).tt_session || '';
}

function sessionUser(req) {
  const token = requestToken(req);
  if (!token) return null;
  const id = sha256(token);
  const session = db.sessions.find((s) => s.id === id);
  if (!session) return null;
  if (new Date(session.expiresAt).getTime() < Date.now()) {
    db.sessions = db.sessions.filter((s) => s.id !== id);
    saveDb();
    return null;
  }
  return db.users.find((u) => u.id === session.userId) || null;
}

function isHttps(req) {
  if (req.socket && req.socket.encrypted) return true;
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function createSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  // The browser also stores the token and may send it as `Authorization: Bearer`,
  // which keeps sign-in working when cookies are blocked (embedded frames, Safari).
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  db.sessions = db.sessions.filter((s) => new Date(s.expiresAt).getTime() > Date.now());
  db.sessions.push({ id: sha256(token), userId: user.id, createdAt: nowIso(), expiresAt });
  saveDb();
  const secure = isHttps(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `tt_session=${token}; HttpOnly; Path=/; SameSite=Lax${secure}; Max-Age=${SESSION_DAYS * 86400}`);
  return token;
}
function clearSession(req, res) {
  const token = requestToken(req);
  if (token) {
    db.sessions = db.sessions.filter((s) => s.id !== sha256(token));
    saveDb();
  }
  res.setHeader('Set-Cookie', 'tt_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
}

/* ------- what the sign-in screen may reveal before anyone is signed in -------
   A returning teacher needs to know that an account (and therefore their old
   records) still exists on this server, and a masked reminder of the username
   is what gets them back in. Nothing beyond a mask is ever exposed here —
   set HIDE_USERNAME_HINT=1 to drop the mask as well. */
function maskUsername(u) {
  const s = String(u || '').trim();
  if (s.length <= 2) return (s[0] || '') + '••';
  if (s.length <= 4) return `${s[0]}••${s.slice(-1)}`;
  return `${s.slice(0, 2)}•••${s.slice(-1)}`;
}
function hideUsernameHint() {
  return ['1', 'true', 'yes'].includes(String(process.env.HIDE_USERNAME_HINT || '').toLowerCase());
}
function accountState() {
  const count = db.users.length;
  const first = count > 0 ? db.users[0] : null;
  return {
    hasAccount: count > 0,
    accountCount: count,
    usernameHint: count > 0 && !hideUsernameHint() ? maskUsername(first.username) : '',
    hasRecords: db.students.length > 0 || db.fees.length > 0 || db.attendance.length > 0,
  };
}

/* ---------------------------------------------------------------- domain */
const METHODS = ['Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque', 'Other'];

function feeStatus(fee) {
  if (fee.paidAt) return 'paid';
  const cm = currentMonth();
  if (fee.month < cm) return 'overdue';
  if (fee.month === cm) return 'due';
  return 'upcoming';
}
function decorateFee(fee, student) {
  const st = feeStatus(fee);
  return {
    ...fee,
    status: st,
    monthLabel: monthLabel(fee.month),
    studentName: student ? student.name : '(deleted student)',
    parentName: student ? student.parentName : '',
    parentPhone: student ? student.parentPhone : '',
    classSubject: student ? student.classSubject : '',
  };
}
function publicStudent(s) {
  return { ...s };
}
function publicSettings() {
  const t = db.settings.twilio || {};
  const token = t.authToken || '';
  return {
    teacherName: db.settings.teacherName,
    currency: db.settings.currency,
    smsProvider: db.settings.smsProvider,
    templates: db.settings.templates,
    defaultCountryCode: defaultCountryCode(),
    twilio: {
      accountSid: t.accountSid || '',
      fromNumber: t.fromNumber || '',
      messagingServiceSid: t.messagingServiceSid || '',
      authTokenMasked: token ? '••••••••' + token.slice(-4) : '',
      hasAuthToken: Boolean(token),
      senderKind: twilioSenderKind(t),
    },
    smsReady: smsConfigured(),
    smsBlocked: twilioBlockers(),
  };
}
/* 'number' | 'service' | 'none' — how messages will actually be addressed. */
function twilioSenderKind(t = {}) {
  if (t.messagingServiceSid) return validMessagingServiceSid(t.messagingServiceSid) ? 'service' : 'invalid_service';
  if (t.fromNumber) return validE164(t.fromNumber) ? 'number' : 'invalid_number';
  return 'none';
}
/* Human-readable reasons a send would fail right now. Surfaced in Settings and
   in the message sheet, because a 400 from Twilio is not self-explanatory. */
function twilioBlockers() {
  if (db.settings.smsProvider !== 'twilio') return [];
  const t = db.settings.twilio || {};
  const out = [];
  if (!t.accountSid || !t.authToken) out.push('Account SID and Auth Token are required.');
  const kind = twilioSenderKind(t);
  if (kind === 'none') out.push('Add a Twilio sender number, or a Messaging Service SID (needed for Indian numbers).');
  if (kind === 'invalid_number') out.push(`“${t.fromNumber}” is not a Twilio sender. Twilio sells no Indian numbers: use a number from console → Phone Numbers → Active typed as +14155551234, or put your DLT-registered sender ID inside a Messaging Service and enter its MG… SID below.`);
  if (kind === 'invalid_service') out.push(`A Messaging Service SID looks like MG… (34 characters) — “${t.messagingServiceSid}” is not.`);
  return out;
}
/* A send needs credentials AND a sender Twilio can actually address. Presence of
   some text in “Sender number” is not enough: with a junk value in it, every send
   was attempted, failed at Twilio, and got charged as an attempt. */
function smsSendReady(settings = db.settings) {
  const t = (settings && settings.twilio) || {};
  const kind = twilioSenderKind(t);
  return Boolean(t.accountSid && t.authToken && (kind === 'number' || kind === 'service'));
}
function smsConfigured() {
  const s = db.settings;
  if (s.smsProvider !== 'twilio') return false;
  return smsSendReady(s);
}
function setupInstructions() {
  return [
    'Open Settings → SMS provider and choose Twilio.',
    'Paste your Twilio Account SID and Auth Token (from twilio.com/console).',
    'Enter the sender: a Twilio phone number in E.164 format (e.g. +14155551234), or a Messaging Service SID (MG…) if you registered a DLT sender ID for India.',
    'Tap “Check Twilio connection”, then save. Until this is done, messages are never marked as sent.',
    'A Twilio Trial account only sends to numbers you added under Messaging → Tools → Verified Caller IDs.',
  ];
}

function renderTemplate(kind, { student, fee }) {
  const tpl = (db.settings.templates && db.settings.templates[kind]) || DEFAULT_SETTINGS.templates[kind] || '';
  const amount = smsMoney(fee ? fee.amount : student ? student.monthlyFee : 0, db.settings.currency);
  const map = {
    // "Dear Parent" beats "Hello ," when the guardian name was never filled in.
    parent_name: (student && student.parentName) || 'Parent',
    guardian_name: (student && student.parentName) || 'Parent',
    student_name: (student && student.name) || '',
    amount,
    month: monthLabel(fee ? fee.month : currentMonth()),
    teacher_name: db.settings.teacherName || '',
    class_subject: (student && student.classSubject) || '',
  };
  // "" instead of "undefined" — a parent must never read {parent_name} -> undefined.
  return tpl.replace(/\{(\w+)\}/g, (m, key) => (key in map ? String(map[key] == null ? '' : map[key]) : m));
}

/* ---------------------------------------------- phone numbers (E.164) */
/* Twilio and wa.me both need a country code. Teachers type local numbers, so we
   add the configured one instead of letting the send fail weeks later. */
function defaultCountryCode(settings = db.settings) {
  const c = String((settings && settings.defaultCountryCode) || '').replace(/[^\d+]/g, '');
  return /^\+\d{1,3}$/.test(c) ? c : '+91';
}
function normalisePhone(phone, country = '+91') {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  const withPlus = raw.replace(/[^\d+]/g, '');
  if (withPlus.startsWith('+')) return withPlus;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;       // 009198765… -> +9198765…
  const cc = String(country || '+91').replace(/\D/g, '');
  if (digits.length === 10) return `+${cc}${digits}`;               // local number, no country code
  if (digits.length === cc.length + 11 && digits.startsWith(`0${cc}`)) return `+${digits.slice(1)}`; // 09876543210 style
  if (digits.length === 11 && digits.startsWith('0')) return `+${cc}${digits.slice(1)}`; // trunk-prefixed
  return `+${digits}`;                                              // already international, + was dropped
}
function phoneLooksValid(phone) {
  return /^\+\d{8,15}$/.test(String(phone || '').replace(/[^\d+]/g, ''));
}
/* Sender fields are validated on save: a brand name ("TUITION") or a personal
   mobile number is rejected by Twilio, and the error it returns is confusing. */
function validE164(value) {
  return /^\+\d{7,15}$/.test(String(value || '').trim());
}
function validMessagingServiceSid(value) {
  return /^MG[0-9a-zA-Z]{32}$/.test(String(value || '').trim());
}

/* ------------------------------------------- provider error explanation */
/* Turns a raw Twilio/HTTP failure into something the teacher can act on.
   Returns null when we have nothing useful to add. */
/* Turn a Twilio rejection into words a teacher can act on. `sender` is the kind of
   sender currently configured; passing it in (instead of reading settings inside)
   keeps the mapping testable and lets callers describe the whole picture. */
function explainSmsError(err, sender = twilioSenderKind(db.settings.twilio || {})) {
  const msg = String((err && err.message) || '');
  const low = msg.toLowerCase();
  const code = err && Number(err.code);
  if (code === 20003 || /authentication error|account sid|auth token/i.test(low)) {
    return {
      reason: 'bad_credentials',
      message: 'Twilio did not accept your Account SID / Auth Token.',
      steps: ['Open twilio.com/console and copy both values again, from the dashboard of the account that owns the number.', 'In Settings, paste them with no spaces and save, then tap “Check Twilio connection”.'],
    };
  }
  // Twilio words the trial gate in several ways. Error 572002 — "No Twilio trial
  // phone number is assigned for messaging to this destination number" — is the one
  // you get on a trial send, and it contains neither the phrase "trial account" nor
  // any code this app looked at, so it used to fall through to a generic refusal.
  if (code === 572002 || /trial account|trial phone number/i.test(low)) {
    const kind = sender;
    const steps = [
      'Add the parent as a verified caller: Twilio console → Messaging → Tools → Verified Caller IDs → the number with +91.',
      'To message any parent you must upgrade the Twilio account (add a payment method) — no setting in this app can bypass the trial limit.',
    ];
    // Say both things at once when the sender is also wrong: fixing only the
    // verification still leaves a send that cannot be addressed.
    if (kind === 'invalid_number' || kind === 'none') {
      steps.push('Your sender is not usable either: Twilio sends only from a number it owns (console → Phone Numbers → Active) or from a Messaging Service. Twilio does not sell Indian numbers, so your own mobile number can never go in the “Sender number” box.');
    }
    if (kind === 'invalid_service') {
      steps.push('The Messaging Service SID is incomplete — copy the whole MG… value from console → Messaging → Messaging Services.');
    }
    steps.push('Free alternative: tap “WhatsApp” below to send the same text without Twilio.');
    return {
      reason: 'trial_limit',
      message: 'Your Twilio account is still a Trial account: it refuses numbers you have not verified, and it has no trial sender number eligible for this destination.',
      steps,
    };
  }
  if (code === 21608 || /not been verified|verified caller/i.test(low)) {
    return {
      reason: 'unverified_number',
      message: 'This recipient is not verified on your Twilio trial account.',
      steps: ['Twilio console → Messaging → Tools → Verified Caller IDs → add this number with +91, or upgrade the account.'],
    };
  }
  if (code === 21610) {
    return {
      reason: 'recipient_opted_out',
      message: 'This parent replied STOP to your Twilio number, so Twilio blocks further messages until they send START.',
      steps: ['Ask them to text START to your Twilio number, or send the reminder by WhatsApp instead.'],
    };
  }
  if (code === 21215 || code === 21612 || /invalid .to. phone|cannot route to this number/i.test(low)) {
    return {
      reason: 'bad_recipient',
      message: 'The parent phone number was rejected — it needs a country code and the correct number of digits.',
      steps: ['Open the student record and save the phone as +91 followed by 10 digits (e.g. +919876543210).'],
    };
  }
  if (code === 21606 || /from phone number/i.test(low)) {
    return {
      reason: 'bad_sender',
      message: 'The “From” sender is not a usable sender on your Twilio account.',
      steps: [
        'It must be a phone number that your Twilio account owns (console → Phone Numbers → Active), typed as + followed by digits.',
        'Your own mobile number or a brand name such as TUITION will not work unless it is registered as a sender in a Twilio Messaging Service.',
        'For India, create a Messaging Service with a DLT-registered sender ID and put its Service SID (starts with MG) in the new “Messaging Service SID” box.',
      ],
    };
  }
  if (code === 20422 || /messaging service/i.test(low)) {
    return {
      reason: 'bad_service_sid',
      message: 'The Messaging Service SID was rejected by Twilio.',
      steps: ['Copy the Service SID from console → Messaging → Messaging Services; it starts with MG and is 34 characters.'],
    };
  }
  if (code === 20008) {
    return {
      reason: 'not_authorized',
      message: 'Twilio accepted the login but this credential is not allowed to send messages.',
      steps: [
        'Use the Auth Token shown on twilio.com/console (Account Info → Auth Token) — not an API Key secret.',
        'On a role-based subaccount, ask the admin to allow the Messaging API.',
      ],
    };
  }
  if (/account balance|insufficient balance|no credit/i.test(low)) {
    return { reason: 'no_credit', message: 'Your Twilio account has no credit, so nothing was sent.', steps: ['Top up the account, or send the reminder by WhatsApp for free.'] };
  }
  if (/could not connect|timeout|aborted|fetch failed|enotfound|econnrefused|network/i.test(low)) {
    return {
      reason: 'network',
      message: 'The server could not reach Twilio. The message may or may not have been queued — check before sending again.',
      steps: ['Open twilio.com/console → Messaging → Logs to see whether it was accepted.', 'Check this machine has internet, then retry.'],
    };
  }
  // Never hand the teacher a blank failure: an unmapped Twilio error still shows
  // the raw text and says where to read it.
  return {
    reason: 'unknown',
    message: `Twilio refused the message.${msg ? ` ${msg}` : ''}`,
    steps: [
      'Open twilio.com/console → Messaging → Logs and read the entry for this exact send.',
      'Then use “Check Twilio connection” and the test message in Settings.',
      'The reminder is not lost — send it with the WhatsApp button for free.',
    ],
  };
}

/* -------------------------------------------------------------------- SMS */
const inFlight = new Set();
let lastTestSend = 0;

const TWILIO_BASE = (process.env.TWILIO_API_BASE || 'https://api.twilio.com').replace(/\/+$/, '');

async function twilioSend(to, body) {
  const t = db.settings.twilio || {};
  const url = `${TWILIO_BASE}/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages.json`;
  const auth = Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64');
  const form = new URLSearchParams({ To: to, Body: body });
  // A Messaging Service wins when configured: it is how a DLT-registered Indian
  // sender ID (a brand name, not a phone number) is addressed.
  if (t.messagingServiceSid) form.set('MessagingServiceSid', t.messagingServiceSid);
  else form.set('From', t.fromNumber);
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* ignore */ }
  if (!res.ok) {
    const msg = json.message || text || `Twilio error ${res.status}`;
    const err = new Error(msg);
    err.code = json.code || res.status;
    err.twilioCode = json.code || null;
    err.moreInfo = json.more_info || (json.code ? `https://www.twilio.com/docs/api/errors/${json.code}` : '');
    err.httpStatus = res.status;
    throw err;
  }
  return { id: json.sid, status: json.status, raw: json };
}

async function twilioStatus(messageSid) {
  const t = db.settings.twilio || {};
  const url = `${TWILIO_BASE}/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages/${encodeURIComponent(messageSid)}.json`;
  const auth = Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64');
  const res = await fetch(url, { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(20000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message || `Twilio error ${res.status}`);
  return { status: json.status, errorCode: json.error_code, errorMessage: json.error_message };
}

/* ---------------------------------------------------------------- routes */
async function handleApi(req, res, url) {
  const p = url.pathname.replace(/\/+$/, '') || '/api';
  const method = req.method;
  const body = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) ? await readBody(req).catch((e) => ({ __error: e.message })) : {};
  if (body && body.__error) return fail(res, 400, body.__error);

  /* ---- public (pre-auth) endpoints ---- */
  if (p === '/api/session' && method === 'GET') {
    const user = sessionUser(req);
    return sendJson(res, 200, {
      ok: true,
      needsSetup: db.users.length === 0,
      authed: Boolean(user),
      teacherName: user ? user.name : db.settings.teacherName,
      ...accountState(),
    });
  }

  if (p === '/api/setup' && method === 'POST') {
    if (db.users.length > 0) {
      return fail(res, 409, 'An account already exists on this server. Sign in with your username and password to open your records.', { reason: 'account_exists', ...accountState() });
    }
    const name = str(body.name, 80).trim();
    const username = str(body.username, 80).trim().toLowerCase();
    const password = String(body.password || '');
    if (!name) return fail(res, 400, 'Please enter your name.');
    if (username.length < 3) return fail(res, 400, 'Username must be at least 3 characters.');
    if (password.length < 8) return fail(res, 400, 'Password must be at least 8 characters.');
    const passwordHash = await hashPassword(password);
    const user = { id: uid('u_'), name, username, passwordHash, createdAt: nowIso() };
    db.users.push(user);
    db.settings.teacherName = name;
    saveDb();
    const token = createSession(req, res, user);
    return sendJson(res, 200, { ok: true, teacherName: name, username, token });
  }

  if (p === '/api/login' && method === 'POST') {
    const username = str(body.username, 80).trim().toLowerCase();
    const password = String(body.password || '');
    if (db.users.length === 0) {
      // No account on this server yet — this is not a wrong password, and saying so
      // costs nothing because /api/session already reports needsSetup.
      return fail(res, 401, 'No account exists on this server yet. Use the New account tab to create one.', { reason: 'no_account', ...accountState() });
    }
    const key = `${req.socket.remoteAddress}|${username}`;
    const att = loginAttempts.get(key);
    if (att && att.count >= LOGIN_MAX_ATTEMPTS && att.until > Date.now()) {
      return fail(res, 429, 'Too many attempts. Please wait a few minutes and try again.', {
        reason: 'locked', retryInSecs: Math.ceil((att.until - Date.now()) / 1000), ...accountState(),
      });
    }
    // Usernames are matched trimmed and case-insensitively so an account created
    // as "Sukdeb" or with a stray space can still reach its own old records.
    const user = db.users.find((u) => String(u.username || '').trim().toLowerCase() === username && username);
    // Always run the Argon2id KDF — even for an unknown username — so response
    // timing cannot reveal whether the account exists.
    const passwordOk = user ? await verifyPassword(password, user) : (await burnKdf(password), false);
    if (!passwordOk) {
      const next = att && att.until > Date.now() ? att : { count: 0, until: Date.now() + 10 * 60_000 };
      next.count += 1;
      loginAttempts.set(key, next);
      return fail(res, 401, 'Wrong username or password.', {
        reason: 'bad_credentials', attemptsLeft: Math.max(0, LOGIN_MAX_ATTEMPTS - next.count), ...accountState(),
      });
    }
    loginAttempts.delete(key);
    // Opportunistic upgrade: a legacy scrypt (or weaker-parameter) hash is
    // replaced with a fresh Argon2id hash now that the plaintext is at hand.
    if (needsRehash(user)) {
      user.passwordHash = await hashPassword(password);
      delete user.salt;
      delete user.hash;
      saveDb();
    }
    const token = createSession(req, res, user);
    return sendJson(res, 200, { ok: true, teacherName: user.name, username: user.username, token });
  }

  /* ---- everything below requires a signed-in teacher ---- */
  const user = sessionUser(req);
  if (!user) return fail(res, 401, 'Please sign in.');

  if (p === '/api/logout' && method === 'POST') {
    clearSession(req, res);
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/account/password' && method === 'POST') {
    const cur = String(body.currentPassword || '');
    const next = String(body.newPassword || '');
    if (!(await verifyPassword(cur, user))) return fail(res, 403, 'Current password is wrong.');
    if (next.length < 8) return fail(res, 400, 'New password must be at least 8 characters.');
    user.passwordHash = await hashPassword(next);
    delete user.salt;
    delete user.hash;
    db.sessions = db.sessions.filter((s) => s.userId === user.id && s.id === sha256(requestToken(req)));
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  /* ------------------------------ students ------------------------------ */
  if (p === '/api/students' && method === 'GET') {
    const list = db.students
      .filter((s) => !s.archived)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(publicStudent);
    return sendJson(res, 200, { ok: true, students: list, methods: METHODS });
  }

  if (p === '/api/students' && method === 'POST') {
    const name = str(body.name, 120).trim();
    if (!name) return fail(res, 400, 'Student name is required.');
    // Anything typed must either be empty (allowed: no phone yet) or become a real
    // E.164 number. Silently storing "" for "TUITION" used to hide the mistake
    // until a send failed weeks later.
    const rawPhone = str(body.parentPhone, 40).trim();
    const phone = normalisePhone(rawPhone, defaultCountryCode());
    if (rawPhone && !phoneLooksValid(phone)) {
      return fail(res, 400, `“${rawPhone}” is not a usable parent phone number. Type the country code and number, e.g. +919876543210.`, { reason: 'bad_phone' });
    }
    const student = {
      id: uid('s_'),
      name,
      parentName: str(body.parentName, 120).trim(),
      parentPhone: phone,
      monthlyFee: num(body.monthlyFee),
      classSubject: str(body.classSubject, 120).trim(),
      enrollmentDate: isDate(body.enrollmentDate) ? body.enrollmentDate : todayIso(),
      notes: str(body.notes, 4000),
      archived: false,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    db.students.push(student);
    saveDb();
    return sendJson(res, 200, { ok: true, student });
  }

  {
    const m = /^\/api\/students\/([\w-]+)$/.exec(p);
    if (m) {
      const student = db.students.find((s) => s.id === m[1]);
      if (!student) return fail(res, 404, 'Student not found.');
      if (method === 'GET') {
        const fees = db.fees.filter((f) => f.studentId === student.id).map((f) => decorateFee(f, student))
          .sort((a, b) => b.month.localeCompare(a.month));
        const notes = db.notes.filter((n) => n.studentId === student.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const att = db.attendance.filter((a) => a.studentId === student.id);
        const summary = {
          present: att.filter((a) => a.status === 'present').length,
          absent: att.filter((a) => a.status === 'absent').length,
          late: att.filter((a) => a.status === 'late').length,
          paidTotal: fees.filter((f) => f.status === 'paid').reduce((t, f) => t + num(f.amount), 0),
          outstanding: fees.filter((f) => f.status !== 'paid' && f.status !== 'upcoming').reduce((t, f) => t + num(f.amount), 0),
        };
        return sendJson(res, 200, { ok: true, student, fees, notes, summary, methods: METHODS });
      }
      if (method === 'PATCH' || method === 'PUT') {
        if (body.name !== undefined) {
          const name = str(body.name, 120).trim();
          if (!name) return fail(res, 400, 'Student name cannot be empty.');
          student.name = name;
        }
        if (body.parentName !== undefined) student.parentName = str(body.parentName, 120).trim();
        if (body.parentPhone !== undefined) {
          const raw = str(body.parentPhone, 40).trim();
          const next = normalisePhone(raw, defaultCountryCode());
          if (raw && !phoneLooksValid(next)) {
            return fail(res, 400, `“${raw}” is not a usable parent phone number. Type the country code and number, e.g. +919876543210.`, { reason: 'bad_phone' });
          }
          student.parentPhone = next;
        }
        if (body.monthlyFee !== undefined) student.monthlyFee = num(body.monthlyFee);
        if (body.classSubject !== undefined) student.classSubject = str(body.classSubject, 120).trim();
        if (body.enrollmentDate !== undefined && isDate(body.enrollmentDate)) student.enrollmentDate = body.enrollmentDate;
        if (body.notes !== undefined) student.notes = str(body.notes, 4000);
        student.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, { ok: true, student });
      }
      if (method === 'DELETE') {
        db.students = db.students.filter((s) => s.id !== student.id);
        db.fees = db.fees.filter((f) => f.studentId !== student.id);
        db.attendance = db.attendance.filter((a) => a.studentId !== student.id);
        db.notes = db.notes.filter((n) => n.studentId !== student.id);
        db.schedule = db.schedule.filter((s) => s.studentId !== student.id);
        saveDb();
        return sendJson(res, 200, { ok: true });
      }
    }
  }

  /* -------------------------------- fees -------------------------------- */
  function ensureFeesForMonth(month) {
    let created = 0;
    const active = db.students.filter((s) => !s.archived);
    for (const s of active) {
      if (s.enrollmentDate && s.enrollmentDate.slice(0, 7) > month) continue; // not enrolled yet
      const exists = db.fees.some((f) => f.studentId === s.id && f.month === month);
      if (!exists) {
        db.fees.push({
          id: uid('f_'),
          studentId: s.id,
          month,
          amount: num(s.monthlyFee),
          paidAt: null,
          method: '',
          note: '',
          createdAt: nowIso(),
          updatedAt: nowIso(),
          sms: null,
        });
        created += 1;
      }
    }
    return created;
  }

  if (p === '/api/fees' && method === 'GET') {
    const month = isMonth(url.searchParams.get('month')) ? url.searchParams.get('month') : currentMonth();
    const created = ensureFeesForMonth(month); // every student gets a record for the month
    if (created) saveDb();
    const status = url.searchParams.get('status') || 'all';
    let fees = db.fees.filter((f) => f.month === month);
    const decorated = fees.map((f) => decorateFee(f, db.students.find((s) => s.id === f.studentId)));
    const filtered = status === 'all' ? decorated : decorated.filter((f) => f.status === status);
    filtered.sort((a, b) => a.studentName.localeCompare(b.studentName));
    return sendJson(res, 200, {
      ok: true,
      month,
      monthLabel: monthLabel(month),
      created,
      fees: filtered,
      counts: {
        all: decorated.length,
        paid: decorated.filter((f) => f.status === 'paid').length,
        due: decorated.filter((f) => f.status === 'due').length,
        overdue: decorated.filter((f) => f.status === 'overdue').length,
        upcoming: decorated.filter((f) => f.status === 'upcoming').length,
      },
      methods: METHODS,
    });
  }

  if (p === '/api/fees' && method === 'POST') {
    const month = isMonth(body.month) ? body.month : currentMonth();
    const studentId = str(body.studentId, 80);
    const student = db.students.find((s) => s.id === studentId);
    if (!student) return fail(res, 400, 'Choose a student.');
    if (db.fees.some((f) => f.studentId === studentId && f.month === month)) {
      return fail(res, 409, 'A fee record already exists for this student and month.');
    }
    const fee = {
      id: uid('f_'), studentId, month, amount: body.amount !== undefined ? num(body.amount) : num(student.monthlyFee),
      paidAt: null, method: '', note: '', createdAt: nowIso(), updatedAt: nowIso(), sms: null,
    };
    db.fees.push(fee);
    saveDb();
    return sendJson(res, 200, { ok: true, fee: decorateFee(fee, student) });
  }

  if (p === '/api/fees/generate' && method === 'POST') {
    const month = isMonth(body.month) ? body.month : currentMonth();
    const created = ensureFeesForMonth(month);
    saveDb();
    return sendJson(res, 200, { ok: true, created, month, monthLabel: monthLabel(month) });
  }

  {
    const m = /^\/api\/fees\/([\w-]+)$/.exec(p);
    if (m) {
      const fee = db.fees.find((f) => f.id === m[1]);
      if (!fee) return fail(res, 404, 'Fee record not found.');
      const student = db.students.find((s) => s.id === fee.studentId);
      if (method === 'GET') return sendJson(res, 200, { ok: true, fee: decorateFee(fee, student) });
      if (method === 'PATCH' || method === 'PUT') {
        if (body.amount !== undefined) fee.amount = num(body.amount);
        if (body.method !== undefined) fee.method = str(body.method, 40);
        if (body.note !== undefined) fee.note = str(body.note, 1000);
        if (body.markPaid === true) {
          fee.paidAt = isDate(body.paidAt) ? body.paidAt : todayIso();
          if (!fee.method) fee.method = 'Cash';
        }
        if (body.markPaid === false) { fee.paidAt = null; }
        fee.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, { ok: true, fee: decorateFee(fee, student) });
      }
      if (method === 'DELETE') {
        db.fees = db.fees.filter((f) => f.id !== fee.id);
        saveDb();
        return sendJson(res, 200, { ok: true });
      }
    }
  }

  /* ------------------------------- SMS preview / send ------------------------------- */
  {
    const m = /^\/api\/fees\/([\w-]+)\/sms$/.exec(p);
    if (m && method === 'GET') {
      const fee = db.fees.find((f) => f.id === m[1]);
      if (!fee) return fail(res, 404, 'Fee record not found.');
      const student = db.students.find((s) => s.id === fee.studentId);
      if (!student) return fail(res, 400, 'This fee has no student record.');
      const kind = feeStatus(fee) === 'paid' ? 'paid' : 'reminder';
      const to = normalisePhone(student.parentPhone, defaultCountryCode());
      const text = renderTemplate(kind, { student, fee });
      return sendJson(res, 200, {
        ok: true,
        kind,
        to,
        toNeedsFixing: Boolean(student.parentPhone) && !phoneLooksValid(to),
        phoneLooksMissing: !String(student.parentPhone || '').trim(),
        parentName: student.parentName,
        studentName: student.name,
        alreadySent: fee.sms && fee.sms.status === 'sent' ? fee.sms : null,
        smsReady: smsConfigured(),
        smsBlocked: twilioBlockers(),
        waLink: phoneLooksValid(to) ? `https://wa.me/${to.replace(/\D/g, '')}?text=${encodeURIComponent(text)}` : '',
        setup: smsConfigured() ? [] : setupInstructions(),
        body: text,
        templates: { paid: renderTemplate('paid', { student, fee }), reminder: renderTemplate('reminder', { student, fee }) },
      });
    }

    const sendMatch = /^\/api\/fees\/([\w-]+)\/sms\/send$/.exec(p);
    if (sendMatch && method === 'POST') {
      const fee = db.fees.find((f) => f.id === sendMatch[1]);
      if (!fee) return fail(res, 404, 'Fee record not found.');
      const student = db.students.find((s) => s.id === fee.studentId);
      if (!student) return fail(res, 400, 'This fee has no student record.');
      const messageBody = str(body.body, 1600).trim();
      const resend = body.resend === true;
      if (!messageBody) return fail(res, 400, 'The message is empty.');
      // Old records were saved exactly as typed ("98765 43210"); normalise once and
      // keep the corrected number so future sends and WhatsApp links are right.
      const to = normalisePhone(student.parentPhone, defaultCountryCode());
      if (!phoneLooksValid(to)) {
        return fail(res, 400, to || student.parentPhone
          ? `“${student.parentPhone || to}” is not a complete phone number. Open the student and save the parent number with the country code, e.g. +919876543210.`
          : 'This student has no parent phone number. Add it on the student page first.', { reason: 'bad_phone' });
      }
      if (to !== student.parentPhone) { student.parentPhone = to; student.updatedAt = nowIso(); }
      if (fee.sms && fee.sms.status === 'sent' && !resend) {
        return fail(res, 409, 'A message was already sent for this fee record.', { alreadySent: fee.sms });
      }
      if (inFlight.has(fee.id)) return fail(res, 429, 'A message for this fee is already being sent.');

      if (!smsConfigured()) {
        fee.sms = {
          status: 'failed',
          sentAt: null,
          attemptedAt: nowIso(),
          error: 'SMS provider not configured — nothing was sent.',
          to,
          body: messageBody,
          provider: db.settings.smsProvider,
        };
        fee.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, {
          ok: false, reason: 'not_configured', message: 'SMS provider is not configured. Nothing was sent.',
          setup: setupInstructions(), blockers: twilioBlockers(), sms: fee.sms,
          waLink: `https://wa.me/${to.replace(/\D/g, '')}?text=${encodeURIComponent(messageBody)}`,
        });
      }

      inFlight.add(fee.id);
      const attemptAt = nowIso();
      try {
        const result = await twilioSend(to, messageBody);
        fee.sms = {
          status: 'sent',
          sentAt: attemptAt,
          attemptedAt: attemptAt,
          error: null,
          explain: null,
          messageId: result.id || null,
          providerStatus: result.status || 'queued',
          to,
          body: messageBody,
          provider: 'twilio',
          attempts: (fee.sms && fee.sms.attempts ? fee.sms.attempts : 0) + 1,
        };
        fee.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, { ok: true, sms: fee.sms });
      } catch (err) {
        const explain = explainSmsError(err);
        fee.sms = {
          status: 'failed',
          sentAt: null,
          attemptedAt: attemptAt,
          error: `Twilio: ${err.message}${err.twilioCode ? ` (code ${err.twilioCode})` : ''}`,
          twilioCode: err.twilioCode || null,
          moreInfo: err.moreInfo || '',
          explain,
          messageId: null,
          to,
          body: messageBody,
          provider: 'twilio',
          attempts: (fee.sms && fee.sms.attempts ? fee.sms.attempts : 0) + 1,
        };
        fee.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, {
          ok: false,
          reason: explain ? explain.reason : 'provider_error',
          message: fee.sms.error,
          explain,
          setup: explain ? [] : setupInstructions(),
          waLink: `https://wa.me/${to.replace(/\D/g, '')}?text=${encodeURIComponent(messageBody)}`,
          sms: fee.sms,
        });
      } finally {
        inFlight.delete(fee.id);
      }
    }

    const statusMatch = /^\/api\/fees\/([\w-]+)\/sms\/status$/.exec(p);
    if (statusMatch && method === 'POST') {
      const fee = db.fees.find((f) => f.id === statusMatch[1]);
      if (!fee || !fee.sms) return fail(res, 404, 'No message for this fee.');
      if (fee.sms.provider !== 'twilio' || !fee.sms.messageId) {
        return sendJson(res, 200, { ok: true, sms: fee.sms, note: 'Nothing to refresh.' });
      }
      try {
        const st = await twilioStatus(fee.sms.messageId);
        fee.sms.providerStatus = st.status;
        if (st.errorCode) fee.sms.error = `Twilio delivery failed: ${st.errorMessage || st.errorCode}`;
        saveDb();
        return sendJson(res, 200, { ok: true, sms: fee.sms });
      } catch (err) {
        return fail(res, 502, `Could not refresh status: ${err.message}`);
      }
    }
  }

  /* ------------------------------ attendance ------------------------------ */
  if (p === '/api/attendance' && method === 'GET') {
    const date = isDate(url.searchParams.get('date')) ? url.searchParams.get('date') : todayIso();
    const students = db.students.filter((s) => !s.archived).sort((a, b) => a.name.localeCompare(b.name));
    const marks = db.attendance.filter((a) => a.date === date);
    const roster = students.map((s) => {
      const mark = marks.find((m) => m.studentId === s.id);
      return { studentId: s.id, name: s.name, classSubject: s.classSubject, status: mark ? mark.status : '', note: mark ? mark.note : '' };
    });
    return sendJson(res, 200, { ok: true, date, roster });
  }

  if (p === '/api/attendance' && method === 'POST') {
    const date = isDate(body.date) ? body.date : todayIso();
    const records = Array.isArray(body.records) ? body.records : [];
    for (const r of records) {
      const studentId = str(r.studentId, 80);
      if (!db.students.some((s) => s.id === studentId)) continue;
      const status = ['present', 'absent', 'late', ''].includes(r.status) ? r.status : '';
      db.attendance = db.attendance.filter((a) => !(a.date === date && a.studentId === studentId));
      if (status) {
        db.attendance.push({ id: uid('a_'), date, studentId, status, note: str(r.note, 500), updatedAt: nowIso() });
      }
    }
    saveDb();
    return sendJson(res, 200, { ok: true, date });
  }

  /* ------------------------------- schedule ------------------------------- */
  if (p === '/api/schedule') {
    if (method === 'GET') {
      const items = db.schedule.slice().sort((a, b) => (a.dayOfWeek - b.dayOfWeek) || String(a.time).localeCompare(String(b.time)));
      return sendJson(res, 200, { ok: true, schedule: items, students: db.students.filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name })) });
    }
    if (method === 'POST') {
      const title = str(body.title, 120).trim();
      if (!title) return fail(res, 400, 'Please enter a class or subject name.');
      const item = {
        id: uid('c_'),
        title,
        dayOfWeek: Math.min(6, Math.max(0, Number(body.dayOfWeek) || 0)),
        time: str(body.time, 20),
        studentId: str(body.studentId, 80) || '',
        note: str(body.note, 500),
        createdAt: nowIso(),
      };
      db.schedule.push(item);
      saveDb();
      return sendJson(res, 200, { ok: true, item });
    }
  }
  {
    const m = /^\/api\/schedule\/([\w-]+)$/.exec(p);
    if (m && method === 'DELETE') {
      db.schedule = db.schedule.filter((s) => s.id !== m[1]);
      saveDb();
      return sendJson(res, 200, { ok: true });
    }
  }

  /* --------------------------------- notes -------------------------------- */
  if (p === '/api/notes') {
    if (method === 'GET') {
      const studentId = url.searchParams.get('studentId');
      const items = db.notes
        .filter((n) => (studentId ? n.studentId === studentId : true))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((n) => ({ ...n, studentName: (db.students.find((s) => s.id === n.studentId) || {}).name || '(deleted)' }));
      return sendJson(res, 200, { ok: true, notes: items });
    }
    if (method === 'POST') {
      const studentId = str(body.studentId, 80);
      if (!db.students.some((s) => s.id === studentId)) return fail(res, 400, 'Choose a student.');
      const text = str(body.text, 2000).trim();
      if (!text) return fail(res, 400, 'Write something first.');
      const note = { id: uid('n_'), studentId, text, createdAt: nowIso() };
      db.notes.push(note);
      saveDb();
      return sendJson(res, 200, { ok: true, note });
    }
  }
  {
    const m = /^\/api\/notes\/([\w-]+)$/.exec(p);
    if (m && method === 'DELETE') {
      db.notes = db.notes.filter((n) => n.id !== m[1]);
      saveDb();
      return sendJson(res, 200, { ok: true });
    }
  }

  /* ------------------------------- dashboard ------------------------------ */
  if (p === '/api/dashboard' && method === 'GET') {
    const month = currentMonth();
    ensureFeesForMonth(month);
    saveDb();
    const students = db.students.filter((s) => !s.archived);
    const monthFees = db.fees.filter((f) => f.month === month);
    const decorated = monthFees.map((f) => decorateFee(f, db.students.find((s) => s.id === f.studentId)));
    const allDecorated = db.fees.map((f) => decorateFee(f, db.students.find((s) => s.id === f.studentId)));
    const overdue = allDecorated.filter((f) => f.status === 'overdue');
    const due = decorated.filter((f) => f.status === 'due');
    const collected = decorated.filter((f) => f.status === 'paid').reduce((t, f) => t + num(f.amount), 0);
    const today = todayIso();
    const todayMarks = db.attendance.filter((a) => a.date === today);
    return sendJson(res, 200, {
      ok: true,
      month,
      monthLabel: monthLabel(month),
      currency: db.settings.currency,
      teacherName: db.settings.teacherName,
      stats: {
        totalStudents: students.length,
        collected,
        collectedCount: decorated.filter((f) => f.status === 'paid').length,
        unpaidAmount: due.reduce((t, f) => t + num(f.amount), 0),
        unpaidCount: due.length,
        overdueAmount: overdue.reduce((t, f) => t + num(f.amount), 0),
        overdueCount: overdue.length,
      },
      dueList: [...overdue, ...due].sort((a, b) => a.month.localeCompare(b.month)).slice(0, 6),
      recentPayments: db.fees
        .filter((f) => f.paidAt)
        .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)))
        .slice(0, 5)
        .map((f) => decorateFee(f, db.students.find((s) => s.id === f.studentId))),
      attendanceToday: { present: todayMarks.filter((m) => m.status === 'present').length, marked: todayMarks.length, total: students.length },
      smsReady: smsConfigured(),
    });
  }

  /* -------------------------------- reports ------------------------------- */
  if (p === '/api/reports/fees.csv' && method === 'GET') {
    const month = isMonth(url.searchParams.get('month')) ? url.searchParams.get('month') : currentMonth();
    const rows = db.fees.filter((f) => f.month === month)
      .map((f) => decorateFee(f, db.students.find((s) => s.id === f.studentId)))
      .sort((a, b) => a.studentName.localeCompare(b.studentName));
    const head = ['Month', 'Student', 'Class/Subject', 'Parent', 'Parent phone', 'Fee amount', 'Status', 'Paid on', 'Method', 'Note', 'SMS status', 'SMS sent at', 'SMS error'];
    const csvCell = (v) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [head.join(',')];
    for (const r of rows) {
      lines.push([
        monthLabel(r.month), r.studentName, r.classSubject, r.parentName, r.parentPhone,
        num(r.amount).toFixed(2), r.status, r.paidAt || '', r.method || '', r.note || '',
        r.sms ? r.sms.status : 'not sent', r.sms && r.sms.sentAt ? r.sms.sentAt : '', r.sms && r.sms.error ? r.sms.error : '',
      ].map(csvCell).join(','));
    }
    const totalPaid = rows.filter((r) => r.status === 'paid').reduce((t, r) => t + num(r.amount), 0);
    const totalUnpaid = rows.filter((r) => r.status !== 'paid').reduce((t, r) => t + num(r.amount), 0);
    lines.push('');
    lines.push(['Totals', '', '', '', '', '', '', '', '', '', '', '', ''].map(csvCell).join(','));
    lines.push(['Collected', totalPaid.toFixed(2)].map(csvCell).join(','));
    lines.push(['Unpaid', totalUnpaid.toFixed(2)].map(csvCell).join(','));
    const csv = '\ufeff' + lines.join('\r\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="tuition-fees-${month}.csv"`,
      'Content-Length': Buffer.byteLength(csv),
    });
    return res.end(csv);
  }

  if (p === '/api/export' && method === 'GET') {
    const payload = {
      exportedAt: nowIso(),
      teacher: { name: db.settings.teacherName },
      settings: (({ twilio, ...rest }) => ({ ...rest, twilio: { accountSid: twilio.accountSid, fromNumber: twilio.fromNumber } }))(db.settings),
      students: db.students,
      fees: db.fees,
      attendance: db.attendance,
      schedule: db.schedule,
      notes: db.notes,
    };
    const body = JSON.stringify(payload, null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="tuition-tracker-export-${todayIso()}.json"`,
      'Content-Length': Buffer.byteLength(body),
    });
    return res.end(body);
  }

  if (p === '/api/data' && method === 'DELETE') {
    if (!(await verifyPassword(String(body.password || ''), user))) return fail(res, 403, 'Password is wrong.');
    db.students = []; db.fees = []; db.attendance = []; db.schedule = []; db.notes = [];
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  /* -------------------------------- settings ------------------------------ */
  if (p === '/api/server-info' && method === 'GET') {
    const os = require('os');
    const addresses = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const ni of list || []) {
        const isUseful = ni.family === 'IPv4' && !ni.internal && !ni.address.startsWith('169.254.');
        if (isUseful) addresses.push({ name, address: ni.address });
      }
    }
    return sendJson(res, 200, {
      ok: true,
      port: PORT,
      lanAddresses: addresses.map((a) => `http://${a.address}:${PORT}`),
      apkAvailable: fs.existsSync(path.join(ROOT, 'TuitionTracker.apk')),
    });
  }

  if (p === '/api/settings' && method === 'GET') return sendJson(res, 200, { ok: true, settings: publicSettings(), setupInstructions: smsConfigured() ? [] : setupInstructions() });

  if (p === '/api/settings' && method === 'PATCH') {
    const s = db.settings;
    if (body.teacherName !== undefined) {
      const name = str(body.teacherName, 80).trim();
      if (!name) return fail(res, 400, 'Teacher name cannot be empty.');
      s.teacherName = name;
      if (user) user.name = name;
    }
    if (body.currency !== undefined) s.currency = str(body.currency, 4) || '₹';
    if (body.defaultCountryCode !== undefined) {
      const cc = String(body.defaultCountryCode || '').trim().replace(/\s/g, '');
      if (cc && !/^\+?\d{1,3}$/.test(cc)) return fail(res, 400, 'Country code must be like +91 (1 to 3 digits).');
      s.defaultCountryCode = cc ? (cc.startsWith('+') ? cc : `+${cc}`) : '+91';
    }
    if (body.smsProvider !== undefined) {
      if (!['none', 'twilio'].includes(body.smsProvider)) return fail(res, 400, 'Unknown SMS provider.');
      s.smsProvider = body.smsProvider;
    }
    if (body.twilio && typeof body.twilio === 'object') {
      s.twilio = s.twilio || {};
      if (body.twilio.accountSid !== undefined) {
        const sid = str(body.twilio.accountSid, 60).trim();
        if (sid && !/^AC[0-9a-zA-Z]{32}$/.test(sid)) return fail(res, 400, 'An Account SID starts with AC and is 34 characters long.');
        s.twilio.accountSid = sid;
      }
      // The Service SID is checked first on purpose: when a valid Messaging
      // Service is in force, Twilio ignores the From number entirely, so an old
      // junk value there must not block saving the rest of the settings.
      let serviceOk = validMessagingServiceSid(String(s.twilio.messagingServiceSid || ''));
      if (body.twilio.messagingServiceSid !== undefined) {
        const ms = str(body.twilio.messagingServiceSid, 40).trim();
        if (ms && !validMessagingServiceSid(ms)) return fail(res, 400, 'A Messaging Service SID starts with MG and is 34 characters long (console → Messaging → Messaging Services).');
        s.twilio.messagingServiceSid = ms;
        serviceOk = validMessagingServiceSid(ms);
      }
      if (body.twilio.fromNumber !== undefined) {
        const from = str(body.twilio.fromNumber, 30).trim().replace(/[\s()-]/g, '');
        // Blank is allowed only when a Messaging Service supplies the sender.
        if (from && !validE164(from) && !serviceOk) {
          return fail(res, 400, `“${from}” is not a sender number. Use a number your Twilio account owns, in E.164: + then digits, e.g. +14155551234. Twilio sells no Indian numbers, so your own mobile number or a brand name such as TUITION has to go through a Messaging Service — enter its MG… SID in the box below.`);
        }
        s.twilio.fromNumber = from;
      }
      if (body.twilio.authToken) s.twilio.authToken = str(body.twilio.authToken, 200).trim();
      if (body.twilio.clearAuthToken) s.twilio.authToken = '';
    }
    if (body.templates && typeof body.templates === 'object') {
      s.templates = s.templates || {};
      if (body.templates.paid !== undefined) {
        const t = str(body.templates.paid, 1600).trim();
        if (!t) return fail(res, 400, 'The payment message template cannot be empty.');
        s.templates.paid = t;
      }
      if (body.templates.reminder !== undefined) {
        const t = str(body.templates.reminder, 1600).trim();
        if (!t) return fail(res, 400, 'The reminder template cannot be empty.');
        s.templates.reminder = t;
      }
    }
    saveDb();
    return sendJson(res, 200, { ok: true, settings: publicSettings() });
  }

  if (p === '/api/settings/verify-sms' && method === 'POST') {
    if (db.settings.smsProvider !== 'twilio') return fail(res, 400, 'Choose Twilio as the SMS provider first.');
    const t = db.settings.twilio || {};
    if (!t.accountSid || !t.authToken) return fail(res, 400, 'Account SID and Auth Token are required.');
    const blockers = twilioBlockers();
    try {
      const auth = Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64');
      const r = await fetch(`${TWILIO_BASE}/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}.json`, {
        headers: { Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(15000),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) {
        const explain = explainSmsError({ message: json.message || `HTTP ${r.status}`, code: json.code });
        return fail(res, 400, `Twilio rejected the credentials: ${json.message || r.status}`, { explain, blockers });
      }
      // type === 'test' is Twilio's own flag for a Trial account, which is the
      // single most common reason a send fails here — say so out loud.
      const isTrial = String(json.type || '').toLowerCase() === 'test';
      return sendJson(res, 200, {
        ok: true,
        account: { name: json.friendly_name, status: json.status, type: json.type, isTrial },
        senderKind: twilioSenderKind(t),
        blockers,
        warning: isTrial
          ? 'This is a Trial account: it can only message numbers you added under Messaging → Tools → Verified Caller IDs. Upgrade the account to message parents freely, or use the free WhatsApp button on the message screen.'
          : '',
      });
    } catch (err) {
      return fail(res, 502, `Could not reach Twilio: ${err.message}`, { explain: explainSmsError(err) });
    }
  }

  // A short test message so sender/verification problems are found in Settings
  // rather than on a parent's record. Rate limited to one per minute.
  if (p === '/api/settings/test-sms' && method === 'POST') {
    if (db.settings.smsProvider !== 'twilio') return fail(res, 400, 'Choose Twilio as the SMS provider first.');
    if (!smsConfigured()) return fail(res, 400, 'Finish the Twilio settings first.', { blockers: twilioBlockers() });
    if (Date.now() - lastTestSend < 60_000) {
      return fail(res, 429, `Please wait ${Math.ceil((60_000 - (Date.now() - lastTestSend)) / 1000)} seconds before another test.`);
    }
    const to = normalisePhone(body.to, defaultCountryCode());
    if (!phoneLooksValid(to)) return fail(res, 400, `“${to || body.to || ''}” is not a complete phone number (try +919876543210).`);
    lastTestSend = Date.now();
    const text = `Tuition Tracker test message from ${db.settings.teacherName}. If you can read this, SMS sending works.`.slice(0, 300);
    try {
      const result = await twilioSend(to, text);
      return sendJson(res, 200, { ok: true, messageId: result.id || null, providerStatus: result.status || 'queued', to });
    } catch (err) {
      const explain = explainSmsError(err);
      return sendJson(res, 200, {
        ok: false, sent: false, to,
        message: `Twilio: ${err.message}${err.twilioCode ? ` (code ${err.twilioCode})` : ''}`,
        explain, moreInfo: err.moreInfo || '',
      });
    }
  }

  return fail(res, 404, 'Not found.');
}

/* ------------------------------------------------------------ static files */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res, url) {
  let rel;
  // A malformed escape (any scanner poking "/%") used to throw here. This runs
  // outside the /api/ try-catch, so one bad URL took the whole server down.
  try { rel = decodeURIComponent(url.pathname); } catch { return fail(res, 400, 'Bad request path.'); }
  if (rel.indexOf('\0') >= 0) return fail(res, 400, 'Bad request path.');
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) return fail(res, 403, 'Forbidden');
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA fallback
      return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) return fail(res, 404, 'Not found');
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        res.end(html);
      });
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

/* ------------------------------------------------------------------- boot */
loadDb();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET,POST,PATCH,DELETE', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' });
    return res.end();
  }
  if (url.pathname === '/healthz') {
    return sendJson(res, 200, { ok: true, uptimeSeconds: Math.round(process.uptime()), hasAccount: db.users.length > 0 });
  }
  if (url.pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, url);
    } catch (err) {
      console.error('API error:', err);
      if (!res.headersSent) fail(res, 500, 'Something went wrong on the server.');
    }
    return;
  }
  // Serve the Android APK straight to a phone browser: open <server>/app.apk to install.
  if (url.pathname === '/app.apk' || url.pathname === '/TuitionTracker.apk') {
    fs.readFile(path.join(ROOT, 'TuitionTracker.apk'), (err, data) => {
      if (err) return fail(res, 404, 'The APK has not been built on this machine — see BUILD-APK.md.');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="TuitionTracker.apk"',
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
    return;
  }
  serveStatic(req, res, url);
});

// Requiring this file (tests, tooling) must not grab a port or install handlers.
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Tuition Tracker running on http://${HOST}:${PORT}`);
    console.log(`SMS provider: ${db.settings.smsProvider} (${smsConfigured() ? 'configured' : 'not configured'})`);
    const blockers = twilioBlockers();
    if (blockers.length) console.log(`SMS settings incomplete: ${blockers.join(' ')}`);
  });

  process.on('SIGINT', () => { flushDb(); process.exit(0); });
  process.on('SIGTERM', () => { flushDb(); process.exit(0); });
}

module.exports = {
  DEFAULT_SETTINGS,
  normalisePhone,
  smsMoney,
  money,
  phoneLooksValid,
  defaultCountryCode,
  validE164,
  validMessagingServiceSid,
  twilioSenderKind,
  twilioBlockers,
  smsSendReady,
  explainSmsError,
  renderTemplate,
  num,
  feeStatus,
};
