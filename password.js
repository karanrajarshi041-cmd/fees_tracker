'use strict';
/**
 * Password hashing with Argon2id.
 *
 * Why Argon2id: it is memory-hard, so a thief who steals data/db.json cannot
 * brute-force the password on cheap GPUs/ASICs the way they could with a fast
 * hash (MD5/SHA-1/SHA-256) or even a CPU-only hash. The stored value is a
 * one-way PHC string — `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>` — from
 * which the password cannot be read or reversed; a login only proves the
 * typed password by re-running the same expensive KDF and comparing.
 *
 * Parameters follow the OWASP Argon2id cheat-sheet minimum (19 MiB, 2 passes,
 * 1 lane) and take ~80 ms in the WASM build, so logins stay snappy while a
 * stolen database stays expensive to crack. Each password gets a fresh
 * 16-byte random salt, so two identical passwords never produce the same
 * stored string.
 *
 * Legacy scrypt hashes (the previous `salt` + `hash` fields) are still
 * verified so existing accounts keep working; a successful login then
 * transparently upgrades the stored hash to Argon2id (see `needsRehash`).
 * New accounts and password changes are always Argon2id.
 *
 * Implementation: `hash-wasm` (pure WebAssembly, no native build tools) so
 * the app still runs with a plain `npm ci` on Windows, Linux and the Alpine
 * Docker image — no compiler, no platform binaries to mismatch.
 */

const crypto = require('crypto');
const { argon2id } = require('hash-wasm');

/* OWASP-recommended Argon2id parameters. Bump these and old hashes are
   upgraded automatically on the next successful login (needsRehash). */
const ARGON2_PARAMS = Object.freeze({
  memorySize: 19456, // KiB = 19 MiB
  iterations: 2,
  parallelism: 1,
  hashLength: 32, // bytes
  saltBytes: 16,
});

/* $argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<b64 salt>$<b64 hash> */
const PHC_RE = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+={0,2})\$([A-Za-z0-9+/]+={0,2})$/;

function parsePhc(phc) {
  const m = PHC_RE.exec(String(phc || ''));
  if (!m) return null;
  return {
    memorySize: Number(m[1]),
    iterations: Number(m[2]),
    parallelism: Number(m[3]),
    saltB64: m[4],
    hashB64: m[5],
  };
}

function isArgon2idHash(value) {
  return typeof value === 'string' && value.startsWith('$argon2id$');
}

/** Hash a password into a self-describing PHC string. Never returns plaintext. */
async function hashPassword(password) {
  const salt = crypto.randomBytes(ARGON2_PARAMS.saltBytes);
  return argon2id({
    password: String(password),
    salt,
    parallelism: ARGON2_PARAMS.parallelism,
    memorySize: ARGON2_PARAMS.memorySize,
    iterations: ARGON2_PARAMS.iterations,
    hashLength: ARGON2_PARAMS.hashLength,
    outputType: 'encoded', // PHC string: $argon2id$v=19$m=…,t=…,p=…$salt$hash
  });
}

/* Legacy scrypt verification (pre-Argon2id accounts). Kept byte-for-byte
   compatible with the old hashPassword so existing logins still pass. */
function verifyLegacyScrypt(password, salt, hash) {
  try {
    if (!salt || !hash) return false;
    const test = crypto.scryptSync(String(password), String(salt), 64);
    const known = Buffer.from(String(hash), 'hex');
    if (known.length !== test.length) return false;
    return crypto.timingSafeEqual(known, test);
  } catch {
    return false;
  }
}

async function verifyArgon2id(password, phc) {
  const parsed = parsePhc(phc);
  if (!parsed) return false;
  try {
    const salt = Buffer.from(parsed.saltB64, 'base64');
    const expected = Buffer.from(parsed.hashB64, 'base64');
    if (!salt || expected.length === 0) return false;
    const computedHex = await argon2id({
      password: String(password),
      salt,
      parallelism: parsed.parallelism,
      memorySize: parsed.memorySize,
      iterations: parsed.iterations,
      hashLength: expected.length,
      outputType: 'hex',
    });
    const computed = Buffer.from(computedHex, 'hex');
    if (computed.length !== expected.length) return false;
    return crypto.timingSafeEqual(computed, expected);
  } catch {
    return false;
  }
}

/**
 * Verify a password against a stored user record (or a bare PHC string).
 * Supports both the current Argon2id `passwordHash` and legacy scrypt
 * `salt`/`hash`. Never throws — a malformed stored value is just "no match".
 */
async function verifyPassword(password, stored) {
  if (typeof stored === 'string') {
    return isArgon2idHash(stored) ? verifyArgon2id(password, stored) : false;
  }
  if (!stored || typeof stored !== 'object') return false;
  if (stored.passwordHash) return verifyArgon2id(password, stored.passwordHash);
  if (stored.salt && stored.hash) return verifyLegacyScrypt(password, stored.salt, stored.hash);
  return false;
}

/**
 * True when the stored credential should be replaced with a fresh Argon2id
 * hash at the current parameters: legacy scrypt, a malformed value, or an
 * Argon2id hash weaker than today's parameters. Stronger future hashes are
 * left alone (never downgrade).
 */
function needsRehash(stored) {
  const phc = typeof stored === 'string' ? stored : stored && stored.passwordHash;
  if (!phc) return true; // legacy scrypt or missing — upgrade on next login
  const parsed = parsePhc(phc);
  if (!parsed) return true;
  return (
    parsed.memorySize < ARGON2_PARAMS.memorySize ||
    parsed.iterations < ARGON2_PARAMS.iterations
  );
}

/**
 * Burn the same KDF work as a real verify, for the "no such user" path.
 * Without this, login timing would reveal whether a username exists.
 */
async function burnKdf(password) {
  await hashPassword(password);
}

module.exports = {
  ARGON2_PARAMS,
  hashPassword,
  verifyPassword,
  needsRehash,
  isArgon2idHash,
  parsePhc,
  burnKdf,
};
