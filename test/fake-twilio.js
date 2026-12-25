/* Fake Twilio for an end-to-end check of the SMS failure paths.
   It reproduces what a real Trial account says, on a port, so the app can be
   driven against it without spending a rupee or needing internet.
   Usage: node test/fake-twilio.js [port] */
'use strict';

const http = require('node:http');

const PORT = Number(process.argv[2] || process.env.FAKE_TWILIO_PORT || 39300);

// Toggle behaviours with the SID you configure in Settings, so one mock covers
// every case the teacher can hit.
const BEHAVIOUR = {
  // The SID you save in Settings picks the scenario (prefix match).
  ACtrial: { account: { friendly_name: 'Tuition Trial', status: 'active', type: 'test' }, send: 21612 },
  ACfull: { account: { friendly_name: 'Tuition Live', status: 'active', type: 'full' }, send: null },
  ACbadfrom: { account: { friendly_name: 'Tuition Live', status: 'active', type: 'full' }, send: 21606 },
  ACauth: { account: { friendly_name: 'Tuition Live', status: 'active', type: 'full' }, send: 20003 },
  ACnone: { account: { friendly_name: 'Out of credit', status: 'suspended', type: 'full' }, send: 'balance' },
  ACreject: { account: null, send: 20003 }, // rejects the connection check itself
  // What a trial account really says when there is no eligible sender number for
  // the destination: no "trial account" phrase anywhere in it. See explainSmsError.
  AC572: { account: { friendly_name: 'Tuition Trial', status: 'active', type: 'test' }, send: 572002 },
};

const TRIAL_TEXT = {
  21612: "This number has not been verified to receive messages from this account. You're using a trial account.",
  21606: 'The From phone number is invalid, unallocated, or not in your account.',
  20003: 'Authentication error: Account SID and Auth Token do not match.',
  572002: "No Twilio trial phone number is assigned for messaging to this destination number. Please add the 'to' number as a verified recipient.",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const sid = decodeURIComponent(url.pathname.split('/')[3] || '');
  // Match on the prefix so the caller can pad the SID to a real 34 characters.
  const behaviour = BEHAVIOUR[Object.keys(BEHAVIOUR).find((k) => sid.startsWith(k))] || BEHAVIOUR.ACtrial;
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const form = new URLSearchParams(raw);
    if (url.pathname.endsWith('/Messages.json') && req.method === 'POST') {
      const body = {
        sid: 'SM' + 'a'.repeat(32),
        status: 'queued',
        to: form.get('To'),
        from: form.get('From') || null,
      };
      if (behaviour.send === 'balance') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: 400, code: 20024, message: 'There is insufficient balance in your account to complete this request.', more_info: 'https://www.twilio.com/docs/errors/20024' }));
      }
      if (behaviour.send) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          status: 400,
          code: behaviour.send,
          message: TRIAL_TEXT[behaviour.send],
          more_info: `https://www.twilio.com/docs/errors/${behaviour.send}`,
        }));
      }
      // A successful send, so the "it worked" path is testable too.
      body.messaging_service_sid = form.get('MessagingServiceSid') || null;
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    }
    // GET /2010-04-01/Accounts/ACxxx.json — the "Check Twilio connection" call
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sid, ...behaviour.account }));
  });
});

server.listen(PORT, '127.0.0.1', () => console.log(`fake twilio on ${PORT}`));
