import express from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import {
  SaveTelegramReportSettingsBody, GetTelegramReportSettingsResponse,
  SaveTelegramReportSettingsResponse, ListTelegramReportsResponse, CheckTelegramReportsResponse,
} from '@workspace/api-zod';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { assertFailoverAccess } from '../services/rotations.js';
import { asyncHandler, ApiError } from '../lib/errors.js';
import { config } from '../config.js';
import {
  getTelegramReportSettings, saveTelegramReportSettings, disconnectTelegramReports,
  listTelegramReports, pollTelegramReports, getTelegramExtras, saveTelegramExtras,
  setupTelegramWebhook, disableTelegramWebhook, sendTelegramTestAlert, sendCurrentDownReport,
} from '../services/telegramReports.js';

export const telegramReportsRouter = express.Router();
telegramReportsRouter.use(requireAuth, (req, res, next) => { assertFailoverAccess(req.user); next(); });
const skipInTests = () => config.isTest && !process.env.TEST_RATE_LIMITS;
const limited = rateLimit({
  windowMs: 60 * 1000,
  limit: 6,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: skipInTests,
  keyGenerator: (req) => 'user:' + (req.user?.id ?? 'anon'),
  validate: { keyGeneratorIpFallback: false },
  handler: (req, res, next) => next(new ApiError(429, 'RATE_LIMITED', 'Wait a minute before checking or saving again.')),
});
const ExtrasBody = z.object({
  autoBlockLegacy: z.boolean().optional(),
  notifyOnRecovery: z.boolean().optional(),
  notifyOnBlocked: z.boolean().optional(),
});
telegramReportsRouter.get('/settings', (req, res) =>
  res.json(GetTelegramReportSettingsResponse.parse(getTelegramReportSettings(req.user.id))));
telegramReportsRouter.put('/settings', requireVerified, limited, asyncHandler(async (req, res) => {
  const data = SaveTelegramReportSettingsBody.parse(req.body);
  res.json(SaveTelegramReportSettingsResponse.parse(await saveTelegramReportSettings(req.user.id, data)));
}));
telegramReportsRouter.delete('/settings', (req, res) => {
  disconnectTelegramReports(req.user.id);
  res.status(204).end();
});
telegramReportsRouter.get('/extras', (req, res) => res.json(getTelegramExtras(req.user.id)));
telegramReportsRouter.put('/extras', requireVerified, limited, (req, res) => {
  const data = ExtrasBody.parse(req.body);
  res.json(saveTelegramExtras(req.user.id, data));
});
telegramReportsRouter.post('/webhook/setup', requireVerified, limited, asyncHandler(async (req, res) =>
  res.json(await setupTelegramWebhook(req.user.id))));
telegramReportsRouter.post('/webhook/disable', requireVerified, limited, asyncHandler(async (req, res) =>
  res.json(await disableTelegramWebhook(req.user.id))));
telegramReportsRouter.post('/send-test', limited, asyncHandler(async (req, res) =>
  res.json(await sendTelegramTestAlert(req.user.id))));
telegramReportsRouter.post('/send-down-report', limited, asyncHandler(async (req, res) =>
  res.json(await sendCurrentDownReport(req.user.id))));
telegramReportsRouter.get('/', (req, res) =>
  res.json(ListTelegramReportsResponse.parse(listTelegramReports(req.user.id))));
telegramReportsRouter.post('/check', limited, asyncHandler(async (req, res) =>
  res.json(CheckTelegramReportsResponse.parse(await pollTelegramReports(req.user.id)))));
