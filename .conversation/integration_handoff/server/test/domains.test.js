import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { signup, adminClient, shutdown, db, rdapMock, telegramMock, updateSettings, getSettings } from './helpers/harness.js';

const { outbox } = await import('../src/services/mailer.js');
const { runMonitor, parseDay, dueThreshold, todayUtc } = await import('../src/services/domains.js');
const { normalizeDomain, registeredDomain, resetRdapCache, lookupDomain, EXTRA_SERVERS } = await import('../src/services/rdap.js');
const { config } = await import('../src/config.js');
const { parseImport } = await import('../src/routes/domains.js');

const TOKEN = '123456789:AAHtestTokenValueThatIsLongEnough_ok';
const DAY = 24 * 60 * 60 * 1000;
const inDays = (n) => new Date(Date.parse(todayUtc() + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, label) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await sleep(20);
  }
  assert.fail('timed out waiting for ' + label);
}
// Domain emails only (new accounts also get a "confirm your email" message).
const mailsTo = (email) => outbox.filter((m) => m.to === email && !/confirm your email/i.test(m.subject));

const defaults = { ...getSettings() };
after(shutdown);
beforeEach(async () => {
  // Let any background work from the previous test finish before resetting the mocks.
  await sleep(30);
  rdapMock.reset();
  telegramMock.reset();
  outbox.length = 0;
  resetRdapCache();
  updateSettings({ freeMaxDomains: defaults.freeMaxDomains, proMaxDomains: defaults.proMaxDomains });
});

// ---------- Pure helpers ----------

test('domain names are cleaned up the way people paste them', () => {
  assert.equal(normalizeDomain('https://www.Example.com/path?x=1'), 'example.com');
  assert.equal(normalizeDomain('  shop.example.co.uk  '), 'shop.example.co.uk');
  assert.equal(normalizeDomain('münchen.de'), 'xn--mnchen-3ya.de');
  assert.equal(normalizeDomain('example.com:8080'), 'example.com');
  assert.equal(normalizeDomain('localhost'), null);
  assert.equal(normalizeDomain('192.168.1.1'), null, 'IP addresses are not domains');
  assert.equal(normalizeDomain('bad_name.com'), null);
  assert.equal(normalizeDomain('-bad.com'), null);

  assert.equal(registeredDomain('mail.shop.co.uk'), 'shop.co.uk');
  assert.equal(registeredDomain('www.blog.example.com'), 'example.com');
  assert.equal(registeredDomain('uu7.it.com'), 'uu7.it.com', 'a name under a shared suffix is looked up as itself, never as the parent');
});

test('dates are read in common formats and ambiguous ones are refused', () => {
  assert.deepEqual(parseDay('2027-06-17'), { day: '2027-06-17' });
  assert.deepEqual(parseDay('2027/6/7'), { day: '2027-06-07' });
  assert.deepEqual(parseDay('25/04/2027'), { day: '2027-04-25' });
  assert.deepEqual(parseDay('04/25/2027'), { day: '2027-04-25' });
  assert.deepEqual(parseDay('Oct 20, 2026'), { day: '2026-10-20' });
  assert.deepEqual(parseDay('2026-10-20T04:00:00Z'), { day: '2026-10-20' });
  assert.equal(parseDay(''), null);
  assert.match(parseDay('03/04/2027').error, /two ways/);
  assert.match(parseDay('2027-02-30').error, /not a real date/);
  assert.ok(parseDay('soon').error);
});

test('the reminder that applies is the smallest reminder day already reached', () => {
  const t = [60, 30, 14, 7, 3, 1, 0];
  assert.equal(dueThreshold(90, t), null);
  assert.equal(dueThreshold(60, t), 60);
  assert.equal(dueThreshold(45, t), 60);
  assert.equal(dueThreshold(10, t), 14, 'a domain added at 10 days gets one reminder, not three');
  assert.equal(dueThreshold(0, t), 0);
  assert.equal(dueThreshold(-5, t), 0);
});

