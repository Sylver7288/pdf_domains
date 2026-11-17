import crypto from 'node:crypto';
import { config, cryptoConfigured } from '../config.js';
import { ApiError } from '../lib/errors.js';

const timingSafeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const getNowPaymentsBase = () =>
  config.crypto.sandbox ? 'https://api-sandbox.nowpayments.io/v1' : 'https://api.nowpayments.io/v1';

export async function createCryptoInvoice({ userId, userEmail, amountUsd = 30, orderId, successUrl, cancelUrl }) {
  if (!cryptoConfigured()) {
    throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'Crypto payments are not configured on this server yet.');
  }

  const payload = {
    price_amount: amountUsd,
    price_currency: 'usd',
    order_id: orderId,
    order_description: 'PDF Genius AI - Pro (1 Year)',
    ipn_callback_url: `${config.appUrl}/api/billing/crypto/webhook`,
    success_url: successUrl,
    cancel_url: cancelUrl,
  };

  let res;
  try {
    res = await fetch(`${getNowPaymentsBase()}/invoice`, {
      method: 'POST',
      headers: {
        'x-api-key': config.crypto.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    console.error('[nowpayments] network error:', e?.message);
    throw new ApiError(502, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Could not reach the crypto payment gateway. Please try again.');
  }

  const data = await res.json().catch(() => null);
  if (!res.ok || (!data?.invoice_url && !data?.id)) {
    console.error('[nowpayments] invoice creation failed (' + res.status + '):', data?.message || data?.error || '');
    throw new ApiError(502, 'PAYMENT_GATEWAY_ERROR', data?.message || 'Crypto gateway rejected the invoice request.');
  }

  return {
    id: String(data.id),
    orderId: data.order_id || orderId,
    invoiceUrl: data.invoice_url,
    amount: data.price_amount,
    currency: data.price_currency,
  };
}

export async function fetchCryptoPayment(paymentId) {
  if (!cryptoConfigured()) return null;
  try {
    const res = await fetch(`${getNowPaymentsBase()}/payment/${encodeURIComponent(paymentId)}`, {
      headers: { 'x-api-key': config.crypto.apiKey },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// NOWPayments IPN signature verification using HMAC-SHA512 of sorted JSON string
export function verifyCryptoIpnSignature(body, signatureHeader) {
  if (!config.crypto.ipnSecret || !signatureHeader) return false;
  try {
    function sortObject(obj) {
      if (typeof obj !== 'object' || obj === null) return obj;
      return Object.keys(obj)
        .sort()
        .reduce((result, key) => {
          result[key] = typeof obj[key] === 'object' && obj[key] !== null ? sortObject(obj[key]) : obj[key];
          return result;
        }, {});
    }
    const sorted = JSON.stringify(sortObject(body));
    const expected = crypto.createHmac('sha512', config.crypto.ipnSecret).update(sorted).digest('hex');
    return timingSafeEqual(signatureHeader, expected);
  } catch {
    return false;
  }
}

