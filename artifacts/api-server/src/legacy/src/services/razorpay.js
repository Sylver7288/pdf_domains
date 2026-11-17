import crypto from 'node:crypto';
import { config, paymentsConfigured } from '../config.js';
import { ApiError } from '../lib/errors.js';

const timingSafeHexEqual = (a, b) => {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const hmacHex = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

// Creates an order on Razorpay. The amount is decided here on the server, never by the browser.
export async function createOrder({ amountPaise, currency = 'USD', receipt, notes }) {
  if (!paymentsConfigured()) {
    throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'Online payments are not set up on this server yet. Please contact support.');
  }
  const auth = Buffer.from(config.razorpay.keyId + ':' + config.razorpay.keySecret).toString('base64');
  let res;
  try {
    res = await fetch(config.razorpay.apiBase + '/orders', {
      method: 'POST',
      headers: { authorization: 'Basic ' + auth, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: amountPaise, currency, receipt, notes }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    console.error('[razorpay] network error:', e?.message);
    throw new ApiError(502, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Could not reach the payment gateway. Please try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.id) {
    console.error('[razorpay] order creation failed (' + res.status + '):', data?.error?.description || '');
    throw new ApiError(502, 'PAYMENT_GATEWAY_ERROR', 'The payment gateway rejected the request. Please try again.');
  }
  return data;
}

// The checkout callback is trusted only if Razorpay's signature over "order_id|payment_id" is valid.
export function verifyPaymentSignature(orderId, paymentId, signature) {
  if (!config.razorpay.keySecret) return false;
  return timingSafeHexEqual(hmacHex(config.razorpay.keySecret, orderId + '|' + paymentId), signature);
}

// Webhooks are signed over the exact raw request body with the webhook secret.
export function verifyWebhookSignature(rawBody, signature) {
  if (!config.razorpay.webhookSecret) return false;
  return timingSafeHexEqual(hmacHex(config.razorpay.webhookSecret, rawBody), signature);
}

// Asks Razorpay for the real state of a payment: defence in depth on top of the signature, because
// a payment can be authorised without being captured. Returns null when Razorpay cannot be reached
// or does not know the payment, so a temporary outage never blocks a signature-verified buyer.
export async function fetchPayment(paymentId) {
  if (!paymentsConfigured()) return null;
  const auth = Buffer.from(config.razorpay.keyId + ':' + config.razorpay.keySecret).toString('base64');
  try {
    const res = await fetch(config.razorpay.apiBase + '/payments/' + encodeURIComponent(paymentId), {
      headers: { authorization: 'Basic ' + auth },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.id) return null;
    return { status: data.status, orderId: data.order_id, amount: data.amount, currency: data.currency };
  } catch (e) {
    console.warn('[razorpay] could not look up payment:', e?.message);
    return null;
  }
}
