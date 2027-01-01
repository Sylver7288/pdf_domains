import { createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';
import { db } from '../db.js';
import { config, emailEnabled } from '../config.js';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors.js';
import { hasFailoverAccess } from '../plans.js';
import { getAlertSettings, isOutgoingTelegramTokenUsed } from './domains.js';
import { sendMail } from './mailer.js';
import { TELEGRAM_TOKEN, escapeTelegram, sendTelegram } from './telegram.js';
import { parsePageStatus, matchingPageTargets, applyPageStatus, refreshGroupActiveTarget } from './telegramPageAutomation.js';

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
      isOutgoingTelegramTokenUsed(token)) {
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

const LEGACY_IGNORE_HOSTS = new Set([
  't.me', 'telegram.org', 'bit.ly', 'tinyurl.com', 'komdigi.go.id',
  'trust.id', 'kominfo.go.id', 'internetpositif.id', 'trustpositif.komdigi.go.id',
]);

function isValidReportDomain(raw) {
  const domain = String(raw || '').toLowerCase().replace(/\.$/, '');
  if (!domain || domain.length > 253 || !domain.includes('.') || /^\d+(?:\.\d+){3}$/.test(domain)) return '';
  if (!domain.split('.').every((part) => part.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part))) return '';
  if (domain.endsWith('.local') || domain.endsWith('.internal') || domain.endsWith('.localhost')) return '';
  return domain;
}

/**
 * Broader legacy Komdigi / ISP block message parser used when autoBlockLegacy
 * is enabled or by the instant webhook receiver. Handles markdown formatting,
 * Komdigi Alert headers, "Internet Positif", "Trust+", "diblokir"/"terblokir",
 * Nawala, and AduanKonten while ignoring informational/command spam.
 */
