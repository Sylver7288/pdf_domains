import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { signup, adminClient, makeClient, shutdown, razorpayMock, secrets, db, baseUrl, razorpaySignature, webhookSignature } from './helpers/harness.js';
import { makeTextPdf, photoBuffer } from './helpers/fixtures.js';

// Source modules are imported after the harness has prepared the environment. A static import could be
// evaluated before it, which would load the configuration without the test settings.
const { config, looksLikePlaceholder } = await import('../src/config.js');
const { seedAdmin } = await import('../src/services/auth.js');
const { acquireJobSlot } = await import('../src/services/gate.js');
const { reserve, complete, fail } = await import('../src/services/usage.js');
const { safeFileName } = await import('../src/lib/util.js');

after(shutdown);
beforeEach(() => razorpayMock.reset());

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pdf = async (pages, label = 'P', name = 'doc.pdf') => ({ name, bytes: await makeTextPdf(pages, label), type: 'application/pdf' });

// ---------------------------------------------------------------- sessions

test('signing out revokes the token itself, so a copied cookie or Bearer token stops working', async () => {
  const { client, email, password } = await signup('Logout Person');
  const stolen = client.jar.pg_token;
  assert.ok(stolen);
  const phone = makeClient();
  assert.equal((await phone.post('/api/auth/login', { email, password })).status, 200);

  assert.equal((await client.post('/api/auth/logout')).status, 200);
  const replayCookie = await fetch(baseUrl + '/api/auth/me', { headers: { cookie: 'pg_token=' + stolen } });
  assert.equal(replayCookie.status, 401, 'copied cookie is dead');
  const replayBearer = await fetch(baseUrl + '/api/auth/me', { headers: { authorization: 'Bearer ' + stolen } });
  assert.equal(replayBearer.status, 401, 'copied Bearer token is dead');
  assert.equal((await phone.get('/api/auth/me')).status, 200, 'the other device stays signed in');
});

test('wrong-password guessing on sensitive account actions is throttled', async () => {
  const { client, password } = await signup('Guess Person');
  process.env.TEST_RATE_LIMITS = '1';
  try {
    for (let i = 0; i < 8; i++) {
      const res = await client.post('/api/me/password', { currentPassword: 'wrong-guess-' + i, newPassword: 'NewPassw0rd9' });
      assert.equal(res.status, 400);
    }
    const blocked = await client.post('/api/me/password', { currentPassword: 'wrong-guess-9', newPassword: 'NewPassw0rd9' });
    assert.equal(blocked.status, 429);
    // Password changes and account deletion share one budget, so guesses cannot be split across them.
    const del = await client.del('/api/me/account', { password: 'still-wrong-1' });
    assert.equal(del.status, 429);
    assert.ok(password);
  } finally {
    delete process.env.TEST_RATE_LIMITS;
  }
});

// ------------------------------------------------------- free allowance

