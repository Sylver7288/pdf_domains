import { before, after, beforeEach, afterEach, test, mock } from 'node:test';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNetworkFixtures, db, reset, startApi, stopApi, user,
} from './helpers/failover.js';
import { resetSettingsCache } from '../src/legacy/src/settings.js';

const originalFetch = globalThis.fetch;
let fetchMock;
let stripeSessionState;
let cryptoPaymentState;

function sortObject(obj) {
  if (typeof obj !== 'object' || obj === null) return obj;
  return Object.keys(obj)
    .sort()
    .reduce((acc, key) => {
      acc[key] = typeof obj[key] === 'object' && obj[key] !== null ? sortObject(obj[key]) : obj[key];
      return acc;
    }, {});
}

function signNowPayments(payload, ipnSecret) {
  return crypto.createHmac('sha512', ipnSecret).update(JSON.stringify(sortObject(payload))).digest('hex');
}

function signStripeWebhook(rawBody, webhookSecret, timestamp = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', webhookSecret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

before(startApi);
after(stopApi);

beforeEach(async () => {
  await reset();
  resetSettingsCache();
  stripeSessionState = null;
  cryptoPaymentState = null;

  fetchMock = mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const href = String(url);

    if (href === 'https://api.stripe.com/v1/checkout/sessions' && options.method === 'POST') {
      const params = new URLSearchParams(options.body);
      const amountTotal = Number(params.get('line_items[0][price_data][unit_amount]'));
      const sessionId = 'cs_test_' + crypto.randomBytes(8).toString('hex');
      stripeSessionState = {
        id: sessionId,
        url: `https://checkout.stripe.com/c/pay/${sessionId}`,
        payment_status: 'paid',
        payment_intent: 'pi_test_' + crypto.randomBytes(6).toString('hex'),
        amount_total: amountTotal,
        currency: params.get('line_items[0][price_data][currency]') || 'usd',
      };
      return { ok: true, status: 200, json: async () => stripeSessionState };
    }

    if (href.startsWith('https://api.stripe.com/v1/checkout/sessions/')) {
      if (!stripeSessionState) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => stripeSessionState };
    }

    if ((href === 'https://api.nowpayments.io/v1/invoice' || href === 'https://api-sandbox.nowpayments.io/v1/invoice') && options.method === 'POST') {
      const payload = JSON.parse(options.body);
      const invoiceId = 'inv_' + crypto.randomBytes(6).toString('hex');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: invoiceId,
          order_id: payload.order_id,
          invoice_url: `https://nowpayments.io/payment/?iid=${invoiceId}`,
          price_amount: payload.price_amount,
          price_currency: payload.price_currency,
        }),
      };
    }

    if (href.startsWith('https://api.nowpayments.io/v1/payment/') || href.startsWith('https://api-sandbox.nowpayments.io/v1/payment/')) {
      if (!cryptoPaymentState) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => cryptoPaymentState };
    }

    if (href.startsWith('https://api.telegram.org/')) {
      const method = href.split('/').at(-1);
      if (method === 'getMe') {
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { id: 77777, username: 'alert_bot' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: false, error_code: 400 }) };
    }

    return originalFetch(url, options);
  });
});

afterEach(async () => {
  fetchMock.mock.restore();
  await assertNetworkFixtures();
});

test('crypto webhook fails closed (503) when IPN secret is missing and rejects unsigned or forged payloads', async () => {
  const admin = user({ role: 'admin', plan: 'pro' });
  const buyer = user({ plan: 'free' });

  // Configure only API key without IPN secret: invoice creation works, but unsigned webhook exploit must fail closed.
  const saveRes = await api('PUT', '/admin/settings', {
    actor: admin,
    body: { nowpaymentsApiKey: 'np_live_key_12345' },
  });
  assert.equal(saveRes.status, 200);

  const invoiceRes = await api('POST', '/billing/crypto/invoice', { actor: buyer });
  assert.equal(invoiceRes.status, 201);
  const { orderId } = invoiceRes.body;
  assert.ok(orderId);

  const unsignedExploit = await api('POST', '/billing/crypto/webhook', {
    body: { payment_status: 'finished', order_id: orderId, price_amount: 30, price_currency: 'usd' },
  });
  assertError(unsignedExploit, 503, 'WEBHOOK_NOT_CONFIGURED');
  assert.equal(db.prepare('SELECT plan FROM users WHERE id = ?').get(buyer.id).plan, 'free');

  // Now configure IPN secret and verify missing/forged signatures are rejected with 400 INVALID_SIGNATURE.
  const ipnSecret = 'ipn_secret_' + crypto.randomBytes(16).toString('hex');
  await api('PUT', '/admin/settings', {
    actor: admin,
    body: { nowpaymentsIpnSecret: ipnSecret },
  });

  const missingSig = await api('POST', '/billing/crypto/webhook', {
    body: { payment_status: 'finished', order_id: orderId, price_amount: 30, price_currency: 'usd' },
  });
  assertError(missingSig, 400, 'INVALID_SIGNATURE');

  const forgedSig = await api('POST', '/billing/crypto/webhook', {
    headers: { 'x-nowpayments-sig': 'deadbeef'.repeat(16) },
    body: { payment_status: 'finished', order_id: orderId, price_amount: 30, price_currency: 'usd' },
  });
  assertError(forgedSig, 400, 'INVALID_SIGNATURE');
  assert.equal(db.prepare('SELECT plan FROM users WHERE id = ?').get(buyer.id).plan, 'free');
});

