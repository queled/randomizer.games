process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const { requireAdmin, csrfTokensEqual } = require('../middleware/admin-auth');

const SESSION_TOKEN = 'a'.repeat(64);
const CSRF_TOKEN = 'b'.repeat(64);

// Every session token is valid: only the CSRF check is under test
models.AdminSession.findOne = () => ({ lean: async () => ({ adminId: 'admin', expiresAt: new Date(Date.now() + 60000) }) });

async function run({ method = 'POST', cookies = {}, headers = {} }) {
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method, cookies, headers: lowered, get: name => lowered[name.toLowerCase()] };
  let status = 200;
  let passed = false;
  const res = { status(code) { status = code; return this; }, json() { return this; } };
  await requireAdmin(req, res, () => { passed = true; });
  return passed ? 'next' : status;
}

test('a write opened by the session cookie needs the CSRF token of its cookie', async () => {
  const cookies = { adminSession: SESSION_TOKEN, csrfToken: CSRF_TOKEN };
  assert.equal(await run({ cookies }), 403);
  assert.equal(await run({ cookies, headers: { 'X-CSRF-Token': 'c'.repeat(64) } }), 403);
  assert.equal(await run({ cookies: { adminSession: SESSION_TOKEN }, headers: { 'X-CSRF-Token': CSRF_TOKEN } }), 403);
  assert.equal(await run({ cookies, headers: { 'X-CSRF-Token': CSRF_TOKEN } }), 'next');
  assert.equal(await run({ method: 'DELETE', cookies, headers: { 'X-CSRF-Token': CSRF_TOKEN } }), 'next');
});

test('reads and scripts with their token in the Authorization header need no CSRF token', async () => {
  assert.equal(await run({ method: 'GET', cookies: { adminSession: SESSION_TOKEN } }), 'next');
  assert.equal(await run({ headers: { Authorization: `Bearer ${SESSION_TOKEN}` } }), 'next');
});

test('without a session nothing passes', async () => {
  models.AdminSession.findOne = () => ({ lean: async () => null });
  assert.equal(await run({ cookies: { adminSession: SESSION_TOKEN, csrfToken: CSRF_TOKEN }, headers: { 'X-CSRF-Token': CSRF_TOKEN } }), 401);
});

test('tokens are compared only when both are well-formed', () => {
  assert.equal(csrfTokensEqual(CSRF_TOKEN, CSRF_TOKEN), true);
  assert.equal(csrfTokensEqual(CSRF_TOKEN, CSRF_TOKEN.slice(1)), false);
  assert.equal(csrfTokensEqual('short', 'short'), false);
  assert.equal(csrfTokensEqual(undefined, undefined), false);
  assert.equal(csrfTokensEqual([CSRF_TOKEN], CSRF_TOKEN), false);
});