test('deleting an account and registering again does not give a fresh free allowance', async () => {
  const { client, email, password } = await signup('Reset Attempt');
  for (let i = 0; i < 3; i++) assert.equal((await client.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' })).status, 201);
  assert.equal((await client.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' })).status, 402);

  assert.equal((await client.del('/api/me/account', { password })).status, 200);
  const again = makeClient();
  const reg = await again.post('/api/auth/register', { name: 'Reset Attempt', email, password });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.usage.pdf.used, 3, 'the earlier usage is remembered');
  assert.equal(reg.data.usage.pdf.remaining, 0);
  assert.equal((await again.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' })).status, 402);

  // The tombstone stores a hash, never the address itself.
  const rows = db.prepare('SELECT email_hash FROM usage_tombstones').all();
  assert.ok(rows.every((r) => /^[0-9a-f]{64}$/.test(r.email_hash)));
  assert.ok(!JSON.stringify(rows).includes(email));

  // An administrator can still grant a fresh allowance on purpose.
  const admin = await adminClient();
  await admin.post('/api/admin/users/' + reg.data.user.id + '/reset-usage');
  assert.equal((await again.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' })).status, 201);
});

// ------------------------------------------------------------ admin seeding

test('ADMIN_EMAIL never promotes an account that already exists', async () => {
  const victim = makeClient();
  const email = 'future-admin-' + Date.now() + '@example.test';
  await victim.post('/api/auth/register', { name: 'Early Bird', email, password: 'Passw0rdTest' });

  const saved = { ...config.admin };
  config.admin.email = email;
  config.admin.password = 'OperatorPass12345';
  try {
    await seedAdmin();
  } finally {
    Object.assign(config.admin, saved);
  }
  assert.equal(db.prepare('SELECT role FROM users WHERE email = ?').get(email).role, 'user');
  assert.equal((await victim.get('/api/admin/users')).status, 403);
});

test('production refuses example secrets and weak or example administrator passwords', () => {
  for (const v of ['change-me-to-a-long-random-string-at-least-32-characters', 'your-secret-goes-here-0123456789abcdef', 'example-secret-example-secret-123456']) {
    assert.equal(looksLikePlaceholder(v), true, v);
  }
  assert.equal(looksLikePlaceholder('9f2c1e7ab4d84c0f8e3a6b21d5c7f0a9e4b3c2d1a0f9e8d7c6b5a4f3e2d1c0b9'), false);

  const base = { ...process.env, NODE_ENV: 'production', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-prod-')) };
  const run = (extra, code) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: serverDir, env: { ...base, ...extra }, encoding: 'utf8' });

  let r = run({ JWT_SECRET: 'change-me-to-a-long-random-string-at-least-32-characters' }, "await import('./src/config.js')");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /JWT_SECRET/);
  r = run({ JWT_SECRET: '' }, "await import('./src/config.js')");
  assert.notEqual(r.status, 0);

  const good = '7d1f0c9b3a5e48d2a6c4f8e0b2d4a6c8e0f2a4c6e8b0d2f4a6c8e0b2d4f6a8c0';
  const seedScript = "const { seedAdmin } = await import('./src/services/auth.js'); const { db } = await import('./src/db.js'); await seedAdmin(); console.log('USERS=' + db.prepare('SELECT COUNT(*) AS n FROM users').get().n);";
  r = run({ JWT_SECRET: good, ADMIN_EMAIL: 'boss@corp.test', ADMIN_PASSWORD: 'ChangeThisPassword123' }, seedScript);
  assert.match(r.stdout, /USERS=0/, 'example looking admin password is refused in production');
  r = run({ JWT_SECRET: good, ADMIN_EMAIL: 'boss@corp.test', ADMIN_PASSWORD: 'short1' }, seedScript);
  assert.match(r.stdout, /USERS=0/, 'short admin password is refused in production');
  r = run({ JWT_SECRET: good, ADMIN_EMAIL: 'boss@corp.test', ADMIN_PASSWORD: 'Zx9-quartz-lantern-44' }, seedScript);
  assert.match(r.stdout, /USERS=1/, 'a strong password works');
  fs.rmSync(base.DATA_DIR, { recursive: true, force: true });
});

// ----------------------------------------------------- resource exhaustion

test('one user cannot occupy more than their share of processing slots', () => {
  const release = acquireJobSlot(990001, 1);
  assert.throws(() => acquireJobSlot(990001, 1), (e) => e.code === 'TOO_MANY_JOBS' && e.status === 429);
  const other = acquireJobSlot(990002, 1);
  release();
  release(); // releasing twice is harmless
  const again = acquireJobSlot(990001, 1);
  again();
  other();
  const a = acquireJobSlot(990003, 2);
  const b = acquireJobSlot(990003, 2);
  assert.throws(() => acquireJobSlot(990003, 2), (e) => e.code === 'TOO_MANY_JOBS');
  a();
  b();
});

test('parallel requests never exceed the quota or the concurrency limit', async () => {
  const { client, user } = await signup();
  const bytes = await makeTextPdf(3);
  const results = await Promise.all(Array.from({ length: 8 }, () => client.upload('/api/tools/split', [{ name: 'p.pdf', bytes, type: 'application/pdf' }], { mode: 'extract', pages: '1' })));
  const ok = results.filter((r) => r.status === 201).length;
  const rejected = results.filter((r) => [402, 429].includes(r.status)).length;
  assert.ok(ok >= 1 && ok <= 3, 'between one and three succeed, got ' + ok);
  assert.equal(ok + rejected, 8, 'everything else is cleanly refused');
  const counted = db.prepare("SELECT COUNT(*) AS n FROM operations WHERE user_id = ? AND kind = 'pdf' AND counted = 1").get(user.id).n;
  assert.ok(counted <= 3, 'the database never holds more than the allowance');
});

test('quota reservation is atomic even when called in the same tick', () => {
  const email = 'atomic-' + Date.now() + '@example.test';
  const id = Number(db.prepare("INSERT INTO users (name, email, password_hash, created_at) VALUES ('Atomic', ?, 'x', ?)").run(email, Date.now()).lastInsertRowid);
  let granted = 0;
  let refused = 0;
  for (let i = 0; i < 10; i++) {
    try {
      reserve(id, 'pdf', 'merge');
      granted++;
    } catch (e) {
      assert.equal(e.code, 'LIMIT_REACHED');
      refused++;
    }
  }
  assert.equal(granted, 3);
  assert.equal(refused, 7);
});

test('timeouts and crashes keep their quota charge, ordinary failures release it, and names are never stored', () => {
  const email = 'charge-' + Date.now() + '@example.test';
  const id = Number(db.prepare("INSERT INTO users (name, email, password_hash, created_at) VALUES ('Charge', ?, 'x', ?)").run(email, Date.now()).lastInsertRowid);
  const a = reserve(id, 'pdf', 'compress');
  fail(a, 'The PDF "client-contract-ACME.pdf" could not be read.');
  const b = reserve(id, 'pdf', 'compress');
  fail(b, 'Processing took too long and was stopped.', { charge: true });
  const rows = db.prepare('SELECT id, counted, error FROM operations WHERE user_id = ? ORDER BY id').all(id);
  assert.equal(rows[0].counted, 0, 'validation style failures are refunded');
  assert.equal(rows[1].counted, 1, 'timeouts stay charged');
  assert.ok(!rows[0].error.includes('ACME'), 'file names are removed from stored errors');
  assert.equal(rows[0].error, 'The PDF "file" could not be read.');
  const c = reserve(id, 'pdf', 'compress');
  complete(c, {});
});

test('splitting a small PDF into huge output is refused instead of exhausting the server', async () => {
  const { client } = await signup();
  const doc = await PDFDocument.create();
  const jpeg = await photoBuffer(3000, 2000, { quality: 97 });
  const img = await doc.embedJpg(jpeg);
  const pages = Math.min(400, Math.ceil((130 * 1024 * 1024) / jpeg.length));
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([595, 842]);
    page.drawImage(img, { x: 10, y: 10, width: 500, height: 330 });
  }
  const bytes = await doc.save();
  assert.ok(bytes.length < 12 * 1024 * 1024, 'the input is small (' + bytes.length + ' bytes for ' + pages + ' pages)');
  const res = await client.upload('/api/tools/split', [{ name: 'shared-image.pdf', bytes, type: 'application/pdf' }], { mode: 'every', every: 1 });
  assert.equal(res.status, 400, JSON.stringify(res.data).slice(0, 200));
  assert.equal(res.data.error.code, 'OUTPUT_TOO_LARGE');
  const me = await client.get('/api/auth/me');
  assert.equal(me.data.usage.pdf.used, 0, 'a refused job does not use the allowance');
});

test('an image that declares an enormous size is rejected before it is decoded', async () => {
  const { client } = await signup();
  const huge = await sharp({ create: { width: 7500, height: 7500, channels: 3, background: '#ffffff' } }).png({ compressionLevel: 9 }).toBuffer();
  assert.ok(huge.length < 2 * 1024 * 1024, 'a tiny file for a 56 megapixel picture');
  const res = await client.upload('/api/tools/image-to-pdf', [{ name: 'bomb.png', bytes: huge, type: 'image/png' }], {});
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'IMAGE_TOO_LARGE');
});

test('files that together exceed the per-job total are refused', async () => {
  const { client } = await signup();
  const admin = await adminClient();
  // Raise the free file limit so that only the total-size rule can stop the request.
  await admin.put('/api/admin/settings', { freeMaxFileMb: 100 });
  try {
    const chunk = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(41 * 1024 * 1024, 32)]);
    const files = [1, 2, 3, 4, 5].map((i) => ({ name: 'part' + i + '.pdf', bytes: chunk, type: 'application/pdf' }));
    const res = await client.upload('/api/tools/merge', files);
    assert.equal(res.status, 413);
    assert.equal(res.data.error.code, 'INPUT_TOO_LARGE');
  } finally {
    await admin.put('/api/admin/settings', { freeMaxFileMb: 10 });
  }
});

test('a user whose stored results are full is asked to delete some first', async () => {
  const { client, user } = await signup();
  db.prepare("INSERT INTO operations (user_id, kind, tool, status, counted, output_path, output_bytes, created_at) VALUES (?, 'pdf', 'merge', 'success', 0, 'outputs/x/1', ?, ?)").run(user.id, 400 * 1024 * 1024, Date.now());
  const res = await client.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' });
  assert.equal(res.status, 413);
  assert.equal(res.data.error.code, 'STORAGE_FULL');
});

test('the document limit holds under parallel uploads', async () => {
  const { client } = await signup();
  const files = await Promise.all(Array.from({ length: 10 }, (_, i) => pdf(1, 'Doc' + i, 'd' + i + '.pdf')));
  const results = await Promise.all(files.map((f) => client.upload('/api/documents', [f], {}, 'file')));
  assert.ok(results.some((r) => r.status === 201));
  const list = await client.get('/api/documents');
  assert.ok(list.data.items.length <= 5, 'never more than the plan allows, got ' + list.data.items.length);
});

// -------------------------------------------------------------- payments

async function order(client) {
  const res = await client.post('/api/billing/order');
  assert.equal(res.status, 201);
  return res.data.order;
}
const verify = (client, o, paymentId) => client.post('/api/billing/verify', {
  razorpay_order_id: o.orderId,
  razorpay_payment_id: paymentId,
  razorpay_signature: razorpaySignature(o.orderId, paymentId),
});

test('Pro is only unlocked for a payment Razorpay reports as captured for the same order and amount', async () => {
  const { client } = await signup('Strict Payer');
  const o = await order(client);

  razorpayMock.payments.pay_AUTH00001 = { order_id: o.orderId, amount: 10900, status: 'authorized' };
  let res = await verify(client, o, 'pay_AUTH00001');
  assert.equal(res.status, 409);
  assert.equal(res.data.error.code, 'PAYMENT_PENDING');

  razorpayMock.payments.pay_FAIL00001 = { order_id: o.orderId, amount: 10900, status: 'failed' };
  res = await verify(client, o, 'pay_FAIL00001');
  assert.equal(res.status, 409);
  assert.equal(res.data.error.code, 'PAYMENT_NOT_COMPLETED');

  razorpayMock.payments.pay_OTHER0001 = { order_id: 'order_SOMETHINGELSE', amount: 10900, status: 'captured' };
  res = await verify(client, o, 'pay_OTHER0001');
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'PAYMENT_MISMATCH');

  razorpayMock.payments.pay_SMALL0001 = { order_id: o.orderId, amount: 100, status: 'captured' };
  res = await verify(client, o, 'pay_SMALL0001');
  assert.equal(res.data.error.code, 'PAYMENT_MISMATCH');
  assert.equal((await client.get('/api/auth/me')).data.user.plan, 'free', 'none of those unlocked Pro');

  razorpayMock.payments.pay_GOOD00001 = { order_id: o.orderId, amount: 10900, status: 'captured' };
  res = await verify(client, o, 'pay_GOOD00001');
  assert.equal(res.status, 200);
  assert.equal(res.data.user.plan, 'pro');
});

