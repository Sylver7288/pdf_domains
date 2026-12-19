import { getSettings } from './settings.js';
import { MB } from './lib/util.js';

export const hasFailoverAccess = (user) => Boolean(user && (user.role === 'admin' || user.plan === 'pro'));

// The single source of truth for what each plan can do. A value of -1 means unlimited.
export function limitsFor(plan) {
  const s = getSettings();
  if (plan === 'pro') {
    return {
      plan: 'pro',
      pdfOps: -1,
      aiQueries: -1,
      aiDailyQueries: s.proAiDailyLimit, // fair-use cap, 0 = unlimited
      maxFileBytes: s.proMaxFileMb * MB,
      maxFiles: 20,
      maxImagePages: 100,
      maxImageDpi: 300,
      compressLevels: ['low', 'medium', 'high'],
      protectPermissions: true,
      tiledWatermark: true,
      aiMaxChars: 400000,
      maxDocuments: 100,
      concurrentJobs: 2,
      maxOutputBytes: 400 * MB,
      maxTotalInputBytes: 200 * MB,
      storageQuotaBytes: 2048 * MB,
      maxImagePixels: 40_000_000,
      maxDomains: s.proMaxDomains,
      maxFailoverGroups: 10,
      maxFailoverTargets: 20,
      failoverCheckIntervalMinutes: 5,
    };
  }
  return {
    plan: 'free',
    pdfOps: s.freePdfOps,
    aiQueries: s.freeAiQueries,
    aiDailyQueries: 0,
    maxFileBytes: s.freeMaxFileMb * MB,
    maxFiles: 5,
    maxImagePages: 10,
    maxImageDpi: 150,
    compressLevels: ['low', 'medium'],
    protectPermissions: false,
    tiledWatermark: false,
    aiMaxChars: 60000,
    maxDocuments: 5,
    concurrentJobs: 1,
    maxOutputBytes: 100 * MB,
    maxTotalInputBytes: 200 * MB,
    storageQuotaBytes: 300 * MB,
    maxImagePixels: 40_000_000,
    maxDomains: s.freeMaxDomains,
    maxFailoverGroups: 0,
    maxFailoverTargets: 0,
    failoverCheckIntervalMinutes: 15,
  };
}

// The feature lines built from the current limits. The pricing editor starts from these.
export function automaticFeatures() {
  const s = getSettings();
  const free = limitsFor('free');
  const pro = limitsFor('pro');
  return {
    free: [
      `${free.pdfOps} PDF operations in total`,
      `${free.aiQueries} AI queries in total`,
      `Files up to ${s.freeMaxFileMb} MB`,
      `Merge up to ${free.maxFiles} files at once`,
      `PDF to image up to ${free.maxImagePages} pages at ${free.maxImageDpi} DPI`,
      'AES-256 password protection',
      'AI reads the first 60,000 characters of a document',
      ...(free.maxDomains ? [`Domain expiry alerts for up to ${free.maxDomains} domains`] : []),
    ],
    pro: [
      'Unlimited PDF operations',
      pro.aiDailyQueries ? `Up to ${pro.aiDailyQueries} AI queries every day` : 'Unlimited AI queries',
      `Files up to ${s.proMaxFileMb} MB`,
      `Merge up to ${pro.maxFiles} files at once`,
      `PDF to image up to ${pro.maxImagePages} pages at ${pro.maxImageDpi} DPI`,
      'Maximum compression level',
      'Owner password with print, copy and edit permissions',
      'Tiled watermark across the page',
      'AI reads up to 400,000 characters of a document',
      ...(pro.maxDomains ? [`Domain expiry alerts for up to ${pro.maxDomains} domains`] : []),
      `Domain failover for up to ${pro.maxFailoverGroups} groups with up to ${pro.maxFailoverTargets} targets per group`,
      'Yearly payment, cancel anytime',
    ],
  };
}

// Plans as shown on the pricing page and inside the app. Wording set in the pricing editor wins
// over the automatic feature lines.
export function planCatalog() {
  const s = getSettings();
  const auto = automaticFeatures();
  const proPrice = s.proPriceUsd || s.proPriceInr || 30;
  const rawCompare = s.proComparePriceUsd || s.proComparePriceInr || 0;
  const proComparePrice = rawCompare > proPrice ? rawCompare : null;
  return {
    free: {
      id: 'free',
      name: 'Free',
      price: 0,
      currency: 'USD',
      priceInr: 0,
      tagline: s.freeTagline,
      priceNote: s.freePriceNote,
      limits: limitsFor('free'),
      features: s.freeFeatures.length ? s.freeFeatures : auto.free,
      customFeatures: s.freeFeatures.length > 0,
    },
    pro: {
      id: 'pro',
      name: 'Pro',
      price: proPrice,
      priceUsd: proPrice,
      priceInr: proPrice,
      comparePrice: proComparePrice,
      comparePriceUsd: proComparePrice,
      comparePriceInr: proComparePrice,
      currency: s.currency || 'USD',
      billingPeriod: s.billingPeriod || 'year',
      tagline: s.proTagline,
      priceNote: s.proPriceNote || '/ year',
      ribbon: s.proRibbon,
      limits: limitsFor('pro'),
      features: s.proFeatures.length ? s.proFeatures : auto.pro,
      customFeatures: s.proFeatures.length > 0,
    },
  };
}
