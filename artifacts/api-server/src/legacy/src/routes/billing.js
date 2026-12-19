import express from 'express';
import { z } from 'zod';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { ApiError, asyncHandler, conflict, notFound } from '../lib/errors.js';
import { config, cryptoConfigured, paymentsConfigured, stripeConfigured } from '../config.js';
import { db, logActivity } from '../db.js';
import { getSettings } from '../settings.js';
import { getUsage } from '../services/usage.js';
import { limitsFor } from '../plans.js';
import { activateProForOrder, paymentView } from '../services/payments.js';
import { createOrder, fetchPayment, verifyPaymentSignature, verifyWebhookSignature } from '../services/razorpay.js';
import { createCheckoutSession, fetchCheckoutSession, verifyStripeWebhookSignature } from '../services/stripe.js';
import { createCryptoInvoice, fetchCryptoPayment, verifyCryptoIpnSignature } from '../services/crypto.js';
import { getUserById, publicUser } from '../services/auth.js';

export const billingRouter = express.Router();
billingRouter.use(requireAuth);

const ORDER_REUSE_MS = 30 * 60 * 1000;
const currentProPrice = (s) => s.proPriceUsd || s.proPriceInr || 30;

// Step 1: create (or reuse) a Razorpay order. The price comes from server settings, not from the browser.
billingRouter.post(
  '/order',
  requireVerified,
  asyncHandler(async (req, res) => {
    if (req.user.plan === 'pro') throw conflict('You already have Pro. Thank you for your support!', 'ALREADY_PRO');
    const s = getSettings();
    const price = currentProPrice(s);
    const amount = price * 100;
    const currency = s.currency || 'USD';

    let order = db
      .prepare("SELECT * FROM payments WHERE user_id = ? AND status = 'created' AND amount = ? AND created_at > ? ORDER BY id DESC LIMIT 1")
      .get(req.user.id, amount, Date.now() - ORDER_REUSE_MS);

    if (!order) {
      const created = await createOrder({
        amountPaise: amount,
        currency,
        receipt: 'pg_' + req.user.id + '_' + Date.now().toString(36),
        notes: { userId: String(req.user.id), plan: 'pro', period: 'year' },
      });
      db.prepare('INSERT INTO payments (user_id, user_email, razorpay_order_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(req.user.id, req.user.email, created.id, amount, currency, 'created', Date.now());
      order = db.prepare('SELECT * FROM payments WHERE razorpay_order_id = ?').get(created.id);
      logActivity(req.user.id, 'checkout_started', 'Order ' + created.id, req.ip);
    }

    res.status(201).json({
      ok: true,
      order: {
        keyId: config.razorpay.keyId,
        orderId: order.razorpay_order_id,
        amount: order.amount,
        currency: order.currency,
        name: 'PDF Genius AI',
        description: `Pro plan, $${price}/year`,
        prefill: { name: req.user.name, email: req.user.email },
      },
    });
  }),
);

// Step 2: after Razorpay Checkout succeeds, verify its signature before unlocking anything.
billingRouter.post(
  '/verify',
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        razorpay_order_id: z.string().min(5).max(80),
        razorpay_payment_id: z.string().min(5).max(80),
        razorpay_signature: z.string().min(20).max(200),
      })
      .parse(req.body);

    const order = db.prepare('SELECT * FROM payments WHERE razorpay_order_id = ? AND user_id = ?').get(body.razorpay_order_id, req.user.id);
    if (!order) throw notFound('That order was not found on your account.');

    if (!verifyPaymentSignature(body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature)) {
      logActivity(req.user.id, 'payment_verification_failed', 'Order ' + body.razorpay_order_id, req.ip);
      throw new ApiError(400, 'INVALID_SIGNATURE', 'We could not verify this payment. If money was deducted, it will be reviewed automatically and Pro will be activated, or contact support.');
    }

    // Confirm with Razorpay that the payment really is complete and matches this order and amount.
    const remote = await fetchPayment(body.razorpay_payment_id);
    if (remote) {
      if ((remote.orderId && remote.orderId !== body.razorpay_order_id) || (remote.amount != null && remote.amount !== order.amount)) {
        logActivity(req.user.id, 'payment_verification_failed', 'Payment does not match order ' + body.razorpay_order_id, req.ip);
        throw new ApiError(400, 'PAYMENT_MISMATCH', 'This payment does not match the order. Pro was not activated. Please contact support with your payment id.');
      }
      if (remote.status === 'authorized') {
        throw new ApiError(409, 'PAYMENT_PENDING', 'Your payment is authorised and waiting to be captured. Pro unlocks automatically as soon as it completes. Please do not pay again.');
      }
      if (remote.status !== 'captured') {
        throw new ApiError(409, 'PAYMENT_NOT_COMPLETED', 'This payment is not completed (status: ' + remote.status + '). Pro was not activated.');
      }
    }

    const result = activateProForOrder({
      orderId: body.razorpay_order_id,
      paymentId: body.razorpay_payment_id,
      via: 'checkout',
      expectedUserId: req.user.id,
      paidAmount: order.amount, // the order amount was fixed by the server and the signature proves this order was paid
    });
    if (!result.ok) {
      throw new ApiError(409, 'PAYMENT_NOT_APPLIED', 'This payment could not be applied to your account. Please contact support with your payment id.');
    }
    const user = getUserById(req.user.id);
    res.json({ ok: true, already: Boolean(result.already), user: publicUser(user), usage: getUsage(user), limits: limitsFor(user.plan) });
  }),
);

