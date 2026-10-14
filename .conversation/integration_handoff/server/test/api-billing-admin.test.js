import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { signup, adminClient, makeClient, shutdown, razorpayMock, geminiMock, secrets, db, baseUrl, razorpaySignature, webhookSignature } from './helpers/harness.js';
import { makeTextPdf, makeImagePdf } from './helpers/fixtures.js';

after(shutdown);
beforeEach(() => {
  razorpayMock.reset();
  geminiMock.reset();
});

const pdf = async (pages, label = 'P', name = 'doc.pdf') => ({ name, bytes: await makeTextPdf(pages, label), type: 'application/pdf' });

async function startOrder(client) {
  const res = await client.post('/api/billing/order');
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.order;
}

test('creating an order uses the server side price and Razorpay credentials', async () => {
  const { client } = await signup();
  const order = await startOrder(client);
  assert.equal(order.amount, 10900, 'Rs 109 in paise');
  assert.equal(order.currency, 'INR');
  assert.equal(order.keyId, secrets.razorpayKeyId);
  assert.ok(!JSON.stringify(order).includes(secrets.razorpayKeySecret), 'the secret never reaches the browser');
  assert.equal(razorpayMock.badAuth, 0, 'server authenticated to Razorpay with the key pair');
  assert.equal(razorpayMock.orders[0].amount, 10900);

  const again = await startOrder(client);
  assert.equal(again.orderId, order.orderId, 'a recent pending order is reused');
  assert.equal(razorpayMock.orders.length, 1);

  // The browser cannot choose the price.
  const tampered = await client.post('/api/billing/order', { amount: 1 });
  assert.equal(tampered.data.order.amount, 10900);
});

test('payment verification rejects forged signatures and unlocks Pro only for a valid one', async () => {
  const { client, user } = await signup('Payer');
  const order = await startOrder(client);
  const paymentId = 'pay_TEST0001';

  let res = await client.post('/api/billing/verify', { razorpay_order_id: order.orderId, razorpay_payment_id: paymentId, razorpay_signature: 'f'.repeat(64) });
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'INVALID_SIGNATURE');
  assert.equal((await client.get('/api/auth/me')).data.user.plan, 'free', 'forged signature does not upgrade');

  const wrongSecret = razorpaySignature(order.orderId, paymentId, 'attacker-guessed-secret');
  res = await client.post('/api/billing/verify', { razorpay_order_id: order.orderId, razorpay_payment_id: paymentId, razorpay_signature: wrongSecret });
  assert.equal(res.status, 400);

  const sig = razorpaySignature(order.orderId, paymentId);
  const swapped = await client.post('/api/billing/verify', { razorpay_order_id: order.orderId, razorpay_payment_id: 'pay_OTHER9999', razorpay_signature: sig });
  assert.equal(swapped.status, 400, 'signature is bound to the payment id');

  res = await client.post('/api/billing/verify', { razorpay_order_id: order.orderId, razorpay_payment_id: paymentId, razorpay_signature: sig });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.user.plan, 'pro');
  assert.equal(res.data.usage.pdf.limit, -1);
  assert.ok(res.data.user.planActivatedAt);

  res = await client.post('/api/billing/verify', { razorpay_order_id: order.orderId, razorpay_payment_id: paymentId, razorpay_signature: sig });
  assert.equal(res.status, 200);
  assert.equal(res.data.already, true, 'replaying the callback is harmless');

  const payments = await client.get('/api/billing/payments');
  assert.equal(payments.data.items.length, 1);
  assert.equal(payments.data.items[0].status, 'paid');
  assert.equal(payments.data.items[0].amount, 10900);
  assert.equal(payments.data.items[0].verifiedVia, 'checkout');

  assert.equal((await client.post('/api/billing/order')).status, 409, 'Pro users cannot buy again');
  const act = await client.get('/api/me/activity');
  assert.ok(act.data.items.some((a) => a.type === 'upgrade'));
  assert.ok(user.id);
});

