import { before, after, beforeEach, afterEach, test, mock } from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNetworkFixtures, createGroup, db, groupBody, reset, startApi, stopApi, user,
} from './helpers/failover.js';
import {
  parseBlockReport, pollTelegramReports, saveTelegramReportSettings, getTelegramReportSettings,
  disconnectTelegramReports, runTelegramReportMonitor,
} from '../src/legacy/src/services/telegramReports.js';
import { outbox } from '../src/legacy/src/services/mailer.js';
import { parsePageStatus } from '../src/legacy/src/services/telegramPageAutomation.js';
import { checkRotationGroup } from '../src/legacy/src/services/rotations.js';

const originalFetch = globalThis.fetch;
const group = '-10012345678';
let updates, calls, token, webhook, rejected, paused, fetchMock;
const message = (updateId, hostname = 'target-0.example.test', chatId = group, sender = 901) => ({
  update_id: updateId, message: {
    message_id: updateId, from: { id: sender }, chat: { id: chatId, type: 'supergroup' },
    text: `❌ ${hostname} Komdigi Alert! ❌\n\n🚫 Domain ${hostname} shows blocked status by Komdigi.`,
  },
});
const settings = (extra = {}) => ({
  enabled: true, sourceGroupId: group, trustedSenderIds: [], botToken: token, ...extra,
});
before(startApi);
after(stopApi);
beforeEach(async () => {
  await reset();
  outbox.length = 0;
  updates = []; calls = []; webhook = false; rejected = null; paused = null;
  token = `55555:${randomBytes(24).toString('base64url')}`;
  fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
    if (!String(url).startsWith('https://api.telegram.org/')) return originalFetch(url, options);
    const method = String(url).split('/').at(-1);
    const body = JSON.parse(options.body);
    calls.push({ method, body });
    if (paused && method === 'getUpdates') await paused;
    if (rejected) return { json: async () => ({ ok: false, error_code: rejected }) };
    const result = {
      getMe: { id: 55555, username: 'fixture_receiver_bot', can_read_all_group_messages: true },
      getWebhookInfo: { url: webhook ? 'https://existing.example.test/webhook' : '' },
      getChat: { id: body.chat_id, type: 'supergroup' },
      getChatMember: { status: 'administrator' },
      getUpdates: body.offset === -1 ? updates.slice(-1) : updates.filter((item) => item.update_id >= body.offset),
      sendMessage: { message_id: 999 },
    }[method];
    assert.notEqual(result, undefined, `Unexpected Telegram method: ${method}`);
    return { json: async () => ({ ok: true, result }) };
  });
});
afterEach(async () => { fetchMock.mock.restore(); await assertNetworkFixtures(); });

test('parses the supported report as an allegation, rejecting malformed messages and URL payloads', () => {
  assert.deepEqual(parseBlockReport(message(1).message.text), {
    domain: 'target-0.example.test', reason: 'Reported blocked status by Komdigi', country: 'ID',
  });
  for (const text of ['hello', 'Domain https://x.test shows blocked status by Komdigi.',
    'Domain 127.0.0.1 shows blocked status by Komdigi.', 'Domain a.local shows blocked status by Komdigi.']) {
    assert.equal(parseBlockReport(text), null);
  }
});

test('settings require Pro auth; token is encrypted and never returned; active webhooks are not removed', async () => {
  const actor = user();
  assertError(await api('GET', '/telegram-reports/settings'), 401, 'UNAUTHORIZED');
  assertError(await api('GET', '/telegram-reports/settings', { actor: user({ plan: 'free' }) }), 403, 'FAILOVER_PRO_REQUIRED');
  webhook = true;
  assertError(await api('PUT', '/telegram-reports/settings', { actor, body: settings() }), 409, 'BOT_HAS_WEBHOOK');
  assert.ok(!calls.some((item) => item.method === 'deleteWebhook'));
  webhook = false;
  const saved = await api('PUT', '/telegram-reports/settings', { actor, body: settings() });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.tokenSet, true);
  assert.equal(saved.body.sourceGroupId, group);
  assert.ok(!JSON.stringify(saved.body).includes(token));
  const stored = db.prepare('SELECT token_cipher FROM telegram_report_receivers WHERE user_id=?').get(actor.id);
  assert.ok(!stored.token_cipher.includes(token));
  assert.equal((await api('GET', '/telegram-reports/settings', { actor: user() })).body.tokenSet, false);
});

