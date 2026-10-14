import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  api, db, group, network, signToken, startApi, stopApi, user,
} from './helpers/rate-limits.js';
import { revokeToken, verifyToken } from '../src/legacy/src/services/auth.js';

before(startApi);
after(stopApi);

const START = Date.UTC(2030, 0, 1);
const WINDOW_MS = 60_000;

function assertQuota(result, remaining, reset) {
  assert.equal(result.headers.get('ratelimit-policy'), '30;w=60');
  assert.equal(result.headers.get('ratelimit'), `limit=30, remaining=${remaining}, reset=${reset}`);
}

function assertError(result, status, code) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error.code, code);
}

function assertLimited(result, reset) {
  assertError(result, 429, 'RATE_LIMITED');
  assertQuota(result, 0, reset);
  assert.equal(result.headers.get('retry-after'), String(reset));
}

function workSnapshot() {
  return {
    lookups: network.lookups,
    requests: network.requests,
    unexpected: [...network.unexpected],
    groups: db.prepare('SELECT * FROM rotation_groups ORDER BY id').all(),
    targets: db.prepare('SELECT * FROM rotation_targets ORDER BY id').all(),
    history: db.prepare('SELECT * FROM rotation_checks ORDER BY id').all(),
  };
}

const cases = [
  { name: 'anonymous', session: () => undefined },
  { name: 'malformed session', session: () => ({ token: 'invalid-session' }) },
  {
    name: 'revoked owner session',
    session: (owner) => {
      const oldLogin = { ...owner, token: signToken(owner) };
      revokeToken(verifyToken(oldLogin.token));
      return oldLogin;
    },
  },
  {
    name: 'outdated owner session',
    session: (owner) => {
      const oldLogin = { ...owner };
      db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(owner.id);
      Object.assign(owner, db.prepare('SELECT * FROM users WHERE id = ?').get(owner.id));
      owner.token = signToken(owner);
      return oldLogin;
    },
  },
  { name: 'cross-account', session: () => user(), crossAccount: true },
];

for (const [index, scenario] of cases.entries()) {
  test(`${scenario.name} check attempts cannot spend or reset the owner's manual quota`, { timeout: 20_000 }, async (t) => {
    const start = START + index * 5 * WINDOW_MS;
    // Keep transport/timeout timers real and exercise the real limiter stores.
    t.mock.timers.enable({ apis: ['Date'], now: start });
    t.after(() => t.mock.timers.reset());
    const owner = user();
    const link = group(owner, `rejected-manual-${index}`);
    const rejectedActor = scenario.session(owner);
    const check = (actor, cookie = false) =>
      api('POST', `/rotation-groups/${link.id}/check`, { actor, cookie });
    const baseline = workSnapshot();

    // More than a full quota, all against the victim's real group ID.
    // Ownership rejection currently spends the caller's quota, never the owner's.
    for (let i = 0; i < 31; i++) {
      const result = await check(rejectedActor, Boolean(i % 2));
      if (scenario.crossAccount) {
        if (i < 30) {
          assertError(result, 404, 'NOT_FOUND');
          assertQuota(result, 29 - i, 60);
        } else {
          assertLimited(result, 60);
        }
      } else {
        assertError(result, 401, 'UNAUTHORIZED');
        // Only the global limiter runs before authentication; do not confuse
        // its headers with those of the manual-check limiter.
        assert.equal(result.headers.get('ratelimit-policy'), '1000;w=900');
        assert.equal(result.headers.get('retry-after'), null);
      }
      assert.deepEqual(workSnapshot(), baseline,
        `Rejected attempt ${i + 1} must not resolve DNS, contact targets, or change health/history`);
    }

    // A later first legitimate check must start its own full minute, not inherit
    // a deadline established by the rejected requests twenty seconds earlier.
    const ownerStart = start + 20_000;
    t.mock.timers.setTime(ownerStart);
    const first = await check(owner);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.checkedCount, 2);
    assert.equal(first.body.healthyCount, 2);
    assertQuota(first, 29, 60);

    // Rejections during the owner's active window cannot move its deadline.
    t.mock.timers.setTime(ownerStart + 10_000);
    const beforeRejection = workSnapshot();
    const rejected = await check(rejectedActor, true);
    if (scenario.crossAccount) assertLimited(rejected, 30);
    else assertError(rejected, 401, 'UNAUTHORIZED');
    assert.deepEqual(workSnapshot(), beforeRejection);

    for (let i = 1; i < 30; i++) {
      const result = await check(owner, Boolean(i % 2));
      assert.equal(result.status, 200, `Owner check ${i + 1}: ${JSON.stringify(result.body)}`);
      assert.equal(result.body.checkedCount, 2);
      assert.equal(result.body.healthyCount, 2);
      assertQuota(result, 29 - i, 50);
    }
    const exhausted = workSnapshot();
    assert.equal(exhausted.lookups - baseline.lookups, 60);
    assert.equal(exhausted.requests - baseline.requests, 60);
    assert.equal(exhausted.history.length - baseline.history.length, 60);
    assertLimited(await check(owner), 50);

    // Exact boundary proves the expected absolute reset deadline; no store reset,
    // shortened window, or real minute-long wait is used.
    t.mock.timers.setTime(ownerStart + WINDOW_MS - 1);
    assertLimited(await check(owner, true), 1);
    assert.deepEqual(workSnapshot(), exhausted, 'Quota rejections must not perform any work');
    t.mock.timers.setTime(ownerStart + WINDOW_MS);
    const renewed = await check(owner);
    assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
    assert.equal(renewed.body.checkedCount, 2);
    assertQuota(renewed, 29, 60);
    const afterRenewal = workSnapshot();
    assert.equal(afterRenewal.lookups - exhausted.lookups, 2);
    assert.equal(afterRenewal.requests - exhausted.requests, 2);
    assert.equal(afterRenewal.history.length - exhausted.history.length, 2);
  });
}
