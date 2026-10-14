import express from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { passwordLimiter } from '../middleware/security.js';
import { queuePasswordChangedEmail } from '../services/accountEmails.js';
import { ApiError, asyncHandler } from '../lib/errors.js';
import { db, logActivity } from '../db.js';
import { limitsFor } from '../plans.js';
import { DAY, startOfUtcDay } from '../lib/util.js';
import { getUsage, operationView } from '../services/usage.js';
import { paymentView } from '../services/payments.js';
import {
  clearAuthCookie, getUserById, hashPassword, nameSchema, passwordSchema, publicUser,
  removeUser, revokeToken, setAuthCookie, signToken, verifyPassword,
} from '../services/auth.js';

export const meRouter = express.Router();
meRouter.use(requireAuth);

meRouter.get('/dashboard', (req, res) => {
  const uid = req.user.id;
  const usage = getUsage(req.user);
  const recent = db.prepare('SELECT * FROM operations WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 8').all(uid);
  const activity = db.prepare('SELECT id, type, detail, created_at FROM activity WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 10').all(uid);
  const byTool = db
    .prepare("SELECT tool, kind, COUNT(*) AS n FROM operations WHERE user_id = ? AND status = 'success' GROUP BY tool, kind ORDER BY n DESC")
    .all(uid);
  const totals = db
    .prepare("SELECT COUNT(*) AS total, SUM(status = 'failed') AS failed, SUM(status = 'success') AS ok FROM operations WHERE user_id = ?")
    .get(uid);
  const since = startOfUtcDay() - 13 * DAY;
  const days = db
    .prepare("SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS day, kind, COUNT(*) AS n FROM operations WHERE user_id = ? AND status = 'success' AND created_at >= ? GROUP BY day, kind")
    .all(uid, since);
  const series = [];
  for (let i = 13; i >= 0; i--) {
    const day = new Date(startOfUtcDay() - i * DAY).toISOString().slice(0, 10);
    series.push({
      day,
      pdf: days.find((d) => d.day === day && d.kind === 'pdf')?.n ?? 0,
      ai: days.find((d) => d.day === day && d.kind === 'ai')?.n ?? 0,
    });
  }
  const documents = db.prepare('SELECT COUNT(*) AS n FROM documents WHERE user_id = ?').get(uid).n;
  const payment = db.prepare('SELECT * FROM payments WHERE user_id = ? AND status = ? ORDER BY paid_at DESC LIMIT 1').get(uid, 'paid');

  res.json({
    ok: true,
    user: publicUser(req.user),
    usage,
    limits: limitsFor(req.user.plan),
    stats: { total: totals.total, succeeded: totals.ok ?? 0, failed: totals.failed ?? 0, documents, byTool },
    series,
    recent: recent.map(operationView),
    activity: activity.map((a) => ({ id: a.id, type: a.type, detail: a.detail, createdAt: a.created_at })),
    lastPayment: payment ? paymentView(payment) : null,
  });
});

meRouter.get('/activity', (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const rows = db.prepare('SELECT id, type, detail, created_at FROM activity WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(req.user.id, limit);
  res.json({ ok: true, items: rows.map((a) => ({ id: a.id, type: a.type, detail: a.detail, createdAt: a.created_at })) });
});

meRouter.patch('/profile', (req, res) => {
  const body = z.object({ name: nameSchema }).parse(req.body);
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(body.name, req.user.id);
  logActivity(req.user.id, 'profile_updated', 'Name changed', req.ip);
  res.json({ ok: true, user: publicUser(getUserById(req.user.id)) });
});

// Changing the password signs out every other device by bumping the token version.
meRouter.post(
  '/password',
  passwordLimiter,
  asyncHandler(async (req, res) => {
    const body = z.object({ currentPassword: z.string().min(1, 'Enter your current password.').max(200), newPassword: passwordSchema }).parse(req.body);
    if (!(await verifyPassword(body.currentPassword, req.user.password_hash))) {
      throw new ApiError(400, 'WRONG_PASSWORD', 'Your current password is not correct.');
    }
    if (body.currentPassword === body.newPassword) throw new ApiError(400, 'SAME_PASSWORD', 'Choose a new password that is different from the current one.');
    const hash = await hashPassword(body.newPassword);
    db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(hash, req.user.id);
    logActivity(req.user.id, 'password_changed', 'Password changed and other sessions signed out', req.ip);
    queuePasswordChangedEmail(req.user);
    setAuthCookie(res, signToken(getUserById(req.user.id)));
    res.json({ ok: true });
  }),
);

meRouter.delete(
  '/account',
  passwordLimiter,
  asyncHandler(async (req, res) => {
    const body = z.object({ password: z.string().min(1, 'Enter your password to confirm.').max(200) }).parse(req.body);
    if (!(await verifyPassword(body.password, req.user.password_hash))) throw new ApiError(400, 'WRONG_PASSWORD', 'That password is not correct.');
    if (req.user.role === 'admin') {
      const admins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'").get().n;
      if (admins <= 1) throw new ApiError(400, 'LAST_ADMIN', 'You are the only administrator, so this account cannot be deleted.');
    }
    revokeToken(req.session);
    await removeUser(req.user);
    clearAuthCookie(res);
    res.json({ ok: true });
  }),
);
