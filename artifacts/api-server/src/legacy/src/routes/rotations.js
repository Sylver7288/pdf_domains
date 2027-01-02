import express from 'express';
import { telegramReportsRouter } from './telegramReports.js';
import { refreshGroupActiveTarget } from '../services/telegramPageAutomation.js';
import {
  AddRotationTargetBody,
  AddRotationTargetParams,
  AddRotationTargetResponse,
  CheckRotationGroupResponse,
  CheckRotationGroupParams,
  CreateRotationGroupBody,
  CreateRotationGroupResponse,
  DeleteRotationGroupParams,
  DeleteRotationTargetParams,
  GetRotationGroupParams,
  GetRotationGroupResponse,
  GetRotationSummaryResponse,
  ListRotationChecksParams,
  ListRotationChecksResponse,
  ListRotationGroupsResponse,
  ResolveRotationLinkParams,
  ResolveRotationLinkResponse,
  UpdateRotationGroupBody,
  UpdateRotationGroupParams,
  UpdateRotationGroupResponse,
  UpdateRotationTargetBody,
  UpdateRotationTargetParams,
  UpdateRotationTargetResponse,
  StartEntryDomainVerificationParams,
  StartEntryDomainVerificationResponse,
  VerifyEntryDomainParams,
  VerifyEntryDomainResponse,
  PreviewEntryDomainParams,
  PreviewEntryDomainResponse,
} from '@workspace/api-zod';
import pino from 'pino';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { rotationCheckLimiter, rotationResolveLimiter, entryVerificationLimiter } from '../middleware/security.js';
import { ApiError, asyncHandler, badRequest, conflict, notFound } from '../lib/errors.js';
import { db } from '../db.js';
import {
  assertFailoverAccess,
  checkRotationGroup,
  getRotationDetail,
  getRotationSummary,
  listRotationGroups,
  maxFailoverGroupsFor,
  maxFailoverTargetsFor,
  normalizeEntryDomain,
  normalizeTargetUrl,
  resolveRotationLink,
  entryHostFromRequest,
  listRotationCandidates,
  resolveVerifiedEntryDomain,
  startEntryDomainVerification,
  verifyEntryDomain,
  previewEntryDomain,
} from '../services/rotations.js';

export const rotationsRouter = express.Router();
rotationsRouter.use('/telegram-reports', telegramReportsRouter);
const logger = pino();

rotationsRouter.get('/entry', rotationResolveLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const subPath = typeof req.query.path === 'string' ? req.query.path : '';
  const result = resolveVerifiedEntryDomain(entryHostFromRequest(req), { subPath, query: req.query });
  // Empty response avoids exposing user-controlled values in an HTML body.
  res.status(302).setHeader('Location', result.destinationUrl).end();
});

rotationsRouter.get('/r/:slug', rotationResolveLimiter, (req, res) => {
  const { slug } = ResolveRotationLinkParams.parse({ slug: req.params.slug });
  const subPath = typeof req.query.path === 'string' ? req.query.path : '';
  const hasForward = Boolean(subPath || Object.keys(req.query || {}).length);
  res.json(ResolveRotationLinkResponse.parse(resolveRotationLink(slug, hasForward ? { subPath, query: req.query } : null)));
});

rotationsRouter.get('/r/:slug/candidates', rotationResolveLimiter, (req, res) => {
  const { slug } = ResolveRotationLinkParams.parse({ slug: req.params.slug });
  const subPath = typeof req.query.path === 'string' ? req.query.path : '';
  const hasForward = Boolean(subPath || Object.keys(req.query || {}).length);
  res.setHeader('Cache-Control', 'no-store');
  res.json(listRotationCandidates(slug, hasForward ? { subPath, query: req.query } : null));
});

const manage = express.Router();
manage.use(requireAuth);
manage.use((req, res, next) => {
  assertFailoverAccess(req.user);
  next();
});
rotationsRouter.use('/rotation-groups', manage);

function groupId(req, schema = GetRotationGroupParams) {
  return schema.parse({ groupId: Number(req.params.groupId) }).groupId;
}

function targetParams(req, schema) {
  return schema.parse({
    groupId: Number(req.params.groupId),
    targetId: Number(req.params.targetId),
  });
}

