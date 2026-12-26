/* Unit + integration tests for Argon2id password hashing (password.js).
   Run:  npm test
   The integration test boots server.js against a throwaway DATA_DIR seeded
   with a legacy scrypt account, so it never touches a real db.json. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  ARGON2_PARAMS,
  hashPassword,
  verifyPassword,
  needsRehash,
  isArgon2idHash,
  parsePhc,
} = require('../password.js');

const PASSWORD = 'correct horse battery staple';

function legacyScryptUser(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { id: 'u_test', name: 'Legacy Teacher', username: 'legacy', salt, hash, createdAt: new Date().toISOString() };
}

/* ------------------------------------------------------------ Argon2id */

test('hashPassword returns a self-describing Argon2id PHC string, never plaintext', async () => {
  const hash = await hashPassword(PASSWORD);
  assert.match(hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(isArgon2idHash(hash), true);
  assert.equal(hash.includes(PASSWORD), false, 'plaintext must not appear in the stored hash');

  const parsed = parsePhc(hash);
  assert.equal(parsed.memorySize, ARGON2_PARAMS.memorySize);
  assert.equal(parsed.iterations, ARGON2_PARAMS.iterations);
  assert.equal(parsed.parallelism, ARGON2_PARAMS.parallelism);
  // 16-byte random salt, 32-byte output (base64 without padding in PHC).
  assert.equal(Buffer.from(parsed.saltB64, 'base64').length, 16);
  assert.equal(Buffer.from(parsed.hashB64, 'base64').length, 32);
});

test('each hash is salted: the same password hashes differently every time', async () => {
  const a = await hashPassword(PASSWORD);
  const b = await hashPassword(PASSWORD);
  assert.notEqual(a, b);
});

test('verifyPassword accepts the right password (string and user-object forms)', async () => {
  const passwordHash = await hashPassword(PASSWORD);
  assert.equal(await verifyPassword(PASSWORD, passwordHash), true);
  assert.equal(await verifyPassword(PASSWORD, { passwordHash }), true);
});

test('verifyPassword rejects wrong, empty and malformed credentials without throwing', async () => {
  const passwordHash = await hashPassword(PASSWORD);
  assert.equal(await verifyPassword('wrong horse', passwordHash), false);
  assert.equal(await verifyPassword('', passwordHash), false);
  assert.equal(await verifyPassword(PASSWORD, 'not-a-phc-string'), false);
  assert.equal(await verifyPassword(PASSWORD, '$argon2id$v=19$m=broken'), false);
  assert.equal(await verifyPassword(PASSWORD, null), false);
  assert.equal(await verifyPassword(PASSWORD, undefined), false);
  assert.equal(await verifyPassword(PASSWORD, {}), false);
});

test('a tampered hash does not verify', async () => {
  const passwordHash = await hashPassword(PASSWORD);
  const tampered = passwordHash.slice(0, -2) + (passwordHash.endsWith('A') ? 'B' : 'A') + passwordHash.slice(-1);
  assert.equal(await verifyPassword(PASSWORD, tampered), false);
});

/* ------------------------------------------------------- legacy scrypt */

test('legacy scrypt accounts still verify, and are flagged for upgrade', async () => {
  const user = legacyScryptUser('legacy-pass-123');
  assert.equal(await verifyPassword('legacy-pass-123', user), true);
  assert.equal(await verifyPassword('nope', user), false);
  assert.equal(needsRehash(user), true);
});

test('needsRehash: fresh Argon2id is current, weaker parameters are not', async () => {
  const fresh = await hashPassword(PASSWORD);
  assert.equal(needsRehash(fresh), false);
  assert.equal(needsRehash({ passwordHash: fresh }), false);

  const { argon2id } = require('hash-wasm');
  const weak = await argon2id({
    password: PASSWORD,
    salt: crypto.randomBytes(16),
    parallelism: 1,
    memorySize: 8192,
    iterations: 1,
    hashLength: 32,
    outputType: 'encoded',
  });
  assert.equal(await verifyPassword(PASSWORD, weak), true, 'weaker-but-valid hash still verifies');
  assert.equal(needsRehash(weak), true, '…but is upgraded on next login');

  assert.equal(needsRehash('garbage'), true);
  assert.equal(needsRehash(null), true);
});

/* ------------------------------------------- live server: migration path */

async function waitForHealth(base, tries = 50) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

async function api(base, method, urlPath, body, token) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { status: res.status, json, text };
}