test('pasted spreadsheet rows are understood in any column order', () => {
  const rows = parseImport([
    'Domain\tStatus\tExpiration\tRemarks',
    'alpha.test\tActive\t2027-01-15\tClient pays',
    'https://www.beta.test/\t\t\t',
    'gamma.test, 15/03/2027, Parked',
    'delta.test\tActive\tError: HTTP 404\tnote',
    'not a domain\tx',
    'eps.test\t03/04/2027',
  ].join('\n'));
  assert.equal(rows.length, 6, 'header row skipped');
  assert.deepEqual(
    { name: rows[0].name, expiresOn: rows[0].expiresOn, label: rows[0].label, notes: rows[0].notes },
    { name: 'alpha.test', expiresOn: '2027-01-15', label: 'Active', notes: 'Client pays' },
  );
  assert.equal(rows[1].name, 'beta.test');
  assert.equal(rows[1].expiresOn, null);
  assert.equal(rows[2].expiresOn, '2027-03-15');
  assert.equal(rows[2].label, 'Parked');
  assert.equal(rows[3].expiresOn, null, 'error text left by the old script is ignored');
  assert.equal(rows[3].notes, 'note');
  assert.ok(rows[4].error);
  assert.match(rows[5].dateError, /two ways/);
});

test('endings missing from the IANA list use a built-in registry, and unknown endings get a clear message', async () => {
  const mockRegistry = config.domains.rdapBootstrapUrl.replace(/dns\.json$/, 'rdap/');
  rdapMock.domains['site.zz'] = { expiresOn: inDays(90), registrar: 'Island Registrar' };
  EXTRA_SERVERS.zz = mockRegistry;
  config.domains.rdapExtraServers = true;
  try {
    const found = await lookupDomain('site.zz');
    assert.equal(found.expiresOn, inDays(90));
    assert.equal(found.registrar, 'Island Registrar');
    assert.match(rdapMock.userAgents.at(-1), /DomainMonitor/, 'lookups say who is asking');

    // An ending with no known registry goes to the fallback, which answers "not found" without forwarding.
    await assert.rejects(lookupDomain('site.qq'), (e) => {
      assert.match(e.message, /\.qq domains cannot be looked up automatically/);
      assert.equal(e.retryable, false, 'retrying will not help, so the user is asked for the date instead');
      return true;
    });
  } finally {
    delete EXTRA_SERVERS.zz;
    config.domains.rdapExtraServers = false;
  }
  // A real "not found" from a listed registry still says the domain has no record.
  await assert.rejects(lookupDomain('missing.test'), /no record of missing\.test/);
  assert.ok(Object.keys(EXTRA_SERVERS).includes('io'), '.io is covered');
});

// ---------- API ----------