function ownGroup(id, userId) {
  const row = db.prepare('SELECT * FROM rotation_groups WHERE id = ? AND user_id = ?').get(id, userId);
  if (!row) throw notFound('That failover group is not in your account.');
  return row;
}

function assertGroupCapacity(user) {
  const max = maxFailoverGroupsFor(user);
  const used = db.prepare('SELECT COUNT(*) AS n FROM rotation_groups WHERE user_id = ?').get(user.id).n;
  if (max !== -1 && used >= max) {
    throw new ApiError(403, 'FAILOVER_GROUP_LIMIT', `Your ${user.plan} plan can have up to ${max} failover group${max === 1 ? '' : 's'}.`);
  }
}

function assertTargetCapacity(user, groupId, adding = 1) {
  const max = maxFailoverTargetsFor(user);
  const used = db.prepare('SELECT COUNT(*) AS n FROM rotation_targets WHERE group_id = ?').get(groupId).n;
  if (max !== -1 && used + adding > max) {
    throw new ApiError(403, 'FAILOVER_TARGET_LIMIT', `Your ${user.plan} plan can have up to ${max} targets in a failover group.`);
  }
}

function uniqueTargets(targets) {
  const normalized = targets.map((target) => ({
    ...target,
    url: normalizeTargetUrl(target.url),
    label: target.label.trim() || new URL(target.url).hostname,
  }));
  const seen = new Set();
  for (const target of normalized) {
    if (seen.has(target.url)) throw conflict('A target URL can only appear once in a group.', 'DUPLICATE_TARGET');
    seen.add(target.url);
  }
  return normalized;
}

function selectedCountries(countries) {
  if (!Array.isArray(countries) || countries.length < 1 || countries.length > 4 ||
      countries.some((country) => !['IN', 'ID', 'VN', 'MY'].includes(country)) ||
      new Set(countries).size !== countries.length) {
    throw badRequest('Select at least one country: India, Indonesia, Vietnam or Malaysia. Each country may appear only once.', 'INVALID_MONITORING_COUNTRIES');
  }
  return JSON.stringify(countries);
}

manage.get('/summary', (req, res) => {
  res.json(GetRotationSummaryResponse.parse(getRotationSummary(req.user.id)));
});

manage.get('/', (req, res) => {
  res.json(ListRotationGroupsResponse.parse(listRotationGroups(req.user.id)));
});

