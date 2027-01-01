import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config } from '../config.js';
import { ApiError } from '../lib/errors.js';

const BASE_CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:', 'blob:', 'https://*.razorpay.com'],
  fontSrc: ["'self'", 'data:'],
  connectSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com', 'https://lumberjack.razorpay.com'],
  frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
  frameAncestors: ["'none'"],
};

function formatCsp(directives) {
  const toKebab = (key) => key.replace(/[A-Z]/g, (ch) => '-' + ch.toLowerCase());
  return Object.entries(directives)
    .map(([key, values]) => `${toKebab(key)} ${values.join(' ')}`)
    .join(';');
}

// Only used on public failover resolver HTML (/r/:slug) so the visitor's real
// browser can probe candidate mirror URLs directly from their own ISP.
export const PUBLIC_RESOLVER_CSP = formatCsp({
  ...BASE_CSP_DIRECTIVES,
  imgSrc: [...BASE_CSP_DIRECTIVES.imgSrc, 'http:', 'https:'],
  connectSrc: [...BASE_CSP_DIRECTIVES.connectSrc, 'http:', 'https:'],
});

export const securityHeaders = () =>
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: BASE_CSP_DIRECTIVES,
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: config.cookieSecure,
  });

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// CSRF defence in depth on top of SameSite=Lax cookies: every state changing request must carry a
// custom header (which browsers will not send cross-site without a CORS preflight) and, when the
// browser supplies an Origin, it must be our own.
export function csrfGuard(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  if (['/billing/webhook', '/billing/stripe/webhook', '/billing/crypto/webhook'].includes(req.path)) return next();

  if (req.get('x-requested-with') !== 'pdfgenius') {
    return next(new ApiError(403, 'CSRF', 'This request was blocked for your safety. Please reload the page and try again.'));
  }
  const origin = req.get('origin');
  if (origin) {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      /* invalid origin falls through to rejection */
    }
    const allowed = new Set([req.get('host'), new URL(config.appUrl).host]);
    for (const o of config.corsOrigins) {
      try {
        allowed.add(new URL(o).host);
      } catch {
        /* ignore malformed config */
      }
    }
    if (!allowed.has(host)) return next(new ApiError(403, 'CSRF', 'This request came from an untrusted origin.'));
  }
  next();
}

const skipInTests = () => config.isTest && !process.env.TEST_RATE_LIMITS;

function limiter({ windowMs, limit, message, keyByUser = false, skipSuccessfulRequests = false }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: skipInTests,
    skipSuccessfulRequests,
    ...(keyByUser ? { keyGenerator: (req) => 'user:' + (req.user?.id ?? 'anon'), validate: { keyGeneratorIpFallback: false } } : {}),
    handler: (req, res, next) => next(new ApiError(429, 'RATE_LIMITED', message)),
  });
}

export const apiLimiter = limiter({ windowMs: 15 * 60 * 1000, limit: 1000, message: 'Too many requests. Please slow down and try again in a few minutes.' });
export const loginLimiter = limiter({ windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, message: 'Too many failed sign-in attempts. Please wait 15 minutes and try again.' });
export const registerLimiter = limiter({ windowMs: 60 * 60 * 1000, limit: 10, message: 'Too many accounts created from this network. Please try again later.' });
export const toolLimiter = limiter({ windowMs: 60 * 1000, limit: 20, keyByUser: true, message: 'You are processing files very quickly. Please wait a moment and try again.' });
export const aiLimiter = limiter({ windowMs: 60 * 1000, limit: 15, keyByUser: true, message: 'You are sending AI requests very quickly. Please wait a moment and try again.' });
export const passwordLimiter = limiter({ windowMs: 15 * 60 * 1000, limit: 8, keyByUser: true, skipSuccessfulRequests: true, message: 'Too many incorrect password attempts. Please wait 15 minutes and try again.' });
export const emailLimiter = limiter({ windowMs: 60 * 60 * 1000, limit: 8, message: 'Too many email requests from this network. Please try again in an hour.' });
export const domainLookupLimiter = limiter({ windowMs: 60 * 1000, limit: 30, keyByUser: true, message: 'You are checking domains very quickly. Please wait a minute and try again.' });
export const rotationCheckLimiter = limiter({ windowMs: 60 * 1000, limit: 30, keyByUser: true, message: 'You are checking failover targets very quickly. Please wait a minute and try again.' });
export const regionalCheckLimiter = limiter({ windowMs: 60 * 1000, limit: 10, keyByUser: true, message: 'You are running regional checks very quickly. Please wait a minute and try again.' });
export const entryVerificationLimiter = limiter({ windowMs: 60 * 1000, limit: 10, keyByUser: true, message: 'You are verifying entry domains very quickly. Please wait a minute and try again.' });
export const rotationResolveLimiter = limiter({ windowMs: 60 * 1000, limit: 300, message: 'This failover link is receiving too many requests. Please try again shortly.' });
export const tokenLimiter =limiter({ windowMs: 60 * 60 * 1000, limit: 30, message: 'Too many attempts. Please try again later.' });
