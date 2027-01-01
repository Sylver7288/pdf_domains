import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { securityHeaders, PUBLIC_RESOLVER_CSP, csrfGuard, apiLimiter, rotationResolveLimiter } from './middleware/security.js';
import { attachUser } from './middleware/auth.js';
import { asyncHandler } from './lib/errors.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { publicRouter } from './routes/public.js';
import { authRouter } from './routes/auth.js';
import { meRouter } from './routes/me.js';
import { toolsRouter } from './routes/tools.js';
import { documentsRouter } from './routes/documents.js';
import { aiRouter } from './routes/ai.js';
import { historyRouter } from './routes/history.js';
import { filesRouter } from './routes/files.js';
import { billingRouter, cryptoWebhook, razorpayWebhook, stripeWebhook } from './routes/billing.js';
import { adminRouter } from './routes/admin.js';
import { domainsRouter } from './routes/domains.js';
import { rotationsRouter } from './routes/rotations.js';
import { regionalChecksRouter } from './routes/regionalChecks.js';
import { failoverExtrasRouter } from './routes/failoverExtras.js';
import { recordVisitorBeacon } from './services/fallbackAndTelemetry.js';
import { handleTelegramWebhookUpdate, verifyWebhookSecret } from './services/telegramReports.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use(securityHeaders());
  app.get('/api/healthz', (req, res) => res.json({ status: 'ok' }));

  // The webhook signature covers the raw bytes, so it is registered before the JSON parser.
  app.post('/api/billing/webhook', express.raw({ type: 'application/json', limit: '1mb' }), razorpayWebhook);
  app.post('/api/billing/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), stripeWebhook);
  app.post('/api/billing/crypto/webhook', express.raw({ type: 'application/json', limit: '1mb' }), asyncHandler(cryptoWebhook));

  app.use(express.json({ limit: '100kb' }));
  app.use(express.text({ type: 'text/plain', limit: '8kb' }));
  app.use(cookieParser());

  // Public visitor beacon endpoint (navigator.sendBeacon cannot attach CSRF headers).
  app.post('/api/r/:slug/beacon', rotationResolveLimiter, (req, res) => {
    const slug = String(req.params.slug || '');
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(slug)) return res.status(400).end();
    let payload = req.body;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { payload = null; }
    }
    if (!payload || typeof payload !== 'object') return res.status(400).end();
    recordVisitorBeacon(slug, payload);
    res.status(204).end();
  });

  // Instant Telegram webhook receiver (authenticated by X-Telegram-Bot-Api-Secret-Token, before CSRF guard).
  app.post('/api/telegram-reports/webhook/:userId', (req, res) => {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) return res.status(403).json({ ok: false });
    if (!verifyWebhookSecret(userId, req.get('x-telegram-bot-api-secret-token'))) {
      return res.status(403).json({ ok: false });
    }
    res.status(200).json({ ok: true });
    const update = req.body;
    setImmediate(() => {
      void handleTelegramWebhookUpdate(userId, update).catch(() => {});
    });
  });

  const api = express.Router();
  api.use(csrfGuard);
  api.use(attachUser);
  api.use(apiLimiter);
  api.use(publicRouter);
  api.use('/auth', authRouter);
  api.use('/me', meRouter);
  api.use('/tools', toolsRouter);
  api.use('/documents', documentsRouter);
  api.use('/ai', aiRouter);
  api.use('/history', historyRouter);
  api.use('/files', filesRouter);
  api.use('/billing', billingRouter);
  api.use('/domains', domainsRouter);
  api.use('/regional-checks', regionalChecksRouter);
  api.use('/failover-extras', failoverExtrasRouter);
  api.use(rotationsRouter);
  api.use('/admin', adminRouter);
  api.use(notFoundHandler);
  app.use('/api', api);

  // In production the built React app is served by this same server (same origin, so cookies just work).
  const indexFile = path.join(config.clientDist, 'index.html');
  if (fs.existsSync(indexFile)) {
    app.use(
      express.static(config.clientDist, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.includes(path.sep + 'assets' + path.sep)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (/^\/r\/[^/]+(?:\/.*)?$/.test(req.path)) {
        res.setHeader('Content-Security-Policy', PUBLIC_RESOLVER_CSP);
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexFile);
    });
  } else {
    app.get('/', (req, res) => {
      res.type('text/plain').send('PDF Genius AI API is running. Build the client with "npm run build" or start the dev server with "npm run dev".');
    });
  }

  app.use(errorHandler);
  return app;
}
