import { db } from '../db.js';
import { normalizeTargetUrl } from './rotations.js';

// A defined first-setup contract, separate from domain-only regulatory/block reports.
export function parsePageStatus(text) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  const fields = {};
  for (const line of text.split(/\r?\n/).filter((line) => line.trim())) {
    const match = line.match(/^\s*(URL|STATUS|REASON)\s*:\s*(.+?)\s*$/i);
    if (!match || fields[match[1].toUpperCase()] !== undefined) return null;
    fields[match[1].toUpperCase()] = match[2];
  }
  const status = fields.STATUS?.toUpperCase();
  if (!['DOWN', 'UP'].includes(status) || !fields.URL || (status === 'DOWN' && !fields.REASON)) return null;
  let url;
  try { url = normalizeTargetUrl(fields.URL); } catch { return null; }
  return {
    pageUrl: url, pageStatus: status, domain: new URL(url).hostname, country: null,
    reason: (fields.REASON || 'Page reported working again').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 240),
  };
}

export function refreshGroupActiveTarget(groupId) {
  const candidate = db.prepare(`
    SELECT id FROM rotation_targets WHERE group_id=? AND enabled=1 AND health='healthy'
      AND telegram_unavailable=0 ORDER BY priority,id LIMIT 1
  `).get(groupId);
  db.prepare('UPDATE rotation_groups SET active_target_id=?, updated_at=? WHERE id=?')
    .run(candidate?.id || null, Date.now(), groupId);
}

export function matchingPageTargets(userId, report) {
  return db.prepare(`
    SELECT t.id, t.group_id, g.name FROM rotation_targets t
    JOIN rotation_groups g ON g.id=t.group_id WHERE g.user_id=? AND t.url=?
  `).all(userId, report.pageUrl);
}

// Caller already holds the receiver revision/eligibility transaction.
export function applyPageStatus(report, matches, automatic) {
  if (!automatic) return 'automation_disabled';
  if (!matches.length) return 'unmatched';
  const unavailable = report.pageStatus === 'DOWN';
  for (const match of matches) {
    db.prepare(`
      UPDATE rotation_targets SET telegram_unavailable=?, telegram_reason=?, telegram_reported_at=?, updated_at=?
      WHERE id=? AND group_id=? AND url=?
    `).run(unavailable ? 1 : 0, unavailable ? report.reason : null, Date.now(), Date.now(),
      match.id, match.group_id, report.pageUrl);
  }
  for (const groupId of new Set(matches.map((match) => match.group_id))) refreshGroupActiveTarget(groupId);
  return unavailable ? 'marked_unavailable' : 'restored';
}
