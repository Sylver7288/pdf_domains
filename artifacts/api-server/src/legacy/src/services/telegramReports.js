import { createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { db } from '../db.js';
import { config, emailEnabled } from '../config.js';
import { ApiError, badRequest, conflict } from '../lib/errors.js';
import { hasFailoverAccess } from '../plans.js';
import { getAlertSettings } from './domains.js';
import { sendMail } from './mailer.js';
import { TELEGRAM_TOKEN, escapeTelegram, sendTelegram } from './telegram.js';
import { parsePageStatus, matchingPageTargets, applyPageStatus } from './telegramPageAutomation.js';

const inFlight = new Set();
const key = createHash('sha256').update('telegram-reports:v1\0' + config.jwtSecret).digest();
const hash = (value) => createHash('sha256').update(value).digest('hex');
const eligible = (id) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return user?.status === 'active' && hasFailoverAccess(user) ? user : null;
};
const receiver = (id) => db.prepare('SELECT * FROM telegram_report_receivers WHERE user_id = ?').get(id);
const iso = (n) => n == null ? null : new Date(n).toISOString();

function encrypt(token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, cipher.update(token), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

function decrypt(value) {
  try {
    const bytes = Buffer.from(value, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
  } catch {
    throw new ApiError(503, 'RECEIVER_KEY_CHANGED', 'Reconnect the receiving bot: its saved token cannot be decrypted.');
  }
}

// Never expose Telegram response bodies, request URLs or transport errors: they may contain a token.
async function call(token, method, body = {}) {
  let data;
  try {
    const response = await fetch(`${config.domains.telegramApiBase}/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    data = await response.json();
  } catch {
    throw new ApiError(502, 'TELEGRAM_UNAVAILABLE', 'Telegram could not be reached. Try again later.');
  }
  if (!data?.ok) {
    if (data?.error_code === 409) {
      throw conflict('Another reader or a webhook is using this bot. Use a dedicated bot.', 'BOT_READER_CONFLICT');
    }
    throw badRequest('Telegram rejected the request. Check the bot token, group ID and bot permissions.', 'TELEGRAM_REJECTED');
  }
  return data.result;
}

export function getTelegramReportSettings(userId) {
  const row = receiver(userId);
  return {
    automaticRotation: Boolean(row?.automatic_rotation),
    enabled: Boolean(row?.enabled), tokenSet: Boolean(row?.token_cipher),
    sourceGroupId: row?.source_group_id || '', trustedSenderIds: JSON.parse(row?.sender_ids || '[]'),
    botName: row?.bot_name || null, lastPolledAt: iso(row?.last_polled_at), lastError: row?.last_error || null,
  };
}

export async function saveTelegramReportSettings(userId, input) {
  if (!eligible(userId)) throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Active Pro access is required.');
  if (inFlight.has(userId)) throw conflict('A report check is running. Try saving again shortly.', 'RECEIVER_BUSY');
  const current = receiver(userId);
  const automatic = input.automaticRotation ?? Boolean(current?.automatic_rotation);
  if (automatic && !input.trustedSenderIds.length) {
    throw badRequest('Automatic switching requires at least one trusted sender ID.', 'TRUSTED_SENDER_REQUIRED');
  }
  // A user can always pause an unchanged receiver even if Telegram is unavailable.
  if (current && !input.enabled && !input.botToken?.trim() && input.sourceGroupId === current.source_group_id) {
    db.prepare('UPDATE telegram_report_receivers SET enabled=0, sender_ids=?, automatic_rotation=?, revision=? WHERE user_id=?')
      .run(JSON.stringify([...new Set(input.trustedSenderIds)]), automatic ? 1 : 0, randomUUID(), userId);
    return getTelegramReportSettings(userId);
  }
  const token = input.botToken?.trim() || (current ? decrypt(current.token_cipher) : '');
  if (!TELEGRAM_TOKEN.test(token)) throw badRequest('Enter the dedicated receiving bot token.', 'BOT_TOKEN_REQUIRED');
  const tokenHash = hash(token);
  if (db.prepare('SELECT user_id FROM telegram_report_receivers WHERE token_hash = ? AND user_id <> ?').get(tokenHash, userId) ||
      db.prepare('SELECT user_id FROM domain_alert_settings WHERE telegram_token = ?').get(token)) {
    throw conflict('Use a dedicated receiving bot, not one shared by another account or outgoing alerts.', 'BOT_ALREADY_USED');
  }
  inFlight.add(userId);
  try {
    const bot = await call(token, 'getMe');
    const webhook = await call(token, 'getWebhookInfo');
    if (webhook?.url) throw conflict('This bot has an active webhook. Use a dedicated bot; the app will not remove that webhook.', 'BOT_HAS_WEBHOOK');
    const chat = await call(token, 'getChat', { chat_id: input.sourceGroupId });
    if (!['group', 'supergroup'].includes(chat?.type) || String(chat.id) !== input.sourceGroupId) {
      throw badRequest('Select a Telegram group or supergroup using its numeric ID.', 'INVALID_SOURCE_GROUP');
    }
    const member = await call(token, 'getChatMember', { chat_id: input.sourceGroupId, user_id: bot.id });
    if (!['administrator', 'creator', 'member'].includes(member?.status) ||
        (member.status === 'member' && !bot.can_read_all_group_messages)) {
      throw badRequest('Add the bot as a group administrator, or disable Group Privacy for it in BotFather.', 'BOT_GROUP_PERMISSION');
    }
    const changed = !current || current.token_hash !== tokenHash || current.source_group_id !== input.sourceGroupId;
    let offset = current?.update_offset || 0;
    if (changed) {
      // Start with NEW messages only; avoid importing an old group's historical backlog.
      const latest = await call(token, 'getUpdates', { offset: -1, limit: 1, timeout: 0, allowed_updates: ['message'] });
      offset = latest.length ? latest[0].update_id + 1 : 0;
    }
    db.transaction(() => {
      if (!eligible(userId)) throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Active Pro access is required.');
      const fresh = receiver(userId);
      if (fresh?.revision !== current?.revision) throw conflict('Receiver settings changed. Reload and try again.');
      db.prepare(`
        INSERT INTO telegram_report_receivers
          (user_id, enabled, token_cipher, token_hash, bot_id, bot_name, source_group_id, sender_ids, update_offset, revision, automatic_rotation, last_error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled, token_cipher=excluded.token_cipher,
          token_hash=excluded.token_hash, bot_id=excluded.bot_id, bot_name=excluded.bot_name,
          source_group_id=excluded.source_group_id, sender_ids=excluded.sender_ids,
          update_offset=excluded.update_offset, revision=excluded.revision,
          automatic_rotation=excluded.automatic_rotation, last_error=NULL, last_polled_at=NULL
      `).run(userId, input.enabled ? 1 : 0, encrypt(token), tokenHash, String(bot.id), bot.username || null,
        input.sourceGroupId, JSON.stringify([...new Set(input.trustedSenderIds)]), offset, randomUUID(), automatic ? 1 : 0);
    }).immediate();
    return getTelegramReportSettings(userId);
  } catch (error) {
    if (String(error?.code).startsWith('SQLITE_CONSTRAINT')) {
      throw conflict('This receiving bot is already configured for another account.', 'BOT_ALREADY_USED');
    }
    throw error;
  } finally {
    inFlight.delete(userId);
  }
}

export function disconnectTelegramReports(userId) {
  db.prepare('DELETE FROM telegram_report_receivers WHERE user_id = ?').run(userId);
}

export function parseBlockReport(text) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  const match = text.match(/(?:^|\n)[^\p{L}\p{N}]*Domain\s+([a-z0-9.-]+)\s+shows blocked status by\s+([^\n]{1,240})[ \t]*$/imu);
  if (!match) return null;
  const domain = match[1].toLowerCase().replace(/\.$/, '');
  if (!domain.includes('.') || /^\d+(?:\.\d+){3}$/.test(domain) ||
      !domain.split('.').every((part) => part.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part)) ||
      domain.endsWith('.local') || domain.endsWith('.internal')) return null;
  const authority = match[2].trim().replace(/\.$/, '').replace(/[\u0000-\u001f\u007f]/g, '');
  return { domain, reason: `Reported blocked status by ${authority}`, country: /^komdigi$/i.test(authority) ? 'ID' : null };
}

export function listTelegramReports(userId) {
  return db.prepare('SELECT * FROM telegram_block_reports WHERE user_id = ? ORDER BY id DESC LIMIT 100')
    .all(userId).map((row) => ({
      id: row.id, domain: row.domain, reason: row.reason, country: row.country,
      pageUrl: row.page_url || null, pageStatus: row.page_status || null, action: row.action,
      sourceGroupId: row.source_group_id, messageId: row.message_id, receivedAt: iso(row.received_at),
      matchedGroups: JSON.parse(row.matched_groups), alertStatus: row.alert_status,
    }));
}

async function notifyReport(userId, report, reportId) {
  const user = eligible(userId);
  if (!user) return;
  const prefs = getAlertSettings(userId);
  const text = `Telegram report (not independently verified)\nURL/domain: ${report.pageUrl || report.domain}\n${report.reason}\nAction: ${report.action === 'marked_unavailable' ? 'Destination excluded from routing' : report.action === 'restored' ? 'Telegram hold released; normal health checks apply' : 'Routing was not changed'}.\nReview: ${config.appUrl}/domains/failover/telegram`;
  const results = [];
  if (prefs.emailEnabled && emailEnabled() && ['smtp', 'memory'].includes(config.mail.transport) &&
      (!config.mail.requireVerification || user.email_verified)) {
    results.push(await sendMail({ to: user.email, subject: `Reported domain block: ${report.domain}`, text }));
  }
  if (prefs.telegramEnabled && prefs.telegramToken && prefs.telegramChatId) {
    const sent = await sendTelegram({ token: prefs.telegramToken, chatId: prefs.telegramChatId,
      header: 'Telegram page/domain report (not independently verified)', entries: [escapeTelegram(text)] });
    results.push(sent.ok);
  }
  const status = !results.length ? 'not_configured' : results.every(Boolean) ? 'sent' : 'failed';
  db.prepare('UPDATE telegram_block_reports SET alert_status = ? WHERE id = ? AND user_id = ?').run(status, reportId, userId);
}

export async function pollTelegramReports(userId) {
  if (!eligible(userId)) throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Active Pro access is required.');
  const snapshot = receiver(userId);
  if (!snapshot?.enabled) throw badRequest('Configure and enable the receiving bot first.', 'RECEIVER_DISABLED');
  if (inFlight.has(userId)) throw conflict('A report check is already running.', 'RECEIVER_BUSY');
  inFlight.add(userId);
  try {
    const updates = await call(decrypt(snapshot.token_cipher), 'getUpdates', {
      offset: snapshot.update_offset, limit: 100, timeout: 0, allowed_updates: ['message'],
    });
    const imported = [];
    db.transaction(() => {
      const current = receiver(userId);
      if (!eligible(userId) || !current?.enabled || current.revision !== snapshot.revision) return;
      const senders = JSON.parse(current.sender_ids);
      let offset = current.update_offset;
      for (const update of updates) {
        if (!Number.isSafeInteger(update.update_id) || update.update_id < offset) continue;
        offset = update.update_id + 1;
        const msg = update.message;
        if (!msg || !Number.isSafeInteger(msg.message_id) || String(msg.chat?.id) !== current.source_group_id ||
            !['group', 'supergroup'].includes(msg.chat?.type) || String(msg.from?.id) === current.bot_id ||
            (senders.length && (!msg.from?.id || msg.sender_chat || !senders.includes(String(msg.from.id))))) continue;
        const report = parsePageStatus(msg.text || msg.caption) || parseBlockReport(msg.text || msg.caption);
        if (!report) continue;
        const matches = report.pageUrl ? matchingPageTargets(userId, report) : db.prepare(`
          SELECT DISTINCT g.name, t.url FROM rotation_targets t JOIN rotation_groups g ON g.id=t.group_id WHERE g.user_id=?
        `).all(userId).filter((target) => new URL(target.url).hostname.toLowerCase().replace(/\.$/, '') === report.domain);
        const inserted = db.prepare(`
          INSERT OR IGNORE INTO telegram_block_reports
            (user_id, domain, reason, country, source_group_id, message_id, received_at, matched_groups, page_url, page_status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(userId, report.domain, report.reason, report.country, current.source_group_id, msg.message_id, Date.now(),
          JSON.stringify([...new Set(matches.map((match) => match.name))]), report.pageUrl || null, report.pageStatus || null);
        if (inserted.changes) {
          const action = report.pageUrl
            ? applyPageStatus(report, matches, Boolean(current.automatic_rotation) && senders.length > 0)
            : 'reported_only';
          const id = Number(inserted.lastInsertRowid);
          db.prepare('UPDATE telegram_block_reports SET action=? WHERE id=?').run(action, id);
          imported.push({ report: { ...report, action }, id });
        }
      }
      db.prepare('UPDATE telegram_report_receivers SET update_offset=?, last_polled_at=?, last_error=NULL WHERE user_id=? AND revision=?')
        .run(offset, Date.now(), userId, snapshot.revision);
    }).immediate();
    for (const item of imported) {
      try { await notifyReport(userId, item.report, item.id); }
      catch { db.prepare("UPDATE telegram_block_reports SET alert_status='failed' WHERE id=?").run(item.id); }
    }
    return { importedCount: imported.length, initialized: false };
  } catch (error) {
    db.prepare('UPDATE telegram_report_receivers SET last_error=? WHERE user_id=? AND revision=?')
      .run(error instanceof ApiError ? error.message : 'Report processing failed. Try again.', userId, snapshot.revision);
    throw error instanceof ApiError ? error : new ApiError(500, 'REPORT_CHECK_FAILED', 'Report processing failed. Try again.');
  } finally {
    inFlight.delete(userId);
  }
}

let running = false;
export async function runTelegramReportMonitor() {
  if (running) return;
  running = true;
  try {
    const rows = db.prepare('SELECT user_id FROM telegram_report_receivers WHERE enabled=1').all();
    for (const row of rows) {
      if (!eligible(row.user_id)) continue;
      try { await pollTelegramReports(row.user_id); } catch { /* Safe error is persisted, not logged with credentials. */ }
    }
  } finally { running = false; }
}
