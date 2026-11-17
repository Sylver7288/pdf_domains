import express from 'express';
import { z } from 'zod';
import { requireAdmin } from '../middleware/auth.js';
import { ApiError, asyncHandler, notFound } from '../lib/errors.js';
import { aiConfigured, config, cryptoConfigured, paymentsConfigured, stripeConfigured } from '../config.js';
import { db, logAdmin, logActivity } from '../db.js';
import { DAY, startOfUtcDay } from '../lib/util.js';
import { getSettings, updateSettings, settingsSchema } from '../settings.js';
import { automaticFeatures, limitsFor } from '../plans.js';
import { getUsage, operationView } from '../services/usage.js';
import { paymentView } from '../services/payments.js';
import { cleanupExpired } from '../services/storage.js';
import { getUserById, nameSchema, publicUser, removeUser } from '../services/auth.js';
import { domainView, runMonitor, todayUtc } from '../services/domains.js';

export const adminRouter = express.Router();
adminRouter.use(requireAdmin);

const paging = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

// Escape LIKE wildcards so a search for "50%" does not match everything.
const like = (q) => '%' + q.replace(/[%_\x5c]/g, (c) => '\x5c' + c) + '%';

function dayKeys(count) {
  const keys = [];
  for (let i = count - 1; i >= 0; i--) keys.push(new Date(startOfUtcDay() - i * DAY).toISOString().slice(0, 10));
  return keys;
}

adminRouter.get('/stats', (req, res) => {
  const today = startOfUtcDay();
  const week = today - 6 * DAY;
  const one = (sql, ...a) => db.prepare(sql).get(...a);

  const users = one('SELECT COUNT(*) AS total, SUM(plan = ?) AS pro, SUM(status = ?) AS suspended, SUM(role = ?) AS admins FROM users', 'pro', 'suspended', 'admin');
  const newToday = one('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', today).n;
  const newWeek = one('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', week).n;
  const revenue = one("SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n FROM payments WHERE status = 'paid'");
  const pending = one("SELECT COUNT(*) AS n FROM payments WHERE status = 'created'").n;
  const ops = one("SELECT COUNT(*) AS total, SUM(kind = 'pdf' AND status = 'success') AS pdf, SUM(kind = 'ai' AND status = 'success') AS ai, SUM(status = 'failed') AS failed FROM operations");
  const opsToday = one("SELECT SUM(kind = 'pdf' AND status = 'success') AS pdf, SUM(kind = 'ai' AND status = 'success') AS ai FROM operations WHERE created_at >= ?", today);
  const storage = one('SELECT COALESCE(SUM(output_bytes), 0) AS bytes, COUNT(*) AS files FROM operations WHERE output_path IS NOT NULL');
  const tools = db.prepare("SELECT tool, kind, COUNT(*) AS n FROM operations WHERE status = 'success' GROUP BY tool, kind ORDER BY n DESC").all();

  const since = today - 13 * DAY;
  const dayExpr = "strftime('%Y-%m-%d', created_at / 1000, 'unixepoch')";
  const signups = db.prepare('SELECT ' + dayExpr + ' AS day, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY day').all(since);
  const opRows = db.prepare('SELECT ' + dayExpr + " AS day, kind, COUNT(*) AS n FROM operations WHERE status = 'success' AND created_at >= ? GROUP BY day, kind").all(since);
  const payRows = db.prepare("SELECT strftime('%Y-%m-%d', paid_at / 1000, 'unixepoch') AS day, SUM(amount) AS n FROM payments WHERE status = 'paid' AND paid_at >= ? GROUP BY day").all(since);
  const series = dayKeys(14).map((day) => ({
    day,
    signups: signups.find((r) => r.day === day)?.n ?? 0,
    pdf: opRows.find((r) => r.day === day && r.kind === 'pdf')?.n ?? 0,
    ai: opRows.find((r) => r.day === day && r.kind === 'ai')?.n ?? 0,
    revenue: payRows.find((r) => r.day === day)?.n ?? 0,
  }));

  res.json({
    ok: true,
    users: { total: users.total, pro: users.pro ?? 0, free: users.total - (users.pro ?? 0), suspended: users.suspended ?? 0, admins: users.admins ?? 0, newToday, newWeek },
    revenue: { totalPaise: revenue.total, payments: revenue.n, pending },
    operations: { total: ops.total, pdf: ops.pdf ?? 0, ai: ops.ai ?? 0, failed: ops.failed ?? 0, todayPdf: opsToday.pdf ?? 0, todayAi: opsToday.ai ?? 0 },
    storage: { bytes: storage.bytes, files: storage.files },
    tools,
    series,
    system: {
      aiConfigured: aiConfigured(),
      paymentsConfigured: paymentsConfigured(),
      stripeConfigured: stripeConfigured(),
      cryptoConfigured: cryptoConfigured(),
    },
  });
});

