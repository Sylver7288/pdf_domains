import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { signup, adminClient, makeClient, shutdown, db, baseUrl } from './helpers/harness.js';
import { makeTextPdf } from './helpers/fixtures.js';

// Source modules load after the harness has prepared the environment (see security.test.js).
const { config } = await import('../src/config.js');
const { outbox } = await import('../src/services/mailer.js');

after(shutdown);
beforeEach(() => {
  outbox.length = 0;
});

const mailsTo = (email) => outbox.filter((m) => m.to === email);
const tokenIn = (mail) => /token=([A-Za-z0-9_-]+)/.exec(mail.text)[1];
const pdf = async (name = 'doc.pdf') => ({ name, bytes: await makeTextPdf(2, 'Mail'), type: 'application/pdf' });

// Letting the cooldown pass without waiting a real minute.
const skipCooldown = (userId) => db.prepare('UPDATE email_tokens SET created_at = created_at - 120000 WHERE user_id = ?').run(userId);

async function register(name = 'Mail Person') {
  const client = makeClient();
  const email = 'mail-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '@example.test';
  const res = await client.post('/api/auth/register', { name, email, password: 'Passw0rdTest' });
  assert.equal(res.status, 201);
  return { client, email, user: res.data.user, id: res.data.user.id, password: 'Passw0rdTest' };
}

test('registering sends one confirmation email and the token is stored only as a hash', async () => {
  const { email, user } = await register('Ada Lovelace');
  assert.equal(user.emailVerified, false);
  const mails = mailsTo(email);
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /Confirm your email/i);
  assert.ok(mails[0].text.includes(config.appUrl + '/verify-email?token='), 'link points at the public site');
  assert.match(mails[0].html, /Confirm my email/);
  assert.match(mails[0].text, /Hi Ada,/);

  const raw = tokenIn(mails[0]);
  const stored = JSON.stringify(db.prepare('SELECT token_hash FROM email_tokens').all());
  assert.ok(!stored.includes(raw), 'the raw token is never in the database');
});

test('email content is escaped, so a hostile name cannot inject markup', async () => {
  const { email } = await register('<script>alert(1)</script> Eve');
  const html = mailsTo(email)[0].html;
  assert.ok(!html.includes('<script>'), 'no raw script tag');
});

test('the confirmation link verifies the address once, and only once', async () => {
  const { client, email, id } = await register();
  const token = tokenIn(mailsTo(email)[0]);

  const anonymous = makeClient();
  assert.equal((await anonymous.post('/api/auth/verify-email', { token: 'not-a-real-token-not-a-real-token-1234' })).status, 400);
  assert.equal((await anonymous.post('/api/auth/verify-email', { token: token.slice(0, -2) + 'xx' })).status, 400, 'tampered token');

  const ok = await anonymous.post('/api/auth/verify-email', { token });
  assert.equal(ok.status, 200, 'works without being signed in on this device');
  assert.equal(ok.data.signedIn, false);
  assert.equal(db.prepare('SELECT email_verified FROM users WHERE id = ?').get(id).email_verified, 1);

  const again = await client.post('/api/auth/verify-email', { token });
  assert.equal(again.status, 400);
  assert.equal(again.data.error.code, 'INVALID_TOKEN');
  assert.equal((await client.get('/api/auth/me')).data.user.emailVerified, true);
});

