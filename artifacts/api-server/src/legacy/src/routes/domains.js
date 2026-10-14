import express from 'express';
import { z } from 'zod';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { domainLookupLimiter } from '../middleware/security.js';
import { ApiError, asyncHandler, badRequest, conflict, notFound } from '../lib/errors.js';
import { db } from '../db.js';
import { normalizeDomain } from '../services/rdap.js';
import { TELEGRAM_CHAT, TELEGRAM_TOKEN, checkBot } from '../services/telegram.js';
import {
  alertSettingsView, domainCount, domainSummary, domainView, maxDomainsFor, parseDay, recentAlerts, refreshDomain,
  runForUser, saveAlertSettings, sendAlertsForUser, sendTestAlert, todayUtc,
} from '../services/domains.js';

export const domainsRouter = express.Router();
domainsRouter.use(requireAuth);

const MAX_IMPORT_LINES = 2000;

const text = (max) => z.string().trim().max(max).optional();
const dayField = z
  .string()
  .trim()
  .max(40)
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v === '') return v === '' ? null : undefined;
    const r = parseDay(v);
    if (r?.error) {
      ctx.addIssue({ code: 'custom', message: r.error });
      return z.NEVER;
    }
    return r.day;
  });

const domainField = z.string().trim().min(1, 'Enter a domain like example.com.').max(300).transform((v, ctx) => {
  const name = normalizeDomain(v);
  if (!name) {
    ctx.addIssue({ code: 'custom', message: '"' + v.slice(0, 60) + '" is not a domain name. Enter something like example.com.' });
    return z.NEVER;
  }
  return name;
});

function ownDomain(req) {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) ? db.prepare('SELECT * FROM domains WHERE id = ? AND user_id = ?').get(id, req.user.id) : null;
  if (!row) throw notFound('That domain is not in your list.');
  return row;
}

function limitInfo(user) {
  const max = maxDomainsFor(user);
  const used = domainCount(user.id);
  return { max, used, remaining: max === -1 ? -1 : Math.max(0, max - used) };
}

function assertRoom(user, adding = 1) {
  const { max, used } = limitInfo(user);
  if (max !== -1 && used + adding > max) {
    const upgrade = user.plan === 'free' ? ' Upgrade to Pro to monitor more.' : '';
    throw new ApiError(403, 'DOMAIN_LIMIT', 'Your plan can monitor up to ' + max + ' domains, and you have ' + used + '.' + upgrade);
  }
}

const runInBackground = (userId) => {
  runForUser(userId).catch((e) => console.error('[domains] background check failed:', e));
};

// ---------- List and summary ----------

domainsRouter.get('/', (req, res) => {
  const today = todayUtc();
  const rows = db.prepare('SELECT * FROM domains WHERE user_id = ? ORDER BY expires_on IS NULL, expires_on, name').all(req.user.id);
  res.json({ ok: true, today, items: rows.map((r) => domainView(r, today)), limit: limitInfo(req.user), settings: alertSettingsView(req.user.id) });
});

domainsRouter.get('/summary', (req, res) => {
  res.json({ ok: true, ...domainSummary(req.user.id), limit: limitInfo(req.user) });
});

domainsRouter.get('/alerts', (req, res) => {
  res.json({ ok: true, items: recentAlerts(req.user.id) });
});

// ---------- Adding, editing, removing ----------

const addSchema = z.object({
  name: domainField,
  label: text(60),
  notes: text(300),
  expiresOn: dayField,
});

domainsRouter.post(
  '/',
  requireVerified,
  domainLookupLimiter,
  asyncHandler(async (req, res) => {
    const body = addSchema.parse(req.body);
    assertRoom(req.user);
    if (db.prepare('SELECT 1 FROM domains WHERE user_id = ? AND name = ?').get(req.user.id, body.name)) {
      throw conflict(body.name + ' is already in your list.', 'DOMAIN_EXISTS');
    }
    const now = Date.now();
    const manual = Boolean(body.expiresOn);
    const info = db.prepare('INSERT INTO domains (user_id, name, label, notes, expires_on, manual, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)').run(
      req.user.id, body.name, body.label || null, body.notes || null, body.expiresOn || null, manual ? 1 : 0, now, now,
    );
    let row = db.prepare('SELECT * FROM domains WHERE id = ?').get(info.lastInsertRowid);
    let lookupError = null;
    if (!manual) {
      const r = await refreshDomain(row);
      row = r.row;
      lookupError = r.error;
    }
    void sendAlertsForUser(req.user.id).catch((e) => console.error('[domains] alert failed:', e));
    res.status(201).json({ ok: true, domain: domainView(row), lookupError, limit: limitInfo(req.user) });
  }),
);