test('imports only new matching-group reports, deduplicates and emails the owner without changing any routing data', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  await assertNetworkFixtures();
  const snapshot = {
    groups: db.prepare('SELECT * FROM rotation_groups').all(),
    targets: db.prepare('SELECT * FROM rotation_targets').all(),
    checks: db.prepare('SELECT * FROM rotation_checks').all(),
  };
  updates.push(message(10));
  await saveTelegramReportSettings(owner.id, settings({ trustedSenderIds: ['901'] }));
  assert.equal((await pollTelegramReports(owner.id)).importedCount, 0, 'old report skipped');
  db.prepare('INSERT INTO domain_alert_settings (user_id,email_enabled,updated_at) VALUES (?,1,?)').run(owner.id, Date.now());
  updates.push(message(11), message(12, 'unrelated.example.test', '-10099999999'),
    message(13, 'untrusted.example.test', group, 902));
  const polled = await api('POST', '/telegram-reports/check', { actor: owner });
  assert.equal(polled.status, 200);
  assert.equal(polled.body.importedCount, 1);
  const reports = (await api('GET', '/telegram-reports', { actor: owner })).body;
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].matchedGroups, [detail.group.name]);
  assert.equal(reports[0].alertStatus, 'sent');
  assert.equal(outbox.length, 1);
  assert.match(outbox[0].text, /not independently verified/);
  assert.equal(outbox[0].to, owner.email);
  assert.deepEqual((await api('GET', '/telegram-reports', { actor: user() })).body, []);
  updates.push({ ...message(14), message: message(11).message });
  assert.equal((await pollTelegramReports(owner.id)).importedCount, 0, 'duplicate message ignored');
  assert.deepEqual(db.prepare('SELECT * FROM rotation_groups').all(), snapshot.groups);
  assert.deepEqual(db.prepare('SELECT * FROM rotation_targets').all(), snapshot.targets);
  assert.deepEqual(db.prepare('SELECT * FROM rotation_checks').all(), snapshot.checks);
});

