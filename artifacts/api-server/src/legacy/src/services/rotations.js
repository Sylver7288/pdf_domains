import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { randomBytes } from 'node:crypto';
import pino from 'pino';
import { db } from '../db.js';
import { config, emailEnabled } from '../config.js';
import { hasFailoverAccess, limitsFor } from '../plans.js';
import { getAlertSettings } from './domains.js';
import { sendMail } from './mailer.js';
import { escapeTelegram, sendTelegram } from './telegram.js';
import { classifyHttpResponse, classifyTransportError, dohLookupCheck } from './healthClassifier.js';
import { appendForwardedPathAndQuery, listHealthyFallbackPool } from './fallbackAndTelemetry.js';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors.js';

export function assertFailoverAccess(user) {
  if (!hasFailoverAccess(user)) {
    throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Domain failover is available on the Pro plan.');
  }
}

const logger = pino();
const CHECK_TIMEOUT_MS = 4500;
const MAX_RECENT_CHECKS = 30;
const MINUTE = 60 * 1000;
let monitorRun = null;

const iso = (value) => value == null ? null : new Date(Number(value)).toISOString();
const clampText = (value, max = 240) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function isPublicIpv4(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isPublicIpv6(address) {
  const value = address.toLowerCase().split('%')[0];
  if (value.startsWith('::ffff:') || value === '::' || value === '::1') return false;
  const first = Number.parseInt(value.split(':')[0] || '0', 16);
  // Only globally routable 2000::/3 addresses are accepted. Exclude 6to4 and
  // documentation space even though they sit inside that allocation.
  return first >= 0x2000 && first <= 0x3fff &&
    first !== 0x2002 && !value.startsWith('2001:db8:');
}

function isPublicAddress(record) {
  return record.family === 4 ? isPublicIpv4(record.address) :
    record.family === 6 ? isPublicIpv6(record.address) : false;
}

export function normalizeTargetUrl(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw badRequest('Enter a complete target URL, such as https://example.com.', 'INVALID_TARGET_URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw badRequest('Targets must be HTTP or HTTPS URLs without credentials or fragments.', 'INVALID_TARGET_URL');
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') || hostname.endsWith('.internal') ||
      !hostname.includes('.') || isIP(hostname)) {
    throw badRequest('Use a public domain name for each target, not a local or literal IP address.', 'PRIVATE_TARGET');
  }
  if (url.port && !['80', '443'].includes(url.port)) {
    throw badRequest('Targets may use only the standard HTTP and HTTPS ports.', 'UNSUPPORTED_TARGET_PORT');
  }
  url.hostname = hostname;
  return url.toString();
}

// Saving a hostname alone never claims ownership.
export function normalizeEntryDomain(raw) {
  if (raw == null || raw.trim() === '') return null;
  const hostname = raw.trim().toLowerCase().replace(/\.$/, '');
  if (hostname.length > 253 || isIP(hostname) ||
      hostname.endsWith('.local') || hostname.endsWith('.localhost') ||
      hostname.endsWith('.internal') || !hostname.includes('.') ||
      !hostname.split('.').every((label) =>
        label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) ||
      /^\d+$/.test(hostname.split('.').at(-1))) {
    throw badRequest('Enter a public domain or subdomain only, without https://, a port, or a path.', 'INVALID_ENTRY_DOMAIN');
  }
  return hostname;
}

async function resolvePublicAddress(hostname) {
  let records;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('The target hostname could not be resolved.');
  }
  if (!records.length || records.some((record) => !isPublicAddress(record))) {
    throw new Error('The target resolves to a private or reserved network address.');
  }
  return records[0];
}