test('a webhook that omits the amount is ignored instead of activating Pro', async () => {
  const { client } = await signup('No Amount');
  const o = await order(client);
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_NOAMOUNT1', order_id: o.orderId, status: 'captured' } } } });
  const res = await fetch(baseUrl + '/api/billing/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': webhookSignature(body) }, body });
  assert.equal(res.status, 200);
  assert.equal((await client.get('/api/auth/me')).data.user.plan, 'free');
});

test('payment records survive account deletion and stay visible to administrators', async () => {
  const { client, email, password } = await signup('Leaver');
  const o = await order(client);
  razorpayMock.payments.pay_LEAVER001 = { order_id: o.orderId, amount: 10900, status: 'captured' };
  assert.equal((await verify(client, o, 'pay_LEAVER001')).status, 200);
  assert.equal((await client.del('/api/me/account', { password })).status, 200);

  const row = db.prepare('SELECT user_id, user_email, status FROM payments WHERE razorpay_order_id = ?').get(o.orderId);
  assert.ok(row, 'the payment row still exists');
  assert.equal(row.user_id, null);
  assert.equal(row.user_email, email);
  assert.equal(row.status, 'paid');

  const admin = await adminClient();
  const list = await admin.get('/api/admin/payments?q=' + encodeURIComponent('pay_LEAVER001'));
  assert.equal(list.data.items.length, 1);
  assert.equal(list.data.items[0].userEmail, email);
  assert.equal(list.data.items[0].userDeleted, true);

  // A late webhook for a deleted account is recorded but upgrades nobody.
  const o2 = await order((await signup('Late')).client);
  db.prepare('UPDATE payments SET user_id = NULL WHERE razorpay_order_id = ?').run(o2.orderId);
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_LATE000001', order_id: o2.orderId, amount: 10900, status: 'captured' } } } });
  const hook = await fetch(baseUrl + '/api/billing/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': webhookSignature(body) }, body });
  assert.equal(hook.status, 200);
  assert.equal(db.prepare('SELECT status FROM payments WHERE razorpay_order_id = ?').get(o2.orderId).status, 'paid');
  assert.ok(secrets.razorpayKeyId);
});

