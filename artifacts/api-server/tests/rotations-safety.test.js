import { before, after, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNetworkFixtures, checkRotationGroup, createGroup, db, groupBody,
  network, normalizeTargetUrl, publicHost, reset, runRotationMonitor,
  startApi, stopApi, user,
} from './helpers/failover.js';

before(startApi);
after(stopApi);
beforeEach(reset);
afterEach(assertNetworkFixtures);

test('unsafe URL forms are rejected on create, add, and edit without making requests', async () => {
  const owner = user({ plan: 'pro' });
  const detail = await createGroup(owner);
  const beforeRequests = network.requests.length;
  const unsafe = [
    ['http://127.0.0.1/', 'PRIVATE_TARGET'],
    ['http://10.0.0.1/', 'PRIVATE_TARGET'],
    ['http://169.254.169.254/latest/meta-data/', 'PRIVATE_TARGET'],
    ['http://2130706433/', 'PRIVATE_TARGET'],
    ['http://0x7f000001/', 'PRIVATE_TARGET'],
    ['http://[::1]/', 'PRIVATE_TARGET'],
    ['http://[fc00::1]/', 'PRIVATE_TARGET'],
    ['http://[::ffff:127.0.0.1]/', 'PRIVATE_TARGET'],
    ['http://localhost/', 'PRIVATE_TARGET'],
    ['http://nested.localhost./', 'PRIVATE_TARGET'],
    ['http://host.local/', 'PRIVATE_TARGET'],
    ['http://host.internal/', 'PRIVATE_TARGET'],
    ['http://intranet/', 'PRIVATE_TARGET'],
    ['https://safe.example.test:8080/', 'UNSUPPORTED_TARGET_PORT'],
    ['https://user:password@safe.example.test/', 'INVALID_TARGET_URL'],
    ['https://safe.example.test/#fragment', 'INVALID_TARGET_URL'],
    ['ftp://safe.example.test/', 'INVALID_TARGET_URL'],
  ];
  for (const [url, code] of unsafe) {
    const body = groupBody('unsafe-create');
    body.targets[0].url = url;
    assertError(await api('POST', '/rotation-groups', { actor: owner, body }), 400, code);
    assertError(await api('POST', `/rotation-groups/${detail.group.id}/targets`, {
      actor: owner, body: { url, label: 'Unsafe', priority: 3 },
    }), 400, code);
    assertError(await api('PATCH', `/rotation-groups/${detail.group.id}/targets/${detail.targets[0].id}`, {
      actor: owner, body: { url },
    }), 400, code);
  }
  assert.throws(() => normalizeTargetUrl('not a URL'), { code: 'INVALID_TARGET_URL' });
  assert.equal(normalizeTargetUrl(' HTTPS://SAFE.EXAMPLE.TEST.:443/path?q=1 '), 'https://safe.example.test/path?q=1');
  assert.equal(network.requests.length, beforeRequests);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_groups').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_targets').get().n, 2);
});

test('DNS private/reserved, mixed-address, empty, and failed results never reach HTTP', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  // Keep the second target disabled to isolate each DNS case.
  db.prepare('UPDATE rotation_targets SET enabled = 0 WHERE id = ?').run(detail.targets[1].id);
  const records = [
    ...[
      '0.0.0.0', '10.1.2.3', '127.0.0.1', '100.64.0.1', '100.127.255.254',
      '169.254.169.254', '172.16.0.1', '172.31.255.254', '192.168.0.1',
      '192.0.0.1', '192.0.2.1', '192.88.99.1', '198.18.0.1', '198.19.0.1',
      '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255',
    ].map((address) => [{ address, family: 4 }]),
    ...[
      '::', '::1', '::ffff:93.184.215.14', 'fc00::1', 'fd00::1', 'fe80::1',
      'ff02::1', '2001:db8::1', '2002:5db8:d70e::1',
    ].map((address) => [{ address, family: 6 }]),
    [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.1', family: 4 }],
    [{ address: '2606:4700::1111', family: 6 }, { address: '::1', family: 6 }],
    [],
    new Error('ENOTFOUND'),
  ];
  for (const value of records) {
    network.records.set('target-0.example.test', value);
    const requests = network.requests.length;
    const result = await api('POST', `/rotation-groups/${detail.group.id}/check`, { actor: owner });
    assert.equal(result.status, 200, JSON.stringify(value));
    assert.equal(result.body.checkedCount, 1);
    assert.equal(result.body.healthyCount, 0);
    assert.equal(result.body.activeTargetId, null);
    assert.equal(result.body.targets[0].health, 'unhealthy');
    assert.equal(result.body.targets[0].httpStatus, null);
    assert.match(result.body.targets[0].lastError, value instanceof Error ? /could not be resolved/ : /private or reserved/);
    assert.equal(network.requests.length, requests);
    assertError(await api('GET', `/r/${detail.group.slug}`), 404, 'NOT_FOUND');
  }
});

