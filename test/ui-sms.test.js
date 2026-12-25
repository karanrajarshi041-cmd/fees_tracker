/* UI test for the message sheet and the Settings screen.
   Loads the real public/index.html plus public/app.js in jsdom — a <script>
   element, exactly like a browser does it, so top-level functions are reachable
   and `'use strict'` behaves the same — and drives it against a stubbed fetch.
   Run: node test/ui-sms.test.js   (needs jsdom; see test/README.md) */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let JSDOM = null;
// jsdom is deliberately not a dependency of this zero-dependency app. Install it
// with `npm i -D jsdom` to run this suite; otherwise it skips and reports why.
for (const from of ['jsdom', process.env.JSDOM_PATH, '/tmp/jstest/node_modules/jsdom']) {
  if (!from) continue;
  try { ({ JSDOM } = require(from)); break; } catch { /* try the next place */ }
}
if (!JSDOM) {
  console.log('skipped: jsdom is not installed (npm i -D jsdom). Run npm test and npm run test:e2e instead.');
  process.exit(0);
}

const ROOT = path.join(__dirname, '..');
let pass = 0; let fail = 0;
const ok = (m) => { pass += 1; console.log(`  ok   ${m}`); };
const bad = (m, e) => { fail += 1; console.log(`  FAIL ${m}\n        ${String(e && e.message ? e.message : e).split('\n')[0]}`); };
const check = (m, fn) => { try { fn(); ok(m); } catch (e) { bad(m, e); } };

const TRIAL_WARNING = 'This is a Trial account: it can only message numbers you added under Messaging -> Tools -> Verified Caller IDs.';
const SETTINGS = {
  teacherName: 'Sharma Sir', currency: '\u20b9', defaultCountryCode: '+91',
  smsProvider: 'twilio', smsReady: true, smsBlocked: [],
  twilio: {
    accountSid: 'AC' + 'x'.repeat(32), hasAuthToken: true, authTokenMasked: '****',
    fromNumber: '+15005550006', messagingServiceSid: '', senderKind: 'number',
  },
  templates: {
    paid: 'Hello {parent_name}, we received {amount} for {student_name}. Thank you. {teacher_name}',
    reminder: 'Hello {parent_name}, {amount} for {student_name} is pending. {teacher_name}',
  },
};
const PREVIEW = {
  ok: true, kind: 'reminder', to: '+919876543210', toNeedsFixing: false, phoneLooksMissing: false,
  parentName: 'Mrs Das', studentName: 'Riya', alreadySent: null, smsReady: true, smsBlocked: [],
  waLink: 'https://wa.me/919876543210?text=Hello%20Mrs%20Das%2C%20Rs%201%2C500%20is%20pending.%20Sharma%20Sir',
  body: 'Hello Mrs Das, Rs 1,500 for Riya is pending. Sharma Sir',
  templates: { paid: '', reminder: '' }, setup: [],
};
const FAIL_BODY = {
  ok: false, reason: 'trial_limit', message: "Twilio: You're using a trial account (code 21612)",
  explain: {
    reason: 'trial_limit',
    message: 'Your Twilio account is still a Trial account, so it only messages numbers you verified in the Twilio console.',
    steps: ['Add the parent: Twilio console -> Messaging -> Tools -> Verified Caller IDs, typed as +919876543210.', 'Upgrade the Twilio account to message any parent.'],
  },
  waLink: PREVIEW.waLink,
  sms: { to: '+919876543210', body: PREVIEW.body, status: 'failed', twilioCode: 21612, moreInfo: 'https://www.twilio.com/docs/errors/21612' },
};

