import { db, tx } from '../db.js';
import { ApiError } from '../lib/errors.js';
import { limitsFor } from '../plans.js';
import { getSettings } from '../settings.js';
import { startOfUtcDay } from '../lib/util.js';

const countStmt = {
  pdf: db.prepare("SELECT COUNT(*) AS n FROM operations WHERE user_id = ? AND kind = 'pdf' AND counted = 1"),
  ai: db.prepare("SELECT COUNT(*) AS n FROM operations WHERE user_id = ? AND kind = 'ai' AND counted = 1"),
  aiToday: db.prepare("SELECT COUNT(*) AS n FROM operations WHERE user_id = ? AND kind = 'ai' AND counted = 1 AND created_at >= ?"),
};

// Current usage for a user, including the limits that apply to their plan.
export function getUsage(user) {
  const limits = limitsFor(user.plan);
  const pdfUsed = countStmt.pdf.get(user.id).n + (user.carried_pdf || 0);
  const aiUsed = countStmt.ai.get(user.id).n + (user.carried_ai || 0);
  const aiToday = countStmt.aiToday.get(user.id, startOfUtcDay()).n;
  const pdfLimit = limits.pdfOps;
  const aiWindow = limits.aiQueries === -1 ? 'day' : 'total';
  const aiLimit = aiWindow === 'day' ? (limits.aiDailyQueries || -1) : limits.aiQueries;
  const aiCurrent = aiWindow === 'day' ? aiToday : aiUsed;
  return {
    plan: user.plan,
    pdf: { used: pdfUsed, limit: pdfLimit, remaining: pdfLimit === -1 ? -1 : Math.max(0, pdfLimit - pdfUsed) },
    ai: {
      used: aiCurrent,
      limit: aiLimit,
      window: aiWindow,
      lifetime: aiUsed,
      remaining: aiLimit === -1 ? -1 : Math.max(0, aiLimit - aiCurrent),
    },
    maintenance: getSettings().maintenanceMode,
  };
}

// Atomically check the quota and reserve one slot by inserting a pending, counted row.
// Concurrent requests therefore cannot overshoot the limit. Call fail() to release the slot.
export function reserve(userId, kind, tool, { inputName = null, inputBytes = null, meta = null } = {}) {
  return tx(() => {
    const user = db.prepare('SELECT id, plan, status, carried_pdf, carried_ai FROM users WHERE id = ?').get(userId);
    if (!user || user.status !== 'active') throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'This account is not active.');
    const limits = limitsFor(user.plan);

    if (kind === 'pdf') {
      if (limits.pdfOps !== -1 && countStmt.pdf.get(userId).n + user.carried_pdf >= limits.pdfOps) {
        throw new ApiError(402, 'LIMIT_REACHED', 'You have used all ' + limits.pdfOps + ' free PDF operations. Upgrade to Pro for unlimited processing.', { kind: 'pdf', plan: user.plan });
      }
    } else if (limits.aiQueries !== -1) {
      if (countStmt.ai.get(userId).n + user.carried_ai >= limits.aiQueries) {
        throw new ApiError(402, 'LIMIT_REACHED', 'You have used all ' + limits.aiQueries + ' free AI queries. Upgrade to Pro to keep going.', { kind: 'ai', plan: user.plan });
      }
    } else if (limits.aiDailyQueries && countStmt.aiToday.get(userId, startOfUtcDay()).n >= limits.aiDailyQueries) {
      throw new ApiError(429, 'DAILY_LIMIT_REACHED', 'You have reached the daily fair-use limit of ' + limits.aiDailyQueries + ' AI queries. It resets at midnight UTC.', { kind: 'ai', plan: user.plan });
    }

    const info = db.prepare(
      'INSERT INTO operations (user_id, kind, tool, status, counted, input_name, input_bytes, meta, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)',
    ).run(userId, kind, tool, 'pending', inputName, inputBytes, meta ? JSON.stringify(meta) : null, Date.now());
    return Number(info.lastInsertRowid);
  });
}

export function complete(opId, { outputName, outputPath, outputBytes, outputMime, meta, result, counted = true, expiresAt = null } = {}) {
  db.prepare(
    'UPDATE operations SET status = ?, counted = ?, output_name = ?, output_path = ?, output_bytes = ?, output_mime = ?, meta = COALESCE(?, meta), result = ?, completed_at = ?, expires_at = ? WHERE id = ?',
  ).run('success', counted ? 1 : 0, outputName ?? null, outputPath ?? null, outputBytes ?? null, outputMime ?? null,
    meta ? JSON.stringify(meta) : null, result ?? null, Date.now(), expiresAt, opId);
}

// Releases the reserved quota slot, unless `charge` is set. Timeouts and crashes keep their charge so
// that sending files designed to hang a worker is never free. Quoted file names are removed from the
// stored message, because administrators can read this column and must not see document names.
export function fail(opId, message, { charge = false } = {}) {
  const safe = String(message ?? 'Failed').replace(/"[^"]*"/g, '"file"').slice(0, 500);
  db.prepare('UPDATE operations SET status = ?, counted = ?, error = ?, completed_at = ? WHERE id = ?')
    .run('failed', charge ? 1 : 0, safe, Date.now(), opId);
}

// Operations left pending by a crash must not keep consuming quota.
export function sweepStalePending() {
  const cutoff = Date.now() - 15 * 60 * 1000;
  return db.prepare('UPDATE operations SET status = ?, counted = 0, error = ?, completed_at = ? WHERE status = ? AND created_at < ?')
    .run('failed', 'Interrupted', Date.now(), 'pending', cutoff).changes;
}

// Shape an operations row for the API. The on-disk path is never exposed.
export function operationView(row) {
  if (!row) return null;
  let meta = null;
  try { meta = row.meta ? JSON.parse(row.meta) : null; } catch { /* ignore */ }
  const downloadable = Boolean(row.output_path) && row.status === 'success' && (!row.expires_at || row.expires_at > Date.now());
  return {
    id: row.id,
    kind: row.kind,
    tool: row.tool,
    status: row.status,
    counted: Boolean(row.counted),
    inputName: row.input_name,
    inputBytes: row.input_bytes,
    outputName: row.output_name,
    outputBytes: row.output_bytes,
    meta,
    error: row.error,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    expiresAt: row.expires_at,
    downloadable,
    downloadUrl: downloadable ? '/api/files/' + row.id : null,
    hasResult: Boolean(row.result),
  };
}
