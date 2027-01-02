import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

let runtimeSettingsFn = null;
export function registerRuntimeSettings(fn) {
  runtimeSettingsFn = fn;
}
export function getRuntimeSettings() {
  try {
    return runtimeSettingsFn ? runtimeSettingsFn() : {};
  } catch {
    return {};
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_DIR = fs.existsSync(path.resolve(here, '../src/legacy'))
  ? path.resolve(here, '../src/legacy')
  : path.resolve(here, '..');
export const ROOT_DIR = SERVER_DIR;

// Values already present in the real environment always win over .env.
dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function int(name, fallback) {
  const v = Number.parseInt(env[name] ?? '', 10);
  return Number.isFinite(v) ? v : fallback;
}

function bool(name, fallback) {
  if (env[name] === undefined || env[name] === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(env[name]).toLowerCase());
}

// Values copied from documentation or examples must never be accepted as real secrets.
export const looksLikePlaceholder = (value) => /change[-_ ]?me|changethis|replace[-_ ]?me|your[-_ ]?(secret|password|key)|placeholder|example|password123|secret123/i.test(String(value));

const dataDirForSecret = path.resolve(ROOT_DIR, env.DATA_DIR || 'data');

let jwtSecret = env.JWT_SECRET || env.SESSION_SECRET || '';
const secretOk = jwtSecret.length >= 32 && !looksLikePlaceholder(jwtSecret);
if (!secretOk) {
  if (isProd) {
    throw new Error('JWT_SECRET must be a random string of at least 32 characters in production, and not an example value. See .env.example for a command that generates one.');
  }
  if (env.NODE_ENV === 'test') {
    jwtSecret = crypto.randomBytes(48).toString('hex');
  } else {
    // Development: generate a secret once and keep it, so restarts do not sign everyone out.
    const file = path.join(dataDirForSecret, '.dev-jwt-secret');
    try {
      jwtSecret = fs.readFileSync(file, 'utf8').trim();
    } catch {
      jwtSecret = '';
    }
    if (jwtSecret.length < 32) {
      jwtSecret = crypto.randomBytes(48).toString('hex');
      try {
        fs.mkdirSync(dataDirForSecret, { recursive: true });
        fs.writeFileSync(file, jwtSecret, { mode: 0o600 });
      } catch {
        console.warn('[config] Could not save a development JWT secret, so logins reset when the server restarts.');
      }
    }
    if (env.JWT_SECRET) console.warn('[config] JWT_SECRET looks like an example value, so a generated development secret is used instead.');
  }
}

// ---- Email -------------------------------------------------------------------------------------
// smtp    sends real email (set SMTP_URL or SMTP_HOST)
// log     development only: prints each email to the console instead of sending it
// memory  tests: keeps emails in memory
// none    no email at all (production without SMTP): verification and password reset are unavailable
const smtpConfigured = Boolean(env.SMTP_URL || env.SMTP_HOST);
const mailTransport = env.MAIL_TRANSPORT
  || (smtpConfigured ? 'smtp' : env.NODE_ENV === 'test' ? 'memory' : isProd ? 'none' : 'log');
const smtpPort = int('SMTP_PORT', 587);
const requireVerification = env.REQUIRE_EMAIL_VERIFICATION === undefined || env.REQUIRE_EMAIL_VERIFICATION === ''
  ? mailTransport === 'smtp'
  : bool('REQUIRE_EMAIL_VERIFICATION', false);
if (requireVerification && mailTransport === 'none') {
  throw new Error('REQUIRE_EMAIL_VERIFICATION needs email to be set up. Configure SMTP_HOST (or SMTP_URL) first.');
}

const dataDir = path.resolve(ROOT_DIR, env.DATA_DIR || 'data');

export const config = {
  env: env.NODE_ENV || 'development',
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: int('PORT', 5000),
  appUrl: (env.APP_URL || `http://localhost:${int('PORT', 5000)}`).replace(/\/+$/, ''),
  corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: env.TRUST_PROXY !== undefined ? (Number.isNaN(Number(env.TRUST_PROXY)) ? env.TRUST_PROXY : Number(env.TRUST_PROXY)) : 1,

  dataDir,
  dbPath: path.join(dataDir, 'app.db'),
  tmpDir: path.join(dataDir, 'tmp'),
  outputDir: path.join(dataDir, 'outputs'),
  clientDist: (() => {
    if (env.CLIENT_DIST) return path.resolve(ROOT_DIR, env.CLIENT_DIST);
    const candidates = [
      path.resolve(ROOT_DIR, '../../../pdf-genius/dist/public'),
      path.resolve(ROOT_DIR, '../../pdf-genius/dist/public'),
      path.resolve(ROOT_DIR, '../pdf-genius/dist/public'),
      path.resolve(ROOT_DIR, 'client/dist'),
    ];
    for (const cand of candidates) {
      if (fs.existsSync(path.join(cand, 'index.html'))) return cand;
    }
    return path.resolve(ROOT_DIR, 'client/dist');
  })(),

  jwtSecret,
  jwtExpiresDays: int('JWT_EXPIRES_DAYS', 7),
  cookieSecure: bool('COOKIE_SECURE', isProd && /^https:/i.test(env.APP_URL || '')),
  bcryptRounds: int('BCRYPT_ROUNDS', env.NODE_ENV === 'test' ? 4 : 12),

  admin: {
    email: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
    password: env.ADMIN_PASSWORD || '',
    name: env.ADMIN_NAME || 'Administrator',
  },

  mail: {
    transport: mailTransport,
    from: env.MAIL_FROM || 'PDF Genius AI <no-reply@localhost>',
    requireVerification,
    smtp: {
      url: env.SMTP_URL || '',
      host: env.SMTP_HOST || '',
      port: smtpPort,
      user: env.SMTP_USER || '',
      pass: env.SMTP_PASS || '',
      secure: env.SMTP_SECURE === undefined || env.SMTP_SECURE === '' ? smtpPort === 465 : bool('SMTP_SECURE', false),
    },
  },

  gemini: {
    get apiKey() { return getRuntimeSettings().geminiApiKey || env.GEMINI_API_KEY || ''; },
    model: env.GEMINI_MODEL || 'gemini-2.5-flash',
    apiBase: (env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, ''),
    timeoutMs: int('GEMINI_TIMEOUT_MS', 90000),
  },

  razorpay: {
    keyId: env.RAZORPAY_KEY_ID || '',
    keySecret: env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || '',
    apiBase: (env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1').replace(/\/+$/, ''),
  },

  stripe: {
    get secretKey() { return getRuntimeSettings().stripeSecretKey || env.STRIPE_SECRET_KEY || ''; },
    get publishableKey() { return getRuntimeSettings().stripePublishableKey || env.STRIPE_PUBLISHABLE_KEY || ''; },
    get webhookSecret() { return getRuntimeSettings().stripeWebhookSecret || env.STRIPE_WEBHOOK_SECRET || ''; },
    apiBase: (env.STRIPE_API_BASE || 'https://api.stripe.com/v1').replace(/\/+$/, ''),
  },

  crypto: {
    get apiKey() { return getRuntimeSettings().nowpaymentsApiKey || env.NOWPAYMENTS_API_KEY || ''; },
    get ipnSecret() { return getRuntimeSettings().nowpaymentsIpnSecret || env.NOWPAYMENTS_IPN_SECRET || ''; },
    get sandbox() {
      const s = getRuntimeSettings();
      if (typeof s.nowpaymentsSandbox === 'boolean') return s.nowpaymentsSandbox;
      return bool('NOWPAYMENTS_SANDBOX', false);
    },
  },

  pdfWorkers: int('PDF_WORKERS', 0),
  jobTimeoutMs: int('JOB_TIMEOUT_MS', 180000),

  // Domain monitor: registry (RDAP) lookups and Telegram alerts. The base URLs only change in tests.
  domains: {
    monitorEnabled: bool('DOMAIN_MONITOR', env.NODE_ENV !== 'test'),
    rdapBootstrapUrl: env.RDAP_BOOTSTRAP_URL || 'https://data.iana.org/rdap/dns.json',
    rdapFallbackBase: (env.RDAP_FALLBACK_BASE || 'https://rdap.org').replace(/\/+$/, ''),
    // Built-in registry servers for endings missing from IANA's list. Off in tests so no test reaches the internet.
    rdapExtraServers: bool('RDAP_EXTRA_SERVERS', env.NODE_ENV !== 'test'),
    telegramApiBase: (env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, ''),
    lookupTimeoutMs: int('RDAP_TIMEOUT_MS', 10000),
    lookupDelayMs: int('RDAP_DELAY_MS', env.NODE_ENV === 'test' ? 0 : 400),
    lookupsPerRun: int('RDAP_LOOKUPS_PER_RUN', 200),
    trustpositifRelayUrl: (env.TRUSTPOSITIF_RELAY_URL || '').trim().replace(/\/+$/, ''),
    trustpositifRelayToken: (env.TRUSTPOSITIF_RELAY_TOKEN || '').trim(),
  },
};

export const stripeConfigured = () => Boolean(config.stripe.secretKey);
export const cryptoConfigured = () => Boolean(config.crypto.apiKey);
export const paymentsConfigured = () => Boolean(stripeConfigured() || cryptoConfigured() || (config.razorpay.keyId && config.razorpay.keySecret));
export const aiConfigured = () => Boolean(config.gemini.apiKey);
export const emailEnabled = () => config.mail.transport !== 'none';