test('crypto webhook ignores non-finished or underpaid IPNs and activates Pro only on verified finished payments', async () => {
  const admin = user({ role: 'admin', plan: 'pro' });
  const buyer = user({ plan: 'free' });
  const ipnSecret = 'ipn_secret_' + crypto.randomBytes(16).toString('hex');

  await api('PUT', '/admin/settings', {
    actor: admin,
    body: {
      proPriceUsd: 45,
      nowpaymentsApiKey: 'np_live_key_12345',
      nowpaymentsIpnSecret: ipnSecret,
    },
  });

  const invoiceRes = await api('POST', '/billing/crypto/invoice', { actor: buyer });
  assert.equal(invoiceRes.status, 201);
  const { orderId } = invoiceRes.body;
  assert.equal(db.prepare('SELECT amount FROM payments WHERE razorpay_order_id = ?').get(orderId).amount, 4500);

  // Intermediate 'sending' status must not unlock Pro early.
  const sendingPayload = {
    payment_id: 'pay_crypto_1',
    payment_status: 'sending',
    order_id: orderId,
    price_amount: 45,
    price_currency: 'usd',
  };
  const sendingRes = await api('POST', '/billing/crypto/webhook', {
    headers: { 'x-nowpayments-sig': signNowPayments(sendingPayload, ipnSecret) },
    body: sendingPayload,
  });
  assert.equal(sendingRes.status, 200);
  assert.equal(db.prepare('SELECT plan FROM users WHERE id = ?').get(buyer.id).plan, 'free');

  // Underpaid crypto amount must not unlock Pro.
  const underpaidPayload = {
    payment_id: 'pay_crypto_1',
    payment_status: 'finished',
    order_id: orderId,
    price_amount: 45,
    price_currency: 'usd',
    pay_amount: 45,
    actually_paid: 12,
  };
  const underpaidRes = await api('POST', '/billing/crypto/webhook', {
    headers: { 'x-nowpayments-sig': signNowPayments(underpaidPayload, ipnSecret) },
    body: underpaidPayload,
  });
  assert.equal(underpaidRes.status, 200);
  assert.equal(db.prepare('SELECT plan FROM users WHERE id = ?').get(buyer.id).plan, 'free');

  // Valid 'finished' payload matching remote payment status and price unlocks Pro.
  cryptoPaymentState = {
    payment_id: 'pay_crypto_1',
    payment_status: 'finished',
    order_id: orderId,
    price_amount: 45,
    price_currency: 'usd',
  };
  const finishedPayload = {
    payment_id: 'pay_crypto_1',
    payment_status: 'finished',
    order_id: orderId,
    price_amount: 45,
    price_currency: 'usd',
    pay_amount: 45,
    actually_paid: 45,
  };
  const finishedRes = await api('POST', '/billing/crypto/webhook', {
    headers: { 'x-nowpayments-sig': signNowPayments(finishedPayload, ipnSecret) },
    body: finishedPayload,
  });
  assert.equal(finishedRes.status, 200);
  assert.equal(db.prepare('SELECT plan FROM users WHERE id = ?').get(buyer.id).plan, 'pro');
  const payRow = db.prepare('SELECT status, verified_via FROM payments WHERE razorpay_order_id = ?').get(orderId);
  assert.equal(payRow.status, 'paid');
  assert.equal(payRow.verified_via, 'crypto_ipn');
});

