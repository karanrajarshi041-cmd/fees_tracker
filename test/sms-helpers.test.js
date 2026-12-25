/* Unit tests for the SMS plumbing that used to fail in silence.
   Run:  npm test
   server.js is required with DATA_DIR pointed at a throwaway folder, so these
   tests never read or write a real db.json, and no port is opened (server.js
   only calls listen() when it is the main module). */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-test-'));

const {
  DEFAULT_SETTINGS,
  normalisePhone,
  phoneLooksValid,
  validE164,
  validMessagingServiceSid,
  twilioSenderKind,
  twilioBlockers,
  smsSendReady,
  explainSmsError,
  renderTemplate,
  smsMoney,
  money,
} = require('../server.js');

const SERVICE = 'MG' + 'a'.repeat(32);

/* ---------------------------------------------------- phone normalisation */

test('keeps an already-international number', () => {
  assert.equal(normalisePhone('+919876543210'), '+919876543210');
  assert.equal(normalisePhone(' +91 98765 43210 '), '+919876543210');
  assert.equal(normalisePhone('+1 (415) 555-1234'), '+14155551234');
});

test('adds the country code to a local number', () => {
  assert.equal(normalisePhone('9876543210', '+91'), '+919876543210');
  assert.equal(normalisePhone('98765 43210', '+91'), '+919876543210');
  assert.equal(normalisePhone('09876543210', '+91'), '+919876543210'); // trunk zero
});

test('understands 00 and an already-typed country code', () => {
  assert.equal(normalisePhone('00919876543210', '+91'), '+919876543210');
  assert.equal(normalisePhone('919876543210', '+91'), '+919876543210');
  assert.equal(normalisePhone('+919876543210', '+1'), '+919876543210', 'other country code kept');
});

test('does not invent a number from garbage', () => {
  assert.equal(normalisePhone(''), '');
  assert.equal(normalisePhone(null), '');
  assert.equal(normalisePhone('ABCDEF', '+91'), '', 'letters are not a phone number');
  assert.equal(phoneLooksValid(normalisePhone('12345', '+91')), false, 'too short to send');
});

test('phoneLooksValid accepts only a real E.164 address', () => {
  assert.equal(phoneLooksValid('+919876543210'), true);
  assert.equal(phoneLooksValid('+14155551234'), true);
  assert.equal(phoneLooksValid('9876543210'), false, 'bare 10 digits used to pass here');
  assert.equal(phoneLooksValid('TUITION'), false);
  assert.equal(phoneLooksValid(''), false);
  assert.equal(validE164('9876543210'), false);
  assert.equal(validE164('+14155551234'), true);
});

test('Messaging Service SID format is checked', () => {
  assert.equal(validMessagingServiceSid(SERVICE), true);
  assert.equal(validMessagingServiceSid('AC' + 'a'.repeat(32)), false);
  assert.equal(validMessagingServiceSid(''), false);
});

/* --------------------------------------------------------- sender config */

test('a brand name is not a sender number', () => {
  assert.equal(twilioSenderKind({ fromNumber: 'TUITION' }), 'invalid_number');
  assert.equal(twilioSenderKind({ fromNumber: '+14155551234' }), 'number');
  assert.equal(twilioSenderKind({ fromNumber: '+14155551234', messagingServiceSid: SERVICE }), 'service');
  assert.equal(twilioSenderKind({ messagingServiceSid: SERVICE }), 'service');
  assert.equal(twilioSenderKind({}), 'none');
});

/* -------------------------------------------------------- error mapping */

test('a trial-account refusal says it is a trial', () => {
  const e = explainSmsError({
    message: "The number '+919876543210' has not been verified for your trial account.",
    code: 21612,
  });
  assert.equal(e.reason, 'trial_limit');
  assert.match(e.message, /trial account/i);
  assert.ok(e.steps.length >= 2, 'must give actionable steps');
});

test('error 572002 is read as the trial gate, not as an unknown refusal', () => {
  // The exact wording Twilio sends a trial account back, screenshot-verified:
  // it contains no "trial account" phrase, so a text match on that alone missed it.
  const err = {
    message: "No Twilio trial phone number is assigned for messaging to this destination number. Please add the 'to' number as a verified recipient.",
    code: 572002,
  };
  const e = explainSmsError(err, 'invalid_number');
  assert.equal(e.reason, 'trial_limit');
  assert.match(e.message, /Trial account/);
  assert.ok(e.steps.some((x) => /Verified Caller IDs/.test(x)), 'names the screen to fix');
  assert.ok(e.steps.some((x) => /does not sell Indian numbers/.test(x)), 'says the sender is wrong too');
});

test('572002 does not blame the sender when the sender is fine', () => {
  const err = { message: 'No Twilio trial phone number is assigned for messaging to this destination number.', code: 572002 };
  const good = explainSmsError(err, 'number');
  assert.equal(good.reason, 'trial_limit');
  assert.ok(!good.steps.some((x) => /Sender number/i.test(x)), `unexpected sender advice: ${good.steps.join(' | ')}`);
  const svc = explainSmsError({ message: 'whatever', code: 572002 }, 'service');
  assert.ok(svc.steps.some((x) => /Messaging Service SID is incomplete/i.test(x)) === false, 'service configured, no complaint');
  assert.ok(svc.steps.some((x) => /Verified Caller IDs/.test(x)));
});