// ---------------------------------------------------- privacy details

test('administrators never see file names, even inside error messages', async () => {
  const { client, user } = await signup('Name Leak');
  const bad = await client.upload('/api/tools/merge', [await pdf(1), { name: 'client-contract-ACME-confidential.pdf', bytes: Buffer.from('%PDF-1.4 broken broken broken'), type: 'application/pdf' }]);
  assert.equal(bad.status, 422);
  assert.ok(bad.data.error.message.includes('client-contract-ACME'), 'the owner is told which file failed');

  const admin = await adminClient();
  const text = JSON.stringify([(await admin.get('/api/admin/operations?userId=' + user.id)).data, (await admin.get('/api/admin/users/' + user.id)).data]);
  assert.ok(!text.includes('ACME'), 'no file name reaches the admin views');
});

test('clearing history also deletes chat messages', async () => {
  const { client } = await signup('Chat Cleaner');
  const doc = (await client.upload('/api/documents', [await pdf(2, 'Chatty')], {}, 'file')).data.document;
  assert.equal((await client.post('/api/ai/chat', { documentId: doc.id, message: 'Hello' })).status, 200);
  assert.equal((await client.get('/api/ai/chat/' + doc.id)).data.messages.length, 2);
  assert.equal((await client.post('/api/history/clear')).status, 200);
  assert.equal((await client.get('/api/ai/chat/' + doc.id)).data.messages.length, 0);
});

test('file names cannot smuggle path separators in, including full-width look-alikes', () => {
  for (const evil of ['..\uFF0F..\uFF0F..\uFF0Fevil.pdf', '../../etc/passwd', '..', '.', 'a/b/c.pdf', '\uFF0F\uFF0Fx.pdf', 'C:/windows/system32/x.pdf']) {
    const clean = safeFileName(evil);
    assert.ok(!/[\\/]/.test(clean), JSON.stringify(evil) + ' -> ' + JSON.stringify(clean));
    assert.ok(!clean.startsWith('.'), JSON.stringify(clean));
    assert.ok(clean.length > 0);
  }
  assert.equal(safeFileName('Quarterly report.pdf'), 'Quarterly report.pdf');
});
