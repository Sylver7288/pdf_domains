import { before, after, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNetworkFixtures, createGroup, db, groupBody, network,
  publicHost, reset, startApi, stopApi, user,
} from './helpers/failover.js';

before(startApi);
after(stopApi);
beforeEach(reset);
afterEach(assertNetworkFixtures);

test('management requires a real session; cookies and Bearer tokens both work', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  const base = `/rotation-groups/${detail.group.id}`;
  for (const [method, url, body] of [
    ['GET', '/rotation-groups'], ['GET', '/rotation-groups/summary'],
    ['POST', '/rotation-groups', groupBody('anonymous')],
    ['GET', base], ['PATCH', base, { name: 'Changed' }], ['DELETE', base],
    ['POST', `${base}/targets`, { url: publicHost('extra.example.test'), label: 'Extra', priority: 3 }],
    ['PATCH', `${base}/targets/${detail.targets[0].id}`, { enabled: false }],
    ['DELETE', `${base}/targets/${detail.targets[0].id}`],
    ['POST', `${base}/check`], ['GET', `${base}/checks`],
  ]) {
    assertError(await api(method, url, { body }), 401, 'UNAUTHORIZED');
  }
  assertError(await api('GET', base, { headers: { authorization: 'Bearer invalid' } }), 401, 'UNAUTHORIZED');
  assert.equal((await api('GET', base, { actor: owner, cookie: true })).status, 200);
  db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(owner.id);
  assertError(await api('GET', base, { actor: owner }), 401, 'UNAUTHORIZED');
});

test('another account cannot read, check, edit, or delete a group or its targets', async () => {
  const owner = user();
  const stranger = user();
  const detail = await createGroup(owner);
  const base = `/rotation-groups/${detail.group.id}`;
  const snapshot = (await api('GET', base, { actor: owner })).body;
  const requestsBefore = network.requests.length;
  for (const [method, url, body] of [
    ['GET', base], ['GET', `${base}/checks`], ['POST', `${base}/check`],
    ['PATCH', base, { name: 'Stolen', enabled: false }], ['DELETE', base],
    ['POST', `${base}/targets`, { url: publicHost('intruder.example.test'), label: 'Intruder', priority: 0 }],
    ['PATCH', `${base}/targets/${detail.targets[0].id}`, { enabled: false }],
    ['DELETE', `${base}/targets/${detail.targets[0].id}`],
  ]) {
    assertError(await api(method, url, { actor: stranger, body }), 404, 'NOT_FOUND');
  }
  assert.deepEqual((await api('GET', '/rotation-groups', { actor: stranger })).body, []);
  const summary = (await api('GET', '/rotation-groups/summary', { actor: stranger })).body;
  assert.equal(summary.groupCount, 0);
  assert.equal(summary.checksToday, 0);
  assert.deepEqual(summary.recentChecks, []);
  assert.equal(network.requests.length, requestsBefore);
  assert.deepEqual((await api('GET', base, { actor: owner })).body, snapshot);
});

test('Free plan permits exactly one group and two targets, with atomic failures', async () => {
  const owner = user();
  assertError(await api('POST', '/rotation-groups', {
    actor: owner, body: groupBody('oversized', 3),
  }), 403, 'FAILOVER_TARGET_LIMIT');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_groups').get().n, 0);
  const detail = await createGroup(owner);
  assertError(await api('POST', '/rotation-groups', {
    actor: owner, body: groupBody('second'),
  }), 403, 'FAILOVER_GROUP_LIMIT');
  assertError(await api('POST', `/rotation-groups/${detail.group.id}/targets`, {
    actor: owner, body: { url: publicHost('third.example.test'), label: 'Third', priority: 3 },
  }), 403, 'FAILOVER_TARGET_LIMIT');
  assertError(await api('DELETE', `/rotation-groups/${detail.group.id}/targets/${detail.targets[0].id}`, {
    actor: owner,
  }), 400, 'MINIMUM_TARGETS');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_groups').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_targets').get().n, 2);
  // Limits are account-specific, not global.
  assert.equal((await createGroup(user(), groupBody('other-account'))).targets.length, 2);
});

test('Pro target CRUD is scoped to its group, rejects duplicates, and cascades deletion', async () => {
  const owner = user({ plan: 'pro' });
  const first = await createGroup(owner);
  const second = await createGroup(owner, groupBody('another-group'));
  const base = `/rotation-groups/${first.group.id}`;
  assertError(await api('PATCH', `${base}/targets/${second.targets[0].id}`, {
    actor: owner, body: { priority: 9 },
  }), 404, 'NOT_FOUND');
  assertError(await api('DELETE', `${base}/targets/${second.targets[0].id}`, { actor: owner }), 404, 'NOT_FOUND');
  assertError(await api('POST', `${base}/targets`, {
    actor: owner, body: { url: first.targets[0].url, label: 'Duplicate', priority: 3 },
  }), 409, 'DUPLICATE_TARGET');
  const added = await api('POST', `${base}/targets`, {
    actor: owner, body: { url: publicHost('third.example.test'), label: 'Third', priority: 3 },
  });
  assert.equal(added.status, 201);
  const third = added.body.targets.find((target) => target.label === 'Third');
  assertError(await api('PATCH', `${base}/targets/${third.id}`, {
    actor: owner, body: { url: first.targets[0].url },
  }), 409, 'DUPLICATE_TARGET');
  assert.equal((await api('PATCH', base, { actor: owner, body: { name: 'Updated', strategy: 'round_robin' } })).body.group.name, 'Updated');
  assert.equal((await api('DELETE', `${base}/targets/${third.id}`, { actor: owner })).status, 204);
  assert.equal((await api('DELETE', base, { actor: owner })).status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_checks WHERE group_id = ?').get(first.group.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_targets WHERE group_id = ?').get(first.group.id).n, 0);
  assert.equal((await api('GET', `/rotation-groups/${second.group.id}`, { actor: owner })).status, 200);
});

test('unverified creation, suspended accounts, CSRF, and slug collisions remain blocked', async () => {
  assertError(await api('POST', '/rotation-groups', {
    actor: user({ verified: false }), body: groupBody(),
  }), 403, 'EMAIL_NOT_VERIFIED');
  const owner = user();
  const detail = await createGroup(owner);
  assertError(await api('POST', '/rotation-groups', {
    actor: user(), body: groupBody('test-link'),
  }), 409, 'SLUG_TAKEN');
  assertError(await api('PATCH', `/rotation-groups/${detail.group.id}`, {
    actor: owner, body: { name: 'No CSRF' }, headers: { 'x-requested-with': '' },
  }), 403, 'CSRF');
  db.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(owner.id);
  assertError(await api('GET', '/rotation-groups', { actor: owner }), 403, 'ACCOUNT_SUSPENDED');
});