test('editing group skips backlog, supports blank-token saves, pause works offline and disconnect retains reports', async () => {
  const owner = user();
  db.prepare('INSERT INTO domain_alert_settings (user_id,email_enabled,updated_at) VALUES (?,0,?)').run(owner.id, Date.now());
  await saveTelegramReportSettings(owner.id, settings());
  updates.push(message(1));
  await pollTelegramReports(owner.id);
  const next = '-10099999999';
  updates.push(message(2, 'new.example.test', next));
  await saveTelegramReportSettings(owner.id, settings({ botToken: '', sourceGroupId: next }));
  assert.equal((await pollTelegramReports(owner.id)).importedCount, 0);
  updates.push(message(3, 'new.example.test', next));
  assert.equal((await pollTelegramReports(owner.id)).importedCount, 1);
  const rows = db.prepare('SELECT * FROM telegram_block_reports WHERE user_id=?').all(owner.id);
  assert.equal(rows.at(-1).alert_status, 'not_configured');
  rejected = 401;
  await saveTelegramReportSettings(owner.id, settings({ botToken: '', enabled: false, sourceGroupId: next }));
  assert.equal(getTelegramReportSettings(owner.id).enabled, false);
  await assert.rejects(() => pollTelegramReports(owner.id), { code: 'RECEIVER_DISABLED' });
  disconnectTelegramReports(owner.id);
  assert.equal(getTelegramReportSettings(owner.id).tokenSet, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_block_reports WHERE user_id=?').get(owner.id).n, 2);
});

test('shared receiving bots are rejected before polling and conflicting readers expose no credential', async () => {
  const owner = user();
  await saveTelegramReportSettings(owner.id, settings());
  const before = calls.length;
  await assert.rejects(() => saveTelegramReportSettings(user().id, settings()), { code: 'BOT_ALREADY_USED' });
  assert.equal(calls.length, before);
  rejected = 409;
  await assert.rejects(() => pollTelegramReports(owner.id), { code: 'BOT_READER_CONFLICT' });
  assert.ok(!JSON.stringify(getTelegramReportSettings(owner.id)).includes(token));
});

test('disconnect during a network request discards its results; scheduler ignores downgraded accounts', async () => {
  const owner = user();
  await saveTelegramReportSettings(owner.id, settings());
  updates.push(message(1));
  let release;
  paused = new Promise((resolve) => { release = resolve; });
  const poll = pollTelegramReports(owner.id);
  disconnectTelegramReports(owner.id);
  release();
  assert.equal((await poll).importedCount, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_block_reports').get().n, 0);
  paused = null;
  await saveTelegramReportSettings(owner.id, settings());
  db.prepare("UPDATE users SET plan='free' WHERE id=?").run(owner.id);
  const count = calls.length;
  await runTelegramReportMonitor();
  assert.equal(calls.length, count);
});

const pageMessage = (id, url, status = 'DOWN', sender = 901) => ({
  ...message(id, 'unused.example.test', group, sender),
  message: { ...message(id, 'unused.example.test', group, sender).message,
    text: `URL: ${url}\nSTATUS: ${status}${status === 'DOWN' ? '\nREASON: Page returned 404' : ''}` },
});

test('new page message contract requires an exact safe URL, clear status and failure reason', () => {
  assert.equal(parsePageStatus('URL: https://blog.example.test/post\nSTATUS: DOWN\nREASON: Page returned 404').pageStatus, 'DOWN');
  assert.equal(parsePageStatus('URL: https://blog.example.test/post\nSTATUS: UP').pageStatus, 'UP');
  for (const text of [
    'URL: https://blog.example.test/post\nSTATUS: DOWN',
    'URL: http://127.0.0.1/post\nSTATUS: DOWN\nREASON: error',
    'URL: https://blog.example.test/post\nURL: https://evil.example.test\nSTATUS: UP',
    'URL: https://blog.example.test/post\nSTATUS: BLOCKED\nREASON: error',
    message(1).message.text,
  ]) assert.equal(parsePageStatus(text), null);
});

test('page failure reasons are free text, not limited to HTTP 404 errors', () => {
  for (const reason of [
    'Connection timed out',
    'DNS lookup failed',
    'TLS certificate expired',
    'HTTP 500 Internal Server Error',
    'Page loads but the content is blank',
    'Expected article content is missing',
    'Custom failure: maintenance in progress',
  ]) {
    const parsed = parsePageStatus(`URL: https://blog.example.test/post\nSTATUS: DOWN\nREASON: ${reason}`);
    assert.equal(parsed.pageStatus, 'DOWN');
    assert.equal(parsed.reason, reason);
  }
  const recovered = parsePageStatus('URL: https://blog.example.test/post\nSTATUS: UP\nREASON: Content is visible again');
  assert.equal(recovered.pageStatus, 'UP');
  assert.equal(recovered.reason, 'Content is visible again');
});

test('automatic switching requires explicit opt-in and trusted senders', async () => {
  const owner = user();
  await assert.rejects(() => saveTelegramReportSettings(owner.id, settings({ automaticRotation: true })), { code: 'TRUSTED_SENDER_REQUIRED' });
  assert.equal(calls.length, 0);
  await saveTelegramReportSettings(owner.id, settings());
  assert.equal(getTelegramReportSettings(owner.id).automaticRotation, false);
});

test('trusted DOWN switches to a safe backup, survives successful server checks, and UP restores priority', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  const stranger = user();
  const foreignGroup = await createGroup(stranger, groupBody('other-owner'));
  await checkRotationGroup(detail.group.id, owner.id, { notify: false });
  await checkRotationGroup(foreignGroup.group.id, stranger.id, { notify: false });
  const primary = detail.targets[0];
  const backup = detail.targets[1];
  const base = `/rotation-groups/${detail.group.id}`;
  const link = `/r/${detail.group.slug}`;
  await saveTelegramReportSettings(owner.id, settings({ automaticRotation: true, trustedSenderIds: ['901'] }));
  assert.equal((await api('GET', link)).body.destinationUrl, primary.url);
  updates.push(pageMessage(1, primary.url));
  assert.equal((await pollTelegramReports(owner.id)).importedCount, 1);
  assert.equal((await api('GET', link)).body.destinationUrl, backup.url);
  let changed = (await api('GET', base, { actor: owner })).body;
  assert.equal(changed.targets[0].telegramUnavailable, true);
  assert.equal(changed.targets[0].health, 'unhealthy');
  assert.equal(changed.group.healthyTargetCount, 1);
  assert.equal(db.prepare('SELECT telegram_unavailable FROM rotation_targets WHERE id=?').get(foreignGroup.targets[0].id).telegram_unavailable, 0);
  await checkRotationGroup(detail.group.id, owner.id, { notify: false });
  assert.equal((await api('GET', link)).body.destinationUrl, backup.url, 'server success must not clear Telegram hold');
  assert.equal((await api('GET', '/telegram-reports', { actor: owner })).body[0].action, 'marked_unavailable');
  updates.push(pageMessage(2, primary.url, 'UP'));
  await pollTelegramReports(owner.id);
  assert.equal((await api('GET', link)).body.destinationUrl, primary.url);
  changed = (await api('GET', base, { actor: owner })).body;
  assert.equal(changed.targets[0].telegramUnavailable, false);
  assert.equal((await api('GET', '/telegram-reports', { actor: owner })).body[0].action, 'restored');
});

test('legacy domain blocks, unrelated paths and untrusted senders cannot trigger page switching', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  await checkRotationGroup(detail.group.id, owner.id, { notify: false });
  await saveTelegramReportSettings(owner.id, settings({ automaticRotation: true, trustedSenderIds: ['901'] }));
  updates.push(message(1), pageMessage(2, `${detail.targets[0].url}unrelated-post`),
    pageMessage(3, detail.targets[0].url, 'DOWN', 902));
  assert.equal((await pollTelegramReports(owner.id)).importedCount, 2);
  assert.equal((await api('GET', `/r/${detail.group.slug}`)).body.destinationUrl, detail.targets[0].url);
  const reports = (await api('GET', '/telegram-reports', { actor: owner })).body;
  assert.deepEqual(reports.map((row) => row.action), ['unmatched', 'reported_only']);
});