function requestStatus(url, method, address, { readBody = false } = {}) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const req = transport.request(url, {
      method,
      headers: {
        'user-agent': 'PDF-Genius-Domain-Failover/1.0',
        accept: '*/*',
        connection: 'close',
        ...(method === 'GET' && !readBody ? { range: 'bytes=0-0' } : {}),
      },
      lookup: (_hostname, options, callback) => {
        if (options?.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
    }, (res) => {
      const status = res.statusCode || 0;
      const headers = res.headers || {};
      const location = String(headers.location || '');
      const isRealStream = typeof res.on === 'function';
      if (!readBody || !isRealStream) {
        resolve({ status, headers, location, body: '', bodyRead: false, isRealStream });
        res.destroy();
        return;
      }
      let body = '';
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve({ status, headers, location, body, bodyRead: true, isRealStream: true });
      };
      if (typeof res.setEncoding === 'function') res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length >= 8192) {
          finish();
          res.destroy();
        }
      });
      res.on('end', finish);
      res.on('close', finish);
      res.on('error', finish);
    });
    req.setTimeout(CHECK_TIMEOUT_MS, () => req.destroy(new Error('Target check timed out.')));
    req.on('error', (error) => {
      resolve({ error: classifyTransportError(error), headers: {}, location: '', body: '', bodyRead: false, isRealStream: false });
    });
    req.end();
  });
}

async function runSingleCheck(urlValue, { deepCheck = false, fetchImpl = globalThis.fetch } = {}) {
  const startedAt = Date.now();
  try {
    const normalized = normalizeTargetUrl(urlValue);
    const url = new URL(normalized);
    if (deepCheck) {
      const doh = await dohLookupCheck(url.hostname, { fetchImpl });
      if (doh.status === 'expired' || doh.status === 'nxdomain' || doh.status === 'servfail') {
        return {
          health: 'unhealthy',
          httpStatus: null,
          responseTimeMs: Math.max(0, Date.now() - startedAt),
          error: clampText(doh.reason || 'The target hostname could not be resolved.'),
        };
      }
    }
    const address = await resolvePublicAddress(url.hostname);
    let response = await requestStatus(url, 'HEAD', address);
    if (response.status === 405 || response.status === 501) {
      response = await requestStatus(url, 'GET', address, { readBody: false });
    } else if (
      response.isRealStream &&
      (deepCheck || response.status === 200 || response.status === 403)
    ) {
      // Real HTTP responses get a lightweight GET body read (first 8KB) for ISP block,
      // stopped aaPanel/nginx, Cloudflare 10xx, parked, blank, and bare 403 detection.
      const inspected = await requestStatus(url, 'GET', address, { readBody: true });
      if (inspected.status > 0) response = inspected;
    }

    if (response.error) {
      return {
        health: 'unhealthy',
        httpStatus: response.status || null,
        responseTimeMs: Math.max(0, Date.now() - startedAt),
        error: clampText(response.error),
      };
    }

    const classified = classifyHttpResponse({
      status: response.status,
      location: response.location,
      headers: response.headers,
      body: response.body,
      bodyRead: response.bodyRead,
    });
    return {
      health: classified.health,
      httpStatus: response.status || null,
      responseTimeMs: Math.max(0, Date.now() - startedAt),
      error: classified.reason ? clampText(classified.reason) : null,
    };
  } catch (error) {
    return {
      health: 'unhealthy',
      httpStatus: null,
      responseTimeMs: Math.max(0, Date.now() - startedAt),
      error: clampText(error?.message || 'The target could not be checked.'),
    };
  }
}

export async function checkTarget(urlValue, { retry = false, deepCheck = false, fetchImpl = globalThis.fetch } = {}) {
  const first = await runSingleCheck(urlValue, { deepCheck, fetchImpl });
  if (!retry || first.health === 'healthy') return first;
  await new Promise((resolve) => setTimeout(resolve, 800));
  return await runSingleCheck(urlValue, { deepCheck, fetchImpl });
}

function targetView(row) {
  return {
    telegramUnavailable: Boolean(row.telegram_unavailable),
    telegramReason: row.telegram_reason || null,
    telegramReportedAt: iso(row.telegram_reported_at),
    id: Number(row.id),
    url: row.url,
    label: row.label,
    priority: Number(row.priority),
    enabled: Boolean(row.enabled),
    health: row.telegram_unavailable ? 'unhealthy' : row.health,
    httpStatus: row.http_status == null ? null : Number(row.http_status),
    responseTimeMs: row.response_time_ms == null ? null : Number(row.response_time_ms),
    lastCheckedAt: iso(row.last_checked_at),
    lastError: row.telegram_unavailable ? `Telegram reported unavailable: ${row.telegram_reason || 'Page failed'}` : row.last_error || null,
  };
}