const calls = [];
// 'default' walks the happy-ish trial path; 'noSender' is the state a saved
// Indian mobile number in the Sender box leaves the app in.
let mode = 'default';
const NOT_A_SENDER = '“8900654896” is not a Twilio sender. Twilio sells no Indian numbers: use a number from console -> Phone Numbers -> Active typed as +14155551234, or put your DLT-registered sender ID inside a Messaging Service and enter its MG... SID below.';
const apiStub = (url, opts = {}) => {
  const u = String(url);
  const method = (opts.method || 'GET').toUpperCase();
  calls.push({ url: u, method, body: opts.body ? String(opts.body) : '' });
  const json = (obj, status = 200) => Promise.resolve({
    ok: status < 400, status, json: async () => obj, text: async () => JSON.stringify(obj),
  });
  if (u.includes('/api/session')) return json({ ok: true, authed: true, needsSetup: false, teacherName: 'Sharma Sir', hasAccount: true, usernameHint: '' });
  if (u.includes('/api/settings/verify-sms')) {
    return json({ ok: true, account: { name: 'Tuition Trial', status: 'active', type: 'test', isTrial: true }, senderKind: 'number', blockers: [], warning: TRIAL_WARNING });
  }
  if (u.includes('/api/settings/test-sms')) {
    if (mode === 'noSender') {
      // The server refuses before dialling Twilio and returns the blocker list.
      return { ok: false, status: 400, json: async () => ({ ok: false, error: 'Finish the Twilio settings first.', blockers: [NOT_A_SENDER] }), text: async () => '{}' };
    }
    return json({ ok: false, sent: false, to: '+919876543210', message: FAIL_BODY.message, explain: FAIL_BODY.explain, moreInfo: 'https://www.twilio.com/docs/errors/21612' });
  }
  if (u.endsWith('/api/settings') && method === 'PATCH') return json({ ok: true, settings: SETTINGS });
  if (u.includes('/api/settings')) return json({ ok: true, settings: SETTINGS, setupInstructions: [] });
  if (u.includes('/api/server-info')) return json({ ok: true, lanAddresses: ['http://192.168.1.5:3000'], apkAvailable: true });
  if (u.includes('/sms/send')) return json(FAIL_BODY);
  if (u.includes('/sms/status')) return json({ ok: true, sms: { ...FAIL_BODY.sms } });
  if (/\/api\/fees\/[^/]+\/sms$/.test(u)) {
    return json(mode === 'noSender' ? { ...PREVIEW, smsReady: false, smsBlocked: [NOT_A_SENDER] } : PREVIEW);
  }
  if (u.includes('/api/fees/generate')) return json({ ok: true, created: 0 });
  if (u.includes('/api/fees')) return json({ ok: true, month: '2026-12', monthLabel: 'December 2026', created: 0, fees: [{ id: 'f_1', studentId: 's_1', studentName: 'Riya', parentName: 'Mrs Das', parentPhone: '+919876543210', amount: 1500, status: 'due', month: '2026-12', monthLabel: 'December 2026', sms: null }], counts: { all: 1, paid: 0, due: 1, overdue: 0, upcoming: 0 }, methods: ['Cash'] });
  if (u.includes('/api/dashboard')) return json({ ok: true, counts: { students: 1, collected: 0, outstanding: 1500 }, due: [], paid: [], upcoming: [], months: [] });
  if (u.includes('/api/students')) return json({ ok: true, students: [{ id: 's_1', name: 'Riya', parentName: 'Mrs Das', parentPhone: '+919876543210', monthlyFee: 1500, classSubject: 'Math', archived: false }] });
  return json({ ok: true });
};

const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'https://tuition.example.com/#/month', runScripts: 'dangerously', pretendToBeVisual: true });
const w = dom.window;
w.__api = apiStub;
w.__calls = calls;
w.fetch = (u, o) => w.__api(u, o);
w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
w.scrollTo = () => {};
w.open = w.open || (() => null);

// app.js as a real classic script: function declarations land on window, and the
// appended hook is the only way the test can reach the lexical `state`.
const script = w.document.createElement('script');
script.textContent = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  + '\n;window.__tt = { setState: (p) => Object.assign(state, p), getState: () => state };';
// head, not body: an inline <script>'s source is part of document.body.textContent,
// which would leak app.js code into every text assertion below.
w.document.head.appendChild(script);

const d = w.document;
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const clicked = (el) => el && el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
let opened = [];

