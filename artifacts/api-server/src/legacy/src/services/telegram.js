import { config } from '../config.js';

// Sends messages through a user's own Telegram bot. The token only ever lives on the server.

export const TELEGRAM_TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/;
export const TELEGRAM_CHAT = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/;
const MAX_LEN = 4000; // Telegram's hard limit is 4096 characters per message

export const escapeTelegram = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

async function call(token, method, body, { retry = false } = {}) {
  const attempt = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(config.domains.telegramApiBase + '/bot' + token + '/' + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!data.ok) {
        return {
          ok: false,
          retryable: res.status >= 500 || res.status === 429,
          error: 'Telegram said: ' + String(data.description || 'HTTP ' + res.status).slice(0, 200),
        };
      }
      return { ok: true, result: data.result };
    } catch (e) {
      return {
        ok: false,
        retryable: true,
        error: e?.name === 'AbortError' ? 'Telegram took too long to answer.' : 'Could not reach Telegram.',
      };
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await attempt();
  if (!res.ok && retry && res.retryable) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    res = await attempt();
  }
  return { ok: res.ok, ...(res.ok ? { result: res.result } : { error: res.error }) };
}

/** Checks a bot token. Returns { ok, botName } or { ok: false, error }. */
export async function checkBot(token) {
  const r = await call(token, 'getMe', {});
  return r.ok ? { ok: true, botName: r.result?.username || null } : r;
}

/**
 * Sends a header plus entries, split into as many messages as needed. Entries are already escaped HTML.
 * Returns { ok, error }.
 */
export async function sendTelegram({ token, chatId, header, entries = [] }) {
  const messages = [];
  let current = header;
  for (const entry of entries) {
    const addition = '\n\n' + entry;
    if (current.length + addition.length > MAX_LEN && current !== header) {
      messages.push(current);
      current = header + ' (continued)' + addition;
    } else {
      current += addition;
    }
  }
  messages.push(current);

  for (const text of messages) {
    const r = await call(token, 'sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }, { retry: true });
    if (!r.ok) return r;
  }
  return { ok: true };
}
