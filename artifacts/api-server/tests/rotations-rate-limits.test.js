import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  api, db, group, network, signToken, startApi, stopApi, user,
} from './helpers/rate-limits.js';

before(startApi);
after(stopApi);

function assertQuota(result, limit, remaining) {
  assert.equal(result.headers.get('ratelimit-policy'), `${limit};w=60`);
  const header = result.headers.get('ratelimit');
  assert.match(header, new RegExp(`^limit=${limit}, remaining=${remaining}, reset=\\d+$`));
  const reset = Number(header.match(/reset=(\d+)/)[1]);
  assert.ok(reset > 0 && reset <= 60, 'Quota must use a one-minute window');
}

function assertLimited(result, limit) {
  assert.equal(result.status, 429, JSON.stringify(result.body));
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error.code, 'RATE_LIMITED');
  assert.equal(typeof result.body.error.message, 'string');
  assertQuota(result, limit, 0);
  const retry = Number(result.headers.get('retry-after'));
  assert.ok(retry > 0 && retry <= 60);
}

function workSnapshot() {
  return {
    ...network,
    unexpected: [...network.unexpected],
    checks: db.prepare('SELECT COUNT(*) AS n FROM rotation_checks').get().n,
  };
}

test('manual checks allow exactly 30/minute per user, across groups and login tokens', { timeout: 20000 }, async () => {
  const alice = user();
  const bob = user();
  const groups = [group(alice, 'alice-one'), group(alice, 'alice-two')];
  const bobGroup = group(bob, 'bob-one');
  const aliceOtherLogin = { ...alice, token: signToken(alice) };
  const baseline = workSnapshot();

  for (let i = 0; i < 30; i++) {
    const result = await api('POST', `/rotation-groups/${groups[i % 2].id}/check`, {
      actor: i % 2 ? aliceOtherLogin : alice,
      cookie: Boolean(i % 2),
    });
    assert.equal(result.status, 200, `Alice request ${i + 1}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.checkedCount, 2);
    assert.equal(result.body.healthyCount, 2);
    assertQuota(result, 30, 29 - i);
  }
  assert.equal(network.lookups - baseline.lookups, 60);
  assert.equal(network.requests - baseline.requests, 60);
  assert.equal(workSnapshot().checks - baseline.checks, 60);

  const beforeRejection = workSnapshot();
  for (const [i, target] of groups.entries()) {
    assertLimited(await api('POST', `/rotation-groups/${target.id}/check`, {
      actor: i ? aliceOtherLogin : alice, cookie: Boolean(i),
    }), 30);
  }
  assert.deepEqual(workSnapshot(), beforeRejection, 'Rejected checks must not resolve DNS, contact targets, or write history');

  // Same loopback IP, but Bob has a complete independent quota.
  for (let i = 0; i < 30; i++) {
    const result = await api('POST', `/rotation-groups/${bobGroup.id}/check`, { actor: bob });
    assert.equal(result.status, 200, `Bob request ${i + 1}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.checkedCount, 2);
    assertQuota(result, 30, 29 - i);
  }
  const bobBeforeRejection = workSnapshot();
  assertLimited(await api('POST', `/rotation-groups/${bobGroup.id}/check`, { actor: bob }), 30);
  assertLimited(await api('POST', `/rotation-groups/${groups[0].id}/check`, { actor: alice }), 30);
  assert.deepEqual(workSnapshot(), bobBeforeRejection);
  assert.equal(network.requests - baseline.requests, 120);
  assert.equal(network.lookups - baseline.lookups, 120);
});

test('public resolution allows exactly 300/minute per IP across slugs, then returns RATE_LIMITED without outbound work', { timeout: 20000 }, async () => {
  const owner = user();
  const links = [group(owner, 'public-one', 'round_robin'), group(owner, 'public-two', 'round_robin')];
  const baseline = workSnapshot();

  for (let i = 0; i < 300; i++) {
    const link = links[i % 2];
    const result = await api('GET', `/r/${link.slug}`);
    assert.equal(result.status, 200, `Resolution ${i + 1}: ${JSON.stringify(result.body)}`);
    assert.ok(result.body.destinationUrl.startsWith(`https://${link.slug}-`));
    assertQuota(result, 300, 299 - i);
  }
  const groupState = () => db.prepare('SELECT * FROM rotation_groups WHERE id IN (?, ?) ORDER BY id')
    .all(...links.map((link) => link.id));
  const beforeRejection = groupState();
  for (const link of links) {
    assertLimited(await api('GET', `/r/${link.slug}`), 300);
  }
  assert.deepEqual(groupState(), beforeRejection, 'Rejected resolution must not advance round-robin selection');
  assert.deepEqual(workSnapshot(), baseline, 'Public resolution, including rejections, must never check targets');

  // Proves the 429 came from the resolution limiter, not the global API quota.
  const unrelated = await api('GET', '/rotation-groups', { actor: owner });
  assert.equal(unrelated.status, 200);
});