test('an expired confirmation link is refused', async () => {
  const { email, id } = await register();
  const token = tokenIn(mailsTo(email)[0]);
  db.prepare('UPDATE email_tokens SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, id);
  const res = await makeClient().post('/api/auth/verify-email', { token });
  assert.equal(res.status, 400);
  assert.equal(db.prepare('SELECT email_verified FROM users WHERE id = ?').get(id).email_verified, 0);
});

test('signed in users can ask for a new link, at most once a minute, and the old link stops working', async () => {
  const { client, email, id } = await register();
  const first = tokenIn(mailsTo(email)[0]);

  let res = await client.post('/api/auth/resend-verification');
  assert.equal(res.status, 429);
  assert.equal(res.data.error.code, 'EMAIL_COOLDOWN');
  assert.equal(mailsTo(email).length, 1, 'no extra email during the cooldown');

  skipCooldown(id);
  res = await client.post('/api/auth/resend-verification');
  assert.equal(res.status, 200);
  assert.equal(mailsTo(email).length, 2);
  const second = tokenIn(mailsTo(email)[1]);
  assert.notEqual(first, second);
  assert.equal((await makeClient().post('/api/auth/verify-email', { token: first })).status, 400, 'older link is dead');
  assert.equal((await makeClient().post('/api/auth/verify-email', { token: second })).status, 200);

  res = await client.post('/api/auth/resend-verification');
  assert.equal(res.data.already, true, 'nothing to send once verified');
  assert.equal((await makeClient().post('/api/auth/resend-verification')).status, 401, 'needs a session');
});

test('when verification is required, processing, AI, uploads and checkout wait for a confirmed address', async () => {
  const { client, email } = await register();
  config.mail.requireVerification = true;
  try {
    const blocked = await client.upload('/api/tools/merge', [await pdf('a.pdf'), await pdf('b.pdf')]);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.error.code, 'EMAIL_NOT_VERIFIED');
    assert.equal((await client.upload('/api/documents', [await pdf()], {}, 'file')).data.error.code, 'EMAIL_NOT_VERIFIED');
    assert.equal((await client.post('/api/ai/summarize', { documentId: 1 })).data.error.code, 'EMAIL_NOT_VERIFIED');
    assert.equal((await client.post('/api/billing/order')).data.error.code, 'EMAIL_NOT_VERIFIED');

    // Reading and the account pages still work.
    assert.equal((await client.get('/api/me/dashboard')).status, 200);
    assert.equal((await client.get('/api/history')).status, 200);
    assert.equal((await client.get('/api/config')).data.features.emailVerificationRequired, true);

    await makeClient().post('/api/auth/verify-email', { token: tokenIn(mailsTo(email)[0]) });
    const ok = await client.upload('/api/tools/merge', [await pdf('a.pdf'), await pdf('b.pdf')]);
    assert.equal(ok.status, 201, 'works after confirming');

    const admin = await adminClient();
    assert.equal((await admin.upload('/api/tools/merge', [await pdf('a.pdf'), await pdf('b.pdf')])).status, 201, 'administrators are exempt');
  } finally {
    config.mail.requireVerification = false;
  }
});

test('forgot password gives the same answer for known and unknown addresses and only emails real accounts', async () => {
  const { email, id } = await register('Forgetful');
  outbox.length = 0;
  const anon = makeClient();
  const known = await anon.post('/api/auth/forgot-password', { email });
  const unknown = await anon.post('/api/auth/forgot-password', { email: 'nobody-' + Date.now() + '@example.test' });
  assert.equal(known.status, 200);
  assert.deepEqual(known.data, unknown.data, 'identical responses');
  assert.equal(outbox.length, 1, 'only the real account got an email');
  assert.equal(outbox[0].to, email);
  assert.match(outbox[0].subject, /Reset your password/i);
  assert.ok(outbox[0].text.includes('/reset-password?token='));

  await anon.post('/api/auth/forgot-password', { email });
  assert.equal(outbox.length, 1, 'a second request inside a minute sends nothing');
  skipCooldown(id);
  await anon.post('/api/auth/forgot-password', { email });
  assert.equal(outbox.length, 2);

  assert.equal((await anon.post('/api/auth/forgot-password', { email: 'not-an-email' })).status, 400);
});

test('suspended accounts receive no reset email', async () => {
  const { email, id } = await register();
  const admin = await adminClient();
  await admin.patch('/api/admin/users/' + id, { status: 'suspended' });
  outbox.length = 0;
  const res = await makeClient().post('/api/auth/forgot-password', { email });
  assert.equal(res.status, 200);
  assert.equal(outbox.length, 0);
});

test('a reset link sets a new password, signs out every device, works once, and confirms the address', async () => {
  const { client, email, password, id } = await register('Resetter');
  const phone = makeClient();
  assert.equal((await phone.post('/api/auth/login', { email, password })).status, 200);
  await makeClient().post('/api/auth/forgot-password', { email });
  const token = tokenIn(mailsTo(email).find((m) => /Reset/.test(m.subject)));

  const anon = makeClient();
  let res = await anon.post('/api/auth/reset-password', { token, password: 'short' });
  assert.equal(res.status, 400, 'weak password refused');
  res = await anon.post('/api/auth/reset-password', { token, password: 'allletterspassword' });
  assert.equal(res.status, 400, 'password needs a number');

  res = await anon.post('/api/auth/reset-password', { token, password: 'BrandNewPass77' });
  assert.equal(res.status, 200, 'the failed attempts did not use up the link');

  assert.equal((await makeClient().post('/api/auth/login', { email, password })).status, 401, 'old password is dead');
  assert.equal((await makeClient().post('/api/auth/login', { email, password: 'BrandNewPass77' })).status, 200);
  assert.equal((await client.get('/api/auth/me')).status, 401, 'existing sessions are signed out');
  assert.equal((await phone.get('/api/auth/me')).status, 401);
  assert.equal(db.prepare('SELECT email_verified FROM users WHERE id = ?').get(id).email_verified, 1);

  res = await anon.post('/api/auth/reset-password', { token, password: 'AnotherPass88' });
  assert.equal(res.status, 400, 'a reset link works once');
  assert.ok(mailsTo(email).some((m) => /password was changed/i.test(m.subject)), 'a security notice was sent');
});

