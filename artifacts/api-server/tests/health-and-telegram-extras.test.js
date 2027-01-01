import { before, after, beforeEach, afterEach, test, mock } from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  api, assertNetworkFixtures, createGroup, db, groupBody, network, reset, startApi, stopApi, user,
} from './helpers/failover.js';
import {
  classifyHttpResponse,
  classifyTransportError,
  dohLookupCheck,
} from '../src/legacy/src/services/healthClassifier.js';
import {
  getTelegramExtras,
  handleTelegramWebhookUpdate,
  parseLegacyBlockAlert,
  pollTelegramReports,
  saveTelegramExtras,
  saveTelegramReportSettings,
  sendCurrentDownReport,
  sendTelegramTestAlert,
  verifyWebhookSecret,
} from '../src/legacy/src/services/telegramReports.js';
import { checkRotationGroup } from '../src/legacy/src/services/rotations.js';

const originalFetch = globalThis.fetch;
const group = '-100555666777';
let updates, calls, token, fetchMock;

const settings = (extra = {}) => ({
  enabled: true, sourceGroupId: group, trustedSenderIds: ['901'], botToken: token, ...extra,
});

before(startApi);
after(stopApi);
beforeEach(async () => {
  await reset();
  updates = [];
  calls = [];
  token = `77777:${randomBytes(24).toString('base64url')}`;
  fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
    if (!String(url).startsWith('https://api.telegram.org/')) return originalFetch(url, options);
    const method = String(url).split('/').at(-1);
    const body = JSON.parse(options.body || '{}');
    calls.push({ method, body });
    const result = {
      getMe: { id: 77777, username: 'fixture_enh_bot', can_read_all_group_messages: true },
      getWebhookInfo: { url: '' },
      getChat: { id: body.chat_id, type: 'supergroup' },
      getChatMember: { status: 'administrator' },
      getUpdates: body.offset === -1 ? updates.slice(-1) : updates.filter((u) => u.update_id >= body.offset),
      setWebhook: true,
      deleteWebhook: true,
      sendMessage: { message_id: 1001 },
    }[method];
    assert.notEqual(result, undefined, `Unexpected Telegram method: ${method}`);
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  });
});
afterEach(async () => {
  fetchMock.mock.restore();
  await assertNetworkFixtures();
});

test('classifyHttpResponse detects ISP blocks, expired pages, stopped servers, Cloudflare errors, blank pages, and WAF vs bare 403', () => {
  // Redirect to ISP block host on HEAD
  const blockRedir = classifyHttpResponse({ status: 302, location: 'http://internetpositif.id/block', bodyRead: false });
  assert.equal(blockRedir.health, 'unhealthy');
  assert.equal(blockRedir.category, 'blocked');

  // Redirect to registrar parking page on HEAD
  const parkedRedir = classifyHttpResponse({ status: 301, location: 'https://exp.gname.net/expired', bodyRead: false });
  assert.equal(parkedRedir.health, 'unhealthy');
  assert.equal(parkedRedir.category, 'expired');

  // Cloudflare origin/SSL status codes
  assert.equal(classifyHttpResponse({ status: 525, bodyRead: false }).category, 'ssl');
  assert.equal(classifyHttpResponse({ status: 522, bodyRead: false }).category, 'origin_offline');
  assert.equal(classifyHttpResponse({ status: 520, bodyRead: false }).category, 'cloudflare_error');

  // ISP block body
  const blockBody = classifyHttpResponse({ status: 200, body: '<html><body>Situs yang anda kunjungi diblokir oleh Komdigi TrustPositif.</body></html>'.repeat(2), bodyRead: true });
  assert.equal(blockBody.health, 'unhealthy');
  assert.equal(blockBody.category, 'blocked');

  // Stopped aaPanel / nginx default / Apache default
  assert.equal(classifyHttpResponse({ status: 200, body: '<html><head><title>Welcome to nginx!</title></head><body>default page padding text here</body></html>', bodyRead: true }).category, 'stopped');
  assert.equal(classifyHttpResponse({ status: 200, body: '<html><body>Sorry, the website has been stopped by administrator padding text</body></html>', bodyRead: true }).category, 'stopped');

  // Cloudflare 10xx
  assert.equal(classifyHttpResponse({ status: 200, body: '<html><body>Error code: 1016 Origin DNS error - cloudflare diagnostics padding text</body></html>', bodyRead: true }).category, 'cloudflare_10xx');

  // Blank page (<50 chars)
  assert.equal(classifyHttpResponse({ status: 200, body: '   <html></html>   ', bodyRead: true }).category, 'blank');

  // Bare 403 Forbidden -> unhealthy
  assert.equal(classifyHttpResponse({ status: 403, body: '<html><title>403 Forbidden</title><h1>403 Forbidden</h1></html>', bodyRead: true }).health, 'unhealthy');

  // WAF 403 challenge -> healthy
  const waf403 = classifyHttpResponse({
    status: 403,
    headers: { 'cf-mitigated': 'challenge' },
    body: `<html><title>Just a moment...</title>${'x'.repeat(800)}</html>`,
    bodyRead: true,
  });
  assert.equal(waf403.health, 'healthy');
  assert.equal(waf403.category, 'waf');

  // HEAD-only 403 without body stays healthy (backward-compatible)
  assert.equal(classifyHttpResponse({ status: 403, bodyRead: false }).health, 'healthy');

  // Normal 200 HTML page -> healthy
  assert.equal(classifyHttpResponse({ status: 200, body: `<html><body>${'Welcome to our real website! '.repeat(10)}</body></html>`, bodyRead: true }).health, 'healthy');

  // Crashed PHP / Google Sheets fatal error page -> unhealthy
  const phpCrash = classifyHttpResponse({
    status: 200,
    body: 'Fatal error: Uncaught Google\\Service\\Exception: {"error":"invalid_grant","error_description":"Invalid grant: account not found"} in /www/wwwroot/site/index.php:50',
    bodyRead: true,
  });
  assert.equal(phpCrash.health, 'unhealthy');
  assert.equal(phpCrash.category, 'server_crash');
});