test('one user cannot claim another user\'s payment', async () => {
  const alice = await signup('Alice Pays');
  const mallory = await signup('Mallory');
  const order = await startOrder(alice.client);
  const paymentId = 'pay_ALICE0001';
  const sig = razorpaySignature(order.orderId, paymentId);

  const res = await mallory.client.post('/api/billing/verify', { razorpay_order_id: order.orderId, razorpay_payment_id: paymentId, razorpay_signature: sig });
  assert.equal(res.status, 404, 'order belongs to someone else');
  assert.equal((await mallory.client.get('/api/auth/me')).data.user.plan, 'free');
  assert.equal((await alice.client.get('/api/auth/me')).data.user.plan, 'free', 'and it did not upgrade Alice either');

  assert.equal((await alice.client.post('/api/billing/verify', { razorpay_order_id: order.orderId, razorpay_payment_id: paymentId, razorpay_signature: sig })).status, 200);
  assert.equal((await alice.client.get('/api/auth/me')).data.user.plan, 'pro');
  assert.equal((await mallory.client.get('/api/auth/me')).data.user.plan, 'free');

  // The same payment id cannot activate a second order.
  const bob = await signup('Bob');
  const bobOrder = await startOrder(bob.client);
  const reuse = await bob.client.post('/api/billing/verify', { razorpay_order_id: bobOrder.orderId, razorpay_payment_id: paymentId, razorpay_signature: razorpaySignature(bobOrder.orderId, paymentId) });
  assert.equal(reuse.status, 409);
  assert.equal((await bob.client.get('/api/auth/me')).data.user.plan, 'free');
});

test('verify requires authentication and valid input', async () => {
  const anon = makeClient();
  assert.equal((await anon.post('/api/billing/verify', {})).status, 401);
  const { client } = await signup();
  assert.equal((await client.post('/api/billing/verify', { razorpay_order_id: 'x' })).status, 400);
  const ghost = await client.post('/api/billing/verify', { razorpay_order_id: 'order_DOESNOTEXIST', razorpay_payment_id: 'pay_12345', razorpay_signature: 'a'.repeat(64) });
  assert.equal(ghost.status, 404);
});

test('webhook activates Pro when the callback never arrives, and only with a valid signature', async () => {
  const { client } = await signup('Closed Tab');
  const order = await startOrder(client);
  const body = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_WEBHOOK01', order_id: order.orderId, amount: 10900, currency: 'INR', status: 'captured' } } },
  });
  const post = (raw, sig) => fetch(baseUrl + '/api/billing/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig }, body: raw });

  assert.equal((await post(body, 'deadbeef')).status, 400, 'bad signature');
  assert.equal((await post(body, webhookSignature(body, 'wrong-secret'))).status, 400);
  assert.equal((await client.get('/api/auth/me')).data.user.plan, 'free');

  const mismatch = body.replace('10900', '100');
  assert.equal((await post(mismatch, webhookSignature(mismatch))).status, 200);
  assert.equal((await client.get('/api/auth/me')).data.user.plan, 'free', 'a payment of the wrong amount is ignored');

  assert.equal((await post(body, webhookSignature(body))).status, 200);
  const me = await client.get('/api/auth/me');
  assert.equal(me.data.user.plan, 'pro');
  const row = db.prepare('SELECT verified_via, razorpay_payment_id FROM payments WHERE razorpay_order_id = ?').get(order.orderId);
  assert.equal(row.verified_via, 'webhook');

  assert.equal((await post(body, webhookSignature(body))).status, 200, 'redelivery is idempotent');
  const ordersPaid = db.prepare("SELECT COUNT(*) AS n FROM payments WHERE razorpay_order_id = ? AND status = 'paid'").get(order.orderId).n;
  assert.equal(ordersPaid, 1);

  const unknown = JSON.stringify({ event: 'order.paid', payload: { order: { entity: { id: 'order_NOPE', amount_paid: 10900 } }, payment: { entity: { id: 'pay_X123456', order_id: 'order_NOPE', amount: 10900 } } } });
  assert.equal((await post(unknown, webhookSignature(unknown))).status, 200, 'unknown orders are acknowledged and ignored');
});