test('the reset page can check a link without spending it', async () => {
  const { email } = await register();
  await makeClient().post('/api/auth/forgot-password', { email });
  const token = tokenIn(mailsTo(email).find((m) => /Reset/.test(m.subject)));
  const anon = makeClient();
  assert.equal((await anon.post('/api/auth/check-reset-token', { token })).data.valid, true);
  assert.equal((await anon.post('/api/auth/check-reset-token', { token })).data.valid, true, 'checking does not use it up');
  assert.equal((await anon.post('/api/auth/check-reset-token', { token: 'x'.repeat(43) })).data.valid, false);
  assert.equal((await anon.post('/api/auth/reset-password', { token, password: 'BrandNewPass77' })).status, 200);
  assert.equal((await anon.post('/api/auth/check-reset-token', { token })).data.valid, false, 'used links are reported as dead');
});

test('an expired or invalid reset link is refused', async () => {
  const { email, id } = await register();
  await makeClient().post('/api/auth/forgot-password', { email });
  const token = tokenIn(mailsTo(email).find((m) => /Reset/.test(m.subject)));
  assert.equal((await makeClient().post('/api/auth/reset-password', { token: 'x'.repeat(43), password: 'BrandNewPass77' })).status, 400);
  db.prepare("UPDATE email_tokens SET expires_at = ? WHERE user_id = ? AND kind = 'reset'").run(Date.now() - 1000, id);
  const res = await makeClient().post('/api/auth/reset-password', { token, password: 'BrandNewPass77' });
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'INVALID_TOKEN');
});

test('a confirmation link cannot be used as a reset link, or the other way round', async () => {
  const { client, email } = await register();
  const verifyToken = tokenIn(mailsTo(email)[0]);
  const res = await makeClient().post('/api/auth/reset-password', { token: verifyToken, password: 'BrandNewPass77' });
  assert.equal(res.status, 400);

  skipCooldown((await client.get('/api/auth/me')).data.user.id);
  await makeClient().post('/api/auth/forgot-password', { email });
  const resetToken = tokenIn(mailsTo(email).find((m) => /Reset/.test(m.subject)));
  assert.equal((await makeClient().post('/api/auth/verify-email', { token: resetToken })).status, 400);
});

test('changing the password while signed in sends a security notice', async () => {
  const { client, email, password } = await register();
  outbox.length = 0;
  const res = await client.post('/api/me/password', { currentPassword: password, newPassword: 'ChangedPass99' });
  assert.equal(res.status, 200);
  assert.equal(mailsTo(email).filter((m) => /password was changed/i.test(m.subject)).length, 1);
});

test('email requests are rate limited per network address', async () => {
  process.env.TEST_RATE_LIMITS = '1';
  try {
    const anon = makeClient();
    let last;
    for (let i = 0; i < 9; i++) last = await anon.post('/api/auth/forgot-password', { email: 'someone' + i + '@example.test' });
    assert.equal(last.status, 429);
    assert.equal(last.data.error.code, 'RATE_LIMITED');
  } finally {
    delete process.env.TEST_RATE_LIMITS;
  }
});

test('without any email service, addresses count as confirmed and password reset is unavailable', async () => {
  const saved = config.mail.transport;
  config.mail.transport = 'none';
  try {
    const { user } = await register('No Mail');
    assert.equal(user.emailVerified, true);
    assert.equal(outbox.length, 0);
    const res = await makeClient().post('/api/auth/forgot-password', { email: 'x@example.test' });
    assert.equal(res.status, 503);
    assert.equal(res.data.error.code, 'EMAIL_DISABLED');
    assert.equal((await makeClient().get('/api/config')).data.features.email, false);
  } finally {
    config.mail.transport = saved;
  }
});

test('administrators can confirm an address by hand and see who is unverified', async () => {
  const { id, email } = await register('Needs Help');
  const admin = await adminClient();
  const list = await admin.get('/api/admin/users?q=' + encodeURIComponent(email));
  assert.equal(list.data.items[0].emailVerified, false);
  const res = await admin.patch('/api/admin/users/' + id, { emailVerified: true });
  assert.equal(res.data.user.emailVerified, true);
  const audit = await admin.get('/api/admin/audit');
  assert.ok(audit.data.items.some((l) => l.action === 'user.update' && JSON.stringify(l.details).includes('emailVerified')));
});

test('deleting an account removes its pending email links', async () => {
  const { client, password, id } = await register();
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM email_tokens WHERE user_id = ?').get(id).n >= 1);
  assert.equal((await client.del('/api/me/account', { password })).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_tokens WHERE user_id = ?').get(id).n, 0);
  assert.ok(baseUrl);
});