const patchSchema = z.object({
  label: text(60),
  notes: text(300),
  expiresOn: dayField,
  manual: z.boolean().optional(),
});

domainsRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const row = ownDomain(req);
    const body = patchSchema.parse(req.body);
    const sets = [];
    const args = [];
    if (body.label !== undefined) { sets.push('label = ?'); args.push(body.label || null); }
    if (body.notes !== undefined) { sets.push('notes = ?'); args.push(body.notes || null); }
    if (body.expiresOn) { sets.push('expires_on = ?', 'last_error = NULL'); args.push(body.expiresOn); }
    // Typing a date makes it a hand-entered date unless the request says otherwise.
    const manual = body.manual !== undefined ? body.manual : body.expiresOn ? true : undefined;
    if (manual !== undefined) { sets.push('manual = ?'); args.push(manual ? 1 : 0); }
    if (manual === true && !body.expiresOn && !row.expires_on) throw badRequest('Enter the expiry date to track this domain by hand.');
    if (sets.length) {
      sets.push('updated_at = ?');
      args.push(Date.now());
      db.prepare('UPDATE domains SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, row.id);
    }
    let updated = db.prepare('SELECT * FROM domains WHERE id = ?').get(row.id);
    let lookupError = null;
    if (manual === false && row.manual) {
      // Switched back to automatic: look it up straight away.
      const r = await refreshDomain(updated);
      updated = r.row;
      lookupError = r.error;
    }
    void sendAlertsForUser(req.user.id).catch((e) => console.error('[domains] alert failed:', e));
    res.json({ ok: true, domain: domainView(updated), lookupError });
  }),
);

domainsRouter.post(
  '/:id/refresh',
  domainLookupLimiter,
  asyncHandler(async (req, res) => {
    const row = ownDomain(req);
    if (row.manual) throw badRequest('This domain\'s date was entered by hand. Switch it to automatic lookups first.', 'MANUAL_DOMAIN');
    const r = await refreshDomain(row);
    if (r.renewed) await sendAlertsForUser(req.user.id, [{ row: r.row, renewed: r.renewed }]);
    res.json({ ok: true, domain: domainView(r.row), lookupError: r.error, renewed: r.renewed });
  }),
);

domainsRouter.delete('/:id', (req, res) => {
  const row = ownDomain(req);
  db.prepare('DELETE FROM domains WHERE id = ?').run(row.id);
  res.json({ ok: true, limit: limitInfo(req.user) });
});

// ---------- Import (paste from a spreadsheet) ----------

// Splits one line of CSV or of cells copied from Google Sheets / Excel (tab separated).
function splitLine(line) {
  if (line.includes('\t')) return line.split('\t').map((c) => c.trim());
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === ';') { cells.push(cur.trim()); cur = ''; } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Reads pasted rows. The first cell is the domain; any cell that reads as a date is the expiry date;
 * the first other text is the status label and the next is the notes. A header row is skipped.
 */
export function parseImport(raw) {
  const rows = [];
  const lines = String(raw || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, MAX_IMPORT_LINES);
  lines.forEach((line, i) => {
    const cells = splitLine(line);
    const name = normalizeDomain(cells[0]);
    if (!name) {
      if (i === 0 && /domain|website|site|name/i.test(cells[0])) return; // header row
      rows.push({ line: i + 1, input: line.slice(0, 80), error: 'The first column is not a domain name.' });
      return;
    }
    let expiresOn = null;
    let dateError = null;
    const texts = [];
    for (const cell of cells.slice(1)) {
      if (!cell) continue;
      const looksLikeDate = /\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/.test(cell) || /^[a-z]{3,9}\.? \d{1,2},? \d{4}$/i.test(cell) || /^\d{1,2} [a-z]{3,9}\.? \d{4}$/i.test(cell);
      if (!expiresOn && looksLikeDate) {
        const r = parseDay(cell);
        if (r?.day) expiresOn = r.day;
        else dateError = r?.error || null;
      } else if (/^(error|fetching)/i.test(cell)) {
        // leftovers from the old spreadsheet script
      } else {
        texts.push(cell);
      }
    }
    rows.push({ line: i + 1, name, expiresOn, label: (texts[0] || '').slice(0, 60), notes: (texts[1] || '').slice(0, 300), dateError });
  });
  return rows;
}