test('smsSendReady needs a sender Twilio can actually address', () => {
  const base = { smsProvider: 'twilio', twilio: { accountSid: 'AC' + 'c'.repeat(32), authToken: 'x', fromNumber: '', messagingServiceSid: '' } };
  assert.equal(smsSendReady(base), false, 'no sender at all');
  assert.equal(smsSendReady({ ...base, twilio: { ...base.twilio, fromNumber: '8900654896' } }), false, 'an Indian mobile is not a Twilio sender');
  assert.equal(smsSendReady({ ...base, twilio: { ...base.twilio, fromNumber: '+15005550006' } }), true);
  assert.equal(smsSendReady({ ...base, twilio: { ...base.twilio, fromNumber: '8900654896', messagingServiceSid: 'MG' + 'd'.repeat(32) } }), true, 'a valid Messaging Service outranks a junk From number');
  assert.equal(smsSendReady({ ...base, twilio: { ...base.twilio, authToken: '' } }), false, 'token required');
  assert.equal(smsSendReady({ smsProvider: 'none', twilio: base.twilio }), false, 'provider off means no sends');
});

test('the common Twilio codes each get their own advice', () => {
  assert.equal(explainSmsError({ code: 20003, message: 'Authentication error' }).reason, 'bad_credentials');
  assert.equal(explainSmsError({ code: 21608, message: 'not verified' }).reason, 'unverified_number');
  assert.equal(explainSmsError({ code: 21610, message: 'STOP' }).reason, 'recipient_opted_out');
  assert.equal(explainSmsError({ code: 21215, message: 'Not a valid number' }).reason, 'bad_recipient');
  assert.equal(explainSmsError({ code: 21606, message: 'From number invalid' }).reason, 'bad_sender');
  assert.equal(explainSmsError({ code: 20422, message: 'messaging service' }).reason, 'bad_service_sid');
  assert.equal(explainSmsError({ code: 20008, message: 'permission' }).reason, 'not_authorized');
  assert.equal(explainSmsError({ code: 'X', message: 'insufficient balance' }).reason, 'no_credit');
  assert.equal(explainSmsError({ message: 'getaddrinfo ENOTFOUND api.twilio.com' }).reason, 'network');
});

test('an unmapped error is still explained, never blank', () => {
  const e = explainSmsError({ message: 'Something quite odd happened' });
  assert.equal(e.reason, 'unknown');
  assert.match(e.message, /Something quite odd happened/);
  assert.ok(e.steps.length >= 2);
  assert.equal(explainSmsError({}).reason, 'unknown');
});

test('every explanation has a message and steps the UI can list', () => {
  const cases = [20003, 21608, 21610, 21215, 21606, 20422, 20008, 99999, undefined];
  for (const code of cases) {
    const e = explainSmsError({ message: `code ${code}`, code });
    assert.ok(e && typeof e.message === 'string' && e.message.length > 10, `message for ${code}`);
    assert.ok(Array.isArray(e.steps) && e.steps.every((s) => typeof s === 'string' && s.length > 10), `steps for ${code}`);
  }
});

/* ------------------------------------------------------------- templates */

test('renderTemplate fills every placeholder of the default templates', () => {
  const student = { parentName: 'Mrs Das', name: 'Riya', monthlyFee: 1500, classSubject: 'Math' };
  const fee = { amount: 1500, month: '2026-01' };
  for (const kind of ['paid', 'reminder']) {
    const out = renderTemplate(kind, { student, fee });
    assert.doesNotMatch(out, /{\w+}/, `${kind}: no placeholder left unfilled`);
    assert.match(out, /^Hello Mrs Das, /, kind);
    assert.match(out, /Riya/, kind);
    assert.match(out, /January 2026/, kind);
    assert.ok(out.length < 160, `${kind}: fits one segment (${out.length} chars)`);
  }
});

test('renderTemplate never leaks "undefined" or a dangling comma at the parent', () => {
  const out = renderTemplate('reminder', { student: { name: 'Riya', monthlyFee: 500 }, fee: { amount: 500, month: '2026-02' } });
  assert.match(out, /^Hello Parent,/, 'missing guardian name reads as a greeting, not a hole');
  assert.doesNotMatch(out, /undefined|null|\{\w+\}/);
  assert.equal(renderTemplate('no_such_template', { student: null, fee: null }), '');
});

test('the rupee sign is never put into an SMS, but stays on receipts', () => {
  assert.equal(smsMoney(1500, '₹'), 'Rs 1,500');
  assert.equal(money(1500, '₹'), '₹1,500');
  assert.equal(smsMoney(1500, '$'), '$1,500', 'ASCII symbols are left alone');
  assert.equal(smsMoney(2000, '৳'), 'BDT 2,000');
  assert.equal(smsMoney(0, '₹'), 'Rs 0');
  const out = renderTemplate('paid', {
    student: { parentName: 'Mrs Das', name: 'Riya', monthlyFee: 1500 },
    fee: { amount: 1500, month: '2026-01' },
  });
  assert.doesNotMatch(out, /₹/, 'rendered reminder is GSM-7');
  assert.ok([...out].every((c) => c.codePointAt(0) <= 127), `non-ASCII in: ${out}`);
});

test('default templates stay inside GSM-7 so one SMS is one segment', () => {
  // One character outside the GSM-7 alphabet flips the message to UCS-2 and a
  // segment shrinks from 160 characters to 70, so a short reminder bills as 3.
  for (const [name, tpl] of Object.entries(DEFAULT_SETTINGS.templates)) {
    const bad = [...tpl].filter((c) => c.codePointAt(0) > 127);
    assert.deepEqual(bad, [], `template ${name} has non-ASCII characters: ${bad.join(' ')}`);
    assert.ok(tpl.length <= 160, `template ${name} is ${tpl.length} chars, over one segment`);
  }
});