manage.post('/', requireVerified, (req, res) => {
  const body = CreateRotationGroupBody.parse(req.body);
  const targets = uniqueTargets(body.targets);
  const entryDomain = normalizeEntryDomain(body.entryDomain);
  const countries = selectedCountries(body.monitoringCountries);
  const now = Date.now();
  let inserted;
  try {
    inserted = db.transaction(() => {
      assertGroupCapacity(req.user);
      assertTargetCapacity(req.user, -1, targets.length);
      const group = db.prepare(`
        INSERT INTO rotation_groups (user_id, name, slug, strategy, entry_domain, monitoring_countries, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(req.user.id, body.name.trim(), body.slug.toLowerCase(), body.strategy, entryDomain, countries, now, now);
      const groupIdValue = Number(group.lastInsertRowid);
      const insertTarget = db.prepare(`
        INSERT INTO rotation_targets (group_id, url, label, priority, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const target of targets) {
        insertTarget.run(groupIdValue, target.url, target.label, target.priority, target.enabled === false ? 0 : 1, now, now);
      }
      return groupIdValue;
    }).immediate();
  } catch (error) {
    if (String(error?.code).startsWith('SQLITE_CONSTRAINT') && String(error?.message).includes('slug')) {
      throw conflict('That public link slug is already in use. Choose another one.', 'SLUG_TAKEN');
    }
    if (String(error?.code).startsWith('SQLITE_CONSTRAINT') && String(error?.message).includes('url')) {
      throw conflict('A target URL can only appear once in a group.', 'DUPLICATE_TARGET');
    }
    throw error;
  }
  const detail = getRotationDetail(inserted, req.user.id);
  res.status(201).json(CreateRotationGroupResponse.parse(detail));
  void checkRotationGroup(inserted, req.user.id, { notify: false })
    .catch((error) => logger.warn({ err: error, groupId: inserted }, 'Initial failover health check failed'));
});

manage.get('/:groupId', (req, res) => {
  const id = groupId(req);
  res.json(GetRotationGroupResponse.parse(getRotationDetail(id, req.user.id)));
});

manage.patch('/:groupId', (req, res) => {
  const id = groupId(req, UpdateRotationGroupParams);
  const group = ownGroup(id, req.user.id);
  const body = UpdateRotationGroupBody.parse(req.body);
  const fields = [];
  const values = [];
  if (body.monitoringCountries !== undefined) { fields.push('monitoring_countries = ?'); values.push(selectedCountries(body.monitoringCountries)); }
  if (body.entryDomain !== undefined) {
    const hostname = normalizeEntryDomain(body.entryDomain);
    fields.push('entry_domain = ?');
    values.push(hostname);
    if (hostname !== group.entry_domain) {
      fields.push('entry_domain_token = NULL', 'entry_domain_expires_at = NULL', 'entry_domain_verified_at = NULL');
    }
  }
  if (body.name !== undefined) { fields.push('name = ?'); values.push(body.name.trim()); }
  if (body.strategy !== undefined) { fields.push('strategy = ?'); values.push(body.strategy); }
  if (body.enabled !== undefined) { fields.push('enabled = ?'); values.push(body.enabled ? 1 : 0); }
  if (fields.length) {
    fields.push('updated_at = ?');
    values.push(Date.now(), id, req.user.id);
    db.prepare(`UPDATE rotation_groups SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`).run(...values);
  }
  res.json(UpdateRotationGroupResponse.parse(getRotationDetail(group.id, req.user.id)));
});

manage.delete('/:groupId', (req, res) => {
  const id = groupId(req, DeleteRotationGroupParams);
  ownGroup(id, req.user.id);
  db.prepare('DELETE FROM rotation_groups WHERE id = ? AND user_id = ?').run(id, req.user.id);
  res.status(204).end();
});

manage.post('/:groupId/targets', (req, res) => {
  const id = groupId(req, AddRotationTargetParams);
  ownGroup(id, req.user.id);
  const body = AddRotationTargetBody.parse(req.body);
  const target = uniqueTargets([body])[0];
  const now = Date.now();
  try {
    db.transaction(() => {
      assertTargetCapacity(req.user, id);
      db.prepare(`
        INSERT INTO rotation_targets (group_id, url, label, priority, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, target.url, target.label, target.priority, target.enabled === false ? 0 : 1, now, now);
      db.prepare('UPDATE rotation_groups SET updated_at = ? WHERE id = ?').run(now, id);
    }).immediate();
  } catch (error) {
    if (String(error?.code).startsWith('SQLITE_CONSTRAINT')) {
      throw conflict('That URL is already a target in this group.', 'DUPLICATE_TARGET');
    }
    throw error;
  }
  res.status(201).json(AddRotationTargetResponse.parse(getRotationDetail(id, req.user.id)));
});

manage.patch('/:groupId/targets/:targetId', (req, res) => {
  const { groupId: id, targetId } = targetParams(req, UpdateRotationTargetParams);
  ownGroup(id, req.user.id);
  const body = UpdateRotationTargetBody.parse(req.body);
  const current = db.prepare('SELECT * FROM rotation_targets WHERE id = ? AND group_id = ?').get(targetId, id);
  if (!current) throw notFound('That target is not in this failover group.');

  const fields = [];
  const values = [];
  let changedDestination = false;
  if (body.url !== undefined) {
    const url = normalizeTargetUrl(body.url);
    if (url !== current.url && db.prepare('SELECT 1 FROM rotation_targets WHERE group_id = ? AND url = ? AND id != ?').get(id, url, targetId)) {
      throw conflict('That URL is already a target in this group.', 'DUPLICATE_TARGET');
    }
    fields.push('url = ?');
    values.push(url);
    changedDestination = url !== current.url;
  }
  if (body.label !== undefined) { fields.push('label = ?'); values.push(body.label.trim() || current.label); }
  if (body.priority !== undefined) { fields.push('priority = ?'); values.push(body.priority); }
  if (body.enabled !== undefined) { fields.push('enabled = ?'); values.push(body.enabled ? 1 : 0); }
  const changedEnabled = body.enabled !== undefined && Number(body.enabled) !== current.enabled;
  if (changedDestination || body.clearTelegramFailure === true) {
    fields.push('telegram_unavailable = 0', 'telegram_reason = NULL', 'telegram_reported_at = NULL');
  }
  if (changedDestination || changedEnabled) {
    fields.push('destination_version = destination_version + 1',
      "health = 'unknown'", 'http_status = NULL', 'response_time_ms = NULL', 'last_checked_at = NULL', 'last_error = NULL');
  }
  if (fields.length) {
    fields.push('updated_at = ?');
    values.push(Date.now(), targetId, id);
    db.transaction(() => {
      db.prepare(`UPDATE rotation_targets SET ${fields.join(', ')} WHERE id = ? AND group_id = ?`).run(...values);
      if (body.enabled === false || changedDestination) {
        db.prepare('UPDATE rotation_groups SET active_target_id = NULL, updated_at = ? WHERE id = ? AND active_target_id = ?')
          .run(Date.now(), id, targetId);
      }
      db.prepare('UPDATE rotation_groups SET updated_at = ? WHERE id = ?').run(Date.now(), id);
      if (changedDestination || body.clearTelegramFailure === true || body.enabled !== undefined || body.priority !== undefined) refreshGroupActiveTarget(id);
    }).immediate();
  }
  res.json(UpdateRotationTargetResponse.parse(getRotationDetail(id, req.user.id)));
});

manage.delete('/:groupId/targets/:targetId', (req, res) => {
  const { groupId: id, targetId } = targetParams(req, DeleteRotationTargetParams);
  ownGroup(id, req.user.id);
  db.transaction(() => {
    const target = db.prepare('SELECT id FROM rotation_targets WHERE id = ? AND group_id = ?').get(targetId, id);
    if (!target) throw notFound('That target is not in this failover group.');
    const targetCount = db.prepare('SELECT COUNT(*) AS n FROM rotation_targets WHERE group_id = ?').get(id).n;
    if (targetCount <= 1) throw badRequest('Keep at least one target in a failover group. Add another target or delete the group instead.', 'MINIMUM_TARGETS');
    db.prepare('DELETE FROM rotation_targets WHERE id = ? AND group_id = ?').run(targetId, id);
    db.prepare('UPDATE rotation_groups SET updated_at = ?, active_target_id = CASE WHEN active_target_id = ? THEN NULL ELSE active_target_id END WHERE id = ?')
      .run(Date.now(), targetId, id);
    refreshGroupActiveTarget(id);
  }).immediate();
  res.status(204).end();
});

manage.post('/:groupId/check', rotationCheckLimiter, asyncHandler(async (req, res) => {
  const id = groupId(req, CheckRotationGroupParams);
  ownGroup(id, req.user.id);
  const deepCheck = req.body?.deepCheck === true;
  const retry = req.body?.retry === true;
  const result = await checkRotationGroup(id, req.user.id, { deepCheck, retry });
  res.json(CheckRotationGroupResponse.parse(result));
}));

manage.post('/:groupId/entry-domain/verification', requireVerified, entryVerificationLimiter, (req, res) => {
  const id = groupId(req, StartEntryDomainVerificationParams);
  res.json(StartEntryDomainVerificationResponse.parse(startEntryDomainVerification(id, req.user.id)));
});

manage.post('/:groupId/entry-domain/verify', requireVerified, entryVerificationLimiter, asyncHandler(async (req, res) => {
  const id = groupId(req, VerifyEntryDomainParams);
  res.json(VerifyEntryDomainResponse.parse(await verifyEntryDomain(id, req.user.id)));
}));

manage.post('/:groupId/entry-domain/preview', (req, res) => {
  const id = groupId(req, PreviewEntryDomainParams);
  res.json(PreviewEntryDomainResponse.parse(previewEntryDomain(id, req.user.id)));
});

manage.get('/:groupId/checks', (req, res) => {
  const id = groupId(req, ListRotationChecksParams);
  ownGroup(id, req.user.id);
  const detail = getRotationDetail(id, req.user.id);
  res.json(ListRotationChecksResponse.parse(detail.checks));
});