test('payment gateway failures surface cleanly and create no order', async () => {
  const { client } = await signup();
  razorpayMock.fail = true;
  const res = await client.post('/api/billing/order');
  assert.equal(res.status, 502);
  assert.equal(res.data.error.code, 'PAYMENT_GATEWAY_ERROR');
  assert.ok(!JSON.stringify(res.data).includes('gateway down'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payments WHERE status = 'created' AND user_id = ?").get(db.prepare('SELECT id FROM users ORDER BY id DESC LIMIT 1').get().id).n, 0);
});

test('Pro unlocks premium features and removes the PDF limit', async () => {
  const { client } = await signup('Pro Person');
  const order = await startOrder(client);
  await client.post('/api/billing/verify', { razorpay_order_id: order.orderId, razorpay_payment_id: 'pay_PROPERSON1', razorpay_signature: razorpaySignature(order.orderId, 'pay_PROPERSON1') });

  const five = [];
  for (let i = 0; i < 5; i++) {
    const r = await client.upload('/api/tools/split', [await pdf(3)], { mode: 'extract', pages: '1' });
    assert.equal(r.status, 201, 'operation ' + (i + 1));
    five.push(r.data.usage.pdf);
  }
  assert.equal(five.at(-1).limit, -1);
  assert.equal(five.at(-1).used, 5);

  let res = await client.upload('/api/tools/compress', [{ name: 'p.pdf', bytes: await makeImagePdf(), type: 'application/pdf' }], { level: 'high' });
  assert.equal(res.status, 201, 'maximum compression');
  res = await client.upload('/api/tools/protect', [await pdf(2)], { userPassword: 'open-1234', ownerPassword: 'owner-5678', allowPrint: 'false' });
  assert.equal(res.status, 201, 'owner password and permissions');
  assert.deepEqual(res.data.operation.meta.restrictions, ['print']);
  res = await client.upload('/api/tools/watermark', [await pdf(2)], { text: 'PRO', position: 'tiled' });
  assert.equal(res.status, 201, 'tiled watermark');
  res = await client.upload('/api/tools/pdf-to-image', [await pdf(2)], { dpi: '300', format: 'jpg' });
  assert.equal(res.status, 201, '300 DPI');
  const six = await Promise.all(Array.from({ length: 6 }, (_, i) => pdf(1, 'M' + i, 'f' + i + '.pdf')));
  res = await client.upload('/api/tools/merge', six);
  assert.equal(res.status, 201, 'merge more than five files');

  const doc = (await client.upload('/api/documents', [await pdf(2, 'Pro doc')], {}, 'file')).data.document;
  for (let i = 0; i < 7; i++) {
    const r = await client.post('/api/ai/qa', { documentId: doc.id, question: 'Question number ' + i });
    assert.equal(r.status, 200, 'AI query ' + (i + 1) + ' (free plan stops at 5)');
  }
  const me = await client.get('/api/auth/me');
  assert.equal(me.data.usage.ai.window, 'day');
  assert.equal(me.data.usage.ai.limit, 200);
  assert.equal(me.data.usage.ai.used, 7);
});

test('Pro fair-use daily AI cap is enforced', async () => {
  const { client, user } = await signup();
  const admin = await adminClient();
  await admin.patch('/api/admin/users/' + user.id, { plan: 'pro' });
  await admin.put('/api/admin/settings', { proAiDailyLimit: 2 });
  try {
    const doc = (await client.upload('/api/documents', [await pdf(1, 'Cap')], {}, 'file')).data.document;
    assert.equal((await client.post('/api/ai/qa', { documentId: doc.id, question: 'one two three' })).status, 200);
    assert.equal((await client.post('/api/ai/qa', { documentId: doc.id, question: 'one two three' })).status, 200);
    const third = await client.post('/api/ai/qa', { documentId: doc.id, question: 'one two three' });
    assert.equal(third.status, 429);
    assert.equal(third.data.error.code, 'DAILY_LIMIT_REACHED');
  } finally {
    await admin.put('/api/admin/settings', { proAiDailyLimit: 200 });
  }
});

test('administrator endpoints are closed to normal users', async () => {
  const { client } = await signup();
  for (const [method, url, body] of [
    ['GET', '/api/admin/stats'], ['GET', '/api/admin/users'], ['GET', '/api/admin/payments'], ['GET', '/api/admin/operations'],
    ['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings', { freePdfOps: 999 }], ['GET', '/api/admin/audit'],
    ['PATCH', '/api/admin/users/1', { role: 'admin' }], ['DELETE', '/api/admin/users/1'], ['POST', '/api/admin/cleanup'],
  ]) {
    const res = await client.request(method, url, body ? { json: body } : {});
    assert.equal(res.status, 403, method + ' ' + url);
  }
  assert.equal((await client.get('/api/config')).data.plans.free.limits.pdfOps, 3, 'settings were not changed');
});

test('admin dashboard statistics', async () => {
  const admin = await adminClient();
  const res = await admin.get('/api/admin/stats');
  assert.equal(res.status, 200);
  assert.ok(res.data.users.total >= 2);
  assert.ok(res.data.users.pro >= 1);
  assert.ok(res.data.revenue.totalPaise >= 10900);
  assert.equal(res.data.series.length, 14);
  assert.equal(res.data.system.aiConfigured, true);
  assert.equal(res.data.system.paymentsConfigured, true);
});

test('admin can search, change plans, suspend, reset usage and delete users', async () => {
  const admin = await adminClient();
  const target = await signup('Findable Person');
  const other = await signup('Someone Else');

  let res = await admin.get('/api/admin/users?q=Findable');
  assert.equal(res.data.items.length, 1);
  assert.equal(res.data.items[0].email, target.email);
  assert.equal(res.data.items[0].passwordHash, undefined);
  assert.equal((await admin.get('/api/admin/users?q=%25')).data.items.length, 0, 'wildcards are escaped');
  assert.ok((await admin.get('/api/admin/users?plan=pro')).data.items.every((u) => u.plan === 'pro'));

  res = await admin.patch('/api/admin/users/' + target.user.id, { plan: 'pro' });
  assert.equal(res.data.user.plan, 'pro');
  assert.equal((await target.client.get('/api/auth/me')).data.usage.pdf.limit, -1, 'takes effect immediately');
  res = await admin.patch('/api/admin/users/' + target.user.id, { plan: 'free' });
  assert.equal(res.data.user.plan, 'free');

  for (let i = 0; i < 3; i++) await target.client.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' });
  assert.equal((await target.client.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' })).status, 402);
  res = await admin.post('/api/admin/users/' + target.user.id + '/reset-usage');
  assert.equal(res.data.reset, 3);
  assert.equal((await target.client.upload('/api/tools/split', [await pdf(2)], { mode: 'extract', pages: '1' })).status, 201, 'allowed again after a reset');

  const detail = await admin.get('/api/admin/users/' + target.user.id);
  assert.equal(detail.data.user.email, target.email);
  assert.ok(detail.data.recent.length >= 4);
  assert.ok(detail.data.activity.some((a) => a.type === 'usage_reset_by_admin'));

  res = await admin.patch('/api/admin/users/' + target.user.id, { status: 'suspended' });
  assert.equal(res.data.user.status, 'suspended');
  const blocked = await target.client.get('/api/auth/me');
  assert.equal(blocked.status, 401, 'an existing session is revoked immediately');
  assert.equal((await target.client.upload('/api/tools/merge', [await pdf(1), await pdf(1)])).status, 401);
  const login = await makeClient().post('/api/auth/login', { email: target.email, password: target.password });
  assert.equal(login.status, 403);
  assert.equal(login.data.error.code, 'ACCOUNT_SUSPENDED');
  await admin.patch('/api/admin/users/' + target.user.id, { status: 'active' });
  assert.equal((await makeClient().post('/api/auth/login', { email: target.email, password: target.password })).status, 200);

  assert.equal((await admin.del('/api/admin/users/' + other.user.id)).status, 200);
  assert.equal((await admin.get('/api/admin/users/' + other.user.id)).status, 404);
  assert.equal((await makeClient().post('/api/auth/login', { email: other.email, password: other.password })).status, 401);
});

test('administrators cannot lock themselves out', async () => {
  const admin = await adminClient();
  const me = (await admin.get('/api/auth/me')).data.user;
  let res = await admin.patch('/api/admin/users/' + me.id, { status: 'suspended' });
  assert.equal(res.status, 400);
  res = await admin.patch('/api/admin/users/' + me.id, { role: 'user' });
  assert.equal(res.status, 400);
  res = await admin.del('/api/admin/users/' + me.id);
  assert.equal(res.status, 400);
  res = await admin.del('/api/me/account', { password: secrets.adminPassword });
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'LAST_ADMIN');

  const second = await signup('Second Admin');
  await admin.patch('/api/admin/users/' + second.user.id, { role: 'admin' });
  assert.equal((await second.client.get('/api/admin/stats')).status, 200, 'promotion works');
  assert.equal((await admin.patch('/api/admin/users/' + second.user.id, { role: 'user' })).status, 200);
  assert.equal((await second.client.get('/api/admin/stats')).status, 403, 'demotion works');
});

test('admin payments list, settings validation and audit log', async () => {
  const admin = await adminClient();
  let res = await admin.get('/api/admin/payments?status=paid');
  assert.ok(res.data.items.length >= 1);
  assert.ok(res.data.items.every((p) => p.status === 'paid' && p.userEmail));
  assert.ok(res.data.summary.paidTotalPaise >= 10900);
  assert.ok((await admin.get('/api/admin/payments?q=pay_PROPERSON1')).data.items.length === 1);

  res = await admin.put('/api/admin/settings', { freePdfOps: -5 });
  assert.equal(res.status, 400);
  res = await admin.put('/api/admin/settings', { notASetting: 1 });
  assert.equal(res.status, 400, 'unknown keys are rejected');
  res = await admin.put('/api/admin/settings', { announcement: 'Planned maintenance tonight', proPriceInr: 149 });
  assert.equal(res.data.settings.proPriceInr, 149);
  const cfg = await makeClient().get('/api/config');
  assert.equal(cfg.data.announcement, 'Planned maintenance tonight');
  assert.equal(cfg.data.pro.priceInr, 149);
  const buyer = await signup();
  assert.equal((await startOrder(buyer.client)).amount, 14900, 'new orders use the new price');
  await admin.put('/api/admin/settings', { announcement: '', proPriceInr: 109 });

  res = await admin.get('/api/admin/audit');
  assert.ok(res.data.items.some((l) => l.action === 'settings.update'));
  assert.ok(res.data.items.some((l) => l.action === 'user.update'));
  assert.ok(res.data.items.every((l) => l.adminEmail));

  res = await admin.post('/api/admin/cleanup');
  assert.equal(res.status, 200);
});

test('admins can edit the price and wording on the plan cards', async () => {
  const admin = await adminClient();
  const visitor = makeClient();
  let res = await admin.get('/api/admin/settings');
  const auto = res.data.automaticFeatures;
  assert.ok(auto.pro.includes('Unlimited PDF operations'), 'the editor gets the automatic lines to start from');

  let plans = (await visitor.get('/api/config')).data.plans;
  assert.equal(plans.pro.ribbon, 'Best value');
  assert.equal(plans.pro.priceNote, 'one-time payment');
  assert.equal(plans.pro.comparePriceInr, null, 'no crossed-out price by default');
  assert.deepEqual(plans.pro.features, auto.pro);
  assert.equal(plans.pro.customFeatures, false);

  res = await admin.put('/api/admin/settings', { proComparePriceInr: 109 });
  assert.equal(res.status, 400, 'a "was" price must be higher than the real price');
  assert.match(res.data.error.message, /higher than the Pro price/);

  res = await admin.put('/api/admin/settings', {
    proComparePriceInr: 299,
    proRibbon: 'Launch offer',
    proTagline: 'Everything, paid once.',
    freePriceNote: '',
    proFeatures: ['  Unlimited PDF tools  ', '', 'Domain expiry alerts'],
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual(res.data.settings.proFeatures, ['Unlimited PDF tools', 'Domain expiry alerts'], 'lines are trimmed and blank ones dropped');

  plans = (await visitor.get('/api/config')).data.plans;
  assert.equal(plans.pro.comparePriceInr, 299);
  assert.equal(plans.pro.ribbon, 'Launch offer');
  assert.equal(plans.pro.tagline, 'Everything, paid once.');
  assert.equal(plans.free.priceNote, '');
  assert.deepEqual(plans.pro.features, ['Unlimited PDF tools', 'Domain expiry alerts']);
  assert.equal(plans.pro.customFeatures, true);
  assert.deepEqual(plans.free.features, auto.free, 'the other plan keeps its automatic list');

  res = await admin.put('/api/admin/settings', { proPriceInr: 399 });
  assert.equal(res.status, 400, 'the price cannot be raised above the "was" price');
  res = await admin.put('/api/admin/settings', { freeFeatures: Array.from({ length: 21 }, (_, i) => 'Line ' + i) });
  assert.equal(res.status, 400, 'at most 20 feature lines');
  res = await admin.put('/api/admin/settings', { proRibbon: 'x'.repeat(31) });
  assert.equal(res.status, 400, 'the badge stays short enough to fit');

  res = await admin.put('/api/admin/settings', {
    proComparePriceInr: 0, proRibbon: 'Best value', proTagline: 'For everyday work with no limits to worry about.', freePriceNote: 'forever', proFeatures: [],
  });
  assert.equal(res.status, 200);
  plans = (await visitor.get('/api/config')).data.plans;
  assert.deepEqual(plans.pro.features, auto.pro, 'an empty list goes back to the automatic one');
  assert.equal(plans.pro.comparePriceInr, null);
});