domainsRouter.post(
  '/import',
  requireVerified,
  asyncHandler(async (req, res) => {
    const body = z.object({ text: z.string().max(400_000, 'That is too much to paste at once. Split it into smaller parts.') }).parse(req.body);
    const parsed = parseImport(body.text);
    if (!parsed.length) throw badRequest('Paste at least one domain, one per line.');

    const limit = limitInfo(req.user);
    const existing = new Set(db.prepare('SELECT name FROM domains WHERE user_id = ?').all(req.user.id).map((r) => r.name));
    const skipped = [];
    const toAdd = [];
    for (const row of parsed) {
      if (row.error) { skipped.push({ line: row.line, input: row.input, reason: row.error }); continue; }
      if (existing.has(row.name)) { skipped.push({ line: row.line, input: row.name, reason: 'Already in your list.' }); continue; }
      if (limit.max !== -1 && limit.used + toAdd.length >= limit.max) {
        skipped.push({ line: row.line, input: row.name, reason: 'Over your plan\'s limit of ' + limit.max + ' domains.' });
        continue;
      }
      existing.add(row.name);
      toAdd.push(row);
      if (row.dateError) skipped.push({ line: row.line, input: row.name, reason: 'Added, but the date was not used: ' + row.dateError + ' It will be looked up instead.', added: true });
    }

    const now = Date.now();
    const insert = db.prepare('INSERT INTO domains (user_id, name, label, notes, expires_on, manual, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)');
    db.transaction(() => {
      for (const r of toAdd) insert.run(req.user.id, r.name, r.label || null, r.notes || null, r.expiresOn, 0, now, now);
    })();

    // Imported dates are a starting point; the registry is still asked so renewals are noticed.
    if (toAdd.length) runInBackground(req.user.id);
    res.status(201).json({ ok: true, added: toAdd.length, skipped, limit: limitInfo(req.user) });
  }),
);

// ---------- Checks and alerts ----------

domainsRouter.post(
  '/check',
  domainLookupLimiter,
  asyncHandler(async (req, res) => {
    const summary = await runForUser(req.user.id, { all: req.body?.all === true });
    res.json({ ok: true, ...summary, settings: alertSettingsView(req.user.id) });
  }),
);

const settingsSchema = z.object({
  emailEnabled: z.boolean().optional(),
  telegramEnabled: z.boolean().optional(),
  telegramToken: z.string().trim().max(100).optional(),
  telegramChatId: z.string().trim().max(40).optional(),
  thresholds: z.array(z.number().int().min(0).max(365)).min(1, 'Keep at least one reminder day.').max(12, 'Use at most 12 reminder days.').optional(),
}).strict();

domainsRouter.get('/settings', (req, res) => {
  res.json({ ok: true, settings: alertSettingsView(req.user.id) });
});

domainsRouter.put(
  '/settings',
  asyncHandler(async (req, res) => {
    const body = settingsSchema.parse(req.body);
    if (body.telegramToken) {
      if (!TELEGRAM_TOKEN.test(body.telegramToken)) throw badRequest('That does not look like a bot token. Copy it again from @BotFather. It looks like 123456789:ABC...', 'BAD_TOKEN');
      const bot = await checkBot(body.telegramToken);
      if (!bot.ok) throw badRequest('Telegram did not accept that bot token. ' + bot.error, 'BAD_TOKEN');
    } else {
      delete body.telegramToken; // a blank token keeps the saved one
    }
    if (body.telegramChatId !== undefined && body.telegramChatId !== '' && !TELEGRAM_CHAT.test(body.telegramChatId)) {
      throw badRequest('The chat ID should be a number such as -1001234567890, or a channel name such as @mychannel.', 'BAD_CHAT');
    }
    const current = alertSettingsView(req.user.id);
    const willHaveToken = Boolean(body.telegramToken) || current.telegramTokenSet;
    const willHaveChat = body.telegramChatId !== undefined ? Boolean(body.telegramChatId) : Boolean(current.telegramChatId);
    if (body.telegramEnabled && !(willHaveToken && willHaveChat)) {
      throw badRequest('Add a bot token and a chat ID before turning Telegram alerts on.', 'TELEGRAM_INCOMPLETE');
    }
    res.json({ ok: true, settings: saveAlertSettings(req.user.id, body) });
  }),
);

domainsRouter.post(
  '/settings/test',
  domainLookupLimiter,
  asyncHandler(async (req, res) => {
    const { results } = await sendTestAlert(req.user);
    if (!results.length) throw badRequest('Turn on email or Telegram alerts first.', 'NO_CHANNELS');
    res.json({ ok: true, results });
  }),
);
