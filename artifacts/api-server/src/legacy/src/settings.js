import { z } from 'zod';
import { db } from './db.js';
import { registerRuntimeSettings } from './config.js';

// Platform settings the administrator can change at runtime.
export const SETTINGS_DEFAULTS = {
  freePdfOps: 3,
  freeAiQueries: 5,
  proPriceInr: 30,
  proPriceUsd: 30,
  currency: 'USD',
  billingPeriod: 'year',
  proAiDailyLimit: 200,
  freeMaxFileMb: 10,
  proMaxFileMb: 50,
  retentionDays: 7,
  registrationOpen: true,
  maintenanceMode: false,
  announcement: '',
  supportEmail: 'support@pdfgenius.ai',
  geminiModel: '',
  freeMaxDomains: 10,
  proMaxDomains: 500,
  // Payment gateways & API keys (can be configured in admin panel or via .env)
  stripeSecretKey: '',
  stripePublishableKey: '',
  stripeWebhookSecret: '',
  nowpaymentsApiKey: '',
  nowpaymentsIpnSecret: '',
  nowpaymentsSandbox: false,
  geminiApiKey: '',
  // What the price cards say. An empty feature list means "build it from the plan limits".
  proComparePriceInr: 0,
  proComparePriceUsd: 0,
  freeTagline: 'Everything you need to try it out.',
  proTagline: 'For everyday work with no limits to worry about.',
  freePriceNote: 'forever',
  proPriceNote: '/ year',
  proRibbon: 'Best value',
  freeFeatures: [],
  proFeatures: [],
};

const featureList = z.array(z.string().trim().max(120, 'Each feature line can be up to 120 characters'))
  .max(20, 'A plan can list up to 20 features')
  .transform((lines) => lines.filter(Boolean));

export const settingsSchema = z.object({
  freePdfOps: z.number().int().min(0).max(1000),
  freeAiQueries: z.number().int().min(0).max(1000),
  proPriceInr: z.number().int().min(1).max(100000),
  proPriceUsd: z.number().int().min(1).max(100000).optional(),
  currency: z.string().default('USD').optional(),
  billingPeriod: z.string().default('year').optional(),
  proAiDailyLimit: z.number().int().min(0).max(100000),
  freeMaxFileMb: z.number().int().min(1).max(200),
  proMaxFileMb: z.number().int().min(1).max(200),
  retentionDays: z.number().int().min(1).max(90),
  registrationOpen: z.boolean(),
  maintenanceMode: z.boolean(),
  announcement: z.string().trim().max(300),
  supportEmail: z.string().trim().email().max(120),
  geminiModel: z.string().trim().max(80).regex(/^[a-zA-Z0-9._-]*$/, 'Model name may only contain letters, numbers, dots, dashes and underscores'),
  freeMaxDomains: z.number().int().min(0).max(10000),
  proMaxDomains: z.number().int().min(0).max(10000),
  stripeSecretKey: z.string().trim().default('').optional(),
  stripePublishableKey: z.string().trim().default('').optional(),
  stripeWebhookSecret: z.string().trim().default('').optional(),
  nowpaymentsApiKey: z.string().trim().default('').optional(),
  nowpaymentsIpnSecret: z.string().trim().default('').optional(),
  nowpaymentsSandbox: z.boolean().default(false).optional(),
  geminiApiKey: z.string().trim().default('').optional(),
  proComparePriceInr: z.number().int().min(0).max(1000000),
  proComparePriceUsd: z.number().int().min(0).max(1000000).optional(),
  freeTagline: z.string().trim().max(120),
  proTagline: z.string().trim().max(120),
  freePriceNote: z.string().trim().max(40),
  proPriceNote: z.string().trim().max(40),
  proRibbon: z.string().trim().max(30),
  freeFeatures: featureList,
  proFeatures: featureList,
});

// Rules that compare two settings, checked whenever settings are saved.
const savedSettingsSchema = settingsSchema.superRefine((s, ctx) => {
  if (s.proComparePriceInr && s.proComparePriceInr <= s.proPriceInr) {
    ctx.addIssue({
      code: 'custom',
      path: ['proComparePriceInr'],
      message: 'The "was" price must be higher than the Pro price. Use 0 to hide it.',
    });
  }
});

let cache = null;

function load() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const merged = { ...SETTINGS_DEFAULTS };
  for (const { key, value } of rows) {
    if (!(key in SETTINGS_DEFAULTS)) continue;
    try {
      merged[key] = JSON.parse(value);
    } catch {
      // keep the default
    }
  }
  const parsed = settingsSchema.safeParse(merged);
  cache = parsed.success ? parsed.data : { ...SETTINGS_DEFAULTS };
  return cache;
}

export function getSettings() {
  return cache ?? load();
}

export function updateSettings(patch) {
  const next = savedSettingsSchema.parse({ ...getSettings(), ...patch });
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => {
    for (const [k, v] of Object.entries(next)) upsert.run(k, JSON.stringify(v));
  })();
  cache = next;
  return next;
}

export const geminiModel = () => getSettings().geminiModel || process.env.GEMINI_MODEL || 'gemini-2.5-flash';

export const getStripeSecretKey = () => getSettings().stripeSecretKey || process.env.STRIPE_SECRET_KEY || '';
export const getStripePublishableKey = () => getSettings().stripePublishableKey || process.env.STRIPE_PUBLISHABLE_KEY || '';
export const getStripeWebhookSecret = () => getSettings().stripeWebhookSecret || process.env.STRIPE_WEBHOOK_SECRET || '';

export const getNowPaymentsApiKey = () => getSettings().nowpaymentsApiKey || process.env.NOWPAYMENTS_API_KEY || '';
export const getNowPaymentsIpnSecret = () => getSettings().nowpaymentsIpnSecret || process.env.NOWPAYMENTS_IPN_SECRET || '';
export const getNowPaymentsSandbox = () => {
  const s = getSettings();
  if (typeof s.nowpaymentsSandbox === 'boolean') return s.nowpaymentsSandbox;
  return ['1', 'true', 'yes', 'on'].includes(String(process.env.NOWPAYMENTS_SANDBOX || '').toLowerCase());
};

export const getGeminiApiKey = () => getSettings().geminiApiKey || process.env.GEMINI_API_KEY || '';

registerRuntimeSettings(getSettings);
