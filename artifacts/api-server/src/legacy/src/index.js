import { config, cryptoConfigured, stripeConfigured } from './config.js';
import { db } from './db.js';
import { createApp } from './app.js';
import { seedAdmin } from './services/auth.js';
import { sweepStalePending } from './services/usage.js';
import { cleanupExpired } from './services/storage.js';
import { pdfPool } from './services/pdf/jobPool.js';
import { runMonitor } from './services/domains.js';
import { runRotationMonitor } from './services/rotations.js';
import { runTelegramReportMonitor } from './services/telegramReports.js';
import pino from 'pino';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

async function main() {
  await seedAdmin();
  const swept = sweepStalePending();
  if (swept) console.log('[startup] released ' + swept + ' interrupted operation(s)');
  await cleanupExpired();

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log('PDF Genius AI listening on ' + config.appUrl + ' (port ' + config.port + ', ' + config.env + ')');
    if (!config.gemini.apiKey) console.warn('[startup] GEMINI_API_KEY is not set: AI features will be unavailable.');
    if (!stripeConfigured() && !cryptoConfigured()) {
      console.warn('[startup] Payment gateway keys (Stripe / Crypto) are not set: online payments will be unavailable.');
    }
    if (config.mail.transport === 'none') console.warn('[startup] Email is not configured (SMTP_HOST): email verification and password reset are unavailable, so free allowances can be repeated with new addresses.');
    if (config.mail.transport === 'log') console.log('[startup] Development mail: emails are printed to this console instead of being sent.');
  });

  // Large uploads on slow links need time, but stalled connections should not linger forever.
  server.requestTimeout = 10 * 60 * 1000;
  server.headersTimeout = 60 * 1000;

  const hourly = setInterval(() => {
    sweepStalePending();
    cleanupExpired().catch((e) => console.error('[cleanup] failed:', e.message));
  }, 60 * 60 * 1000);
  hourly.unref();

  // Domain monitor: look up what is due at the registries and send reminders, shortly after start
  // and then every hour. Each reminder is sent once, so the hourly rhythm never repeats an alert.
  if (config.domains.monitorEnabled) {
    const monitor = () =>
      runMonitor()
        .then((s) => {
          if (s.checked || s.alerts) console.log('[domains] checked ' + s.checked + ' (' + s.failed + ' failed), ' + s.renewed + ' renewed, ' + s.alerts + ' reminder(s) sent');
        })
        .catch((e) => console.error('[domains] monitor run failed:', e));
    setTimeout(monitor, 30 * 1000).unref();
    setInterval(monitor, 60 * 60 * 1000).unref();
  }

  const rotationMonitor = () =>
    runRotationMonitor().catch((error) => logger.error({ err: error }, 'Scheduled failover check run failed'));
  setTimeout(rotationMonitor, 30 * 1000).unref();
  setInterval(rotationMonitor, 60 * 1000).unref();

  // Dedicated receiver: logging plus opt-in trusted full-URL page-status automation.
  const reportMonitor = () => runTelegramReportMonitor().catch(() =>
    logger.warn('Telegram report monitor failed; receiver status has details'));
  const reportTimer = setInterval(reportMonitor, 15 * 1000);
  reportTimer.unref();

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    clearInterval(reportTimer);
    console.log('[shutdown] ' + signal + ' received, closing...');
    server.close();
    await pdfPool.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