test('classifyTransportError maps safe TLS and network codes without leaking internals', () => {
  assert.equal(classifyTransportError({ code: 'CERT_HAS_EXPIRED' }), 'SSL certificate has expired.');
  assert.equal(classifyTransportError({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }), 'SSL certificate does not match this domain.');
  assert.equal(classifyTransportError({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), 'SSL certificate is self-signed or untrusted.');
  assert.equal(classifyTransportError({ code: 'ECONNREFUSED' }), 'The target refused the connection.');
  assert.equal(classifyTransportError({ code: 'ECONNRESET' }), 'Connection was reset by the target server.');
  assert.equal(classifyTransportError({ message: 'Target check timed out.' }), 'Target check timed out.');
  assert.equal(classifyTransportError(new Error('secret internal detail 10.0.0.1')), 'The target could not be reached.');
});

test('dohLookupCheck detects expired registrar CNAME, NXDOMAIN, SERVFAIL, and valid A record', async () => {
  const res = (body) => ({ ok: true, status: 200, json: async () => body });
  const exp = await dohLookupCheck('old.example', { fetchImpl: async () => res({ Status: 0, Answer: [{ type: 5, data: 'exp.gname.net.' }] }) });
  assert.equal(exp.status, 'expired');

  const nxd = await dohLookupCheck('missing.example', { fetchImpl: async () => res({ Status: 3 }) });
  assert.equal(nxd.status, 'nxdomain');

  const sf = await dohLookupCheck('broken.example', { fetchImpl: async () => res({ Status: 2 }) });
  assert.equal(sf.status, 'servfail');

  const ok = await dohLookupCheck('live.example', { fetchImpl: async () => res({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }) });
  assert.equal(ok.status, 'ok');
});

test('parseLegacyBlockAlert handles markdown Komdigi/ISP messages and ignores commands or portal hosts', () => {
  assert.equal(parseLegacyBlockAlert('*Alert*: `blocked-site.example` diblokir oleh Internet Positif!')?.domain, 'blocked-site.example');
  assert.equal(parseLegacyBlockAlert('❌ target-0.example.test Komdigi Alert! ❌')?.domain, 'target-0.example.test');
  assert.equal(parseLegacyBlockAlert('Blocked: https://mirror-9.example.org/landing (Nawala)')?.domain, 'mirror-9.example.org');
  assert.equal(parseLegacyBlockAlert('/replace old.com new.com'), null);
  assert.equal(parseLegacyBlockAlert('Check https://komdigi.go.id for more info'), null);
  assert.equal(parseLegacyBlockAlert('Weekly status report for all domains'), null);
});

test('autoBlockLegacy holds matching targets across caller groups when opted in', async () => {
  const owner = user({ plan: 'pro' });
  const detail = await createGroup(owner, groupBody('legacy-auto'));
  await checkRotationGroup(detail.group.id, owner.id, { notify: false });
  await saveTelegramReportSettings(owner.id, settings({ automaticRotation: true }));
  await saveTelegramExtras(owner.id, { autoBlockLegacy: true });

  updates.push({
    update_id: 50,
    message: {
      message_id: 50,
      from: { id: 901 },
      chat: { id: group, type: 'supergroup' },
      text: '⚠️ *target-0.example.test* terblokir oleh Internet Positif!',
    },
  });
  const polled = await pollTelegramReports(owner.id);
  assert.equal(polled.importedCount, 1);
  assert.equal((await api('GET', `/r/${detail.group.slug}`)).body.destinationUrl, detail.targets[1].url);
  assert.equal(db.prepare('SELECT telegram_unavailable FROM rotation_targets WHERE id=?').get(detail.targets[0].id).telegram_unavailable, 1);
});

test('instant Telegram webhook authenticates secret header, handles /id, my_chat_member, and logs events', async () => {
  const owner = user({ plan: 'pro' });
  const detail = await createGroup(owner, groupBody('wh-group'));
  await checkRotationGroup(detail.group.id, owner.id, { notify: false });
  await saveTelegramReportSettings(owner.id, settings({ automaticRotation: true }));
  await saveTelegramExtras(owner.id, { autoBlockLegacy: true });

  // Configure webhook secret directly (appUrl in tests is http://)
  const secret = 'test-webhook-secret-123456';
  const crypto = await import('node:crypto');
  const secretHash = crypto.createHash('sha256').update(secret).digest('hex');
  db.prepare('UPDATE telegram_report_receivers SET webhook_enabled=1, webhook_secret_hash=? WHERE user_id=?').run(secretHash, owner.id);

  assert.equal(verifyWebhookSecret(owner.id, 'wrong-secret'), false);
  assert.equal(verifyWebhookSecret(owner.id, secret), true);

  // HTTP route rejects bad secret without CSRF header
  const badRes = await api('POST', `/telegram-reports/webhook/${owner.id}`, {
    headers: { 'x-telegram-bot-api-secret-token': 'nope' },
    body: { update_id: 1 },
  });
  assert.equal(badRes.status, 403);

  // /id command replies with Chat ID and logs event
  const idRes = await handleTelegramWebhookUpdate(owner.id, {
    message: { message_id: 60, chat: { id: group, type: 'supergroup', title: 'Ops Group' }, from: { id: 901 }, text: '/id' },
  });
  assert.equal(idRes.event, 'chat_id_lookup');
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.body.text.includes(group)));

  // my_chat_member logs bot join
  const joinRes = await handleTelegramWebhookUpdate(owner.id, {
    my_chat_member: { chat: { id: group, title: 'Ops Group' } },
  });
  assert.equal(joinRes.event, 'group_joined');

  // Legacy block alert triggers instant rotation
  const blkRes = await handleTelegramWebhookUpdate(owner.id, {
    message: {
      message_id: 61,
      chat: { id: group, type: 'supergroup' },
      from: { id: 901 },
      text: 'Domain target-0.example.test diblokir Komdigi',
    },
  });
  assert.equal(blkRes.action, 'marked_unavailable');
  assert.equal((await api('GET', `/r/${detail.group.slug}`)).body.destinationUrl, detail.targets[1].url);

  const extras = getTelegramExtras(owner.id);
  assert.ok(extras.webhookLogs.length >= 3);
});