test('health checks pin public DNS, classify statuses, fall back to GET, and do not follow redirects', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  const base = `/rotation-groups/${detail.group.id}`;
  for (const status of [200, 204, 301, 302, 401, 403, 429, 404, 500, 503]) {
    network.responses.set('target-0.example.test', { status });
    network.responses.set('target-1.example.test', { status: 503 });
    const start = network.requests.length;
    const result = await api('POST', `${base}/check`, { actor: owner });
    assert.equal(result.status, 200);
    const healthy = [200, 204, 301, 302, 401, 403, 429].includes(status);
    assert.equal(result.body.checkedCount, 2);
    assert.equal(result.body.healthyCount, healthy ? 1 : 0);
    assert.equal(result.body.activeTargetId, healthy ? detail.targets[0].id : null);
    assert.equal(result.body.targets[0].httpStatus, status);
    assert.equal(result.body.targets[0].health, healthy ? 'healthy' : 'unhealthy');
    assert.equal(network.requests.length - start, 2, 'Redirects must not trigger follow-up requests');
    for (const request of network.requests.slice(start)) {
      assert.equal(request.options.method, 'HEAD');
      assert.deepEqual(request.address, { address: '93.184.215.14', family: 4 });
      assert.deepEqual(request.all, [request.address]);
    }
  }
  for (const status of [405, 501]) {
    network.responses.set('target-0.example.test', { HEAD: status, GET: 200 });
    const start = network.requests.length;
    const result = await api('POST', `${base}/check`, { actor: owner });
    assert.equal(result.body.targets[0].health, 'healthy');
    const calls = network.requests.slice(start).filter((call) => new URL(call.url).hostname === 'target-0.example.test');
    assert.deepEqual(calls.map((call) => call.options.method), ['HEAD', 'GET']);
    assert.equal(calls[1].options.headers.range, 'bytes=0-0');
  }
  // IPv6 public results and the plain HTTP transport use the same DNS pinning.
  db.prepare('UPDATE rotation_targets SET url = ? WHERE id = ?').run('http://target-0.example.test/', detail.targets[0].id);
  network.records.set('target-0.example.test', [{ address: '2606:4700::1111', family: 6 }]);
  network.responses.set('target-0.example.test', { status: 200 });
  const start = network.requests.length;
  await api('POST', `${base}/check`, { actor: owner });
  const call = network.requests.slice(start).find((entry) => entry.url.startsWith('http:'));
  assert.deepEqual(call.address, { address: '2606:4700::1111', family: 6 });
  assert.ok(network.lookups.every((entry) => entry.options.all && entry.options.verbatim));
});

test('transport failures and timeouts persist safe errors and fail closed', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  network.responses.set('target-0.example.test', { status: new Error('Sensitive network detail') });
  network.responses.set('target-1.example.test', { status: 'timeout' });
  const result = await api('POST', `/rotation-groups/${detail.group.id}/check`, { actor: owner });
  assert.equal(result.status, 200);
  assert.equal(result.body.healthyCount, 0);
  assert.equal(result.body.activeTargetId, null);
  assert.deepEqual(result.body.targets.map((target) => target.lastError), [
    'The target could not be reached.', 'Target check timed out.',
  ]);
  const history = (await api('GET', `/rotation-groups/${detail.group.id}/checks`, { actor: owner })).body;
  assert.equal(history[0].error, 'Target check timed out.');
  assert.equal(history[1].error, 'The target could not be reached.');
  assertError(await api('GET', `/r/${detail.group.slug}`), 404, 'NOT_FOUND');
});

