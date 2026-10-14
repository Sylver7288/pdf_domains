import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient, signup, adminClient, shutdown, baseUrl, secrets } from './helpers/harness.js';

after(shutdown);

test('public config exposes plans and never leaks secrets', async () => {
  const c = makeClient();
  const res = await c.get('/api/config');
  assert.equal(res.status, 200);
  assert.equal(res.data.pro.priceInr, 109);
  assert.equal(res.data.plans.free.limits.pdfOps, 3);
  assert.equal(res.data.plans.free.limits.aiQueries, 5);
  const text = JSON.stringify(res.data);
  for (const secret of [secrets.geminiKey, secrets.razorpayKeySecret, secrets.webhookSecret, secrets.adminPassword]) {
    assert.ok(!text.includes(secret), 'config must not contain secrets');
  }
});

test('security headers are present', async () => {
  const res = await fetch(baseUrl + '/api/config');
  assert.match(res.headers.get('content-security-policy'), /script-src 'self' https:\/\/checkout\.razorpay\.com/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('registration validates input and creates a free account', async () => {
  const c = makeClient();
  let res = await c.post('/api/auth/register', { name: 'A', email: 'nope', password: 'short' });
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'VALIDATION');

  res = await c.post('/api/auth/register', { name: 'Valid Name', email: 'valid1@example.test', password: 'allletters' });
  assert.equal(res.status, 400, 'password needs a number');

  res = await c.post('/api/auth/register', { name: 'Valid Name', email: 'Valid1@Example.test', password: 'Passw0rdTest' });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.plan, 'free');
  assert.equal(res.data.user.role, 'user');
  assert.equal(res.data.usage.pdf.limit, 3);
  assert.equal(res.data.usage.ai.limit, 5);
  assert.equal(res.data.user.password_hash, undefined);
  assert.equal(res.data.user.passwordHash, undefined);
  assert.ok(c.jar.pg_token, 'session cookie is set');

  res = await makeClient().post('/api/auth/register', { name: 'Someone', email: 'valid1@example.test', password: 'Passw0rdTest' });
  assert.equal(res.status, 409);
  assert.equal(res.data.error.code, 'EMAIL_TAKEN');
});

test('the session cookie is httpOnly and SameSite', async () => {
  const res = await fetch(baseUrl + '/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'pdfgenius' },
    body: JSON.stringify({ name: 'Cookie Test', email: 'cookie@example.test', password: 'Passw0rdTest' }),
  });
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('pg_token='));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
});

test('login, me and logout', async () => {
  const { email, password } = await signup('Login Person');
  const c = makeClient();
  let res = await c.post('/api/auth/login', { email, password: 'WrongPass123' });
  assert.equal(res.status, 401);
  assert.equal(res.data.error.code, 'INVALID_CREDENTIALS');
  res = await c.post('/api/auth/login', { email: 'ghost@example.test', password });
  assert.equal(res.status, 401);
  assert.equal(res.data.error.message, 'Incorrect email or password.', 'same message for unknown email');

  res = await c.post('/api/auth/login', { email: email.toUpperCase(), password });
  assert.equal(res.status, 200);
  res = await c.get('/api/auth/me');
  assert.equal(res.status, 200);
  assert.equal(res.data.user.email, email);

  res = await c.post('/api/auth/logout');
  assert.equal(res.status, 200);
  res = await c.get('/api/auth/me');
  assert.equal(res.status, 401);
});

test('the session endpoint answers visitors without an error status', async () => {
  const anon = makeClient();
  let res = await anon.get('/api/auth/session');
  assert.equal(res.status, 200);
  assert.equal(res.data.user, null);
  const { client, email } = await signup('Session Person');
  res = await client.get('/api/auth/session');
  assert.equal(res.status, 200);
  assert.equal(res.data.user.email, email);
  assert.equal(res.data.usage.pdf.limit, 3);
});

test('protected endpoints require authentication', async () => {
  const c = makeClient();
  for (const [method, url] of [
    ['GET', '/api/auth/me'], ['GET', '/api/me/dashboard'], ['GET', '/api/history'], ['GET', '/api/documents'],
    ['GET', '/api/files/1'], ['POST', '/api/tools/merge'], ['POST', '/api/ai/summarize'], ['POST', '/api/billing/order'],
    ['GET', '/api/admin/stats'], ['GET', '/api/admin/users'],
  ]) {
    const res = await c.request(method, url, method === 'POST' ? { json: {} } : {});
    assert.equal(res.status, 401, method + ' ' + url);
  }
});

test('state changing requests without the CSRF header are rejected', async () => {
  const { email, password } = await signup('Csrf Person');
  const res = await fetch(baseUrl + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, 'CSRF');

  const cross = await fetch(baseUrl + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'pdfgenius', origin: 'https://evil.example' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(cross.status, 403, 'foreign Origin is rejected');
});

test('profile update and password change signs out other sessions', async () => {
  const { client, email, password } = await signup('Before Name');
  const other = makeClient();
  assert.equal((await other.post('/api/auth/login', { email, password })).status, 200);

  let res = await client.patch('/api/me/profile', { name: 'After Name' });
  assert.equal(res.data.user.name, 'After Name');

  res = await client.post('/api/me/password', { currentPassword: 'nope-wrong1', newPassword: 'NewPassw0rd9' });
  assert.equal(res.status, 400);
  res = await client.post('/api/me/password', { currentPassword: password, newPassword: 'NewPassw0rd9' });
  assert.equal(res.status, 200);

  assert.equal((await client.get('/api/auth/me')).status, 200, 'current session stays signed in');
  assert.equal((await other.get('/api/auth/me')).status, 401, 'other session is signed out');
  assert.equal((await makeClient().post('/api/auth/login', { email, password })).status, 401, 'old password no longer works');
  assert.equal((await makeClient().post('/api/auth/login', { email, password: 'NewPassw0rd9' })).status, 200);
});

test('dashboard returns the account overview', async () => {
  const { client } = await signup('Dash Person');
  const res = await client.get('/api/me/dashboard');
  assert.equal(res.status, 200);
  assert.equal(res.data.usage.plan, 'free');
  assert.equal(res.data.series.length, 14);
  assert.ok(res.data.activity.some((a) => a.type === 'register'));
  assert.equal(res.data.stats.total, 0);
});

test('a user can delete their own account and all data with it', async () => {
  const { client, email, password } = await signup('Delete Me');
  let res = await client.del('/api/me/account', { password: 'wrong-pass-1' });
  assert.equal(res.status, 400);
  res = await client.del('/api/me/account', { password });
  assert.equal(res.status, 200);
  assert.equal((await client.get('/api/auth/me')).status, 401);
  assert.equal((await makeClient().post('/api/auth/login', { email, password })).status, 401);
});

test('the seeded administrator can sign in and has the admin role', async () => {
  const admin = await adminClient();
  const res = await admin.get('/api/auth/me');
  assert.equal(res.data.user.role, 'admin');
});

test('registration can be closed by the administrator', async () => {
  const admin = await adminClient();
  let res = await admin.put('/api/admin/settings', { registrationOpen: false });
  assert.equal(res.status, 200);
  res = await makeClient().post('/api/auth/register', { name: 'Late Comer', email: 'late@example.test', password: 'Passw0rdTest' });
  assert.equal(res.status, 403);
  assert.equal(res.data.error.code, 'REGISTRATION_CLOSED');
  await admin.put('/api/admin/settings', { registrationOpen: true });
});
