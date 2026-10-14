import crypto from 'node:crypto';
import { db, tx } from '../db.js';

const HOUR = 60 * 60 * 1000;
const TTL = { verify: 24 * HOUR, reset: 1 * HOUR };

// Minimum time between two emails of the same kind to the same person.
export const COOLDOWN_MS = 60 * 1000;

const hash = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const SHAPE = /^[A-Za-z0-9_-]{30,100}$/;

// Creates a link token. Only its hash is stored, so a database leak cannot be used to take over
// accounts, and any older unused token of the same kind stops working.
export function issueToken(userId, kind) {
  const raw = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  tx(() => {
    db.prepare('DELETE FROM email_tokens WHERE user_id = ? AND kind = ?').run(userId, kind);
    db.prepare('INSERT INTO email_tokens (user_id, kind, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, kind, hash(raw), now + TTL[kind], now);
  });
  return raw;
}

// True when an email of this kind was sent to this user too recently.
export function onCooldown(userId, kind) {
  const row = db.prepare('SELECT created_at FROM email_tokens WHERE user_id = ? AND kind = ? ORDER BY id DESC LIMIT 1').get(userId, kind);
  return Boolean(row) && Date.now() - row.created_at < COOLDOWN_MS;
}

// Checks whether a token could still be used, without spending it. Lets the reset page say straight
// away that a link is dead instead of making someone type a new password first.
export function peekToken(raw, kind) {
  if (typeof raw !== 'string' || !SHAPE.test(raw)) return false;
  return Boolean(
    db.prepare('SELECT 1 FROM email_tokens WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?').get(hash(raw), kind, Date.now()),
  );
}

// Spends a token. The single UPDATE makes it atomic, so two simultaneous requests cannot both succeed.
// Returns the user id, or null if the token is unknown, expired or already used.
export function consumeToken(raw, kind) {
  if (typeof raw !== 'string' || !SHAPE.test(raw)) return null;
  const now = Date.now();
  const info = db
    .prepare('UPDATE email_tokens SET used_at = ? WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?')
    .run(now, hash(raw), kind, now);
  if (info.changes !== 1) return null;
  return db.prepare('SELECT user_id FROM email_tokens WHERE token_hash = ?').get(hash(raw)).user_id;
}

export function purgeExpiredTokens() {
  db.prepare('DELETE FROM email_tokens WHERE expires_at < ? OR used_at IS NOT NULL').run(Date.now() - HOUR);
}
