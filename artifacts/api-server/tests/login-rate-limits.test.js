import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import express from 'express';
import {
  cleanup, config, db, requestLocal, startFixture, startProxyFixture, unexpectedNetwork,
} from './helpers/proxy-rate-limits.js';

// Import only after the helper enables real limiters and temporary storage.
const { loginLimiter } = await import('../src/legacy/src/middleware/security.js');
const { errorHandler } = await import('../src/legacy/src/middleware/errors.js');
const { ApiError } = await import('../src/legacy/src/lib/errors.js');
const { createUser, COOKIE_NAME } = await import('../src/legacy/src/services/auth.js');

const password = 'Local-fixture-password-123';
let users;
before(async () => {
  users = await Promise.all(['isolated', 'successful'].map((name) => createUser({
    name: `Login ${name}`, email: `${name}@example.test`, password, emailVerified: true,
  })));
});
after(cleanup);

function signIn(port, client, user, valid = false, headers = {}) {
  return requestLocal(port, client, '/api/auth/login', {
    method: 'POST',
    headers: { 'x-requested-with': 'pdfgenius', ...headers },
    body: { email: user.email, password: valid ? password : 'incorrect-password' },
  });
}

function assertQuota(result, remaining) {
  assert.equal(result.headers['ratelimit-policy'], '10;w=900');
  assert.match(result.headers.ratelimit, new RegExp(`^limit=10, remaining=${remaining}, reset=\\d+$`));
  const reset = Number(result.headers.ratelimit.match(/reset=(\d+)/)[1]);
  assert.ok(reset > 0 && reset <= 900);
}

function assertFailure(result, remaining) {
  assert.equal(result.status, 401, JSON.stringify(result.body));
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error.code, 'INVALID_CREDENTIALS');
  assert.equal(result.headers['set-cookie'], undefined);
  assertQuota(result, remaining);
}

function assertBlocked(result) {
  assert.equal(result.status, 429, JSON.stringify(result.body));
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error.code, 'RATE_LIMITED');
  assert.equal(result.body.error.message, 'Too many failed sign-in attempts. Please wait 15 minutes and try again.');
  assert.equal(result.headers['set-cookie'], undefined);
  assertQuota(result, 0);
  assert.equal(result.headers['retry-after'], result.headers.ratelimit.match(/reset=(\d+)/)[1]);
}

function assertSuccess(result, user, realRoute, remaining) {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.ok, true);
  assertQuota(result, remaining);
  if (realRoute) {
    assert.equal(result.body.user.id, user.id);
    assert.equal(result.body.user.email, user.email);
    assert.ok(result.body.user.lastLoginAt);
    assert.ok(result.headers['set-cookie'].some((cookie) => cookie.startsWith(`${COOKIE_NAME}=`)));
  }
}

async function startHarness() {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.use(express.json());
  app.post('/api/auth/login', loginLimiter, (req, res, next) => {
    if (req.body.password !== password) return next(new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.'));
    res.json({ ok: true });
  });
  app.use(errorHandler);
  return startProxyFixture(app);
}

// Distinct socket IPs give every scenario a fresh store key; never reset a
// limiter store or touch public-resolution quotas. Both layers use the actual
// exported middleware, default one-hop trust, and local ingress fixture.
for (const [index, realRoute] of [false, true].entries()) {
  const layer = realRoute ? 'real sign-in route' : 'loginLimiter middleware';
  const start = realRoute ? startFixture : startHarness;
  test(`${layer}: exhausting one socket leaves another's full failed-login quota`, { timeout: 30000 }, async () => {
    assert.equal(config.trustProxy, 1);
    const { app, proxyPort } = await start();
    assert.equal(app.get('trust proxy'), 1);
    const first = `127.0.0.${20 + index * 10}`;
    const second = `127.0.0.${21 + index * 10}`;
    const user = users[0];
    for (let i = 0; i < 10; i++) {
      assertFailure(await signIn(proxyPort, first, user), 9 - i);
    }
    // Even correct credentials are rejected after the failure budget is spent.
    assertBlocked(await signIn(proxyPort, first, user, true));
    assertBlocked(await signIn(proxyPort, first, user, false, {
      'x-forwarded-for': '198.51.100.1', forwarded: 'for=192.0.2.1', 'x-real-ip': '203.0.113.1',
    }));
    if (realRoute) {
      assert.equal(db.prepare('SELECT last_login_at FROM users WHERE id = ?').get(user.id).last_login_at, null);
    }

    // The same account on a second socket can still sign in, then use all ten
    // failed attempts. This distinguishes socket identity from email identity.
    assertSuccess(await signIn(proxyPort, second, user, true), user, realRoute, 9);
    for (let i = 0; i < 10; i++) {
      assertFailure(await signIn(proxyPort, second, user), 9 - i);
    }
    assertBlocked(await signIn(proxyPort, second, user, true));
    assertBlocked(await signIn(proxyPort, first, user, true));
    assert.deepEqual(unexpectedNetwork, []);
  });

  test(`${layer}: successful sign-ins do not spend the remaining failed-login attempt`, { timeout: 30000 }, async () => {
    const { proxyPort } = await start();
    const client = `127.0.0.${22 + index * 10}`;
    const user = users[1];
    for (let i = 0; i < 9; i++) {
      assertFailure(await signIn(proxyPort, client, user), 9 - i);
    }
    // More successes than the full budget, with only one failure slot left.
    // Headers include the current in-flight success before finish decrements it.
    for (let i = 0; i < 12; i++) {
      assertSuccess(await signIn(proxyPort, client, user, true), user, realRoute, 0);
    }
    assertFailure(await signIn(proxyPort, client, user), 0);
    assertBlocked(await signIn(proxyPort, client, user));
    assertBlocked(await signIn(proxyPort, client, user, true));
    assert.equal(config.trustProxy, 1, 'Production proxy trust must remain unchanged');
    assert.deepEqual(unexpectedNetwork, []);
  });
}