test('public resolution returns JSON without authentication, prioritizes and rotates only healthy enabled targets', async () => {
  const owner = user({ plan: 'pro' });
  const body = groupBody('public-link', 3);
  body.targets[0].priority = 3;
  body.targets[1].priority = 1;
  body.targets[2].priority = 2;
  const detail = await createGroup(owner, body);
  const byUrl = (url) => detail.targets.find((target) => target.url === url);
  const first = byUrl(body.targets[1].url);
  const second = byUrl(body.targets[2].url);
  const result = await api('GET', '/r/public-link');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { groupName: body.name, destinationUrl: first.url });
  assert.equal(result.headers.get('location'), null, 'API resolver must not issue an HTTP redirect');
  assert.equal((await api('GET', '/r/public-link')).body.destinationUrl, first.url);
  await api('PATCH', `/rotation-groups/${detail.group.id}`, { actor: owner, body: { strategy: 'round_robin' } });
  const urls = [];
  for (let i = 0; i < 4; i++) urls.push((await api('GET', '/r/public-link')).body.destinationUrl);
  assert.deepEqual(urls, [first.url, second.url, body.targets[0].url, first.url]);
  db.prepare("UPDATE rotation_targets SET health = 'unhealthy' WHERE id = ?").run(second.id);
  db.prepare('UPDATE rotation_targets SET enabled = 0 WHERE url = ? AND group_id = ?').run(body.targets[0].url, detail.group.id);
  for (let i = 0; i < 3; i++) assert.equal((await api('GET', '/r/public-link')).body.destinationUrl, first.url);
  assert.equal(db.prepare('SELECT active_target_id FROM rotation_groups WHERE id = ?').get(detail.group.id).active_target_id, first.id);
});

test('unknown, unhealthy, disabled, suspended-owner, and stale Pro groups fail closed', async () => {
  assertError(await api('GET', '/r/missing-link'), 404, 'NOT_FOUND');
  for (const [plan, maxAge] of [['pro', 10 * 60000]]) {
    const owner = user({ plan });
    const detail = await createGroup(owner, groupBody(`${plan}-link`));
    const endpoint = `/r/${detail.group.slug}`;
    const update = (sql, ...args) => db.prepare(sql).run(...args);
    update('UPDATE rotation_groups SET last_checked_at = NULL WHERE id = ?', detail.group.id);
    assertError(await api('GET', endpoint), 404, 'NOT_FOUND');
    update('UPDATE rotation_groups SET last_checked_at = ? WHERE id = ?', Date.now() - maxAge - 1000, detail.group.id);
    assertError(await api('GET', endpoint), 404, 'NOT_FOUND');
    update('UPDATE rotation_groups SET last_checked_at = ? WHERE id = ?', Date.now() - maxAge + 5000, detail.group.id);
    assert.equal((await api('GET', endpoint)).status, 200);
    update('UPDATE rotation_groups SET enabled = 0 WHERE id = ?', detail.group.id);
    assertError(await api('GET', endpoint), 404, 'NOT_FOUND');
    update('UPDATE rotation_groups SET enabled = 1 WHERE id = ?', detail.group.id);
    update("UPDATE users SET status = 'suspended' WHERE id = ?", owner.id);
    assertError(await api('GET', endpoint), 404, 'NOT_FOUND');
    update("UPDATE users SET status = 'active' WHERE id = ?", owner.id);
    for (const health of ['unknown', 'unhealthy']) {
      update('UPDATE rotation_targets SET health = ? WHERE group_id = ?', health, detail.group.id);
      assertError(await api('GET', endpoint), 404, 'NOT_FOUND');
    }
    update("UPDATE rotation_targets SET health = 'healthy', enabled = 0 WHERE group_id = ?", detail.group.id);
    assertError(await api('GET', endpoint), 404, 'NOT_FOUND');
  }
});

test('editing or disabling the active destination invalidates it until checked again', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  const target = detail.targets[0];
  const base = `/rotation-groups/${detail.group.id}`;
  // Disable the alternative so a stale edit cannot be masked by a valid fallback.
  await api('PATCH', `${base}/targets/${detail.targets[1].id}`, { actor: owner, body: { enabled: false } });
  const replacement = publicHost('replacement.example.test');
  const edited = await api('PATCH', `${base}/targets/${target.id}`, { actor: owner, body: { url: replacement } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.group.activeTargetId, null);
  const changed = edited.body.targets.find((entry) => entry.id === target.id);
  assert.equal(changed.health, 'unknown');
  for (const key of ['httpStatus', 'responseTimeMs', 'lastCheckedAt', 'lastError']) assert.equal(changed[key], null);
  assertError(await api('GET', `/r/${detail.group.slug}`), 404, 'NOT_FOUND');
  await api('POST', `${base}/check`, { actor: owner });
  assert.equal((await api('GET', `/r/${detail.group.slug}`)).body.destinationUrl, replacement);
  const disabled = await api('PATCH', `${base}/targets/${target.id}`, { actor: owner, body: { enabled: false } });
  assert.equal(disabled.body.group.activeTargetId, null);
  assertError(await api('GET', `/r/${detail.group.slug}`), 404, 'NOT_FOUND');
  const checked = await api('POST', `${base}/check`, { actor: owner });
  assert.equal(checked.body.checkedCount, 0);
  assert.equal(checked.body.activeTargetId, null);
});

