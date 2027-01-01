import express from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { regionalCheckLimiter } from '../middleware/security.js';
import { asyncHandler, notFound } from '../lib/errors.js';
import { assertFailoverAccess } from '../services/rotations.js';
import {
  checkGroupIndonesia,
  checkIndonesiaBulk,
  listUserDomainsForRegionalCheck,
  markDomainsBlockedForUser,
} from '../services/indonesiaCheck.js';

export const regionalChecksRouter = express.Router();

regionalChecksRouter.use(requireAuth, (req, _res, next) => {
  assertFailoverAccess(req.user);
  next();
});

const BulkCheckBody = z.object({
  domains: z.string().min(1, 'Enter at least one domain to check.').max(20000),
  proxy: z.string().max(300).optional().default(''),
  useCheckHost: z.boolean().optional().default(false),
});

const MarkBlockedBody = z.object({
  domains: z.union([
    z.array(z.string().max(300)).min(1).max(200),
    z.string().min(1).max(20000),
  ]),
  reason: z.string().max(240).optional().default(''),
});

const GroupCheckParams = z.object({
  groupId: z.coerce.number().int().positive(),
});

regionalChecksRouter.get('/indonesia/my-domains', (req, res) => {
  res.json(listUserDomainsForRegionalCheck(req.user.id));
});

regionalChecksRouter.post('/indonesia/bulk', regionalCheckLimiter, asyncHandler(async (req, res) => {
  const body = BulkCheckBody.parse(req.body);
  const result = await checkIndonesiaBulk({
    userId: req.user.id,
    domains: body.domains,
    proxy: body.proxy,
    useCheckHost: body.useCheckHost,
  });
  res.json(result);
}));

regionalChecksRouter.post('/indonesia/mark-blocked', regionalCheckLimiter, (req, res) => {
  const body = MarkBlockedBody.parse(req.body);
  const result = markDomainsBlockedForUser(req.user.id, body.domains, body.reason);
  res.json(result);
});

regionalChecksRouter.post('/indonesia/group/:groupId', regionalCheckLimiter, asyncHandler(async (req, res) => {
  const { groupId } = GroupCheckParams.parse({ groupId: req.params.groupId });
  const result = await checkGroupIndonesia(groupId, req.user.id);
  if (!result) throw notFound('That failover group is not in your account.');
  res.json(result);
}));