test('Stripe checkout verification and webhook enforce signature, currency and exact amount_total', async () => {
  const admin = user({ role: 'admin', plan: 'pro' });
  const buyer1 = user({ plan: 'free' });
  const buyer2 = user({ plan: 'free' });
  const webhookSecret = 'whsec_' + crypto.randomBytes(16).toString('hex');

  await api('PUT', '/admin/settings', {
    actor: admin,
    body: {
      proPriceUsd: 55,
      stripeSecretKey: 'sk_test_secret_123',
      stripeWebhookSecret: webhookSecret,
    },
  });

  // Buyer 1: verify endpoint rejects mismatched amount_total, then accepts matching amount_total.
  const sess1 = await api('POST', '/billing/stripe/session', { actor: buyer1 });
  assert.equal(sess1.status, 201);
  assert.equal(stripeSessionState.amount_total, 5500);

  stripeSessionState.amount_total = 1000;
  const mismatchVerify = await api('POST', '/billing/stripe/verify', {
    actor: buyer1,
    body: { sessionId: sess1.body.sessionId },
  });
  assertError(mismatchVerify, 400, 'PAYMENT_MISMATCH');
  assert.equal(db.prepare('SELECT plan FROM users WHERE id = ?').get(buyer1.id).plan, 'free');

  stripeSessionState.amount_total = 5500;
  const okVerify = await api('POST', '/billing/stripe/verify', {
    actor: buyer1,
    body: { sessionId: sess1.body.sessionId },
  });
  assert.equal(okVerify.status, 200);
  assert.equal(okVerify.body.user.plan, 'pro');

  // Buyer 2: webhook rejects bad signature and activates Pro on valid signed event.
  const sess2 = await api('POST', '/billing/stripe/session', { actor: buyer2 });
  assert.equal(sess2.status, 201);

  const eventBody = {
    type: 'checkout.session.completed',
    data: { object: stripeSessionState },
  };
  const badWebhook = await api('POST', '/billing/stripe/webhook', {
    headers: { 'stripe-signature': 't=12345,v1=bad' },
    body: eventBody,
  });
  assertError(badWebhook, 400, 'INVALID_SIGNATURE');
  assert.equal(db.prepare('SELECT plan FROM users WHERE id = ?').get(buyer2.id).plan, 'free');

  const rawEvent = JSON.stringify(eventBody);
  const goodWebhook = await api('POST', '/billing/stripe/webhook', {
    headers: { 'stripe-signature': signStripeWebhook(rawEvent, webhookSecret) },
    body: eventBody,
  });
  assert.equal(goodWebhook.status, 200);
  assert.equal(db.prepare('SELECT plan FROM users WHERE id = ?').get(buyer2.id).plan, 'pro');
});

test('admin settings encrypt secrets at rest, sync USD/legacy prices, and encrypt outgoing Telegram alert tokens', async () => {
  const admin = user({ role: 'admin', plan: 'pro' });
  const rawStripeKey = 'sk_live_super_secret_value_999';
  const rawGeminiKey = 'AIzaSy_super_secret_gemini_key';

  // Reject compare price <= pro price.
  const invalidCompare = await api('PUT', '/admin/settings', {
    actor: admin,
    body: { proPriceUsd: 49, proComparePriceUsd: 40 },
  });
  assertError(invalidCompare, 400, 'VALIDATION');

  // Save valid price, compare price, and secret keys.
  const saved = await api('PUT', '/admin/settings', {
    actor: admin,
    body: {
      proPriceInr: 49,
      proComparePriceInr: 79,
      stripeSecretKey: rawStripeKey,
      geminiApiKey: rawGeminiKey,
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.settings.stripeSecretKey, '••••••••');
  assert.equal(saved.body.secretsSource.stripeSecretKey, 'db');

  // Verify SQLite stores ciphertext (enc:v1:...) and never plaintext secrets.
  const storedStripe = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'stripeSecretKey'").get().value);
  const storedGemini = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'geminiApiKey'").get().value);
  assert.ok(storedStripe.startsWith('enc:v1:'), `Expected encrypted secret, got ${storedStripe}`);
  assert.ok(!storedStripe.includes(rawStripeKey));
  assert.ok(storedGemini.startsWith('enc:v1:'));
  assert.ok(!storedGemini.includes(rawGeminiKey));

  // Public config reflects updated price (49) and crossed-out compare price (79).
  const pubConfig = await api('GET', '/config');
  assert.equal(pubConfig.status, 200);
  assert.equal(pubConfig.body.pro.priceUsd, 49);
  assert.equal(pubConfig.body.plans.pro.priceUsd, 49);
  assert.equal(pubConfig.body.plans.pro.comparePriceUsd, 79);

  // Outgoing domain alert Telegram token is also encrypted at rest and still blocks receiver bot reuse.
  const sharedBotToken = `77777:${crypto.randomBytes(24).toString('base64url')}`;
  const alertSave = await api('PUT', '/domains/settings', {
    actor: admin,
    body: {
      telegramEnabled: true,
      telegramToken: sharedBotToken,
      telegramChatId: '-1001234567890',
    },
  });
  assert.equal(alertSave.status, 200);
  const storedAlertToken = db.prepare('SELECT telegram_token FROM domain_alert_settings WHERE user_id = ?').get(admin.id).telegram_token;
  assert.ok(storedAlertToken.startsWith('enc:v1:'));
  assert.ok(!storedAlertToken.includes(sharedBotToken));

  const reuseAttempt = await api('PUT', '/telegram-reports/settings', {
    actor: admin,
    body: {
      enabled: true,
      sourceGroupId: '-1001234567890',
      trustedSenderIds: ['901'],
      botToken: sharedBotToken,
    },
  });
  assertError(reuseAttempt, 409, 'BOT_ALREADY_USED');
});