test('history is persisted newest-first, capped at 30, and summary is account-scoped', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  for (let i = 0; i < 16; i++) await api('POST', `/rotation-groups/${detail.group.id}/check`, { actor: owner });
  const history = (await api('GET', `/rotation-groups/${detail.group.id}/checks`, { actor: owner })).body;
  assert.equal(history.length, 30);
  const rows = db.prepare('SELECT * FROM rotation_checks WHERE group_id = ? ORDER BY checked_at DESC, id DESC').all(detail.group.id);
  assert.equal(rows.length, 34);
  assert.deepEqual(history.map((check) => check.id), rows.slice(0, 30).map((row) => row.id));
  for (const check of history) {
    assert.equal(check.health, 'healthy');
    assert.equal(check.httpStatus, 200);
    assert.ok(check.responseTimeMs >= 0);
    assert.ok(Number.isFinite(Date.parse(check.checkedAt)));
    assert.equal(check.targetUrl, detail.targets.find((target) => target.id === check.targetId).url);
  }
  const summary = (await api('GET', '/rotation-groups/summary', { actor: owner })).body;
  assert.equal(summary.groupCount, 1);
  assert.equal(summary.enabledGroupCount, 1);
  assert.equal(summary.healthyTargetCount, 2);
  assert.equal(summary.unhealthyTargetCount, 0);
  assert.equal(summary.checksToday, 34);
  assert.deepEqual(summary.recentChecks.map((check) => check.id), history.slice(0, 12).map((check) => check.id));
  const stranger = user();
  assertError(await api('GET', `/rotation-groups/${detail.group.id}/checks`, { actor: stranger }), 404, 'NOT_FOUND');
  assert.deepEqual((await api('GET', '/rotation-groups/summary', { actor: stranger })).body.recentChecks, []);
});

test('scheduled checks respect Pro cadence and skip downgraded, disabled, or suspended owners', async () => {
  const free = user();
  const pro = user({ plan: 'pro' });
  const freeGroup = await createGroup(free, groupBody('free-scheduled'));
  const proGroup = await createGroup(pro, groupBody('pro-scheduled'));
  db.prepare("UPDATE users SET plan = 'free' WHERE id = ?").run(free.id);
  const now = Date.now();
  db.prepare('UPDATE rotation_groups SET last_checked_at = ?').run(now - 6 * 60000);
  assert.deepEqual(await runRotationMonitor({ now }), { checkedGroups: 1 });
  assert.equal(db.prepare('SELECT last_checked_at FROM rotation_groups WHERE id = ?').get(freeGroup.group.id).last_checked_at, now - 6 * 60000);
  assert.ok(db.prepare('SELECT last_checked_at FROM rotation_groups WHERE id = ?').get(proGroup.group.id).last_checked_at >= now);
  db.prepare('UPDATE rotation_groups SET last_checked_at = ?').run(now - 16 * 60000);
  assert.deepEqual(await runRotationMonitor({ now }), { checkedGroups: 1 });
  assertError(await api('GET', '/r/free-scheduled'), 404, 'NOT_FOUND');
  await assert.rejects(checkRotationGroup(freeGroup.group.id, free.id), { code: 'FAILOVER_PRO_REQUIRED' });
  db.prepare('UPDATE rotation_groups SET last_checked_at = NULL, enabled = 0 WHERE id = ?').run(freeGroup.group.id);
  db.prepare('UPDATE rotation_groups SET last_checked_at = NULL WHERE id = ?').run(proGroup.group.id);
  db.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(pro.id);
  const count = network.requests.length;
  assert.deepEqual(await runRotationMonitor({ now }), { checkedGroups: 0 });
  assert.equal(network.requests.length, count);
  await assert.rejects(checkRotationGroup(freeGroup.group.id, pro.id), { code: 'NOT_FOUND' });
});