function checkView(row) {
  return {
    id: Number(row.id),
    targetId: Number(row.target_id),
    targetUrl: row.target_url,
    health: row.health,
    httpStatus: row.http_status == null ? null : Number(row.http_status),
    responseTimeMs: row.response_time_ms == null ? null : Number(row.response_time_ms),
    checkedAt: iso(row.checked_at),
    error: row.error || null,
  };
}

function groupView(row) {
  return {
    monitoringCountries: JSON.parse(row.monitoring_countries || '[]'),
    entryDomain: row.entry_domain || null,
    entryDomainStatus: !row.entry_domain ? 'not_configured' : row.entry_domain_verified_at != null ? 'verified' :
      row.entry_domain_token && row.entry_domain_expires_at > Date.now() ? 'pending' : 'unverified',
    entryDomainVerifiedAt: iso(row.entry_domain_verified_at),
    entryDomainHostingStatus: 'not_connected',
    entryDomainChallenge: row.entry_domain && row.entry_domain_token && row.entry_domain_expires_at > Date.now() &&
      row.entry_domain_verified_at == null ? {
        recordName: `_pdfgenius-verification.${row.entry_domain}`,
        recordType: 'TXT',
        recordValue: `pdfgenius-verification=${row.entry_domain_token}`,
        expiresAt: iso(row.entry_domain_expires_at),
      } : null,
    id: Number(row.id),
    name: row.name,
    slug: row.slug,
    strategy: row.strategy,
    enabled: Boolean(row.enabled),
    targetCount: Number(row.target_count ?? 0),
    healthyTargetCount: Number(row.healthy_target_count ?? 0),
    activeTargetId: row.active_target_id == null ? null : Number(row.active_target_id),
    lastCheckedAt: iso(row.last_checked_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const GROUP_SELECT = `
  SELECT g.*,
    (SELECT COUNT(*) FROM rotation_targets t WHERE t.group_id = g.id) AS target_count,
    (SELECT COUNT(*) FROM rotation_targets t WHERE t.group_id = g.id AND t.enabled = 1 AND t.health = 'healthy' AND t.telegram_unavailable = 0) AS healthy_target_count
  FROM rotation_groups g
`;

export function maxFailoverGroupsFor(user) {
  return user.role === 'admin' ? -1 : limitsFor(user.plan).maxFailoverGroups;
}

export function maxFailoverTargetsFor(user) {
  return user.role === 'admin' ? 20 : limitsFor(user.plan).maxFailoverTargets;
}

export function listRotationGroups(userId) {
  return db.prepare(`${GROUP_SELECT} WHERE g.user_id = ? ORDER BY g.created_at DESC, g.id DESC`)
    .all(userId).map(groupView);
}

export function getRotationGroup(groupId, userId) {
  const row = db.prepare(`${GROUP_SELECT} WHERE g.id = ? AND g.user_id = ?`).get(groupId, userId);
  if (!row) throw notFound('That failover group is not in your account.');
  return row;
}

export function getRotationDetail(groupId, userId) {
  const group = getRotationGroup(groupId, userId);
  const targets = db.prepare('SELECT * FROM rotation_targets WHERE group_id = ? ORDER BY priority, id').all(groupId).map(targetView);
  const checks = db.prepare(
    'SELECT * FROM rotation_checks WHERE group_id = ? AND user_id = ? ORDER BY checked_at DESC, id DESC LIMIT ?',
  ).all(groupId, userId, MAX_RECENT_CHECKS).map(checkView);
  return { group: groupView(group), targets, checks };
}

export function getRotationSummary(userId) {
  const groups = listRotationGroups(userId);
  const targetCounts = db.prepare(`
    SELECT
      SUM(CASE WHEN t.enabled = 1 AND t.health = 'healthy' AND t.telegram_unavailable = 0 THEN 1 ELSE 0 END) AS healthy,
      SUM(CASE WHEN t.enabled = 1 AND (t.health = 'unhealthy' OR t.telegram_unavailable = 1) THEN 1 ELSE 0 END) AS unhealthy
    FROM rotation_targets t
    JOIN rotation_groups g ON g.id = t.group_id
    WHERE g.user_id = ?
  `).get(userId);
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const checksToday = db.prepare('SELECT COUNT(*) AS n FROM rotation_checks WHERE user_id = ? AND checked_at >= ?')
    .get(userId, todayStart.getTime()).n;
  const recentChecks = db.prepare(`
    SELECT c.* FROM rotation_checks c
    WHERE c.user_id = ?
    ORDER BY c.checked_at DESC, c.id DESC
    LIMIT 12
  `).all(userId).map(checkView);
  return {
    groupCount: groups.length,
    enabledGroupCount: groups.filter((group) => group.enabled).length,
    healthyTargetCount: Number(targetCounts.healthy || 0),
    unhealthyTargetCount: Number(targetCounts.unhealthy || 0),
    checksToday: Number(checksToday),
    groups,
    recentChecks,
  };
}

function pickFallback(group, targets) {
  const healthy = targets.filter((target) => target.enabled && target.health === 'healthy' && !target.telegram_unavailable)
    .sort((a, b) => Number(a.priority) - Number(b.priority) || Number(a.id) - Number(b.id));
  if (!healthy.length) return null;
  if (group.strategy === 'round_robin' && group.active_target_id != null) {
    const current = healthy.find((target) => Number(target.id) === Number(group.active_target_id));
    if (current) return current;
  }
  return healthy[0];
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

async function notifyTransitions(group, userId, transitions, activeTargetId) {
  if (!transitions.length) return;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user || user.status !== 'active') return;
  const receiverPrefs = db.prepare('SELECT notify_on_recovery, notify_on_blocked FROM telegram_report_receivers WHERE user_id = ?').get(userId);
  const allowRecovery = receiverPrefs ? Boolean(receiverPrefs.notify_on_recovery) : true;
  const allowBlocked = receiverPrefs ? Boolean(receiverPrefs.notify_on_blocked) : true;
  const filtered = transitions.filter(({ to }) => (to === 'healthy' ? allowRecovery : allowBlocked));
  if (!filtered.length) return;

  const settings = getAlertSettings(userId);
  const active = activeTargetId != null
    ? db.prepare('SELECT label, url FROM rotation_targets WHERE id = ?').get(activeTargetId)
    : null;
  const entries = filtered.map(({ target, from, to }) => {
    const reason = target.last_error && to === 'unhealthy' ? ` — ${clampText(target.last_error, 140)}` : '';
    return `${target.label} (${target.url}) changed from ${from} to ${to}${reason}.`;
  });
  const backupSummary = active
    ? `Current healthy destination: ${active.label} (${active.url}).`
    : 'WARNING: 0 WORKING BACKUPS LEFT! This failover link is currently failing closed.';
  entries.push(backupSummary);
  const pageUrl = `${config.appUrl}/domains/failover/${group.id}`;
  if (settings.emailEnabled && emailEnabled() && (!config.mail.requireVerification || user.email_verified)) {
    const safeName = clampText(group.name, 100).replace(/[\r\n]/g, ' ');
    const text = `Failover health changed for ${safeName}.\n\n${entries.join('\n')}\n\nManage this group: ${pageUrl}`;
    const html = `<p>Failover health changed for <strong>${escapeHtml(safeName)}</strong>.</p><ul>${entries.map((entry) => `<li>${escapeHtml(entry)}</li>`).join('')}</ul><p><a href="${escapeHtml(pageUrl)}">Manage this group</a></p>`;
    try {
      await sendMail({ to: user.email, subject: `Failover health update: ${safeName}`, text, html });
    } catch (error) {
      logger.warn({ err: error, userId, groupId: group.id }, 'Could not send failover email alert');
    }
  }
  if (settings.telegramEnabled && settings.telegramToken && settings.telegramChatId) {
    try {
      const result = await sendTelegram({
        token: settings.telegramToken,
        chatId: settings.telegramChatId,
        header: `Domain failover update: <b>${escapeTelegram(group.name)}</b>`,
        entries: entries.map(escapeTelegram),
      });
      if (!result.ok) logger.warn({ userId, groupId: group.id }, 'Could not send failover Telegram alert');
    } catch (error) {
      logger.warn({ err: error, userId, groupId: group.id }, 'Could not send failover Telegram alert');
    }
  }
}

export async function checkRotationGroup(groupId, userId, { notify = true, retry = false, deepCheck = false } = {}) {
  const initialGroup = getRotationGroup(groupId, userId);
  assertFailoverAccess(db.prepare('SELECT plan, role FROM users WHERE id = ?').get(userId));
  const targetRows = db.prepare(
    'SELECT * FROM rotation_targets WHERE group_id = ? AND enabled = 1 ORDER BY priority, id',
  ).all(groupId);
  const results = await Promise.all(targetRows.map(async (target) => ({
    target,
    result: await checkTarget(target.url, { retry, deepCheck }),
  })));
  const now = Date.now();
  const transitions = [];
  let activeTargetId = null;

  db.transaction(() => {
    assertFailoverAccess(db.prepare('SELECT plan, role FROM users WHERE id = ?').get(userId));
    for (const { target, result } of results) {
      const current = db.prepare('SELECT * FROM rotation_targets WHERE id = ? AND group_id = ?').get(target.id, groupId);
      // Network results belong only to the enabled destination revision checked.
      // A revision also catches edit-away-and-back and disable/re-enable races.
      if (!current || !current.enabled || current.url !== target.url ||
          current.destination_version !== target.destination_version) continue;
      const previousHealth = current.health;
      db.prepare(`
        UPDATE rotation_targets
        SET health = ?, http_status = ?, response_time_ms = ?, last_checked_at = ?, last_error = ?, updated_at = ?
        WHERE id = ? AND group_id = ?
      `).run(result.health, result.httpStatus, result.responseTimeMs, now, result.error, now, target.id, groupId);
      db.prepare(`
        INSERT INTO rotation_checks (group_id, target_id, user_id, target_url, health, http_status, response_time_ms, error, checked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(groupId, target.id, userId, target.url, result.health, result.httpStatus, result.responseTimeMs, result.error, now);
      if (notify && previousHealth !== 'unknown' && previousHealth !== result.health) {
        transitions.push({ target: { ...current, label: current.label, url: current.url, last_error: result.error }, from: previousHealth, to: result.health });
      }
    }
    const refreshedTargets = db.prepare('SELECT * FROM rotation_targets WHERE group_id = ? ORDER BY priority, id').all(groupId);
    const currentGroup = db.prepare('SELECT * FROM rotation_groups WHERE id = ? AND user_id = ?').get(groupId, userId);
    const preferred = currentGroup ? pickFallback(currentGroup, refreshedTargets) : null;
    activeTargetId = preferred ? Number(preferred.id) : null;
    db.prepare('UPDATE rotation_groups SET active_target_id = ?, last_checked_at = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(activeTargetId, now, now, groupId, userId);
  }).immediate();

  if (notify && transitions.length) await notifyTransitions(initialGroup, userId, transitions, activeTargetId);
  const detail = getRotationDetail(groupId, userId);
  return {
    checkedCount: results.length,
    healthyCount: detail.targets.filter((target) => target.enabled && target.health === 'healthy').length,
    activeTargetId: detail.group.activeTargetId,
    targets: detail.targets,
  };
}

export async function runRotationMonitor({ now = Date.now() } = {}) {
  if (monitorRun) return monitorRun;
  monitorRun = (async () => {
    const groups = db.prepare(`
      SELECT g.id, g.user_id, g.last_checked_at, u.plan, u.role, u.status
      FROM rotation_groups g
      JOIN users u ON u.id = g.user_id
      WHERE g.enabled = 1 AND u.status = 'active' AND (u.plan = 'pro' OR u.role = 'admin')
      ORDER BY g.last_checked_at IS NOT NULL, g.last_checked_at, g.id
      LIMIT 200
    `).all();
    let checkedGroups = 0;
    for (const group of groups) {
      const interval = group.role === 'admin' ? 5 : limitsFor(group.plan).failoverCheckIntervalMinutes;
      if (group.last_checked_at && now - Number(group.last_checked_at) < interval * MINUTE) continue;
      try {
        await checkRotationGroup(Number(group.id), Number(group.user_id), { retry: true });
        checkedGroups++;
      } catch (error) {
        logger.error({ err: error, groupId: group.id }, 'Scheduled failover health check failed');
      }
    }
    return { checkedGroups };
  })().finally(() => {
    monitorRun = null;
  });
  return monitorRun;
}

function getEligibleGroupAndTargets(selectGroup) {
  const group = selectGroup();
  if (!group || !group.enabled) return null;
  const owner = db.prepare('SELECT plan, role, status FROM users WHERE id = ?').get(group.user_id);
  if (!hasFailoverAccess(owner) || owner.status !== 'active' || group.last_checked_at == null) return null;
  const checkInterval = owner.role === 'admin' ? 5 : limitsFor(owner.plan).failoverCheckIntervalMinutes;
  if (Date.now() - Number(group.last_checked_at) > checkInterval * MINUTE * 2) return null;
  const targets = db.prepare(`
    SELECT * FROM rotation_targets
    WHERE group_id = ? AND enabled = 1 AND health = 'healthy' AND telegram_unavailable = 0
    ORDER BY priority, id
  `).all(group.id);
  const seen = new Set(targets.map((t) => t.url));
  const fallbacks = listHealthyFallbackPool(group.user_id)
    .filter((f) => !seen.has(f.url))
    .map((f) => ({ id: null, url: f.url, label: f.label, isFallback: true }));
  if (!targets.length && !fallbacks.length) return null;
  return { group, targets, fallbacks };
}

function resolveGroup(selectGroup, forward = null) {
  const resolution = db.transaction(() => {
    const eligible = getEligibleGroupAndTargets(selectGroup);
    if (!eligible) return null;
    const { group, targets, fallbacks } = eligible;
    let destinationUrl;
    if (targets.length) {
      const index = group.strategy === 'priority'
        ? 0
        : Number(group.cursor || 0) % targets.length;
      const target = targets[index];
      const nextCursor = group.strategy === 'priority' ? Number(group.cursor || 0) : (index + 1) % targets.length;
      db.prepare('UPDATE rotation_groups SET cursor = ?, active_target_id = ?, updated_at = ? WHERE id = ?')
        .run(nextCursor, target.id, Date.now(), group.id);
      destinationUrl = target.url;
    } else {
      destinationUrl = fallbacks[0].url;
    }
    if (forward && (forward.subPath || (forward.query && Object.keys(forward.query).length))) {
      destinationUrl = appendForwardedPathAndQuery(destinationUrl, forward);
    }
    return { groupName: group.name, destinationUrl };
  }).immediate();
  if (!resolution) throw notFound('This failover link is unavailable because its group is disabled or has no healthy targets.');
  return resolution;
}
export function resolveRotationLink(slug, forward = null) {
  return resolveGroup(() => db.prepare('SELECT * FROM rotation_groups WHERE slug = ? COLLATE NOCASE').get(slug), forward);
}

export function listRotationCandidates(slug, forward = null) {
  const eligible = getEligibleGroupAndTargets(
    () => db.prepare('SELECT * FROM rotation_groups WHERE slug = ? COLLATE NOCASE').get(slug),
  );
  if (!eligible) throw notFound('This failover link is unavailable because its group is disabled or has no healthy targets.');
  const { group, targets, fallbacks } = eligible;
  const start = targets.length
    ? (group.strategy === 'priority' ? 0 : Number(group.cursor || 0) % targets.length)
    : 0;
  const ordered = targets.length
    ? (group.strategy === 'priority' ? targets : [...targets.slice(start), ...targets.slice(0, start)])
    : [];
  const all = [
    ...ordered.map((t) => ({ url: t.url, label: t.label, isFallback: false })),
    ...fallbacks.map((f) => ({ url: f.url, label: f.label, isFallback: true })),
  ];
  const hasForward = Boolean(forward && (forward.subPath || (forward.query && Object.keys(forward.query).length)));
  return {
    groupName: group.name,
    strategy: group.strategy,
    candidates: all.map((item) => ({
      url: hasForward ? appendForwardedPathAndQuery(item.url, forward) : item.url,
      baseUrl: item.url,
      label: item.label,
      ...(item.isFallback ? { isFallback: true } : {}),
    })),
  };
}

export function resolveVerifiedEntryDomain(hostname, forward = null) {
  const normalized = normalizeEntryDomain(hostname);
  if (!normalized) throw notFound('This entry domain is unavailable.');
  return resolveGroup(() => db.prepare(`SELECT * FROM rotation_groups
    WHERE entry_domain = ? COLLATE NOCASE AND entry_domain_verified_at IS NOT NULL`).get(normalized), forward);
}

export function startEntryDomainVerification(groupId, userId) {
  db.transaction(() => {
    eligibleOwner(userId);
    const group = getRotationGroup(groupId, userId);
    if (!group.entry_domain) throw badRequest('Save an entry domain first.', 'ENTRY_DOMAIN_REQUIRED');
    if (`_pdfgenius-verification.${group.entry_domain}`.length > 253) {
      throw badRequest('This hostname is too long for the verification TXT record. Use a shorter entry hostname.', 'INVALID_ENTRY_DOMAIN');
    }
    db.prepare(`UPDATE rotation_groups SET entry_domain_token = ?, entry_domain_expires_at = ?,
      entry_domain_verified_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?`)
      .run(randomBytes(32).toString('hex'), Date.now() + 24 * 60 * MINUTE, Date.now(), groupId, userId);
  }).immediate();
  return getRotationDetail(groupId, userId);
}

export async function verifyEntryDomain(groupId, userId) {
  eligibleOwner(userId);
  const snapshot = getRotationGroup(groupId, userId);
  if (!snapshot.entry_domain || !snapshot.entry_domain_token || snapshot.entry_domain_expires_at <= Date.now()) {
    throw badRequest('Generate a fresh verification record first.', 'ENTRY_CHALLENGE_EXPIRED');
  }
  // An independent resolver bounds work and can be cancelled on timeout.
  const resolver = new dns.Resolver({ timeout: 2000, tries: 1 });
  let timer;
  let records;
  try {
    records = await Promise.race([
      resolver.resolveTxt(`_pdfgenius-verification.${snapshot.entry_domain}`),
      new Promise((_, reject) => {
        timer = setTimeout(() => { resolver.cancel(); reject(new Error('DNS timeout')); }, 4500);
      }),
    ]);
  } catch {
    throw badRequest('The verification TXT record could not be read. Check DNS and try again.', 'ENTRY_DNS_NOT_READY');
  } finally {
    clearTimeout(timer);
  }
  if (!records.some((parts) => parts.join('') === `pdfgenius-verification=${snapshot.entry_domain_token}`)) {
    throw badRequest('The current verification TXT value was not found. Check DNS and try again.', 'ENTRY_PROOF_MISMATCH');
  }
  db.transaction(() => {
    eligibleOwner(userId);
    const current = getRotationGroup(groupId, userId);
    // Random challenge identity survives neither edit-away-and-back nor reissue.
    if (current.entry_domain !== snapshot.entry_domain || current.entry_domain_token !== snapshot.entry_domain_token ||
        current.entry_domain_expires_at <= Date.now()) {
      throw conflict('The domain or challenge changed. Start verification again.', 'ENTRY_CHALLENGE_CHANGED');
    }
    if (db.prepare(`SELECT id FROM rotation_groups WHERE entry_domain = ? COLLATE NOCASE
      AND entry_domain_verified_at IS NOT NULL AND id != ?`).get(current.entry_domain, groupId)) {
      throw conflict('This domain already has a verified claim. Its current group must remove it first.', 'ENTRY_DOMAIN_CLAIMED');
    }
    db.prepare(`UPDATE rotation_groups SET entry_domain_verified_at = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`).run(Date.now(), Date.now(), groupId, userId);
  }).immediate();
  return getRotationDetail(groupId, userId);
}

export function entryHostFromRequest(req) {
  const authority = req.headers.host;
  if (typeof authority !== 'string' || !/^[a-zA-Z0-9.-]+(?::(?:80|443))?$/.test(authority)) {
    throw badRequest('A valid original Host header is required.', 'INVALID_ENTRY_HOST');
  }
  return normalizeEntryDomain(authority.replace(/:(80|443)$/, ''));
}

function eligibleOwner(userId) {
  const user = db.prepare('SELECT plan, role, status FROM users WHERE id = ?').get(userId);
  assertFailoverAccess(user);
  if (user.status !== 'active') throw new ApiError(403, 'ACCOUNT_BLOCKED', 'This account is not active.');
}

export function previewEntryDomain(groupId, userId) {
  eligibleOwner(userId);
  const group = getRotationGroup(groupId, userId);
  if (!group.entry_domain || group.entry_domain_verified_at == null) throw notFound('Verify this entry domain first.');
  return resolveVerifiedEntryDomain(group.entry_domain);
}
