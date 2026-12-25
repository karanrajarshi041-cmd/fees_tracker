#!/usr/bin/env bash
# End-to-end check of the SMS paths against test/fake-twilio.js.
# Boots a throwaway server (temp DATA_DIR) pointed at a local fake Twilio, signs
# in as a teacher, and asserts on the JSON the phone actually receives. No real
# Twilio account and no network are used.   Usage: bash test/sms-e2e.sh
set -u
cd "$(dirname "$0")/.." || exit 1

APP_PORT=${APP_PORT:-39310}
TW_PORT=${TW_PORT:-39300}
DATA=$(mktemp -d /tmp/tt-e2e.XXXXXX)
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  FAIL %s\n        got: %.400s\n' "$1" "$2"; }
has()   { case "$2" in *"$1"*) ok "$3";; *) bad "$3" "missing [$1] in: $2";; esac; }
hasnt() { case "$2" in *"$1"*) bad "$3" "unexpected [$1] in: $2";; *) ok "$3";; esac; }
eq()    { [ "$1" = "$2" ] && ok "$3" || bad "$3" "expected $2, got $1"; }

pad() { # pad a marker to a 34-char Twilio SID
  local s=$1
  while [ ${#s} -lt 34 ]; do s="${s}x"; done
  printf '%s' "$s"
}
SID_TRIAL=$(pad ACtrial); SID_FULL=$(pad ACfull); SVC=$(pad MG)

cleanup() {
  [ -n "${APP_PID:-}" ] && kill "$APP_PID" 2>/dev/null
  [ -n "${TW_PID:-}" ] && kill "$TW_PID" 2>/dev/null
  rm -rf "$DATA"
}
trap cleanup EXIT

node test/fake-twilio.js "$TW_PORT" >"$DATA/tw.log" 2>&1 & TW_PID=$!
DATA_DIR=$DATA PORT=$APP_PORT TWILIO_API_BASE="http://127.0.0.1:$TW_PORT" \
  node server.js >"$DATA/app.log" 2>&1 & APP_PID=$!
sleep 1.3

B="http://127.0.0.1:$APP_PORT"; J="$DATA/cookie.txt"; : >"$J"
api() { # method path json  -> prints status code, body in $DATA/out
  curl -s -m 10 -o "$DATA/out" -w '%{http_code}' -X "$1" "$B$2" \
    -H 'Content-Type: application/json' ${3:+-d "$3"} -b "$J" -c "$J"
}
out() { cat "$DATA/out"; }

echo "-- sign in"
CODE=$(api POST /api/setup '{"name":"Sharma Sir","username":"sharma1","password":"tuition-pass-1"}')
eq "$CODE" 200 "account created"
has '"authed":true' "$(api GET /api/session; out)" "session cookie works"

echo "-- phone numbers"
CODE=$(api POST /api/students '{"name":"Riya Das","parentName":"Mrs Das","monthlyFee":1500,"parentPhone":"98765 43210"}')
BODY=$(out); eq "$CODE" 200 "student accepted"
has '"parentPhone":"+919876543210"' "$BODY" "10 local digits saved with the country code"
SID=$(printf '%s' "$BODY" | grep -o '"id":"s_[a-z0-9]*"' | head -1 | cut -d'"' -f4)

CODE=$(api POST /api/students '{"name":"Bad Number","parentPhone":"TUITION"}')
eq "$CODE" 400 "a brand name is refused as a parent phone"
has 'usable parent phone' "$(out)" "and it says what to type instead"

echo "-- settings validation"
CODE=$(api PATCH /api/settings '{"smsProvider":"twilio","twilio":{"accountSid":"'"$SID_TRIAL"'","fromNumber":"TUITION"}}')
eq "$CODE" 400 "sender 'TUITION' rejected"
has 'Messaging Service' "$(out)" "rejection explains the Indian sender-ID route"
CODE=$(api PATCH /api/settings '{"twilio":{"messagingServiceSid":"MGshort"}}')
eq "$CODE" 400 "short Messaging Service SID rejected"
CODE=$(api PATCH /api/settings '{"defaultCountryCode":"9-1-1"}')
eq "$CODE" 400 "nonsense country code rejected"
CODE=$(api PATCH /api/settings '{"defaultCountryCode":"+91"}')
eq "$CODE" 200 "valid country code accepted"

echo "-- trial account is announced, not hidden"
CODE=$(api PATCH /api/settings '{"smsProvider":"twilio","twilio":{"accountSid":"'"$SID_TRIAL"'","authToken":"secret-token","fromNumber":"+15005550006"}}')
BODY=$(out); eq "$CODE" 200 "valid sender accepted"
has '"senderKind":"number"' "$BODY" "settings report which sender is in use"
has '"smsBlocked":[]' "$BODY" "no blockers left"
hasnt '"authToken":"secret-token"' "$BODY" "auth token never returned to the browser"
has '"messagingServiceSid"' "$BODY" "new field exposed to the UI"

CODE=$(api POST /api/settings/verify-sms); BODY=$(out)
eq "$CODE" 200 "connection check passes"
has '"isTrial":true' "$BODY" "trial account detected from Twilio's own flag"
has 'Verified Caller IDs' "$BODY" "and it names the screen that fixes it"

echo "-- sending to a parent on a trial account"
api GET "/api/fees" >/dev/null
# the fee that belongs to Riya, not the one created to test bad input
FID=$(grep -o '"id":"f_[a-z0-9]*","studentId":"'"$SID"'"' "$DATA/out" | head -1 | cut -d'"' -f4)
[ -n "$FID" ] || { echo "  FAIL could not find the fee for $SID"; exit 1; }
CODE=$(api GET "/api/fees/$FID/sms"); BODY=$(out)
has '"to":"+919876543210"' "$BODY" "preview target is E.164"
has 'https://wa.me/919876543210' "$BODY" "preview offers a WhatsApp link"
hasnt '₹' "$BODY" "no rupee sign in the message (GSM-7 = one billed segment)"
has 'Rs 1,500' "$BODY" "amount still reads as Rs 1,500"

CODE=$(api POST "/api/fees/$FID/sms/send" '{"body":"Hello Mrs Das, fees pending."}'); BODY=$(out)
eq "$CODE" 200 "failure answered as data, not as an HTTP error"
has '"ok":false' "$BODY" "send reported as failed"
has '"reason":"trial_limit"' "$BODY" "error classified for the UI"
has 'trial account' "$BODY" "Twilio's own words passed through"
has '(code 21612)' "$BODY" "real Twilio error code shown, not (code 400)"
has 'Verified Caller IDs' "$BODY" "steps to fix it returned"
has 'wa.me' "$BODY" "free WhatsApp escape hatch offered"
has '"status":"failed"' "$BODY" "message stored as failed"
hasnt '"ok":true' "$BODY" "nothing claimed as delivered"

CODE=$(api GET "/api/fees/$FID"); BODY=$(out)
has '"paidAt":null' "$BODY" "a failed send did not mark the fee paid"
has '"twilioCode":21612' "$BODY" "the code is kept on the record for later"
CODE=$(api POST "/api/fees/$FID/sms/status"); has '"error"' "$(out)" "status refresh still reports the failure"

echo "-- the test button in Settings"
CODE=$(api POST /api/settings/test-sms '{"to":"9876543210"}'); BODY=$(out)
has '"ok":false' "$BODY" "test send surfaces the trial refusal"
has '"to":"+919876543210"' "$BODY" "test number normalised before sending"
CODE=$(api POST /api/settings/test-sms '{"to":"9876543210"}')
eq "$CODE" 429 "second test inside a minute rate-limited"

echo "-- a full (paid) account sends for real"
api PATCH /api/settings '{"twilio":{"accountSid":"'"$SID_FULL"'","messagingServiceSid":""}}' >/dev/null
CODE=$(api POST /api/settings/verify-sms); has '"isTrial":false' "$(out)" "trial badge disappears on a full account"
CODE=$(api POST "/api/fees/$FID/sms/send" '{"body":"Hello Mrs Das, fees pending."}'); BODY=$(out)
has '"ok":true' "$BODY" "send succeeds"
has '"status":"sent"' "$BODY" "stored as sent"
CODE=$(api POST "/api/fees/$FID/sms/send" '{"body":"Hello again."}')
eq "$CODE" 409 "resend guard blocks a duplicate message"
has 'alreadySent' "$(out)" "and returns what was already sent"

echo "-- a junk sender saved by an older version is refused before Twilio is dialed"
api PATCH /api/settings '{"twilio":{"messagingServiceSid":"'"$SVC"'"}}' >/dev/null
CODE=$(api PATCH /api/settings '{"twilio":{"fromNumber":"8900654896"}}')
eq "$CODE" 200 "an Indian mobile is savable as From while a Messaging Service is in force"
CODE=$(api PATCH /api/settings '{"twilio":{"messagingServiceSid":""}}')
eq "$CODE" 200 "clearing the service is allowed"
BODY=$(api GET /api/settings; out)
has '"smsReady":false' "$BODY" "settings admit SMS is not ready"
has 'not a Twilio sender' "$BODY" "and name the sender as the reason"
CODE=$(api POST "/api/fees/$FID/sms/send" '{"resend":true,"body":"Hello Mrs Das."}')
BODY=$(out)
has '"reason":"not_configured"' "$BODY" "send refused without dialing Twilio"
has 'not a Twilio sender' "$BODY" "the refusal carries the blocker list"
CODE=$(api PATCH /api/settings '{"twilio":{"fromNumber":"8900654896"}}')
eq "$CODE" 400 "with no Messaging Service the same value is rejected outright"
api PATCH /api/settings '{"twilio":{"fromNumber":"+15005550006"}}' >/dev/null

echo "-- Twilio's trial-sender error (code 572002) is explained, not dumped"
SID_572=$(pad AC572)
api PATCH /api/settings '{"twilio":{"accountSid":"'"$SID_572"'"}}' >/dev/null
CODE=$(api POST /api/settings/verify-sms); has '"isTrial":true' "$(out)" "the account is still flagged as Trial"
CODE=$(api POST "/api/fees/$FID/sms/send" '{"resend":true,"body":"Hello Mrs Das."}'); BODY=$(out)
has '"reason":"trial_limit"' "$BODY" "572002 is recognised as the trial gate"
has '(code 572002)' "$BODY" "the real Twilio code is shown"
has 'Verified Caller IDs' "$BODY" "the fix names the console screen"
hasnt 'does not sell Indian numbers' "$BODY" "no sender blame when the sender is a valid Twilio number"
has 'wa.me' "$BODY" "and the free route is still offered"
CODE=$(api GET "/api/fees/$FID"); has '"paidAt":null' "$(out)" "the fee stays unpaid after the refusal"

echo "-- the malformed-URL crash is gone"
curl -s -m 5 -o /dev/null "$B/%" >/dev/null
curl -s -m 5 -o /dev/null "$B/%E0%A4%A" >/dev/null
curl -s -m 5 -o /dev/null "$B/%2e%2e/%2e%2e/etc/passwd" >/dev/null
CODE=$(api GET /api/session)
eq "$CODE" 200 "server alive after malformed URLs"
eq "$(api GET '/%E0%A4%A')" 400 "bad escape answered with 400"
eq "$(api GET '/%2e%2e%2f%2e%2e%2fserver.js')" 403 "path traversal refused"

echo
echo "passed: $PASS   failed: $FAIL"
[ "$FAIL" = 0 ] || exit 1