test('adding a domain looks it up at the registry', async () => {
  rdapMock.domains['example.test'] = { expiresOn: inDays(200), registrar: 'Namecheap, Inc.' };
  const { client } = await signup('Dom Owner');

  let res = await client.post('/api/domains', { name: 'https://www.Example.test/about', label: 'Main site' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const d = res.data.domain;
  assert.equal(d.name, 'example.test');
  assert.equal(d.expiresOn, inDays(200));
  assert.equal(d.daysLeft, 200);
  assert.equal(d.state, 'ok');
  assert.equal(d.registrar, 'Namecheap, Inc.');
  assert.equal(d.label, 'Main site');
  assert.equal(d.manual, false);
  assert.equal(res.data.lookupError, null);

  res = await client.post('/api/domains', { name: 'example.test' });
  assert.equal(res.status, 409, 'duplicates are refused');

  res = await client.post('/api/domains', { name: 'not a domain' });
  assert.equal(res.status, 400);
  assert.match(res.data.error.message, /not a domain name/);

  res = await client.post('/api/domains', { name: 'missing.test' });
  assert.equal(res.status, 201, 'a failed lookup still adds the domain');
  assert.match(res.data.lookupError, /no record/);
  assert.equal(res.data.domain.expiresOn, null);

  res = await client.post('/api/domains', { name: 'uu7.it.com', expiresOn: '2027-06-17' });
  assert.equal(res.status, 201);
  assert.equal(res.data.domain.manual, true);
  assert.equal(res.data.domain.expiresOn, '2027-06-17');
  assert.ok(!rdapMock.calls.includes('uu7.it.com') && !rdapMock.calls.includes('it.com'), 'a hand-entered date is never looked up');

  const list = await client.get('/api/domains');
  assert.equal(list.data.items.length, 3);
  assert.equal(list.data.limit.used, 3);
  assert.equal(list.data.settings.emailEnabled, true);
});

test('users only ever see and change their own domains', async () => {
  rdapMock.domains['private.test'] = { expiresOn: inDays(100) };
  const alice = await signup('Alice Domains');
  const bob = await signup('Bob Domains');
  const { data } = await alice.client.post('/api/domains', { name: 'private.test' });
  const id = data.domain.id;

  assert.equal((await bob.client.get('/api/domains')).data.items.length, 0);
  assert.equal((await bob.client.patch('/api/domains/' + id, { label: 'mine now' })).status, 404);
  assert.equal((await bob.client.post('/api/domains/' + id + '/refresh')).status, 404);
  assert.equal((await bob.client.del('/api/domains/' + id)).status, 404);
  assert.equal((await alice.client.get('/api/domains')).data.items[0].label, '');

  // The same domain may be watched by two different people.
  assert.equal((await bob.client.post('/api/domains', { name: 'private.test' })).status, 201);
});

test('editing, switching to a hand-entered date and back, and deleting', async () => {
  rdapMock.domains['edit.test'] = { expiresOn: inDays(300) };
  const { client } = await signup('Editor');
  const { data } = await client.post('/api/domains', { name: 'edit.test' });
  const id = data.domain.id;

  let res = await client.patch('/api/domains/' + id, { label: 'Parked', notes: 'Registrar: Gandi', expiresOn: '2030-01-01' });
  assert.equal(res.status, 200);
  assert.equal(res.data.domain.manual, true, 'typing a date makes it hand-entered');
  assert.equal(res.data.domain.expiresOn, '2030-01-01');
  assert.equal((await client.post('/api/domains/' + id + '/refresh')).status, 400, 'hand-entered domains are not looked up');

  res = await client.patch('/api/domains/' + id, { manual: false });
  assert.equal(res.data.domain.manual, false);
  assert.equal(res.data.domain.expiresOn, inDays(300), 'switching back looks it up straight away');

  res = await client.patch('/api/domains/' + id, { expiresOn: '31/02/2030' });
  assert.equal(res.status, 400);

  assert.equal((await client.del('/api/domains/' + id)).status, 200);
  assert.equal((await client.get('/api/domains')).data.items.length, 0);
});

test('plan limits apply to adding and importing', async () => {
  updateSettings({ freeMaxDomains: 2 });
  for (const n of ['l1.test', 'l2.test', 'l3.test', 'l4.test']) rdapMock.domains[n] = { expiresOn: inDays(400) };
  const { client } = await signup('Limited');
  assert.equal((await client.post('/api/domains', { name: 'l1.test' })).status, 201);

  const imp = await client.post('/api/domains/import', { text: 'l2.test\nl3.test\nl4.test' });
  assert.equal(imp.status, 201);
  assert.equal(imp.data.added, 1);
  assert.equal(imp.data.skipped.filter((s) => /limit/.test(s.reason)).length, 2);

  const res = await client.post('/api/domains', { name: 'l3.test' });
  assert.equal(res.status, 403);
  assert.equal(res.data.error.code, 'DOMAIN_LIMIT');
  assert.match(res.data.error.message, /Upgrade to Pro/);

  const admin = await adminClient();
  for (const n of ['a1.test', 'a2.test', 'a3.test']) assert.equal((await admin.post('/api/domains', { name: n, expiresOn: '2031-01-01' })).status, 201, 'administrators are not limited');
});

test('importing a pasted sheet adds rows, keeps dates and labels, and looks the rest up in the background', async () => {
  rdapMock.domains['imp-b.test'] = { expiresOn: inDays(250) };
  rdapMock.domains['imp-a.test'] = { expiresOn: '2027-01-15' };
  const { client } = await signup('Importer');
  const text = 'Domain\tStatus\tExpiration\tRemarks\nimp-a.test\tActive\t2027-01-15\tClient pays\nimp-b.test\t\t\t\nnot a domain\nimp-a.test';
  const res = await client.post('/api/domains/import', { text });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.added, 2);
  assert.deepEqual(res.data.skipped.map((s) => s.reason.split('.')[0]).sort(), ['Already in your list', 'The first column is not a domain name']);

  await waitFor(() => rdapMock.calls.includes('imp-b.test'), 'the background lookup');
  await waitFor(() => db.prepare("SELECT expires_on FROM domains WHERE name = 'imp-b.test'").get()?.expires_on, 'the stored date');
  const items = (await client.get('/api/domains')).data.items;
  const a = items.find((d) => d.name === 'imp-a.test');
  assert.equal(a.label, 'Active');
  assert.equal(a.notes, 'Client pays');
  assert.equal(a.expiresOn, '2027-01-15');
  assert.equal(items.find((d) => d.name === 'imp-b.test').expiresOn, inDays(250));

  assert.equal((await client.post('/api/domains/import', { text: '\n\n' })).status, 400);
});

test('reminders go out once per reminder day by email and Telegram, and the bot token never reaches the browser', async () => {
  telegramMock.validTokens.add(TOKEN);
  rdapMock.domains['remind.test'] = { expiresOn: inDays(120) };
  const { client, email } = await signup('Reminder Person');

  let res = await client.put('/api/domains/settings', { telegramToken: TOKEN, telegramChatId: '-1001234567890', telegramEnabled: true, thresholds: [30, 7, 7, 1, 0] });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual(res.data.settings.thresholds, [30, 7, 1, 0], 'sorted and de-duplicated');
  assert.equal(res.data.settings.telegramConfigured, true);
  const everything = JSON.stringify([res.data, (await client.get('/api/domains')).data, (await client.get('/api/domains/settings')).data]);
  assert.ok(!everything.includes(TOKEN), 'the token is never sent back');

  const { data } = await client.post('/api/domains', { name: 'remind.test', label: 'Shop_main*' });
  const id = data.domain.id;
  await sleep(50);
  assert.equal(mailsTo(email).length, 0, 'nothing due at 120 days');

  // Time passes: the domain is now 7 days from expiry.
  db.prepare('UPDATE domains SET expires_on = ? WHERE id = ?').run(inDays(7), id);
  let run = await runMonitor({ lookups: false });
  assert.equal(run.alerts, 1);
  assert.equal(mailsTo(email).length, 1);
  assert.match(mailsTo(email)[0].subject, /1 domain needs renewing/);
  assert.ok(mailsTo(email)[0].text.includes('remind.test: 7 days left'));
  assert.equal(telegramMock.messages.length, 1);
  const msg = telegramMock.messages[0];
  assert.equal(msg.chat_id, '-1001234567890');
  assert.equal(msg.parse_mode, 'HTML');
  assert.ok(msg.text.includes('<b>remind.test</b>'));
  assert.ok(msg.text.includes('Shop_main*'), 'labels with formatting characters arrive intact');

  run = await runMonitor({ lookups: false });
  assert.equal(run.alerts, 0, 'the same reminder is never sent twice');
  assert.equal(telegramMock.messages.length, 1);

  db.prepare('UPDATE domains SET expires_on = ? WHERE id = ?').run(inDays(0), id);
  await runMonitor({ lookups: false });
  assert.equal(telegramMock.messages.length, 2);
  assert.ok(telegramMock.messages[1].text.includes('EXPIRES TODAY'));

  const alerts = (await client.get('/api/domains/alerts')).data.items;
  assert.equal(alerts.length, 2);
  assert.deepEqual(alerts[0].channels.sort(), ['email', 'telegram']);
});

test('a renewal at the registry updates the date and sends a renewal notice', async () => {
  telegramMock.validTokens.add(TOKEN);
  rdapMock.domains['renew.test'] = { expiresOn: inDays(10), statuses: ['auto renew period'] };
  const { client, email } = await signup('Renewer');
  await client.put('/api/domains/settings', { telegramToken: TOKEN, telegramChatId: '-100555', telegramEnabled: true });
  const { data } = await client.post('/api/domains', { name: 'renew.test' });
  await waitFor(() => telegramMock.messages.length === 1, 'the 14-day reminder sent after adding');

  // Renewed for a year. The scheduled run re-checks domains near expiry once a day.
  rdapMock.domains['renew.test'].expiresOn = inDays(375);
  db.prepare('UPDATE domains SET last_checked_at = ? WHERE id = ?').run(Date.now() - 2 * DAY, data.domain.id);
  const run = await runMonitor();
  assert.equal(run.renewed, 1);
  const renewal = telegramMock.messages.at(-1).text;
  assert.match(renewal, /renewal detected/i);
  assert.match(renewal, /auto-renew period/);
  assert.ok(mailsTo(email).some((m) => /renewed/i.test(m.subject)));
  const d = (await client.get('/api/domains')).data.items[0];
  assert.equal(d.expiresOn, inDays(375));
});

test('when every channel fails, the reminder is kept for the next run instead of being lost', async () => {
  telegramMock.validTokens.add(TOKEN);
  rdapMock.domains['retry.test'] = { expiresOn: inDays(90) };
  const { client } = await signup('Retry Person');
  await client.put('/api/domains/settings', { emailEnabled: false, telegramToken: TOKEN, telegramChatId: '-100777', telegramEnabled: true });
  const { data } = await client.post('/api/domains', { name: 'retry.test' });
  db.prepare('UPDATE domains SET expires_on = ? WHERE id = ?').run(inDays(3), data.domain.id);

  telegramMock.fail = true;
  let run = await runMonitor({ lookups: false });
  assert.equal(run.alerts, 0);
  const settings = (await client.get('/api/domains/settings')).data.settings;
  assert.match(settings.lastDeliveryError, /chat not found/, 'the reason is shown to the user');

  telegramMock.fail = false;
  run = await runMonitor({ lookups: false });
  assert.equal(run.alerts, 1);
  assert.equal(telegramMock.messages.length, 1);
  assert.equal((await client.get('/api/domains/settings')).data.settings.lastDeliveryError, null);
});

test('alert settings are validated, and test messages go to each channel', async () => {
  const { client, email } = await signup('Settings Person');
  let res = await client.put('/api/domains/settings', { telegramToken: 'nope' });
  assert.equal(res.status, 400);
  assert.equal(res.data.error.code, 'BAD_TOKEN');

  res = await client.put('/api/domains/settings', { telegramToken: TOKEN });
  assert.equal(res.status, 400, 'Telegram rejects an unknown token');
  assert.match(res.data.error.message, /did not accept/);

  res = await client.put('/api/domains/settings', { telegramEnabled: true });
  assert.equal(res.data.error.code, 'TELEGRAM_INCOMPLETE');

  res = await client.put('/api/domains/settings', { telegramChatId: 'chat room' });
  assert.equal(res.data.error.code, 'BAD_CHAT');

  res = await client.put('/api/domains/settings', { thresholds: [] });
  assert.equal(res.status, 400);

  res = await client.put('/api/domains/settings', { secret: 1 });
  assert.equal(res.status, 400, 'unknown fields are refused');

  telegramMock.validTokens.add(TOKEN);
  res = await client.put('/api/domains/settings', { telegramToken: TOKEN, telegramChatId: '@mychannel', telegramEnabled: true });
  assert.equal(res.status, 200);
  res = await client.put('/api/domains/settings', { telegramToken: '', thresholds: [5] });
  assert.equal(res.data.settings.telegramTokenSet, true, 'a blank token keeps the saved one');

  res = await client.post('/api/domains/settings/test');
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.results.map((r) => [r.channel, r.ok]), [['email', true], ['telegram', true]]);
  assert.equal(mailsTo(email).length, 1);
  assert.equal(telegramMock.messages[0].chat_id, '@mychannel');

  await client.put('/api/domains/settings', { emailEnabled: false, telegramEnabled: false });
  assert.equal((await client.post('/api/domains/settings/test')).data.error.code, 'NO_CHANNELS');
});