const USER_COLUMNS = `u.id, u.name, u.email, u.role, u.plan, u.plan_activated_at, u.status, u.email_verified, u.created_at, u.last_login_at,
  (SELECT COUNT(*) FROM operations o WHERE o.user_id = u.id AND o.kind = 'pdf' AND o.counted = 1) AS pdf_used,
  (SELECT COUNT(*) FROM operations o WHERE o.user_id = u.id AND o.kind = 'ai' AND o.counted = 1) AS ai_used`;

const userRow = (r) => ({ ...publicUser(r), pdfUsed: r.pdf_used, aiUsed: r.ai_used });

adminRouter.get('/users', (req, res) => {
  const q = paging
    .extend({
      q: z.string().trim().max(100).optional(),
      plan: z.enum(['free', 'pro']).optional(),
      status: z.enum(['active', 'suspended']).optional(),
      role: z.enum(['user', 'admin']).optional(),
    })
    .parse(req.query);
  const where = [];
  const args = [];
  if (q.q) {
    where.push("(u.name LIKE ? ESCAPE '\x5c' OR u.email LIKE ? ESCAPE '\x5c')");
    args.push(like(q.q), like(q.q));
  }
  for (const key of ['plan', 'status', 'role']) {
    if (q[key]) {
      where.push('u.' + key + ' = ?');
      args.push(q[key]);
    }
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = db.prepare('SELECT COUNT(*) AS n FROM users u' + clause).get(...args).n;
  const rows = db
    .prepare('SELECT ' + USER_COLUMNS + ' FROM users u' + clause + ' ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?')
    .all(...args, q.pageSize, (q.page - 1) * q.pageSize);
  res.json({ ok: true, items: rows.map(userRow), total, page: q.page, pageSize: q.pageSize });
});

function targetUser(req) {
  const id = Number(req.params.id);
  const user = Number.isInteger(id) ? getUserById(id) : null;
  if (!user) throw notFound('User not found.');
  return user;
}

adminRouter.get('/users/:id', (req, res) => {
  const user = targetUser(req);
  const row = db.prepare('SELECT ' + USER_COLUMNS + ' FROM users u WHERE u.id = ?').get(user.id);
  // Only metadata is shown. Administrators cannot see file names, AI questions or answers.
  const recent = db
    .prepare('SELECT id, kind, tool, status, counted, input_bytes, output_bytes, error, created_at, completed_at FROM operations WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20')
    .all(user.id)
    .map((o) => ({ ...operationView({ ...o, input_name: null, output_name: null, output_path: null, meta: null, result: null }) }));
  const payments = db.prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 20').all(user.id).map(paymentView);
  const activity = db
    .prepare('SELECT id, type, detail, ip, created_at FROM activity WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20')
    .all(user.id)
    .map((a) => ({ id: a.id, type: a.type, detail: a.detail, ip: a.ip, createdAt: a.created_at }));
  const documents = db.prepare('SELECT COUNT(*) AS n FROM documents WHERE user_id = ?').get(user.id).n;
  res.json({ ok: true, user: userRow(row), usage: getUsage(user), limits: limitsFor(user.plan), recent, payments, activity, documents });
});

function activeAdminCount() {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'").get().n;
}

adminRouter.patch('/users/:id', (req, res) => {
  const user = targetUser(req);
  const body = z
    .object({
      name: nameSchema.optional(),
      plan: z.enum(['free', 'pro']).optional(),
      status: z.enum(['active', 'suspended']).optional(),
      role: z.enum(['user', 'admin']).optional(),
      emailVerified: z.boolean().optional(),
    })
    .parse(req.body);
  const self = user.id === req.user.id;
  const changes = [];

  if (body.status !== undefined && body.status !== user.status) {
    if (self) throw new ApiError(400, 'SELF_CHANGE', 'You cannot suspend your own account.');
    if (user.role === 'admin' && body.status === 'suspended' && activeAdminCount() <= 1) throw new ApiError(400, 'LAST_ADMIN', 'At least one active administrator is required.');
    db.prepare('UPDATE users SET status = ?, token_version = token_version + 1 WHERE id = ?').run(body.status, user.id);
    logActivity(user.id, 'status_changed_by_admin', 'Status set to ' + body.status);
    changes.push('status=' + body.status);
  }
  if (body.role !== undefined && body.role !== user.role) {
    if (self) throw new ApiError(400, 'SELF_CHANGE', 'You cannot change your own role.');
    if (user.role === 'admin' && body.role !== 'admin' && activeAdminCount() <= 1) throw new ApiError(400, 'LAST_ADMIN', 'At least one active administrator is required.');
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, user.id);
    logActivity(user.id, 'role_changed', 'Role set to ' + body.role);
    changes.push('role=' + body.role);
  }
  if (body.plan !== undefined && body.plan !== user.plan) {
    db.prepare('UPDATE users SET plan = ?, plan_activated_at = ? WHERE id = ?').run(body.plan, body.plan === 'pro' ? Date.now() : null, user.id);
    logActivity(user.id, 'plan_changed_by_admin', 'Plan set to ' + body.plan);
    changes.push('plan=' + body.plan);
  }
  if (body.emailVerified !== undefined && Boolean(user.email_verified) !== body.emailVerified) {
    db.prepare('UPDATE users SET email_verified = ? WHERE id = ?').run(body.emailVerified ? 1 : 0, user.id);
    logActivity(user.id, 'email_verified_by_admin', body.emailVerified ? 'Email marked as verified' : 'Email marked as unverified');
    changes.push('emailVerified=' + body.emailVerified);
  }
  if (body.name !== undefined && body.name !== user.name) {
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(body.name, user.id);
    changes.push('name');
  }
  if (changes.length) logAdmin(req.user, 'user.update', user.id, { changes });
  const row = db.prepare('SELECT ' + USER_COLUMNS + ' FROM users u WHERE u.id = ?').get(user.id);
  res.json({ ok: true, user: userRow(row) });
});

