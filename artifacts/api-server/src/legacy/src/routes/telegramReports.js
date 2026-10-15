import express from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  SaveTelegramReportSettingsBody, GetTelegramReportSettingsResponse,
  SaveTelegramReportSettingsResponse, ListTelegramReportsResponse, CheckTelegramReportsResponse,
} from '@workspace/api-zod';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { assertFailoverAccess } from '../services/rotations.js';
import { asyncHandler } from '../lib/errors.js';
import {
  getTelegramReportSettings, saveTelegramReportSettings, disconnectTelegramReports,
  listTelegramReports, pollTelegramReports,
} from '../services/telegramReports.js';

export const telegramReportsRouter = express.Router();
telegramReportsRouter.use(requireAuth, (req, res, next) => { assertFailoverAccess(req.user); next(); });
const limited = rateLimit({
  windowMs: 60 * 1000, limit: 6, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: (req) => String(req.user.id),
  handler: (_req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Wait a minute before checking or saving again.' } }),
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
telegramReportsRouter.get('/', (req, res) =>
  res.json(ListTelegramReportsResponse.parse(listTelegramReports(req.user.id))));
telegramReportsRouter.post('/check', limited, asyncHandler(async (req, res) =>
  res.json(CheckTelegramReportsResponse.parse(await pollTelegramReports(req.user.id)))));
