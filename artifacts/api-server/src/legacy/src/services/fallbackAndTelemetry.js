import { db } from '../db.js';
import { ApiError, conflict, notFound } from '../lib/errors.js';
import { checkTarget, normalizeTargetUrl } from './rotations.js';

const MAX_FALLBACK_TARGETS = 20;
const iso = (value) => value == null ? null : new Date(Number(value)).toISOString();

function fallbackView(row) {
  return {
    id: Number(row.id),
    url: row.url,
    label: row.label,
    enabled: Boolean(row.enabled),
    health: row.health,
    httpStatus: row.http_status == null ? null : Number(row.http_status),
    responseTimeMs: row.response_time_ms == null ? null : Number(row.response_time_ms),
    lastCheckedAt: iso(row.last_checked_at),
    lastError: row.last_error || null,
  };
}

/**
 * Safely appends an incoming sub-path and query params onto a validated
 * HTTP(S) destination URL without ever changing its protocol, host, or port,
 * and without overwriting existing destination query params (e.g. siteId).
 */
export function appendForwardedPathAndQuery(destinationUrl, { subPath = '', query = null } = {}) {
  let target;
  try {
    target = new URL(destinationUrl);
  } catch {
    return destinationUrl;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return destinationUrl;

  const cleanSub = String(subPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');

  if (cleanSub && (target.pathname === '/' || target.pathname === '')) {
    target.pathname = '/' + cleanSub;
  }

  if (query && typeof query === 'object') {
    for (const [key, rawVal] of Object.entries(query)) {
      if (key === 'path' || key === 'timestamp' || !key || key.length > 100) continue;
      if (target.searchParams.has(key)) continue;
      const val = Array.isArray(rawVal) ? rawVal[0] : rawVal;
      if (typeof val === 'string' && val.length <= 500) {
        target.searchParams.set(key, val);
      }
    }
  }
  return target.toString();
}

export function listFallbackPool(userId) {
  return db.prepare('SELECT * FROM global_fallback_targets WHERE user_id = ? ORDER BY id')
    .all(userId)
    .map(fallbackView);
}

export function listHealthyFallbackPool(userId) {
  return db.prepare(`
    SELECT url, label FROM global_fallback_targets
    WHERE user_id = ? AND enabled = 1 AND health = 'healthy'
    ORDER BY id
  `).all(userId);
}

export function addFallbackTarget(userId, { url: rawUrl, label }) {
  const url = normalizeTargetUrl(rawUrl);
  const safeLabel = String(label || '').trim() || new URL(url).hostname;
  const now = Date.now();
  const count = db.prepare('SELECT COUNT(*) AS n FROM global_fallback_targets WHERE user_id = ?').get(userId).n;
  if (count >= MAX_FALLBACK_TARGETS) {
    throw new ApiError(403, 'FALLBACK_POOL_LIMIT', `You can keep up to ${MAX_FALLBACK_TARGETS} domains in your global fallback pool.`);
  }
  try {
    db.prepare(`
      INSERT INTO global_fallback_targets (user_id, url, label, enabled, created_at, updated_at)
      VALUES (?, ?, ?, 1, ?, ?)
    `).run(userId, url, safeLabel.slice(0, 100), now, now);
  } catch (error) {
    if (String(error?.code).startsWith('SQLITE_CONSTRAINT')) {
      throw conflict('That URL is already in your global fallback pool.', 'DUPLICATE_TARGET');
    }
    throw error;
  }
  return listFallbackPool(userId);
}

export function updateFallbackTarget(userId, targetId, patch) {
  const current = db.prepare('SELECT * FROM global_fallback_targets WHERE id = ? AND user_id = ?').get(targetId, userId);
  if (!current) throw notFound('That fallback domain is not in your pool.');
  const fields = [];
  const values = [];
  if (patch.url !== undefined) {
    const url = normalizeTargetUrl(patch.url);
    if (url !== current.url && db.prepare('SELECT 1 FROM global_fallback_targets WHERE user_id = ? AND url = ? AND id != ?').get(userId, url, targetId)) {
      throw conflict('That URL is already in your global fallback pool.', 'DUPLICATE_TARGET');
    }
    fields.push('url = ?', "health = 'unknown'", 'http_status = NULL', 'response_time_ms = NULL', 'last_checked_at = NULL', 'last_error = NULL');
    values.push(url);
  }
  if (patch.label !== undefined) {
    fields.push('label = ?');
    values.push(String(patch.label || '').trim().slice(0, 100) || current.label);
  }
  if (patch.enabled !== undefined) {
    fields.push('enabled = ?');
    values.push(patch.enabled ? 1 : 0);
  }
  if (fields.length) {
    fields.push('updated_at = ?');
    values.push(Date.now(), targetId, userId);
    db.prepare(`UPDATE global_fallback_targets SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`).run(...values);
  }
  return listFallbackPool(userId);
}

export function deleteFallbackTarget(userId, targetId) {
  const res = db.prepare('DELETE FROM global_fallback_targets WHERE id = ? AND user_id = ?').run(targetId, userId);
  if (!res.changes) throw notFound('That fallback domain is not in your pool.');
  return listFallbackPool(userId);
}

export async function checkFallbackPool(userId) {
  const rows = db.prepare('SELECT * FROM global_fallback_targets WHERE user_id = ? AND enabled = 1 ORDER BY id').all(userId);
  const outcomes = await Promise.all(rows.map(async (row) => ({
    row,
    result: await checkTarget(row.url, { retry: false, deepCheck: false }),
  })));
  const now = Date.now();
  const update = db.prepare(`
    UPDATE global_fallback_targets
    SET health = ?, http_status = ?, response_time_ms = ?, last_checked_at = ?, last_error = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `);
  db.transaction(() => {
    for (const { row, result } of outcomes) {
      update.run(result.health, result.httpStatus, result.responseTimeMs, now, result.error, now, row.id, userId);
    }
  }).immediate();
  const targets = listFallbackPool(userId);
  return {
    checkedCount: outcomes.length,
    healthyCount: targets.filter((t) => t.enabled && t.health === 'healthy').length,
    targets,
  };
}

/**
 * Records visitor-reported hits and blocked skips for a public failover slug.
 * Strictly ignores any URL not configured on that group or its owner's pool.
 */
export function recordVisitorBeacon(slug, payload) {
  const group = db.prepare('SELECT id, user_id FROM rotation_groups WHERE slug = ? COLLATE NOCASE').get(slug);
  if (!group) return false;

  const validUrls = new Set();
  for (const row of db.prepare('SELECT url FROM rotation_targets WHERE group_id = ?').all(group.id)) {
    validUrls.add(row.url);
  }
  for (const row of db.prepare('SELECT url FROM global_fallback_targets WHERE user_id = ? AND enabled = 1').all(group.user_id)) {
    validUrls.add(row.url);
  }

  const normalize = (raw) => {
    if (typeof raw !== 'string' || !raw) return '';
    try { return normalizeTargetUrl(raw); } catch { return ''; }
  };
  const activeUrl = normalize(payload?.active);
  const blockedUrls = (Array.isArray(payload?.blocked) ? payload.blocked : []).slice(0, 30).map(normalize);
  const now = Date.now();

  // Also strip forwarded query/path back down to match the configured base URL origin+pathname if needed
  const resolveConfigured = (raw) => {
    const exact = normalize(raw);
    if (exact && validUrls.has(exact)) return exact;
    if (!exact) return '';
    try {
      const parsed = new URL(exact);
      for (const candidate of validUrls) {
        const candUrl = new URL(candidate);
        if (candUrl.origin === parsed.origin && (candUrl.pathname === parsed.pathname || candUrl.pathname === '/')) {
          return candidate;
        }
      }
    } catch { /* ignore */ }
    return '';
  };

  const upsertHit = db.prepare(`
    INSERT INTO rotation_target_stats (group_id, target_url, hits, blocks, last_hit_at, last_block_at)
    VALUES (?, ?, 1, 0, ?, NULL)
    ON CONFLICT(group_id, target_url) DO UPDATE SET hits = hits + 1, last_hit_at = excluded.last_hit_at
  `);
  const upsertBlock = db.prepare(`
    INSERT INTO rotation_target_stats (group_id, target_url, hits, blocks, last_hit_at, last_block_at)
    VALUES (?, ?, 0, 1, NULL, ?)
    ON CONFLICT(group_id, target_url) DO UPDATE SET blocks = blocks + 1, last_block_at = excluded.last_block_at
  `);

  db.transaction(() => {
    const matchedActive = resolveConfigured(activeUrl);
    if (matchedActive) upsertHit.run(group.id, matchedActive, now);
    const seen = new Set();
    for (const rawBlocked of blockedUrls) {
      const matched = resolveConfigured(rawBlocked);
      if (!matched || seen.has(matched)) continue;
      seen.add(matched);
      upsertBlock.run(group.id, matched, now);
    }
  }).immediate();
  return true;
}

export function getGroupTargetStats(groupId, userId) {
  const group = db.prepare('SELECT id FROM rotation_groups WHERE id = ? AND user_id = ?').get(groupId, userId);
  if (!group) throw notFound('That failover group is not in your account.');
  const rows = db.prepare('SELECT target_url, hits, blocks, last_hit_at, last_block_at FROM rotation_target_stats WHERE group_id = ?').all(groupId);
  const stats = {};
  for (const row of rows) {
    stats[row.target_url] = {
      hits: Number(row.hits || 0),
      blocks: Number(row.blocks || 0),
      lastHitAt: iso(row.last_hit_at),
      lastBlockAt: iso(row.last_block_at),
    };
  }
  return { ok: true, stats };
}
