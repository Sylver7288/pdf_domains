import express from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { rotationCheckLimiter } from '../middleware/security.js';
import { asyncHandler } from '../lib/errors.js';
import { assertFailoverAccess } from '../services/rotations.js';
import {
  addFallbackTarget,
  checkFallbackPool,
  deleteFallbackTarget,
  getGroupTargetStats,
  listFallbackPool,
  updateFallbackTarget,
} from '../services/fallbackAndTelemetry.js';

export const failoverExtrasRouter = express.Router();

failoverExtrasRouter.use(requireAuth, (req, _res, next) => {
  assertFailoverAccess(req.user);
  next();
});

const AddFallbackBody = z.object({
  url: z.string().min(1).max(2048),
  label: z.string().max(100).optional().default(''),
});

const UpdateFallbackBody = z.object({
  url: z.string().min(1).max(2048).optional(),
  label: z.string().max(100).optional(),
  enabled: z.boolean().optional(),
});

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const GroupIdParam = z.object({ groupId: z.coerce.number().int().positive() });

failoverExtrasRouter.get('/fallback-pool', (req, res) => {
  res.json({ ok: true, targets: listFallbackPool(req.user.id) });
});

failoverExtrasRouter.post('/fallback-pool', (req, res) => {
  const body = AddFallbackBody.parse(req.body);
  res.status(201).json({ ok: true, targets: addFallbackTarget(req.user.id, body) });
});

failoverExtrasRouter.patch('/fallback-pool/:id', (req, res) => {
  const { id } = IdParam.parse({ id: req.params.id });
  const body = UpdateFallbackBody.parse(req.body);
  res.json({ ok: true, targets: updateFallbackTarget(req.user.id, id, body) });
});

failoverExtrasRouter.delete('/fallback-pool/:id', (req, res) => {
  const { id } = IdParam.parse({ id: req.params.id });
  res.json({ ok: true, targets: deleteFallbackTarget(req.user.id, id) });
});

failoverExtrasRouter.post('/fallback-pool/check', rotationCheckLimiter, asyncHandler(async (req, res) => {
  res.json({ ok: true, ...(await checkFallbackPool(req.user.id)) });
}));

failoverExtrasRouter.get('/groups/:groupId/stats', (req, res) => {
  const { groupId } = GroupIdParam.parse({ groupId: req.params.groupId });
  res.json(getGroupTargetStats(groupId, req.user.id));
});
