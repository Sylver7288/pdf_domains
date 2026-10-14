import express from 'express';
import { aiConfigured, config, emailEnabled, paymentsConfigured } from '../config.js';
import { getSettings } from '../settings.js';
import { planCatalog } from '../plans.js';

export const publicRouter = express.Router();

// Everything here is safe to show to anyone. Secrets never appear in this payload.
publicRouter.get('/config', (req, res) => {
  const s = getSettings();
  res.json({
    ok: true,
    app: { name: 'PDF Genius AI' },
    plans: planCatalog(),
    pro: { priceInr: s.proPriceInr, currency: 'INR', oneTime: true },
    features: {
      ai: aiConfigured(),
      payments: paymentsConfigured(),
      email: emailEnabled(),
      emailVerificationRequired: config.mail.requireVerification,
    },
    registrationOpen: s.registrationOpen,
    maintenance: s.maintenanceMode,
    announcement: s.announcement,
    supportEmail: s.supportEmail,
    retentionDays: s.retentionDays,
    environment: config.isProd ? 'production' : 'development',
  });
});

publicRouter.get('/health', (req, res) => {
  res.json({ ok: true, status: 'up', time: new Date().toISOString() });
});
