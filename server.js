'use strict';
/**
 * Tuition Tracker — zero-dependency Node.js server.
 *  - JSON file storage (data/db.json)
 *  - Cookie + scrypt based sign-in (single teacher account)
 *  - Student / fee / attendance / schedule / notes records
 *  - Real SMS sending through Twilio (only if credentials are configured)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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

function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, hash) {
  const test = crypto.scryptSync(String(password), salt, 64);
  const known = Buffer.from(hash, 'hex');
  if (known.length !== test.length) return false;
  return crypto.timingSafeEqual(known, test);
}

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
  const n = Number(amount || 0);
  const body = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
  return `${currency}${body}`;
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
  smsProvider: 'none', // 'none' | 'twilio'
  twilio: { accountSid: '', authToken: '', fromNumber: '' },
  templates: {
    paid:
      'Hello {parent_name}, we received {amount} for {student_name}’s tuition fees for {month}. Thank you. — {teacher_name}',
    reminder:
      'Hello {parent_name}, a gentle reminder that {student_name}’s tuition fees of {amount} for {month} are still pending. Thank you. — {teacher_name}',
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
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DB_FILE);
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
    twilio: {
      accountSid: t.accountSid || '',
      fromNumber: t.fromNumber || '',
      authTokenMasked: token ? '••••••••' + token.slice(-4) : '',
      hasAuthToken: Boolean(token),
    },
    smsReady: smsConfigured(),
  };
}
function smsConfigured() {
  const s = db.settings;
  if (s.smsProvider === 'twilio') {
    const t = s.twilio || {};
    return Boolean(t.accountSid && t.authToken && t.fromNumber);
  }
  return false;
}
function setupInstructions() {
  return [
    'Open Settings → SMS provider and choose Twilio.',
    'Paste your Twilio Account SID and Auth Token (from twilio.com/console).',
    'Enter your Twilio sender number (a Twilio phone number or Messaging Service number) in E.164 format, e.g. +14155551234.',
    'Tap “Check Twilio connection”, then save. Until this is done, messages are never marked as sent.',
  ];
}

function renderTemplate(kind, { student, fee }) {
  const tpl = (db.settings.templates && db.settings.templates[kind]) || DEFAULT_SETTINGS.templates[kind] || '';
  const amount = money(fee ? fee.amount : student ? student.monthlyFee : 0, db.settings.currency);
  const map = {
    parent_name: student ? student.parentName : '',
    guardian_name: student ? student.parentName : '',
    student_name: student ? student.name : '',
    amount,
    month: monthLabel(fee ? fee.month : currentMonth()),
    teacher_name: db.settings.teacherName,
    class_subject: student ? student.classSubject : '',
  };
  return tpl.replace(/\{(\w+)\}/g, (m, key) => (key in map ? map[key] : m));
}

function normalisePhone(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '');
  return digits;
}
function phoneLooksValid(phone) {
  const d = String(phone || '').replace(/[^\d]/g, '');
  return d.length >= 7 && d.length <= 15;
}

/* -------------------------------------------------------------------- SMS */
const inFlight = new Set();

const TWILIO_BASE = (process.env.TWILIO_API_BASE || 'https://api.twilio.com').replace(/\/+$/, '');