test('all destinations reported DOWN fail closed; disabling automation retains holds until explicit restore', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  await checkRotationGroup(detail.group.id, owner.id, { notify: false });
  await saveTelegramReportSettings(owner.id, settings({ automaticRotation: true, trustedSenderIds: ['901'] }));
  updates.push(pageMessage(1, detail.targets[0].url), pageMessage(2, detail.targets[1].url));
  await pollTelegramReports(owner.id);
  assertError(await api('GET', `/r/${detail.group.slug}`), 404, 'NOT_FOUND');
  await saveTelegramReportSettings(owner.id, settings({ automaticRotation: false, trustedSenderIds: ['901'], botToken: '' }));
  updates.push(pageMessage(3, detail.targets[0].url, 'UP'));
  await pollTelegramReports(owner.id);
  assertError(await api('GET', `/r/${detail.group.slug}`), 404, 'NOT_FOUND');
  assert.equal((await api('GET', '/telegram-reports', { actor: owner })).body[0].action, 'automation_disabled');
  const path = `/rotation-groups/${detail.group.id}/targets/${detail.targets[0].id}`;
  assertError(await api('PATCH', path, { actor: user(), body: { clearTelegramFailure: true } }), 404, 'NOT_FOUND');
  assert.equal((await api('PATCH', path, { actor: owner, body: { clearTelegramFailure: true } })).status, 200);
  assert.equal((await api('GET', `/r/${detail.group.slug}`)).body.destinationUrl, detail.targets[0].url);
});