test('sendTelegramTestAlert, sendCurrentDownReport (0 backups left!), and notify toggles work properly', async () => {
  const owner = user({ plan: 'pro' });
  const detail = await createGroup(owner, groupBody('down-report-grp'));
  const outgoingToken = `88888:${randomBytes(24).toString('base64url')}`;
  db.prepare(`
    INSERT INTO domain_alert_settings (user_id, email_enabled, telegram_enabled, telegram_token, telegram_chat_id, updated_at)
    VALUES (?, 0, 1, ?, '-100999888777', ?)
  `).run(owner.id, outgoingToken, Date.now());

  const testRes = await sendTelegramTestAlert(owner.id);
  assert.equal(testRes.ok, true);
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.body.text.includes('Test Alert')));

  // Make ALL targets unhealthy -> down report must warn "0 WORKING BACKUPS LEFT!"
  db.prepare("UPDATE rotation_targets SET health='unhealthy', last_error='Origin offline (HTTP 522)' WHERE group_id=?").run(detail.group.id);
  const reportRes = await sendCurrentDownReport(owner.id);
  assert.equal(reportRes.downCount, 2);
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.body.text.includes('0 WORKING BACKUPS LEFT!')));

  // Verify notifyTransitions respects notify_on_blocked=0 and warns when 0 backups remain when enabled
  await saveTelegramReportSettings(owner.id, settings());
  await saveTelegramExtras(owner.id, { notifyOnBlocked: false, notifyOnRecovery: true });
  db.prepare("UPDATE rotation_targets SET health='healthy' WHERE group_id=?").run(detail.group.id);
  network.responses.set('target-0.example.test', { status: 503 });
  network.responses.set('target-1.example.test', { status: 503 });
  const beforeCalls = calls.length;
  await checkRotationGroup(detail.group.id, owner.id, { notify: true });
  assert.equal(calls.length, beforeCalls, 'notifyOnBlocked=false should suppress down transition alerts');

  await saveTelegramExtras(owner.id, { notifyOnBlocked: true });
  db.prepare("UPDATE rotation_targets SET health='healthy' WHERE group_id=?").run(detail.group.id);
  await checkRotationGroup(detail.group.id, owner.id, { notify: true });
  const sentAlert = calls.slice(beforeCalls).find((c) => c.method === 'sendMessage');
  assert.ok(sentAlert, 'Expected down transition Telegram alert');
  assert.match(sentAlert.body.text, /0 WORKING BACKUPS LEFT/);
});