async function twilioSend(to, body) {
  const t = db.settings.twilio || {};
  const url = `${TWILIO_BASE}/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages.json`;
  const auth = Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64');
  const form = new URLSearchParams({ To: to, From: t.fromNumber, Body: body });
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
    const { salt, hash } = hashPassword(password);
    const user = { id: uid('u_'), name, username, salt, hash, createdAt: nowIso() };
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
    if (!user || !verifyPassword(password, user.salt, user.hash)) {
      const next = att && att.until > Date.now() ? att : { count: 0, until: Date.now() + 10 * 60_000 };
      next.count += 1;
      loginAttempts.set(key, next);
      return fail(res, 401, 'Wrong username or password.', {
        reason: 'bad_credentials', attemptsLeft: Math.max(0, LOGIN_MAX_ATTEMPTS - next.count), ...accountState(),
      });
    }
    loginAttempts.delete(key);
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
    if (!verifyPassword(cur, user.salt, user.hash)) return fail(res, 403, 'Current password is wrong.');
    if (next.length < 8) return fail(res, 400, 'New password must be at least 8 characters.');
    const { salt, hash } = hashPassword(next);
    user.salt = salt; user.hash = hash;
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
    const phone = normalisePhone(body.parentPhone);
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
        if (body.parentPhone !== undefined) student.parentPhone = normalisePhone(body.parentPhone);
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
      return sendJson(res, 200, {
        ok: true,
        kind,
        to: student.parentPhone,
        parentName: student.parentName,
        studentName: student.name,
        alreadySent: fee.sms && fee.sms.status === 'sent' ? fee.sms : null,
        smsReady: smsConfigured(),
        setup: smsConfigured() ? [] : setupInstructions(),
        body: renderTemplate(kind, { student, fee }),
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
      if (!phoneLooksValid(student.parentPhone)) {
        return fail(res, 400, 'The parent phone number is missing or invalid. Update the student record first.');
      }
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
          to: student.parentPhone,
          body: messageBody,
          provider: db.settings.smsProvider,
        };
        fee.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, { ok: false, reason: 'not_configured', message: 'SMS provider is not configured. Nothing was sent.', setup: setupInstructions(), sms: fee.sms });
      }

      inFlight.add(fee.id);
      const attemptAt = nowIso();
      try {
        const result = await twilioSend(student.parentPhone, messageBody);
        fee.sms = {
          status: 'sent',
          sentAt: attemptAt,
          attemptedAt: attemptAt,
          error: null,
          messageId: result.id || null,
          providerStatus: result.status || 'queued',
          to: student.parentPhone,
          body: messageBody,
          provider: 'twilio',
          attempts: (fee.sms && fee.sms.attempts ? fee.sms.attempts : 0) + 1,
        };
        fee.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, { ok: true, sms: fee.sms });
      } catch (err) {
        fee.sms = {
          status: 'failed',
          sentAt: null,
          attemptedAt: attemptAt,
          error: `Twilio: ${err.message}${err.code ? ` (code ${err.code})` : ''}`,
          messageId: null,
          to: student.parentPhone,
          body: messageBody,
          provider: 'twilio',
          attempts: (fee.sms && fee.sms.attempts ? fee.sms.attempts : 0) + 1,
        };
        fee.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, { ok: false, reason: 'provider_error', message: fee.sms.error, sms: fee.sms });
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
    if (!verifyPassword(String(body.password || ''), user.salt, user.hash)) return fail(res, 403, 'Password is wrong.');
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
    if (body.smsProvider !== undefined) {
      if (!['none', 'twilio'].includes(body.smsProvider)) return fail(res, 400, 'Unknown SMS provider.');
      s.smsProvider = body.smsProvider;
    }
    if (body.twilio && typeof body.twilio === 'object') {
      s.twilio = s.twilio || {};
      if (body.twilio.accountSid !== undefined) s.twilio.accountSid = str(body.twilio.accountSid, 60).trim();
      if (body.twilio.fromNumber !== undefined) s.twilio.fromNumber = str(body.twilio.fromNumber, 30).trim();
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
    try {
      const auth = Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64');
      const r = await fetch(`${TWILIO_BASE}/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}.json`, {
        headers: { Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(15000),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) return fail(res, 400, `Twilio rejected the credentials: ${json.message || r.status}`);
      return sendJson(res, 200, { ok: true, account: { name: json.friendly_name, status: json.status, type: json.type } });
    } catch (err) {
      return fail(res, 502, `Could not reach Twilio: ${err.message}`);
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
  let rel = decodeURIComponent(url.pathname);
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

server.listen(PORT, HOST, () => {
  console.log(`Tuition Tracker running on http://${HOST}:${PORT}`);
  console.log(`SMS provider: ${db.settings.smsProvider} (${smsConfigured() ? 'configured' : 'not configured'})`);
});

process.on('SIGINT', () => { flushDb(); process.exit(0); });
process.on('SIGTERM', () => { flushDb(); process.exit(0); });