test('server upgrades a legacy scrypt account to Argon2id on login', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-argon-'));
  const legacyPassword = 'legacy-pass-123';
  const legacy = legacyScryptUser(legacyPassword);
  const dbFile = path.join(dataDir, 'db.json');
  fs.writeFileSync(dbFile, JSON.stringify({
    users: [legacy], sessions: [], students: [], fees: [], attendance: [], schedule: [], notes: [], settings: {},
  }, null, 2));

  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const readDb = () => JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  const waitForDb = async (predicate, label) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try { if (predicate(readDb())) return readDb(); } catch { /* mid-write */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail(`timed out waiting for db: ${label}`);
  };

  try {
    await waitForHealth(base);

    // Wrong password: refused, and the legacy hash is left untouched.
    let res = await api(base, 'POST', '/api/login', { username: 'legacy', password: 'wrong-password' });
    assert.equal(res.status, 401);
    assert.equal(readDb().users[0].hash, legacy.hash, 'failed login must not migrate');

    // Right password: signs in and transparently upgrades to Argon2id.
    res = await api(base, 'POST', '/api/login', { username: 'legacy', password: legacyPassword });
    assert.equal(res.status, 200, res.text);
    const token = res.json.token;
    assert.ok(token, 'login returns a session token');

    const upgraded = await waitForDb(
      (db) => db.users[0] && isArgon2idHash(db.users[0].passwordHash),
      'Argon2id migration',
    );
    const user = upgraded.users[0];
    assert.equal(user.salt, undefined, 'legacy salt removed after migration');
    assert.equal(user.hash, undefined, 'legacy hash removed after migration');
    assert.equal(fs.readFileSync(dbFile, 'utf8').includes(legacyPassword), false, 'plaintext never stored');

    // Second login now goes through Argon2id verification.
    res = await api(base, 'POST', '/api/login', { username: 'legacy', password: legacyPassword });
    assert.equal(res.status, 200, 'Argon2id login works after migration');

    // Password change: wrong current refused, right current rotates the hash.
    res = await api(base, 'POST', '/api/account/password', { currentPassword: 'nope-nope', newPassword: 'brand-new-pass-456' }, token);
    assert.equal(res.status, 403);
    res = await api(base, 'POST', '/api/account/password', { currentPassword: legacyPassword, newPassword: 'brand-new-pass-456' }, token);
    assert.equal(res.status, 200, res.text);

    res = await api(base, 'POST', '/api/login', { username: 'legacy', password: legacyPassword });
    assert.equal(res.status, 401, 'old password no longer works');
    res = await api(base, 'POST', '/api/login', { username: 'legacy', password: 'brand-new-pass-456' });
    assert.equal(res.status, 200, 'new password works');

    // Delete-all-records is still gated on the (Argon2id) password.
    const token2 = res.json.token;
    res = await api(base, 'DELETE', '/api/data', { password: 'wrong-password' }, token2);
    assert.equal(res.status, 403);
    res = await api(base, 'DELETE', '/api/data', { password: 'brand-new-pass-456' }, token2);
    assert.equal(res.status, 200, res.text);
  } finally {
    server.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('server stores new accounts as Argon2id (setup flow)', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-argon-setup-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth(base);
    const password = 'setup-password-789';
    const res = await api(base, 'POST', '/api/setup', { name: 'New Teacher', username: 'newteacher', password });
    assert.equal(res.status, 200, res.text);

    const deadline = Date.now() + 5000;
    let stored = '';
    while (Date.now() < deadline) {
      const dbFile = path.join(dataDir, 'db.json');
      if (fs.existsSync(dbFile)) {
        stored = fs.readFileSync(dbFile, 'utf8');
        if (stored.includes('newteacher')) break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(stored, /\$argon2id\$v=19\$m=19456,t=2,p=1\$/, 'stored credential is Argon2id');
    assert.equal(stored.includes(password), false, 'plaintext password must not be in db.json');
    assert.equal(stored.includes('"salt"'), false, 'no legacy salt field for new accounts');
  } finally {
    server.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
