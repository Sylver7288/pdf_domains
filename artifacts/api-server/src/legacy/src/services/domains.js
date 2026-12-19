import crypto from 'node:crypto';
import { db } from '../db.js';
import { config, emailEnabled } from '../config.js';
import { limitsFor } from '../plans.js';
import { DAY } from '../lib/util.js';
import { LookupError, lookupDomain } from './rdap.js';
import { domainAlertEmail, domainTestEmail, sendMail } from './mailer.js';
import { escapeTelegram, sendTelegram } from './telegram.js';

const ALERT_TOKEN_PREFIX = 'enc:v1:';
const alertTokenKey = () =>
  crypto.createHash('sha256').update('domain-alerts:v1\0' + config.jwtSecret).digest();

function encryptAlertToken(token) {
  const text = String(token || '').trim();
  if (!text) return null;
  if (text.startsWith(ALERT_TOKEN_PREFIX)) return text;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', alertTokenKey(), iv);
  return ALERT_TOKEN_PREFIX + Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

function decryptAlertToken(stored) {
  if (!stored) return '';
  const text = String(stored);
  if (!text.startsWith(ALERT_TOKEN_PREFIX)) return text;
  try {
    const bytes = Buffer.from(text.slice(ALERT_TOKEN_PREFIX.length), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', alertTokenKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function isOutgoingTelegramTokenUsed(candidateToken) {
  if (!candidateToken) return false;
  const rows = db.prepare('SELECT telegram_token FROM domain_alert_settings WHERE telegram_token IS NOT NULL').all();
  return rows.some((row) => decryptAlertToken(row.telegram_token) === candidateToken);
}

// The domain monitor: keeps each user's domain list in step with the registries, notices renewals,
// and sends one reminder per reminder day ("threshold") through email and/or the user's Telegram bot.
// Dates are calendar days in UTC, the same way registries publish them.

export const DEFAULT_THRESHOLDS = [60, 30, 18, 14, 7, 3, 1, 0];
const RENEWAL_WINDOW_BEFORE = 90; // re-check daily when this close to expiry...
const RENEWAL_WINDOW_AFTER = 60; // ...or this long after it (grace and redemption periods)
const RENEWAL_MIN_EXTENSION = 7; // a later date counts as a renewal only if it moved at least this far
const RECHECK_NEAR = 20 * 60 * 60 * 1000;
const RECHECK_FAR = 30 * DAY;
const RETRY_FAILED = 6 * 60 * 60 * 1000;

export const todayUtc = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
const dayMs = (day) => Date.parse(day + 'T00:00:00Z');
export const daysBetween = (fromDay, toDay) => Math.round((dayMs(toDay) - dayMs(fromDay)) / DAY);
const addDays = (day, n) => new Date(dayMs(day) + n * DAY).toISOString().slice(0, 10);
const prettyDay = (day) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric', timeZone: 'UTC' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function domainState(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return 'unknown';
  if (daysLeft < 0) return 'expired';
  if (daysLeft <= 7) return 'critical';
  if (daysLeft <= 30) return 'soon';
  return 'ok';
}

function parseJson(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

export function domainView(row, today = todayUtc()) {
  const daysLeft = row.expires_on ? daysBetween(today, row.expires_on) : null;
  return {
    id: row.id,
    name: row.name,
    label: row.label || '',
    notes: row.notes || '',
    expiresOn: row.expires_on,
    daysLeft,
    state: domainState(daysLeft),
    manual: Boolean(row.manual),
    registrar: row.registrar || '',
    registryStatus: parseJson(row.registry_status, []),
    lastCheckedAt: row.last_checked_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------- Dates typed or pasted by people ----------

/**
 * Reads a date in the forms people actually use. Returns { day: 'YYYY-MM-DD' }, { error } or null when empty.
 * 03/04/2027 is refused because it could mean March or April; 25/04/2027 and 04/25/2027 are both clear.
 */
export function parseDay(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? { error: 'That is not a valid date.' } : { day: value.toISOString().slice(0, 10) };
  const s = String(value ?? '').trim();
  if (!s) return null;
  let y; let m; let d;
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    y = Number(match[3]);
    if (a > 12 && b <= 12) [d, m] = [a, b];
    else if (b > 12 && a <= 12) [m, d] = [a, b];
    else if (a === b) [d, m] = [a, b];
    else return { error: '"' + s + '" could be read two ways. Write it as YYYY-MM-DD, for example 2027-03-04.' };
  } else {
    const parsed = new Date(s);
    if (Number.isNaN(parsed.getTime()) || !/[a-z]/i.test(s)) return { error: '"' + s.slice(0, 40) + '" is not a date this can read. Use YYYY-MM-DD.' };
    [y, m, d] = [parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate()];
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 1985 || y > 2200 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return { error: '"' + s.slice(0, 40) + '" is not a real date.' };
  return { day: date.toISOString().slice(0, 10) };
}

// ---------- Limits and settings ----------

/** -1 means no limit. Administrators are not limited, so they can monitor the company's own domains. */
export function maxDomainsFor(user) {
  return user.role === 'admin' ? -1 : limitsFor(user.plan).maxDomains;
}

export const domainCount = (userId) => db.prepare('SELECT COUNT(*) AS n FROM domains WHERE user_id = ?').get(userId).n;

function settingsRow(userId) {
  return db.prepare('SELECT * FROM domain_alert_settings WHERE user_id = ?').get(userId);
}

export function getAlertSettings(userId) {
  const row = settingsRow(userId);
  const thresholds = parseJson(row?.thresholds, DEFAULT_THRESHOLDS);
  return {
    emailEnabled: row ? Boolean(row.email_enabled) : true,
    telegramEnabled: Boolean(row?.telegram_enabled),
    telegramToken: decryptAlertToken(row?.telegram_token),
    telegramChatId: row?.telegram_chat_id || '',
    thresholds: Array.isArray(thresholds) && thresholds.length ? thresholds : DEFAULT_THRESHOLDS,
    lastDeliveryError: row?.last_delivery_error || null,
    lastDeliveryAt: row?.last_delivery_at || null,
  };
}

/** What the browser may see: everything except the bot token itself. */
export function alertSettingsView(userId) {
  const s = getAlertSettings(userId);
  return {
    emailEnabled: s.emailEnabled,
    emailAvailable: emailEnabled(),
    telegramEnabled: s.telegramEnabled,
    telegramConfigured: Boolean(s.telegramToken && s.telegramChatId),
    telegramTokenSet: Boolean(s.telegramToken),
    telegramChatId: s.telegramChatId,
    thresholds: s.thresholds,
    lastDeliveryError: s.lastDeliveryError,
    lastDeliveryAt: s.lastDeliveryAt,
  };
}

export function saveAlertSettings(userId, patch) {
  const current = getAlertSettings(userId);
  const next = { ...current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  next.thresholds = [...new Set(next.thresholds)].sort((a, b) => b - a);
  db.prepare(`
    INSERT INTO domain_alert_settings (user_id, email_enabled, telegram_enabled, telegram_token, telegram_chat_id, thresholds, last_delivery_error, last_delivery_at, updated_at)
    VALUES (@userId, @email, @telegram, @token, @chat, @thresholds, @lastError, @lastAt, @now)
    ON CONFLICT(user_id) DO UPDATE SET email_enabled = excluded.email_enabled, telegram_enabled = excluded.telegram_enabled,
      telegram_token = excluded.telegram_token, telegram_chat_id = excluded.telegram_chat_id, thresholds = excluded.thresholds,
      last_delivery_error = excluded.last_delivery_error, updated_at = excluded.updated_at
  `).run({
    userId,
    email: next.emailEnabled ? 1 : 0,
    telegram: next.telegramEnabled ? 1 : 0,
    token: encryptAlertToken(next.telegramToken),
    chat: next.telegramChatId || null,
    thresholds: JSON.stringify(next.thresholds),
    lastError: patch.telegramToken !== undefined || patch.telegramChatId !== undefined || patch.telegramEnabled !== undefined || patch.emailEnabled !== undefined ? null : current.lastDeliveryError,
    lastAt: current.lastDeliveryAt,
    now: Date.now(),
  });
  return alertSettingsView(userId);
}

// ---------- Registry lookups ----------

/**
 * Looks one domain up and stores the result. Never throws.
 * Returns { row, error, renewed: { from, to, autoRenew } | null }.
 */
export async function refreshDomain(row, now = Date.now()) {
  try {
    const info = await lookupDomain(row.name);
    const renewed = row.expires_on && daysBetween(row.expires_on, info.expiresOn) >= RENEWAL_MIN_EXTENSION
      ? { from: row.expires_on, to: info.expiresOn, autoRenew: info.statuses.includes('auto renew period') }
      : null;
    db.prepare('UPDATE domains SET expires_on = ?, registrar = ?, registry_status = ?, last_checked_at = ?, last_error = NULL, updated_at = ? WHERE id = ?').run(
      info.expiresOn, info.registrar, JSON.stringify(info.statuses), now, now, row.id,
    );
    return { row: db.prepare('SELECT * FROM domains WHERE id = ?').get(row.id), error: null, renewed };
  } catch (e) {
    const message = e instanceof LookupError ? e.message : 'The registry lookup failed. It will be tried again later.';
    if (!(e instanceof LookupError)) console.error('[domains] lookup failed for', row.name, e);
    db.prepare('UPDATE domains SET last_checked_at = ?, last_error = ?, updated_at = ? WHERE id = ?').run(now, message, now, row.id);
    return { row: db.prepare('SELECT * FROM domains WHERE id = ?').get(row.id), error: message, renewed: null };
  }
}

function dueForLookup(now, userId, limit) {
  const today = todayUtc(now);
  return db.prepare(`
    SELECT * FROM domains
    WHERE manual = 0 ${userId ? 'AND user_id = @userId' : ''} AND (
      last_checked_at IS NULL
      OR (last_error IS NOT NULL AND last_checked_at < @retryCut)
      OR (expires_on BETWEEN @winStart AND @winEnd AND last_checked_at < @nearCut)
      OR last_checked_at < @farCut
    )
    ORDER BY last_checked_at IS NOT NULL, last_checked_at, id
    LIMIT @limit
  `).all({
    userId,
    retryCut: now - RETRY_FAILED,
    winStart: addDays(today, -RENEWAL_WINDOW_AFTER),
    winEnd: addDays(today, RENEWAL_WINDOW_BEFORE),
    nearCut: now - RECHECK_NEAR,
    farCut: now - RECHECK_FAR,
    limit,
  });
}

// ---------- Alerts ----------

/** The reminder that applies today: the smallest reminder day already reached, or null. */
export function dueThreshold(daysLeft, thresholds) {
  const reached = thresholds.filter((t) => daysLeft <= t);
  return reached.length ? Math.min(...reached) : null;
}

function whenText(daysLeft) {
  if (daysLeft < 0) return 'expired ' + Math.abs(daysLeft) + (daysLeft === -1 ? ' day ago' : ' days ago');
  if (daysLeft === 0) return 'expires today';
  return daysLeft + (daysLeft === 1 ? ' day left' : ' days left');
}

function textLine(item) {
  if (item.kind === 'renewal') {
    return item.name + ': now expires ' + prettyDay(item.to) + ' (was ' + prettyDay(item.from) + ').' + (item.autoRenew ? ' The registry shows an auto-renew period, so check that the renewal was paid.' : '');
  }
  return item.name + ': ' + whenText(item.daysLeft) + ', expiry date ' + prettyDay(item.expiresOn) + '.' + (item.label ? ' Status: ' + item.label + '.' : '') + (item.notes ? ' Notes: ' + item.notes : '');
}

function telegramEntry(item) {
  if (item.kind === 'renewal') {
    return '🌐 <b>' + escapeTelegram(item.name) + '</b>\n📅 Now expires ' + prettyDay(item.to) + ' (was ' + prettyDay(item.from) + ')' +
      (item.autoRenew ? '\n⚠️ Registry shows an <b>auto-renew period</b>. Check the renewal was paid.' : '');
  }
  const status = item.daysLeft < 0 ? '🚨 <b>Expired ' + Math.abs(item.daysLeft) + ' day' + (item.daysLeft === -1 ? '' : 's') + ' ago</b>'
    : item.daysLeft === 0 ? '🚨 <b>EXPIRES TODAY</b>'
      : '⚠️ Expires in <b>' + item.daysLeft + '</b> day' + (item.daysLeft === 1 ? '' : 's');
  return '🌐 <b>' + escapeTelegram(item.name) + '</b>\n' + status + '\n📅 ' + prettyDay(item.expiresOn) +
    (item.label ? '\n🏷️ ' + escapeTelegram(item.label) : '') + (item.notes ? '\n📝 ' + escapeTelegram(item.notes) : '');
}

/**
 * Sends one message per channel for a user. Returns { delivered: ['email', ...], errors: [...] , attempted }.
 */
async function deliver(user, items) {
  const s = getAlertSettings(user.id);
  const expiring = items.filter((i) => i.kind === 'expiry');
  const renewed = items.filter((i) => i.kind === 'renewal');
  const delivered = [];
  const errors = [];
  let attempted = false;

  if (s.emailEnabled && emailEnabled()) {
    attempted = true;
    if (config.mail.requireVerification && !user.email_verified) {
      errors.push('Confirm your email address to get email alerts.');
    } else {
      const mail = domainAlertEmail({ name: user.name, expiring: expiring.map(textLine), renewed: renewed.map(textLine), url: config.appUrl + '/domains' });
      if (await sendMail({ to: user.email, ...mail })) delivered.push('email');
      else errors.push('The alert email could not be sent.');
    }
  }
  if (s.telegramEnabled && s.telegramToken && s.telegramChatId) {
    attempted = true;
    const sections = [];
    if (expiring.length) sections.push(['🔔 <b>Domain expiration alert</b>', expiring]);
    if (renewed.length) sections.push(['✅ <b>Domain renewal detected</b>', renewed]);
    let ok = true;
    for (const [header, list] of sections) {
      const r = await sendTelegram({ token: s.telegramToken, chatId: s.telegramChatId, header, entries: list.map(telegramEntry) });
      if (!r.ok) {
        ok = false;
        errors.push(r.error);
        break;
      }
    }
    if (ok) delivered.push('telegram');
  }

  if (attempted) {
    db.prepare('UPDATE domain_alert_settings SET last_delivery_error = ?, last_delivery_at = ? WHERE user_id = ?').run(errors.length ? errors.join(' ') : null, Date.now(), user.id);
  }
  return { delivered, errors, attempted };
}

const claimStmt = () => db.prepare('INSERT OR IGNORE INTO domain_alerts (domain_id, user_id, kind, expires_on, threshold, days_left, channels, created_at) VALUES (?,?,?,?,?,?,?,?)');

/**
 * Works out which reminders are due for each user, claims them (so a parallel run cannot send them
 * again), sends them, and releases the claim if every channel failed so the next run retries.
 * `renewals` is a list of { row, renewed } found by lookups in this run.
 */
async function sendAlerts({ now, userId, renewals = [] }) {
  const today = todayUtc(now);
  const rows = db.prepare('SELECT * FROM domains WHERE expires_on IS NOT NULL' + (userId ? ' AND user_id = ?' : '')).all(...(userId ? [userId] : []));
  const byUser = new Map();
  const push = (uid, item) => {
    if (!byUser.has(uid)) byUser.set(uid, []);
    byUser.get(uid).push(item);
  };
  const thresholdsFor = new Map();
  const claim = claimStmt();

  for (const row of rows) {
    if (!thresholdsFor.has(row.user_id)) thresholdsFor.set(row.user_id, getAlertSettings(row.user_id).thresholds);
    const daysLeft = daysBetween(today, row.expires_on);
    // Domains long gone are not chased forever; one reminder was enough.
    if (daysLeft < -RENEWAL_WINDOW_AFTER) continue;
    const threshold = dueThreshold(daysLeft, thresholdsFor.get(row.user_id));
    if (threshold === null) continue;
    const info = claim.run(row.id, row.user_id, 'expiry', row.expires_on, threshold, daysLeft, null, now);
    if (info.changes) {
      push(row.user_id, { kind: 'expiry', alertId: info.lastInsertRowid, name: row.name, label: row.label, notes: row.notes, expiresOn: row.expires_on, daysLeft });
    }
  }
  for (const { row, renewed } of renewals) {
    const info = claim.run(row.id, row.user_id, 'renewal', renewed.to, -1, daysBetween(today, renewed.to), null, now);
    if (info.changes) push(row.user_id, { kind: 'renewal', alertId: info.lastInsertRowid, name: row.name, ...renewed });
  }

  let sent = 0;
  for (const [uid, items] of byUser) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    if (!user || user.status !== 'active') continue;
    items.sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0));
    const { delivered, attempted } = await deliver(user, items);
    const ids = items.map((i) => i.alertId);
    const placeholders = ids.map(() => '?').join(',');
    if (attempted && delivered.length === 0) {
      // Nothing got through: release the claim so the next run tries again.
      db.prepare('DELETE FROM domain_alerts WHERE id IN (' + placeholders + ')').run(...ids);
    } else {
      db.prepare('UPDATE domain_alerts SET channels = ? WHERE id IN (' + placeholders + ')').run(delivered.join(',') || 'app', ...ids);
      sent += items.length;
    }
  }
  return sent;
}

// ---------- Runs ----------

let running = null;
const userRuns = new Map();

/** The scheduled job: refresh what is due at the registries, then send due reminders. One run at a time. */
export function runMonitor({ now = Date.now(), lookups = true } = {}) {
  if (!running) {
    running = (async () => {
      const summary = { checked: 0, failed: 0, renewed: 0, alerts: 0 };
      const renewals = [];
      if (lookups) {
        const due = dueForLookup(now, null, config.domains.lookupsPerRun);
        for (const row of due) {
          const r = await refreshDomain(row, now);
          summary.checked++;
          if (r.error) summary.failed++;
          if (r.renewed) {
            summary.renewed++;
            renewals.push({ row: r.row, renewed: r.renewed });
          }
          if (config.domains.lookupDelayMs) await sleep(config.domains.lookupDelayMs);
        }
      }
      summary.alerts = await sendAlerts({ now, renewals });
      return summary;
    })().finally(() => {
      running = null;
    });
  }
  return running;
}

/** Same as the scheduled job, for one user only (after adding or importing domains, or "Check now"). */
export function runForUser(userId, { now = Date.now(), all = false } = {}) {
  if (!userRuns.has(userId)) {
    const p = (async () => {
      const summary = { checked: 0, failed: 0, renewed: 0, alerts: 0 };
      const renewals = [];
      const due = all
        ? db.prepare('SELECT * FROM domains WHERE user_id = ? AND manual = 0 ORDER BY id').all(userId)
        : dueForLookup(now, userId, 1000);
      for (const row of due) {
        const r = await refreshDomain(row, now);
        summary.checked++;
        if (r.error) summary.failed++;
        if (r.renewed) {
          summary.renewed++;
          renewals.push({ row: r.row, renewed: r.renewed });
        }
        if (config.domains.lookupDelayMs) await sleep(config.domains.lookupDelayMs);
      }
      summary.alerts = await sendAlerts({ now, userId, renewals });
      return summary;
    })().finally(() => userRuns.delete(userId));
    userRuns.set(userId, p);
  }
  return userRuns.get(userId);
}

/** Sends any reminder that is now due for one user, without registry lookups. */
export const sendAlertsForUser = (userId, renewals = []) => sendAlerts({ now: Date.now(), userId, renewals });

/** Test message on every enabled channel. Returns { results: [{ channel, ok, error }] }. */
export async function sendTestAlert(user) {
  const s = getAlertSettings(user.id);
  const results = [];
  if (s.emailEnabled && emailEnabled()) {
    if (config.mail.requireVerification && !user.email_verified) {
      results.push({ channel: 'email', ok: false, error: 'Confirm your email address to get email alerts.' });
    } else {
      const ok = await sendMail({ to: user.email, ...domainTestEmail({ name: user.name, url: config.appUrl + '/domains' }) });
      results.push({ channel: 'email', ok, error: ok ? null : 'The test email could not be sent.' });
    }
  }
  if (s.telegramEnabled && s.telegramToken && s.telegramChatId) {
    const r = await sendTelegram({ token: s.telegramToken, chatId: s.telegramChatId, header: '✅ <b>Test from your domain monitor</b>', entries: ['Expiry alerts for your domains will arrive in this chat.'] });
    results.push({ channel: 'telegram', ok: r.ok, error: r.ok ? null : r.error });
  }
  return { results };
}

export function recentAlerts(userId, limit = 30) {
  return db.prepare(`
    SELECT a.*, d.name FROM domain_alerts a JOIN domains d ON d.id = a.domain_id
    WHERE a.user_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT ?
  `).all(userId, limit).map((a) => ({
    id: a.id, domain: a.name, kind: a.kind, expiresOn: a.expires_on, threshold: a.threshold, daysLeft: a.days_left,
    channels: a.channels ? a.channels.split(',').filter(Boolean) : [], createdAt: a.created_at,
  }));
}

/** Counts for the dashboard card and the admin overview. */
export function domainSummary(userId, today = todayUtc()) {
  const rows = db.prepare('SELECT * FROM domains WHERE user_id = ?').all(userId).map((r) => domainView(r, today));
  const counts = { total: rows.length, expired: 0, critical: 0, soon: 0, ok: 0, unknown: 0 };
  for (const d of rows) counts[d.state]++;
  const upcoming = rows.filter((d) => d.daysLeft !== null).sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 5);
  return { counts, upcoming };
}
