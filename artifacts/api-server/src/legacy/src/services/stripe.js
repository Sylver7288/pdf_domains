import crypto from 'node:crypto';
import { config, stripeConfigured } from '../config.js';
import { ApiError } from '../lib/errors.js';

const timingSafeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export async function createCheckoutSession({ userId, userEmail, amountCents = 3000, successUrl, cancelUrl }) {
  if (!stripeConfigured()) {
    throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'Stripe payments are not configured on this server yet.');
  }

  const params = new URLSearchParams();
  params.append('mode', 'payment');
  params.append('success_url', successUrl);
  params.append('cancel_url', cancelUrl);
  if (userEmail) params.append('customer_email', userEmail);
  params.append('client_reference_id', String(userId));
  params.append('payment_method_types[0]', 'card');
  params.append('line_items[0][price_data][currency]', 'usd');
  params.append('line_items[0][price_data][product_data][name]', 'PDF Genius AI - Pro (1 Year)');
  params.append('line_items[0][price_data][product_data][description]', 'Unlimited PDF operations and AI queries for 1 year');
  params.append('line_items[0][price_data][unit_amount]', String(amountCents));
  params.append('line_items[0][quantity]', '1');
  params.append('metadata[userId]', String(userId));
  params.append('metadata[plan]', 'pro');

  let res;
  try {
    res = await fetch(`${config.stripe.apiBase}/checkout/sessions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.stripe.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    console.error('[stripe] network error:', e?.message);
    throw new ApiError(502, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Could not reach Stripe. Please try again.');
  }

  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.id) {
    console.error('[stripe] checkout session creation failed (' + res.status + '):', data?.error?.message || '');
    throw new ApiError(502, 'PAYMENT_GATEWAY_ERROR', data?.error?.message || 'Stripe rejected the checkout session request.');
  }
  return data;
}

export async function fetchCheckoutSession(sessionId) {
  if (!stripeConfigured()) return null;
  try {
    const res = await fetch(`${config.stripe.apiBase}/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: {
        authorization: `Bearer ${config.stripe.secretKey}`,
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export function verifyStripeWebhookSignature(rawBody, signatureHeader) {
  if (!config.stripe.webhookSecret || !signatureHeader) return false;
  try {
    const parts = String(signatureHeader).split(',');
    let timestamp = null;
    const signatures = [];
    for (const part of parts) {
      const [k, v] = part.split('=');
      if (k === 't') timestamp = v;
      if (k === 'v1') signatures.push(v);
    }
    if (!timestamp || signatures.length === 0) return false;
    // Check timestamp tolerance (5 minutes)
    const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
    if (ageSeconds > 300) return false;

    const payload = `${timestamp}.${rawBody}`;
    const expected = crypto.createHmac('sha256', config.stripe.webhookSecret).update(payload).digest('hex');
    return signatures.some((sig) => timingSafeEqual(sig, expected));
  } catch {
    return false;
  }
}