export function parseLegacyBlockAlert(text) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  if (/^\s*\/[a-z0-9_]+/i.test(text)) return null;
  const isBlockAlert = /(komdigi|kominfo|internet\s*positif|trust\s*\+?\s*positif|pemblokiran|diblokir|terblokir|blokir|blocked|shows\s+blocked|block\s*alert|nawala|aduankonten)/i.test(text);
  if (!isBlockAlert) return null;

  const clean = text.replace(/[*`_~[\]]/g, ' ').replace(/(https?:\/\/[^\s/]+)\//gi, '$1 ');
  let candidate = null;
  let country = null;

  const patterns = [
    /(?:domain\s+)([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\s+shows\s+blocked\s+status\s+by\s+([a-z0-9 ]{2,40})/i,
    /([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\s+komdigi\s+alert/i,
    /(?:domain|situs|link|url)?[:\s]+([a-z0-9][a-z0-9.-]*\.[a-z]{2,})[:\s]*(?:shows\s+blocked|is\s+(?:now\s+)?blocked|has\s+been\s+blocked|terblokir|diblokir|blokir|blocked)/i,
    /(?:shows\s+blocked|block\s*alert|komdigi\s*alert|diblokir|terblokir|blokir|blocked|komdigi|internet\s*positif)[\s:—–-]+(?:domain|situs|link|url)?[:\s]+([a-z0-9][a-z0-9.-]*\.[a-z]{2,})/i,
  ];
  for (const re of patterns) {
    const match = clean.match(re);
    if (match?.[1]) {
      const dom = isValidReportDomain(match[1]);
      if (dom && !LEGACY_IGNORE_HOSTS.has(dom)) {
        candidate = dom;
        if (match[2] && /komdigi/i.test(match[2])) country = 'ID';
        break;
      }
    }
  }
  if (!candidate) {
    const all = clean.matchAll(/\b([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\b/gi);
    for (const m of all) {
      const dom = isValidReportDomain(m[1]);
      if (dom && !LEGACY_IGNORE_HOSTS.has(dom)) {
        candidate = dom;
        break;
      }
    }
  }
  if (!candidate) return null;
  if (!country && /(komdigi|kominfo|internet\s*positif|trust\s*\+?\s*positif|nawala|aduankonten|diblokir|terblokir)/i.test(text)) {
    country = 'ID';
  }
  return {
    domain: candidate,
    reason: country === 'ID' ? 'Reported blocked by Komdigi / Indonesian ISP alert' : 'Reported blocked in Telegram alert',
    country,
    isBroadLegacy: true,
  };
}

function appendWebhookLog(userId, chatId, eventType, domain, summary) {
  db.prepare(`
    INSERT INTO telegram_webhook_logs (user_id, chat_id, event_type, domain, summary, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    chatId ? String(chatId).slice(0, 40) : null,
    String(eventType || 'event').slice(0, 40),
    domain ? String(domain).slice(0, 120) : null,
    String(summary || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 240),
    Date.now(),
  );
  // Keep latest 50 logs per user
  db.prepare(`
    DELETE FROM telegram_webhook_logs
    WHERE user_id = ? AND id NOT IN (
      SELECT id FROM telegram_webhook_logs WHERE user_id = ? ORDER BY id DESC LIMIT 50
    )
  `).run(userId, userId);
}

function applyLegacyDomainBlock(userId, report) {
  const targets = db.prepare(`
    SELECT t.id, t.group_id, t.url, g.name
    FROM rotation_targets t
    JOIN rotation_groups g ON g.id = t.group_id
    WHERE g.user_id = ?
  `).all(userId).filter((target) => {
    try { return new URL(target.url).hostname.toLowerCase().replace(/\.$/, '') === report.domain; }
    catch { return false; }
  });
  if (!targets.length) return { matches: [], action: 'unmatched' };
  const now = Date.now();
  const update = db.prepare(`
    UPDATE rotation_targets
    SET telegram_unavailable = 1, telegram_reason = ?, telegram_reported_at = ?, updated_at = ?
    WHERE id = ? AND group_id = ?
  `);
  for (const target of targets) {
    update.run(report.reason.slice(0, 240), now, now, target.id, target.group_id);
  }
  for (const groupId of new Set(targets.map((t) => t.group_id))) {
    refreshGroupActiveTarget(groupId);
  }
  return { matches: targets, action: 'marked_unavailable' };
}

function processIncomingMessage(current, msg, { useBroadLegacy = false } = {}) {
  const senders = JSON.parse(current.sender_ids || '[]');
  if (!msg || !Number.isSafeInteger(msg.message_id) || String(msg.chat?.id) !== current.source_group_id ||
      !['group', 'supergroup', 'channel'].includes(msg.chat?.type) ||
      String(msg.from?.id) === current.bot_id ||
      (senders.length && (!msg.from?.id || msg.sender_chat || !senders.includes(String(msg.from.id))))) {
    return null;
  }
  const text = msg.text || msg.caption;
  const allowLegacyAuto = Boolean(current.auto_block_legacy) && Boolean(current.automatic_rotation) && senders.length > 0;
  const report = parsePageStatus(text)
    || parseBlockReport(text)
    || ((useBroadLegacy || allowLegacyAuto) ? parseLegacyBlockAlert(text) : null);
  if (!report) return null;

  const matches = report.pageUrl
    ? matchingPageTargets(current.user_id, report)
    : db.prepare('SELECT DISTINCT g.name, t.url FROM rotation_targets t JOIN rotation_groups g ON g.id=t.group_id WHERE g.user_id=?')
      .all(current.user_id)
      .filter((target) => {
        try { return new URL(target.url).hostname.toLowerCase().replace(/\.$/, '') === report.domain; }
        catch { return false; }
      });

  const inserted = db.prepare(`
    INSERT OR IGNORE INTO telegram_block_reports
      (user_id, domain, reason, country, source_group_id, message_id, received_at, matched_groups, page_url, page_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    current.user_id, report.domain, report.reason, report.country, current.source_group_id,
    msg.message_id, Date.now(),
    JSON.stringify([...new Set(matches.map((match) => match.name))]),
    report.pageUrl || null, report.pageStatus || null,
  );
  if (!inserted.changes) return null;

  let action = 'reported_only';
  if (report.pageUrl) {
    action = applyPageStatus(report, matches, Boolean(current.automatic_rotation) && senders.length > 0);
  } else if (allowLegacyAuto) {
    action = applyLegacyDomainBlock(current.user_id, report).action;
  }
  const id = Number(inserted.lastInsertRowid);
  db.prepare('UPDATE telegram_block_reports SET action=? WHERE id=?').run(action, id);
  return { report: { ...report, action }, id, matchCount: matches.length };
}

export function getTelegramExtras(userId) {
  const row = receiver(userId);
  const webhookUrl = `${config.appUrl.replace(/\/+$/, '')}/api/telegram-reports/webhook/${userId}`;
  const logs = db.prepare('SELECT id, chat_id, event_type, domain, summary, created_at FROM telegram_webhook_logs WHERE user_id=? ORDER BY id DESC LIMIT 30')
    .all(userId)
    .map((l) => ({
      id: l.id,
      chatId: l.chat_id,
      eventType: l.event_type,
      domain: l.domain,
      summary: l.summary,
      createdAt: iso(l.created_at),
    }));
  return {
    autoBlockLegacy: Boolean(row?.auto_block_legacy),
    webhookEnabled: Boolean(row?.webhook_enabled),
    webhookSecretSet: Boolean(row?.webhook_secret_cipher),
    webhookUrl,
    notifyOnRecovery: row ? Boolean(row.notify_on_recovery) : true,
    notifyOnBlocked: row ? Boolean(row.notify_on_blocked) : true,
    alertsBaselined: Boolean(row?.alerts_baselined),
    webhookLogs: logs,
  };
}

export function saveTelegramExtras(userId, input) {
  if (!eligible(userId)) throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Active Pro access is required.');
  const current = receiver(userId);
  if (!current) {
    throw badRequest('Save your receiving bot settings first before changing extra automation options.', 'RECEIVER_REQUIRED');
  }
  const autoBlockLegacy = input.autoBlockLegacy ?? Boolean(current.auto_block_legacy);
  const notifyOnRecovery = input.notifyOnRecovery ?? Boolean(current.notify_on_recovery);
  const notifyOnBlocked = input.notifyOnBlocked ?? Boolean(current.notify_on_blocked);
  if (autoBlockLegacy && (!current.automatic_rotation || JSON.parse(current.sender_ids || '[]').length === 0)) {
    throw badRequest('Turn on automatic switching and add at least one trusted sender ID before enabling legacy Komdigi auto-hold.', 'TRUSTED_SENDER_REQUIRED');
  }
  db.prepare(`
    UPDATE telegram_report_receivers
    SET auto_block_legacy=?, notify_on_recovery=?, notify_on_blocked=?
    WHERE user_id=?
  `).run(autoBlockLegacy ? 1 : 0, notifyOnRecovery ? 1 : 0, notifyOnBlocked ? 1 : 0, userId);
  return getTelegramExtras(userId);
}

export async function setupTelegramWebhook(userId) {
  if (!eligible(userId)) throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Active Pro access is required.');
  const current = receiver(userId);
  if (!current?.token_cipher) {
    throw badRequest('Configure and save your receiving bot token first.', 'BOT_TOKEN_REQUIRED');
  }
  const webhookUrl = `${config.appUrl.replace(/\/+$/, '')}/api/telegram-reports/webhook/${userId}`;
  if (!/^https:\/\//i.test(webhookUrl)) {
    throw badRequest('Telegram webhooks require an HTTPS APP_URL. Link a domain with HTTPS first, or keep using polling.', 'HTTPS_REQUIRED');
  }
  const token = decrypt(current.token_cipher);
  const secret = randomBytes(24).toString('hex');
  await call(token, 'setWebhook', {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ['message', 'channel_post', 'my_chat_member'],
  });
  db.prepare(`
    UPDATE telegram_report_receivers
    SET webhook_enabled=1, webhook_secret_hash=?, webhook_secret_cipher=?, enabled=1, last_error=NULL
    WHERE user_id=?
  `).run(hash(secret), encrypt(secret), userId);
  appendWebhookLog(userId, current.source_group_id, 'webhook_enabled', null, `Webhook registered at ${webhookUrl}`);
  return getTelegramExtras(userId);
}

export async function disableTelegramWebhook(userId) {
  if (!eligible(userId)) throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Active Pro access is required.');
  const current = receiver(userId);
  if (!current) return getTelegramExtras(userId);
  if (current.webhook_enabled && current.token_cipher) {
    try {
      await call(decrypt(current.token_cipher), 'deleteWebhook', {});
    } catch { /* Still disable locally so user isn't stuck if bot token was revoked */ }
  }
  db.prepare('UPDATE telegram_report_receivers SET webhook_enabled=0, webhook_secret_hash=NULL, webhook_secret_cipher=NULL WHERE user_id=?').run(userId);
  appendWebhookLog(userId, current.source_group_id, 'webhook_disabled', null, 'Webhook disabled; polling mode available again');
  return getTelegramExtras(userId);
}

export function verifyWebhookSecret(userId, incomingHeader) {
  const current = receiver(userId);
  if (!current || !current.webhook_enabled || !current.webhook_secret_hash) return false;
  if (typeof incomingHeader !== 'string' || !incomingHeader) return false;
  const incomingHash = Buffer.from(hash(incomingHeader), 'utf8');
  const storedHash = Buffer.from(current.webhook_secret_hash, 'utf8');
  if (incomingHash.length !== storedHash.length) return false;
  return timingSafeEqual(incomingHash, storedHash);
}

export async function handleTelegramWebhookUpdate(userId, update) {
  const current = receiver(userId);
  if (!current || !current.webhook_enabled || !eligible(userId)) return { ok: false, ignored: true };

  if (update?.my_chat_member?.chat?.id) {
    const mcId = String(update.my_chat_member.chat.id);
    const mcTitle = String(update.my_chat_member.chat.title || 'Telegram Chat');
    appendWebhookLog(userId, mcId, 'group_joined', null, `Bot membership updated in "${mcTitle}"`);
    return { ok: true, event: 'group_joined' };
  }

  const msg = update?.message || update?.channel_post;
  if (!msg) return { ok: true, ignored: true };
  const chatId = String(msg.chat?.id || '');
  const chatTitle = String(msg.chat?.title || '');
  const text = String(msg.text || msg.caption || '');

  // Built-in /id or /chatid helper command
  if (/^\s*\/(?:chatid|id)(?:@[a-z0-9_]+)?\s*$/i.test(text)) {
    appendWebhookLog(userId, chatId, 'chat_id_lookup', null, `Group "${chatTitle || chatId}" requested /id`);
    try {
      const token = decrypt(current.token_cipher);
      const html = `🆔 <b>Group Chat ID:</b> <code>${escapeTelegram(chatId)}</code>`
        + (chatTitle ? `\n📌 <b>Group:</b> ${escapeTelegram(chatTitle)}` : '')
        + '\n\nCopy this Chat ID into your PDF Genius AI Telegram settings.';
      await sendTelegram({ token, chatId, header: html, entries: [] });
    } catch { /* ignore send errors on helper command */ }
    return { ok: true, event: 'chat_id_lookup' };
  }

  // Never parse messages from the outgoing alert chat as incoming block alerts
  const outgoing = getAlertSettings(userId);
  if (outgoing.telegramChatId && chatId === String(outgoing.telegramChatId) && chatId !== current.source_group_id) {
    return { ok: true, ignored: true };
  }

  let processed = null;
  db.transaction(() => {
    const fresh = receiver(userId);
    if (!fresh?.webhook_enabled || !eligible(userId)) return;
    processed = processIncomingMessage(fresh, msg, { useBroadLegacy: true });
    db.prepare('UPDATE telegram_report_receivers SET last_polled_at=?, last_error=NULL WHERE user_id=?')
      .run(Date.now(), userId);
  }).immediate();

  if (processed) {
    appendWebhookLog(
      userId,
      chatId,
      processed.report.action,
      processed.report.domain,
      `${processed.report.action}: ${processed.report.reason} (${processed.matchCount} match(es))`,
    );
    try { await notifyReport(userId, processed.report, processed.id); }
    catch { db.prepare("UPDATE telegram_block_reports SET alert_status='failed' WHERE id=?").run(processed.id); }
    return { ok: true, imported: 1, action: processed.report.action };
  }
  return { ok: true, imported: 0 };
}

export async function sendTelegramTestAlert(userId) {
  if (!eligible(userId)) throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Active Pro access is required.');
  const prefs = getAlertSettings(userId);
  if (!prefs.telegramToken || !prefs.telegramChatId) {
    throw badRequest('Configure your outgoing Telegram bot token and chat ID under Domain alerts first.', 'TELEGRAM_ALERTS_NOT_CONFIGURED');
  }
  const res = await sendTelegram({
    token: prefs.telegramToken,
    chatId: prefs.telegramChatId,
    header: '✅ <b>PDF Genius AI — Test Alert</b>',
    entries: ['Your outgoing Telegram failover &amp; block alert channel is working properly.'],
  });
  if (!res.ok) throw new ApiError(502, 'TELEGRAM_REJECTED', res.error || 'Could not deliver test alert.');
  return { ok: true, sentAt: new Date().toISOString() };
}

export async function sendCurrentDownReport(userId) {
  if (!eligible(userId)) throw new ApiError(403, 'FAILOVER_PRO_REQUIRED', 'Active Pro access is required.');
  const prefs = getAlertSettings(userId);
  if (!prefs.telegramToken || !prefs.telegramChatId) {
    throw badRequest('Configure your outgoing Telegram bot token and chat ID under Domain alerts first.', 'TELEGRAM_ALERTS_NOT_CONFIGURED');
  }
  const groups = db.prepare('SELECT id, name, slug, enabled, active_target_id FROM rotation_groups WHERE user_id=? ORDER BY id').all(userId);
  const downEntries = [];
  let totalDown = 0;

  for (const grp of groups) {
    const targets = db.prepare('SELECT id, label, url, enabled, health, last_error, telegram_unavailable, telegram_reason FROM rotation_targets WHERE group_id=? ORDER BY priority, id').all(grp.id);
    const broken = targets.filter((t) => t.enabled && (t.health === 'unhealthy' || t.telegram_unavailable));
    const working = targets.filter((t) => t.enabled && t.health === 'healthy' && !t.telegram_unavailable);
    if (!broken.length) continue;
    totalDown += broken.length;
    const lines = broken.map((t) => {
      const reason = t.telegram_unavailable
        ? `Held: ${t.telegram_reason || 'Reported unavailable'}`
        : (t.last_error || 'Unhealthy');
      return `• ${escapeTelegram(t.label)} (<code>${escapeTelegram(t.url)}</code>) — ${escapeTelegram(reason)}`;
    });
    const backupLine = working.length
      ? `✅ Serving backup: <b>${escapeTelegram(working[0].label)}</b> (${working.length} healthy)`
      : '🚨 <b>0 WORKING BACKUPS LEFT!</b>';
    downEntries.push(`<b>${escapeTelegram(grp.name)}</b> (/r/${escapeTelegram(grp.slug)})\n${lines.join('\n')}\n${backupLine}`);
  }

  // Mark alerts baselined on first manual down report so future alerts focus on new transitions
  if (receiver(userId)) {
    db.prepare('UPDATE telegram_report_receivers SET alerts_baselined=1 WHERE user_id=?').run(userId);
  }

  const header = totalDown > 0
    ? `⚠️ <b>Current Down / Held Report (${totalDown} destination${totalDown === 1 ? '' : 's'})</b>`
    : '✅ <b>Current Down Report — All enabled destinations are healthy</b>';
  const res = await sendTelegram({
    token: prefs.telegramToken,
    chatId: prefs.telegramChatId,
    header,
    entries: downEntries,
  });
  if (!res.ok) throw new ApiError(502, 'TELEGRAM_REJECTED', res.error || 'Could not send down report.');
  return { ok: true, downCount: totalDown, groupCount: downEntries.length, sentAt: new Date().toISOString() };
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
        const processed = processIncomingMessage(current, msg);
        if (processed) imported.push(processed);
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
    const rows = db.prepare('SELECT user_id FROM telegram_report_receivers WHERE enabled=1 AND webhook_enabled=0').all();
    for (const row of rows) {
      if (!eligible(row.user_id)) continue;
      try { await pollTelegramReports(row.user_id); } catch { /* Safe error is persisted, not logged with credentials. */ }
    }
  } finally { running = false; }
}