// ------------------------------------------------------------------ Stripe Integration
billingRouter.post(
  '/stripe/session',
  requireVerified,
  asyncHandler(async (req, res) => {
    if (req.user.plan === 'pro') throw conflict('You already have Pro. Thank you for your support!', 'ALREADY_PRO');
    const s = getSettings();
    const price = currentProPrice(s);
    const amountCents = price * 100;
    const successUrl = `${config.appUrl}/billing?stripe_session_id={CHECKOUT_SESSION_ID}&stripe_success=true`;
    const cancelUrl = `${config.appUrl}/billing?stripe_canceled=true`;

    const session = await createCheckoutSession({
      userId: req.user.id,
      userEmail: req.user.email,
      amountCents,
      successUrl,
      cancelUrl,
    });

    db.prepare('INSERT INTO payments (user_id, user_email, razorpay_order_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.user.id, req.user.email, session.id, amountCents, 'USD', 'created', Date.now());

    logActivity(req.user.id, 'checkout_started', 'Stripe checkout session ' + session.id, req.ip);

    res.status(201).json({ ok: true, url: session.url, sessionId: session.id });
  }),
);

billingRouter.post(
  '/stripe/verify',
  asyncHandler(async (req, res) => {
    const { sessionId } = z.object({ sessionId: z.string().min(5).max(200) }).parse(req.body);
    const session = await fetchCheckoutSession(sessionId);
    if (!session) throw notFound('That Stripe checkout session was not found.');

    if (session.payment_status !== 'paid') {
      throw new ApiError(409, 'PAYMENT_NOT_COMPLETED', 'This payment has not completed yet.');
    }

    const order = db.prepare('SELECT * FROM payments WHERE razorpay_order_id = ? AND user_id = ?').get(session.id, req.user.id);
    if (!order) throw notFound('Order record not found on your account.');

    if (session.currency && String(session.currency).toLowerCase() !== String(order.currency || 'USD').toLowerCase()) {
      logActivity(req.user.id, 'payment_verification_failed', 'Stripe currency mismatch for ' + session.id, req.ip);
      throw new ApiError(400, 'PAYMENT_MISMATCH', 'This payment currency does not match the order. Pro was not activated.');
    }

    const paidAmount = session.amount_total != null ? Number(session.amount_total) : null;
    const result = activateProForOrder({
      orderId: session.id,
      paymentId: String(session.payment_intent || session.id),
      via: 'stripe_checkout',
      expectedUserId: req.user.id,
      paidAmount,
    });

    if (!result.ok) {
      if (result.reason === 'payment_reused') throw conflict('That payment has already been credited.');
      if (result.reason === 'amount_mismatch' || result.reason === 'amount_missing') {
        logActivity(req.user.id, 'payment_verification_failed', 'Stripe amount mismatch for ' + session.id, req.ip);
        throw new ApiError(400, 'PAYMENT_MISMATCH', 'This payment amount does not match the order. Pro was not activated.');
      }
      throw new ApiError(400, 'ACTIVATION_FAILED', 'Could not activate Pro. Please contact support.');
    }

    const user = getUserById(req.user.id);
    res.json({ ok: true, already: Boolean(result.already), user: publicUser(user), usage: getUsage(user), limits: limitsFor(user.plan) });
  }),
);

// ------------------------------------------------------------------ Crypto Integration (NOWPayments)
billingRouter.post(
  '/crypto/invoice',
  requireVerified,
  asyncHandler(async (req, res) => {
    if (req.user.plan === 'pro') throw conflict('You already have Pro. Thank you for your support!', 'ALREADY_PRO');
    const s = getSettings();
    const price = currentProPrice(s);
    const amount = price * 100;
    const orderId = 'pg_crypto_' + req.user.id + '_' + Date.now().toString(36);
    const successUrl = `${config.appUrl}/billing?crypto_success=true`;
    const cancelUrl = `${config.appUrl}/billing`;

    const invoice = await createCryptoInvoice({
      userId: req.user.id,
      userEmail: req.user.email,
      amountUsd: price,
      orderId,
      successUrl,
      cancelUrl,
    });

    db.prepare('INSERT INTO payments (user_id, user_email, razorpay_order_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.user.id, req.user.email, orderId, amount, 'USD', 'created', Date.now());

    logActivity(req.user.id, 'checkout_started', 'Crypto invoice ' + invoice.id + ' (' + orderId + ')', req.ip);

    res.status(201).json({ ok: true, invoiceUrl: invoice.invoiceUrl, orderId });
  }),
);

// ------------------------------------------------------------------ Development Upgrade Simulation
billingRouter.post(
  '/dev-simulate',
  requireVerified,
  asyncHandler(async (req, res) => {
    if (config.isProd) throw new ApiError(403, 'FORBIDDEN', 'Dev simulation is only available in development mode.');
    const s = getSettings();
    const price = currentProPrice(s);
    const amount = price * 100;
    const orderId = 'dev_sim_' + req.user.id + '_' + Date.now().toString(36);

    db.prepare('INSERT INTO payments (user_id, user_email, razorpay_order_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.user.id, req.user.email, orderId, amount, 'USD', 'created', Date.now());

    activateProForOrder({
      orderId,
      paymentId: 'pay_' + orderId,
      via: 'dev_simulation',
      expectedUserId: req.user.id,
      paidAmount: amount,
    });

    const user = getUserById(req.user.id);
    res.json({ ok: true, user: publicUser(user), usage: getUsage(user), limits: limitsFor(user.plan) });
  }),
);

billingRouter.get('/payments', (req, res) => {
  const rows = db.prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50').all(req.user.id);
  res.json({ ok: true, items: rows.map(paymentView) });
});

// Razorpay server-to-server notification. Mounted with a raw body parser because the signature covers
// the exact bytes. This is the safety net for users who pay but close the tab before the callback runs.
export function razorpayWebhook(req, res) {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!paymentsConfigured() || !config.razorpay.webhookSecret) {
    return res.status(503).json({ ok: false, error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Webhook secret is not configured.' } });
  }
  if (!verifyWebhookSignature(raw, req.get('x-razorpay-signature'))) {
    return res.status(400).json({ ok: false, error: { code: 'INVALID_SIGNATURE', message: 'Invalid signature.' } });
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return res.status(400).json({ ok: false, error: { code: 'BAD_JSON', message: 'Invalid payload.' } });
  }

  const type = event?.event;
  if (type === 'payment.captured' || type === 'order.paid') {
    const payment = event.payload?.payment?.entity;
    const orderEntity = event.payload?.order?.entity;
    const orderId = payment?.order_id || orderEntity?.id;
    const paymentId = payment?.id;
    const amount = payment?.amount ?? orderEntity?.amount_paid;
    if (orderId && paymentId && amount != null) {
      const result = activateProForOrder({ orderId, paymentId, via: 'webhook', paidAmount: amount });
      if (!result.ok) console.warn('[billing] webhook ' + type + ' not applied for order ' + orderId + ': ' + result.reason);
    } else {
      console.warn('[billing] webhook ' + type + ' ignored: it did not include an order, a payment and an amount.');
    }
  }
  res.json({ ok: true });
}

export function stripeWebhook(req, res) {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!config.stripe.webhookSecret) {
    return res.status(503).json({ ok: false, error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Stripe webhook secret is not configured.' } });
  }
  if (!verifyStripeWebhookSignature(raw, req.get('stripe-signature'))) {
    return res.status(400).json({ ok: false, error: { code: 'INVALID_SIGNATURE', message: 'Invalid Stripe signature.' } });
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return res.status(400).json({ ok: false, error: { code: 'BAD_JSON', message: 'Invalid payload.' } });
  }

  if (event?.type === 'checkout.session.completed') {
    const session = event.data?.object;
    if (session?.id && session?.payment_status === 'paid') {
      const order = db.prepare('SELECT * FROM payments WHERE razorpay_order_id = ?').get(session.id);
      if (order) {
        const currencyMatches = !session.currency || String(session.currency).toLowerCase() === String(order.currency || 'USD').toLowerCase();
        const paidAmount = currencyMatches && session.amount_total != null ? Number(session.amount_total) : null;
        const result = activateProForOrder({
          orderId: session.id,
          paymentId: String(session.payment_intent || session.id),
          via: 'stripe_webhook',
          paidAmount,
        });
        if (!result.ok) console.warn('[billing] stripe webhook not applied for session ' + session.id + ': ' + result.reason);
      }
    }
  }
  res.json({ ok: true });
}

export async function cryptoWebhook(req, res) {
  if (!cryptoConfigured() || !config.crypto.ipnSecret) {
    return res.status(503).json({ ok: false, error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Crypto IPN webhook secret is not configured.' } });
  }

  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  let body = req.body;
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    try {
      body = JSON.parse(raw);
    } catch {
      return res.status(400).json({ ok: false, error: { code: 'BAD_JSON', message: 'Invalid payload.' } });
    }
  }
  if (!body || typeof body !== 'object' || !verifyCryptoIpnSignature(body, req.get('x-nowpayments-sig'))) {
    return res.status(400).json({ ok: false, error: { code: 'INVALID_SIGNATURE', message: 'Invalid IPN signature.' } });
  }

  const status = String(body.payment_status || '').toLowerCase();
  const orderId = typeof body.order_id === 'string' ? body.order_id : '';
  if (status === 'finished' && orderId) {
    const order = db.prepare('SELECT * FROM payments WHERE razorpay_order_id = ?').get(orderId);
    if (order) {
      if (body.pay_amount != null && body.actually_paid != null && Number(body.actually_paid) < Number(body.pay_amount)) {
        console.warn('[billing] crypto IPN underpaid for order ' + orderId);
        return res.json({ ok: true });
      }
      const currencyOk = !body.price_currency || String(body.price_currency).toLowerCase() === String(order.currency || 'USD').toLowerCase();
      let paidAmount = currencyOk && body.price_amount != null && Number.isFinite(Number(body.price_amount))
        ? Math.round(Number(body.price_amount) * 100)
        : null;

      if (body.payment_id) {
        const remote = await fetchCryptoPayment(body.payment_id);
        if (remote) {
          if (String(remote.payment_status || '').toLowerCase() !== 'finished' ||
              (remote.order_id && remote.order_id !== orderId) ||
              (remote.price_amount != null && Math.round(Number(remote.price_amount) * 100) !== order.amount)) {
            console.warn('[billing] crypto remote payment verification mismatch for order ' + orderId);
            return res.status(400).json({ ok: false, error: { code: 'PAYMENT_MISMATCH', message: 'Crypto payment verification failed.' } });
          }
          if (paidAmount == null && remote.price_amount != null) {
            paidAmount = Math.round(Number(remote.price_amount) * 100);
          }
        }
      }

      const result = activateProForOrder({
        orderId,
        paymentId: String(body.payment_id || body.invoice_id || orderId),
        via: 'crypto_ipn',
        paidAmount,
      });
      if (!result.ok) console.warn('[billing] crypto IPN not applied for order ' + orderId + ': ' + result.reason);
    }
  }
  return res.json({ ok: true });
}
