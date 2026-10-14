import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config, looksLikePlaceholder } from '../config.js';
import { db, logActivity, tx } from '../db.js';
import { deleteUserFiles } from './storage.js';

export const COOKIE_NAME = 'pg_token';
const DAY_MS = 24 * 60 * 60 * 1000;

// Compared against when an email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-1', config.bcryptRounds);

export const hashPassword = (password) => bcrypt.hash(password, config.bcryptRounds);
export const verifyPassword = (password, hash) => bcrypt.compare(password, hash || DUMMY_HASH);

export function signToken(user) {
  return jwt.sign({ sub: String(user.id), tv: user.token_version }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: config.jwtExpiresDays + 'd',
    jwtid: crypto.randomUUID(),
  });
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
}

// Signing out revokes the token itself, so a copied cookie stops working immediately
// (without signing the user out of their other devices).
export function revokeToken(payload) {
  if (!payload?.jti) return;
  const expires = payload.exp ? payload.exp * 1000 : Date.now() + config.jwtExpiresDays * DAY_MS;
  db.prepare('INSERT OR IGNORE INTO revoked_tokens (jti, expires_at) VALUES (?, ?)').run(payload.jti, expires);
}

export const isRevoked = (jti) => Boolean(jti) && Boolean(db.prepare('SELECT 1 FROM revoked_tokens WHERE jti = ?').get(jti));

const cookieBase = () => ({ httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });

export function setAuthCookie(res, token) {
  res.cookie(COOKIE_NAME, token, { ...cookieBase(), maxAge: config.jwtExpiresDays * DAY_MS });
}

export function clearAuthCookie(res) {
  res.clearCookie(COOKIE_NAME, cookieBase());
}

export const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  plan: u.plan,
  planActivatedAt: u.plan_activated_at,
  status: u.status,
  emailVerified: Boolean(u.email_verified),
  createdAt: u.created_at,
  lastLoginAt: u.last_login_at,
});

export const getUserById = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
export const getUserByEmail = (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim().toLowerCase());

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .refine((p) => Buffer.byteLength(p, 'utf8') <= 72, 'Password is too long (72 bytes maximum).')
  .refine((p) => /[A-Za-z]/.test(p) && /[0-9]/.test(p), 'Password must contain at least one letter and one number.');

export const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address.').max(160);
export const nameSchema = z.string().trim().min(2, 'Name must be at least 2 characters.').max(80);

export const emailHash = (email) => crypto.createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex');

export async function createUser({ name, email, password, role = 'user', emailVerified = false }) {
  const hash = await hashPassword(password);
  const lower = email.toLowerCase();
  const id = tx(() => {
    const info = db
      .prepare('INSERT INTO users (name, email, password_hash, role, email_verified, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(name, lower, hash, role, emailVerified ? 1 : 0, Date.now());
    const newId = Number(info.lastInsertRowid);
    // An address that used up its free allowance before deleting its account keeps that usage.
    const tomb = db.prepare('SELECT pdf_used, ai_used FROM usage_tombstones WHERE email_hash = ?').get(emailHash(lower));
    if (tomb) db.prepare('UPDATE users SET carried_pdf = ?, carried_ai = ? WHERE id = ?').run(tomb.pdf_used, tomb.ai_used, newId);
    return newId;
  });
  return getUserById(id);
}

// Deletes an account and everything that belongs to it. Payment records are kept for accounting
// (they lose their link to the user), and the free allowance already used is remembered.
export async function removeUser(user) {
  const used = (kind) => db.prepare("SELECT COUNT(*) AS n FROM operations WHERE user_id = ? AND kind = ? AND counted = 1").get(user.id, kind).n;
  const pdf = used('pdf') + (user.carried_pdf || 0);
  const ai = used('ai') + (user.carried_ai || 0);
  db.prepare(
    `INSERT INTO usage_tombstones (email_hash, pdf_used, ai_used, deleted_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(email_hash) DO UPDATE SET pdf_used = MAX(pdf_used, excluded.pdf_used), ai_used = MAX(ai_used, excluded.ai_used), deleted_at = excluded.deleted_at`,
  ).run(emailHash(user.email), pdf, ai, Date.now());
  await deleteUserFiles(user.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
}

// Make sure the administrator from the environment exists. Never overwrites an existing password.
export async function seedAdmin() {
  const { email, password, name } = config.admin;
  if (!email || !password) {
    console.warn('[admin] ADMIN_EMAIL / ADMIN_PASSWORD not set, so no administrator account was created.');
    return;
  }
  const existing = getUserByEmail(email);
  if (existing) {
    // Never promote an account that already exists: anyone could have registered that address first.
    if (existing.role !== 'admin') {
      console.error('[admin] ADMIN_EMAIL is already registered as a normal account, so it was NOT made an administrator. Set ADMIN_EMAIL to an address nobody has registered yet.');
    }
    return;
  }
  const strong = passwordSchema.safeParse(password).success && !(config.isProd && (password.length < 10 || looksLikePlaceholder(password)));
  if (!strong) {
    console.warn('[admin] ADMIN_PASSWORD is too weak or looks like an example value (use 10+ characters with letters and numbers). Administrator not created.');
    return;
  }
  const admin = await createUser({ name, email, password, role: 'admin', emailVerified: true });
  logActivity(admin.id, 'register', 'Administrator account created');
  console.log('[admin] Administrator account created for ' + email);
}