(async () => {
  await settle(150);
  check('app.js loads without throwing', () => assert.equal(typeof w.openSmsSheet, 'function', 'app.js did not define its functions'));
  check('app.js ships no test hook of its own', () => {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8'), /window\.__tt/);
  });
  w.__tt.setState({ settings: SETTINGS, session: { authed: true, teacherName: 'Sharma Sir' }, students: [] });

  /* ---------------------------- the message sheet */
  await w.openSmsSheet('f_1');
  await settle();
  check('sheet shows the normalised parent number', () => assert.match(d.body.textContent, /\+919876543210/));
  check('sheet has a Copy text button', () => assert.ok(d.querySelector('#sms-copy'), 'no #sms-copy'));
  check('sheet has a WhatsApp button', () => assert.ok(d.querySelector('#sms-whatsapp'), 'no #sms-whatsapp'));
  check('sheet has an own-SMS-app button', () => assert.ok(d.querySelector('#sms-phoneapp'), 'no #sms-phoneapp'));
  check('sheet still has the real Send SMS action', () => assert.ok(d.querySelector('#sms-send'), 'no #sms-send'));
  check('sheet says the free routes need no Twilio', () => assert.match(d.body.textContent, /no Twilio account|own phone/i));

  opened = [];
  w.open = (u) => { opened.push(u); return null; };
  clicked(d.querySelector('#sms-whatsapp'));
  check('WhatsApp button opens wa.me with the edited text', () => {
    assert.equal(opened.length, 1, 'window.open not called');
    assert.match(opened[0], /^https:\/\/wa\.me\/919876543210\?text=/);
    assert.match(decodeURIComponent(opened[0]), /Rs 1,500 for Riya is pending/);
  });
  opened = [];
  clicked(d.querySelector('#sms-phoneapp'));
  check('own-SMS-app button uses an sms: link with a pre-filled body', () => assert.match(opened[0] || '', /^sms:919876543210\?body=/));

  let copied = null;
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { copied = t; } }, configurable: true });
  const body = d.querySelector('#sms-body');
  body.value = 'Hello Mrs Das, please pay Rs 1,500 today.';
  // The clipboard API only exists in a secure context. In the APK over http:// it
  // does not, so both branches have to work.
  w.isSecureContext = true;
  clicked(d.querySelector('#sms-copy'));
  await settle();
  check('Copy button copies the edited text, not the original', () => assert.equal(copied, 'Hello Mrs Das, please pay Rs 1,500 today.'));

  w.isSecureContext = false;
  let pasted = null;
  d.execCommand = (cmd) => { if (cmd === 'copy') { pasted = d.querySelector('textarea[style*="opacity"]').value; } return true; };
  body.value = 'Hello Mrs Das, please pay Rs 1,500 by Friday.';
  clicked(d.querySelector('#sms-copy'));
  await settle();
  check('Copy still works inside the APK (no secure context)', () => assert.equal(pasted, 'Hello Mrs Das, please pay Rs 1,500 by Friday.'));
  w.closeSheet();

  /* ---------------------------- the failed-send sheet */
  await w.showResultSheet({
    ok: false, sms: FAIL_BODY.sms, message: FAIL_BODY.message, explain: FAIL_BODY.explain,
    waLink: FAIL_BODY.waLink, digits: '919876543210',
  });
  await settle();
  check('failure sheet names the trial limit', () => assert.match(d.body.textContent, /Trial account/));
  check('failure sheet lists how to fix it', () => assert.match(d.body.textContent, /Verified Caller IDs/));
  check('failure sheet links Twilio docs over https only', () => assert.ok(d.querySelector('a[href="https://www.twilio.com/docs/errors/21612"]'), 'no more_info link'));
  check('failure sheet offers the three free routes', () => {
    assert.ok(d.querySelector('#res-wa') && d.querySelector('#res-smsapp') && d.querySelector('#res-copy'), 'missing fallback buttons');
  });
  check('failure sheet admits nothing was delivered', () => assert.match(d.body.textContent, /not sent/));
  opened = [];
  clicked(d.querySelector('#res-wa'));
  check('sending on WhatsApp from the failure sheet works', () => assert.match(opened[0] || '', /^https:\/\/wa\.me\/919876543210/));
  w.closeSheet();

  /* ---------------------------- a blocked/missing phone */
  w.__api = (u, o) => {
    if (String(u).includes('/sms/send')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: false, reason: 'bad_phone', message: 'no number' }) });
    if (/\/api\/fees\/[^/]+\/sms$/.test(String(u))) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ...PREVIEW, to: '9876543210', toNeedsFixing: true, waLink: '' }) });
    }
    return apiStub(u, o);
  };
  await w.openSmsSheet('f_1');
  await settle();
  check('a student with a broken number is warned, not silently offered WhatsApp', () => {
    assert.match(d.body.textContent, /not a complete international number|no parent phone/i);
    assert.equal(d.querySelector('#sms-whatsapp'), null, 'WhatsApp offered for an unusable number');
  });
  w.closeSheet();
  w.__api = apiStub;

  /* ---------------------------- a junk sender saved by an older version */
  mode = 'noSender';
  await w.openSmsSheet('f_1');
  await settle();
  check('the sheet still lists what is wrong when SMS cannot send', () => {
    assert.match(d.body.textContent, /What is still wrong with SMS/);
    assert.match(d.body.textContent, /is not a Twilio sender/);
  });
  check('a saved-but-unusable Twilio is described accurately', () => {
    assert.match(d.body.textContent, /Twilio is saved, but these settings cannot send yet/);
    assert.doesNotMatch(d.body.textContent, /SMS provider not connected/, 'it is connected, the sender is wrong');
  });
  check('the free routes are still offered in that state', () => {
    assert.ok(d.querySelector('#sms-copy') && d.querySelector('#sms-whatsapp'), 'copy/whatsapp missing');
  });
  w.closeSheet();
  mode = 'default';

  /* ---------------------------- Settings */
  await w.viewSettings(1);
  await settle(150);
  const form = d.querySelector('#set-form');
  check('Settings has a Messaging Service SID field', () => assert.ok(form.querySelector('[name=messagingServiceSid]'), 'missing'));
  check('Settings has a default country code field', () => assert.ok(form.querySelector('[name=defaultCountryCode]'), 'missing'));
  check('Settings has a test-message field and button', () => assert.ok(form.querySelector('[name=testPhone]') && d.querySelector('#test-sms'), 'missing'));
  check('Settings explains that a brand name needs a Messaging Service', () => assert.match(form.textContent, /DLT|brand name/i));

  calls.length = 0;
  form.querySelector('[name=testPhone]').value = '9876543210';
  clicked(d.querySelector('#test-sms'));
  await settle(200);
  const out = d.querySelector('#verify-out');
  check('test send surfaces the trial refusal', () => assert.match(out.textContent, /trial account/i));
  check('test send shows the fix steps', () => assert.match(out.textContent, /Verified Caller IDs/));
  check('test send posts the local number for the server to normalise', () => {
    const c = calls.find((x) => x.url.includes('/api/settings/test-sms'));
    assert.ok(c, 'test-sms never called');
    assert.match(c.body, /9876543210/);
  });
  check('test send links the Twilio error page', () => assert.ok(out.querySelector('a[href*="errors/21612"]'), 'no link'));

  mode = 'noSender';
  form.querySelector('[name=testPhone]').value = '9477646296';
  clicked(d.querySelector('#test-sms'));
  await settle(200);
  check('a refused test shows the blocker list, not just one line', () => {
    assert.match(d.querySelector('#verify-out').textContent, /is not a Twilio sender/);
    assert.match(d.querySelector('#verify-out').textContent, /Finish the Twilio settings first/);
  });
  mode = 'default';
  d.querySelector('#verify-out').innerHTML = '';

  clicked(d.querySelector('#verify-sms'));
  await settle(200);
  check('connection check warns about Trial instead of a green tick', () => {
    assert.match(d.querySelector('#verify-out').textContent, /Trial account/);
    assert.match(d.querySelector('#verify-out').textContent, /Verified Caller IDs/);
  });

  /* ---------------------------- saving settings keeps the new fields */
  calls.length = 0;
  const save = form.querySelector('button[type=submit]');
  save.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle(200);
  check('saving settings sends the Messaging Service SID and country code', () => {
    const c = calls.find((x) => x.url.endsWith('/api/settings') && x.method === 'PATCH');
    assert.ok(c, 'no settings PATCH');
    assert.match(c.body, /messagingServiceSid/);
    assert.match(c.body, /defaultCountryCode/);
  });

  console.log(`\npassed: ${pass}   failed: ${fail}`);
  process.exit(fail ? 1 : 0);
})();