test('administrators see every domain and can run the check, other users cannot', async () => {
  rdapMock.domains['adm-one.test'] = { expiresOn: inDays(5) };
  const { client, email } = await signup('Watched User');
  await client.post('/api/domains', { name: 'adm-one.test' });

  assert.equal((await client.get('/api/admin/domains')).status, 403);
  const admin = await adminClient();
  let res = await admin.get('/api/admin/domains?q=adm-one');
  assert.equal(res.status, 200);
  assert.equal(res.data.items.length, 1);
  assert.equal(res.data.items[0].userEmail, email);
  assert.equal(res.data.items[0].state, 'critical');
  assert.ok(res.data.summary.total >= 1);

  res = await admin.get('/api/admin/domains?state=critical');
  assert.ok(res.data.items.every((d) => d.state === 'critical'));

  res = await admin.post('/api/admin/domains/run');
  assert.equal(res.status, 200);
  assert.equal(typeof res.data.checked, 'number');

  res = await admin.put('/api/admin/settings', { freeMaxDomains: 25 });
  assert.equal(res.data.settings.freeMaxDomains, 25);
  const config = await client.get('/api/config');
  assert.ok(config.data.plans.free.features.some((f) => f.includes('25 domains')));
});

test('a deleted account takes its domains and alerts with it', async () => {
  rdapMock.domains['gone.test'] = { expiresOn: inDays(2) };
  const { client, user, password } = await signup('Leaving');
  await client.post('/api/domains', { name: 'gone.test' });
  await sleep(50);
  const del = await client.del('/api/me/account', { password });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM domains WHERE user_id = ?').get(user.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM domain_alerts WHERE user_id = ?').get(user.id).n, 0);
});