// Resets the counters that limit the user (their history stays visible).
adminRouter.post('/users/:id/reset-usage', (req, res) => {
  const user = targetUser(req);
  const info = db.prepare('UPDATE operations SET counted = 0 WHERE user_id = ? AND counted = 1').run(user.id);
  db.prepare('UPDATE users SET carried_pdf = 0, carried_ai = 0 WHERE id = ?').run(user.id);
  logActivity(user.id, 'usage_reset_by_admin', info.changes + ' operations no longer count toward limits');
  logAdmin(req.user, 'user.reset_usage', user.id, { operations: info.changes });
  res.json({ ok: true, reset: info.changes, usage: getUsage(user) });
});

adminRouter.delete(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const user = targetUser(req);
    if (user.id === req.user.id) throw new ApiError(400, 'SELF_CHANGE', 'You cannot delete your own account here. Use the profile page instead.');
    if (user.role === 'admin' && activeAdminCount() <= 1) throw new ApiError(400, 'LAST_ADMIN', 'At least one active administrator is required.');
    await removeUser(user);
    logAdmin(req.user, 'user.delete', user.id, { email: user.email });
    res.json({ ok: true });
  }),
);

adminRouter.get('/payments', (req, res) => {
  const q = paging
    .extend({ status: z.enum(['created', 'paid', 'failed']).optional(), q: z.string().trim().max(100).optional() })
    .parse(req.query);
  const where = [];
  const args = [];
  if (q.status) {
    where.push('p.status = ?');
    args.push(q.status);
  }
  if (q.q) {
    where.push("(COALESCE(u.email, p.user_email) LIKE ? ESCAPE '\x5c' OR p.razorpay_order_id LIKE ? ESCAPE '\x5c' OR p.razorpay_payment_id LIKE ? ESCAPE '\x5c')");
    args.push(like(q.q), like(q.q), like(q.q));
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const base = ' FROM payments p LEFT JOIN users u ON u.id = p.user_id' + clause;
  const total = db.prepare('SELECT COUNT(*) AS n' + base).get(...args).n;
  const rows = db
    .prepare('SELECT p.*, COALESCE(u.email, p.user_email) AS shown_email, u.name AS user_name' + base + ' ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?')
    .all(...args, q.pageSize, (q.page - 1) * q.pageSize);
  const summary = db
    .prepare("SELECT COALESCE(SUM(CASE WHEN status = 'paid' THEN amount END), 0) AS paidTotal, SUM(status = 'paid') AS paid, SUM(status = 'created') AS pending, SUM(status = 'failed') AS failed FROM payments")
    .get();
  res.json({
    ok: true,
    items: rows.map((p) => ({ ...paymentView(p), userId: p.user_id, userEmail: p.shown_email, userName: p.user_name || (p.user_id ? '' : 'Deleted account'), userDeleted: p.user_id === null })),
    total, page: q.page, pageSize: q.pageSize,
    summary: { paidTotalPaise: summary.paidTotal, paid: summary.paid ?? 0, pending: summary.pending ?? 0, failed: summary.failed ?? 0 },
  });
});

// Platform-wide activity feed. Metadata only: no file names, questions or answers.
adminRouter.get('/operations', (req, res) => {
  const q = paging
    .extend({
      kind: z.enum(['pdf', 'ai']).optional(),
      status: z.enum(['success', 'failed', 'pending']).optional(),
      tool: z.string().trim().max(40).optional(),
      userId: z.coerce.number().int().positive().optional(),
    })
    .parse(req.query);
  const where = [];
  const args = [];
  for (const [col, val] of [['kind', q.kind], ['status', q.status], ['tool', q.tool], ['user_id', q.userId]]) {
    if (val) {
      where.push('o.' + col + ' = ?');
      args.push(val);
    }
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = db.prepare('SELECT COUNT(*) AS n FROM operations o' + clause).get(...args).n;
  const rows = db
    .prepare('SELECT o.id, o.user_id, o.kind, o.tool, o.status, o.counted, o.input_bytes, o.output_bytes, o.error, o.created_at, o.completed_at, u.email AS user_email FROM operations o JOIN users u ON u.id = o.user_id' + clause + ' ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?')
    .all(...args, q.pageSize, (q.page - 1) * q.pageSize);
  res.json({
    ok: true,
    items: rows.map((o) => ({
      id: o.id, userId: o.user_id, userEmail: o.user_email, kind: o.kind, tool: o.tool, status: o.status, counted: Boolean(o.counted),
      inputBytes: o.input_bytes, outputBytes: o.output_bytes, error: o.error, createdAt: o.created_at, completedAt: o.completed_at,
    })),
    total, page: q.page, pageSize: q.pageSize,
  });
});

// Every monitored domain on the platform, soonest expiry first.
adminRouter.get('/domains', (req, res) => {
  const q = paging
    .extend({
      q: z.string().trim().max(100).optional(),
      state: z.enum(['expired', 'critical', 'soon', 'ok', 'unknown', 'failing']).optional(),
    })
    .parse(req.query);
  const today = todayUtc();
  const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
  const where = [];
  const args = [];
  if (q.q) {
    where.push("(d.name LIKE ? ESCAPE '\x5c' OR u.email LIKE ? ESCAPE '\x5c' OR d.label LIKE ? ESCAPE '\x5c')");
    args.push(like(q.q), like(q.q), like(q.q));
  }
  const states = {
    expired: ['d.expires_on < ?', [today]],
    critical: ['d.expires_on BETWEEN ? AND ?', [today, plus(7)]],
    soon: ['d.expires_on > ? AND d.expires_on <= ?', [plus(7), plus(30)]],
    ok: ['d.expires_on > ?', [plus(30)]],
    unknown: ['d.expires_on IS NULL', []],
    failing: ['d.last_error IS NOT NULL', []],
  };
  if (q.state) {
    where.push(states[q.state][0]);
    args.push(...states[q.state][1]);
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const base = ' FROM domains d JOIN users u ON u.id = d.user_id' + clause;
  const total = db.prepare('SELECT COUNT(*) AS n' + base).get(...args).n;
  const rows = db
    .prepare('SELECT d.*, u.email AS user_email' + base + ' ORDER BY d.expires_on IS NULL, d.expires_on, d.name LIMIT ? OFFSET ?')
    .all(...args, q.pageSize, (q.page - 1) * q.pageSize);
  const s = db.prepare(`SELECT COUNT(*) AS total, COUNT(DISTINCT user_id) AS users,
      SUM(expires_on < @today) AS expired, SUM(expires_on BETWEEN @today AND @d7) AS critical,
      SUM(expires_on > @d7 AND expires_on <= @d30) AS soon, SUM(expires_on IS NULL) AS unknown,
      SUM(last_error IS NOT NULL) AS failing FROM domains`).get({ today, d7: plus(7), d30: plus(30) });
  const sentToday = db.prepare('SELECT COUNT(*) AS n FROM domain_alerts WHERE created_at >= ?').get(startOfUtcDay()).n;
  res.json({
    ok: true,
    items: rows.map((r) => ({ ...domainView(r, today), userId: r.user_id, userEmail: r.user_email })),
    total, page: q.page, pageSize: q.pageSize,
    summary: {
      total: s.total, users: s.users, expired: s.expired ?? 0, critical: s.critical ?? 0, soon: s.soon ?? 0,
      unknown: s.unknown ?? 0, failing: s.failing ?? 0, alertsToday: sentToday,
    },
  });
});

adminRouter.post(
  '/domains/run',
  asyncHandler(async (req, res) => {
    const summary = await runMonitor();
    logAdmin(req.user, 'domains.run', null, summary);
    res.json({ ok: true, ...summary });
  }),
);

adminRouter.get('/settings', (req, res) => {
  const current = getSettings();
  res.json({
    ok: true,
    settings: {
      ...current,
      stripePublishableKey: current.stripePublishableKey || process.env.STRIPE_PUBLISHABLE_KEY || '',
      stripeSecretKey: current.stripeSecretKey ? '••••••••' : '',
      stripeWebhookSecret: current.stripeWebhookSecret ? '••••••••' : '',
      nowpaymentsApiKey: current.nowpaymentsApiKey ? '••••••••' : '',
      nowpaymentsIpnSecret: current.nowpaymentsIpnSecret ? '••••••••' : '',
      nowpaymentsSandbox: typeof current.nowpaymentsSandbox === 'boolean' ? current.nowpaymentsSandbox : config.crypto.sandbox,
      geminiApiKey: current.geminiApiKey ? '••••••••' : '',
    },
    secretsConfigured: {
      stripeSecretKey: Boolean(config.stripe.secretKey),
      stripePublishableKey: Boolean(config.stripe.publishableKey),
      stripeWebhookSecret: Boolean(config.stripe.webhookSecret),
      nowpaymentsApiKey: Boolean(config.crypto.apiKey),
      nowpaymentsIpnSecret: Boolean(config.crypto.ipnSecret),
      geminiApiKey: Boolean(config.gemini.apiKey),
    },
    automaticFeatures: automaticFeatures(),
    system: {
      aiConfigured: aiConfigured(),
      paymentsConfigured: paymentsConfigured(),
      stripeConfigured: stripeConfigured(),
      cryptoConfigured: cryptoConfigured(),
    },
  });
});

adminRouter.put('/settings', (req, res) => {
  const patch = settingsSchema.partial().strict().parse(req.body);
  const before = getSettings();

  const secretKeys = ['stripeSecretKey', 'stripeWebhookSecret', 'nowpaymentsApiKey', 'nowpaymentsIpnSecret', 'geminiApiKey'];
  for (const key of secretKeys) {
    if (patch[key] !== undefined) {
      const val = String(patch[key] || '').trim();
      if (val === '__CLEAR__') {
        patch[key] = '';
      } else if (val === '' || val.startsWith('••••')) {
        patch[key] = before[key] || '';
      } else {
        patch[key] = val;
      }
    }
  }

  const settings = updateSettings(patch);
  const changed = Object.keys(patch).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(settings[k]));
  if (changed.length) {
    const auditPayload = Object.fromEntries(
      changed.map((k) => {
        if (secretKeys.includes(k)) {
          return [k, { from: before[k] ? '[configured]' : '[empty]', to: settings[k] ? '[configured]' : '[empty]' }];
        }
        return [k, { from: before[k], to: settings[k] }];
      })
    );
    logAdmin(req.user, 'settings.update', null, auditPayload);
  }

  res.json({
    ok: true,
    settings: {
      ...settings,
      stripePublishableKey: settings.stripePublishableKey || process.env.STRIPE_PUBLISHABLE_KEY || '',
      stripeSecretKey: settings.stripeSecretKey ? '••••••••' : '',
      stripeWebhookSecret: settings.stripeWebhookSecret ? '••••••••' : '',
      nowpaymentsApiKey: settings.nowpaymentsApiKey ? '••••••••' : '',
      nowpaymentsIpnSecret: settings.nowpaymentsIpnSecret ? '••••••••' : '',
      nowpaymentsSandbox: typeof settings.nowpaymentsSandbox === 'boolean' ? settings.nowpaymentsSandbox : config.crypto.sandbox,
      geminiApiKey: settings.geminiApiKey ? '••••••••' : '',
    },
    secretsConfigured: {
      stripeSecretKey: Boolean(config.stripe.secretKey),
      stripePublishableKey: Boolean(config.stripe.publishableKey),
      stripeWebhookSecret: Boolean(config.stripe.webhookSecret),
      nowpaymentsApiKey: Boolean(config.crypto.apiKey),
      nowpaymentsIpnSecret: Boolean(config.crypto.ipnSecret),
      geminiApiKey: Boolean(config.gemini.apiKey),
    },
    automaticFeatures: automaticFeatures(),
    system: {
      aiConfigured: aiConfigured(),
      paymentsConfigured: paymentsConfigured(),
      stripeConfigured: stripeConfigured(),
      cryptoConfigured: cryptoConfigured(),
    },
  });
});

adminRouter.post(
  '/cleanup',
  asyncHandler(async (req, res) => {
    const result = await cleanupExpired();
    logAdmin(req.user, 'maintenance.cleanup', null, result);
    res.json({ ok: true, ...result });
  }),
);

adminRouter.get('/audit', (req, res) => {
  const q = paging.parse(req.query);
  const total = db.prepare('SELECT COUNT(*) AS n FROM admin_logs').get().n;
  const rows = db
    .prepare('SELECT l.*, u.email AS target_email FROM admin_logs l LEFT JOIN users u ON u.id = l.target_user_id ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?')
    .all(q.pageSize, (q.page - 1) * q.pageSize);
  res.json({
    ok: true,
    items: rows.map((l) => {
      let details = null;
      try { details = l.details ? JSON.parse(l.details) : null; } catch { /* ignore */ }
      return { id: l.id, adminEmail: l.admin_email, action: l.action, targetUserId: l.target_user_id, targetEmail: l.target_email, details, createdAt: l.created_at };
    }),
    total, page: q.page, pageSize: q.pageSize,
  });
});
