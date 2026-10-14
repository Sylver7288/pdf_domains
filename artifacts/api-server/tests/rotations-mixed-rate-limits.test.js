import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  api, db, group, network, startApi, stopApi, user,
} from './helpers/rate-limits.js';

before(startApi);
after(stopApi);

const START = Date.UTC(2030, 0, 1);
const WINDOW_MS = 60_000;

function assertQuota(result, limit, remaining, reset) {
  assert.equal(result.headers.get('ratelimit-policy'), `${limit};w=60`);
  assert.equal(
    result.headers.get('ratelimit'),
    `limit=${limit}, remaining=${remaining}, reset=${reset}`,
  );
}

function assertLimited(result, limit, reset) {
  assert.equal(result.status, 429, JSON.stringify(result.body));
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error.code, 'RATE_LIMITED');
  assertQuota(result, limit, 0, reset);
  assert.equal(result.headers.get('retry-after'), String(reset));
}

function workSnapshot() {
  return {
    lookups: network.lookups,
    requests: network.requests,
    unexpected: [...network.unexpected],
    checks: db.prepare('SELECT COUNT(*) AS n FROM rotation_checks').get().n,
  };
}

function groupState(link) {
  return {
    group: db.prepare('SELECT * FROM rotation_groups WHERE id = ?').get(link.id),
    targets: db.prepare('SELECT * FROM rotation_targets WHERE group_id = ? ORDER BY id').all(link.id),
  };
}

test('busy public links and manual health checks keep independent quotas and renewal windows on the same IP', { timeout: 20_000 }, async (t) => {
  // Freeze only Date; real HTTP/timeout timers and real limiter stores remain.
  t.mock.timers.enable({ apis: ['Date'], now: START });
  t.after(() => t.mock.timers.reset());
  const actor = user();
  const link = group(actor, 'mixed-quota', 'round_robin');
  const targets = groupState(link).targets;
  const baseline = workSnapshot();
  let requestCount = 0;
  const request = (...args) => {
    // This file has its own process/stores. No other test consumes its IP quota.
    assert.ok(++requestCount < 1000, 'Stay below the global 1000/IP/15-minute API quota');
    return api(...args);
  };
  const resolve = () => request('GET', `/r/${link.slug}`);
  const check = () => request('POST', `/rotation-groups/${link.id}/check`, { actor });
  const history = () => db.prepare(
    'SELECT * FROM rotation_checks WHERE group_id = ? AND user_id = ? ORDER BY id',
  ).all(link.id, actor.id);
  const assertHistory = (rows, now) => {
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.target_id).sort((a, b) => a - b), targets.map((target) => target.id));
    for (const row of rows) {
      assert.equal(row.user_id, actor.id);
      assert.equal(row.group_id, link.id);
      assert.equal(row.target_url, targets.find((target) => target.id === row.target_id).url);
      assert.equal(row.health, 'healthy');
      assert.equal(row.http_status, 200);
      assert.equal(row.checked_at, now);
    }
  };
  const exhaustPublic = async () => {
    for (let i = 0; i < 300; i++) {
      const result = await resolve();
      assert.equal(result.status, 200, `Public request ${i + 1}: ${JSON.stringify(result.body)}`);
      assert.equal(result.body.destinationUrl, targets[i % 2].url);
      assertQuota(result, 300, 299 - i, 60);
    }
  };

  await exhaustPublic();
  const publicState = groupState(link);
  assertLimited(await resolve(), 300, 60);
  assert.deepEqual(groupState(link), publicState, 'Blocked resolution must not advance selection');
  assert.deepEqual(workSnapshot(), baseline, 'Public traffic must not check targets or write history');

  // Start the user window later so renewing the public window cannot renew it.
  t.mock.timers.setTime(START + 20_000);
  const firstCheck = await check();
  assert.equal(firstCheck.status, 200, JSON.stringify(firstCheck.body));
  assert.equal(firstCheck.body.checkedCount, 2);
  assert.equal(firstCheck.body.healthyCount, 2);
  assertQuota(firstCheck, 30, 29, 60);
  assert.equal(network.lookups - baseline.lookups, 2);
  assert.equal(network.requests - baseline.requests, 2);
  assert.equal(workSnapshot().checks - baseline.checks, 2);
  assertHistory(history(), START + 20_000);
  for (let i = 1; i < 30; i++) {
    const result = await check();
    assert.equal(result.status, 200, `Manual request ${i + 1}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.checkedCount, 2);
    assert.equal(result.body.healthyCount, 2);
    assertQuota(result, 30, 29 - i, 60);
  }
  assert.equal(network.lookups - baseline.lookups, 60);
  assert.equal(network.requests - baseline.requests, 60);
  assert.equal(workSnapshot().checks - baseline.checks, 60);
  assert.equal(history().length, 60);
  const manualWork = workSnapshot();
  const manualState = groupState(link);
  assertLimited(await check(), 30, 60);
  assertLimited(await resolve(), 300, 40);
  assert.deepEqual(workSnapshot(), manualWork);
  assert.deepEqual(groupState(link), manualState);

  t.mock.timers.setTime(START + WINDOW_MS - 1);
  assertLimited(await resolve(), 300, 1);
  assertLimited(await check(), 30, 21);
  assert.deepEqual(workSnapshot(), manualWork);
  assert.deepEqual(groupState(link), manualState);

  t.mock.timers.setTime(START + WINDOW_MS);
  assertLimited(await check(), 30, 20);
  await exhaustPublic();
  const renewedPublicState = groupState(link);
  assertLimited(await resolve(), 300, 60);
  assertLimited(await check(), 30, 20);
  assert.deepEqual(workSnapshot(), manualWork, 'Renewed public traffic and blocked checks must do no fixture work or history writes');
  assert.deepEqual(groupState(link), renewedPublicState);

  // Conversely, renewing manual checks cannot reopen the exhausted public quota.
  t.mock.timers.setTime(START + WINDOW_MS + 20_000);
  const reopened = await check();
  assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
  assert.equal(reopened.body.checkedCount, 2);
  assert.equal(reopened.body.healthyCount, 2);
  assertQuota(reopened, 30, 29, 60);
  assert.equal(network.lookups - manualWork.lookups, 2);
  assert.equal(network.requests - manualWork.requests, 2);
  assert.equal(workSnapshot().checks - manualWork.checks, 2);
  assertHistory(history().slice(-2), START + WINDOW_MS + 20_000);
  const reopenedWork = workSnapshot();
  const reopenedState = groupState(link);
  assertLimited(await resolve(), 300, 40);
  assert.deepEqual(workSnapshot(), reopenedWork);
  assert.deepEqual(groupState(link), reopenedState);

  const unrelated = await request('GET', '/rotation-groups', { actor });
  assert.equal(unrelated.status, 200, 'The global API quota must still be available');
  assert.equal(unrelated.headers.get('ratelimit-policy'), '1000;w=900');
  assert.equal(
    unrelated.headers.get('ratelimit'),
    `limit=1000, remaining=${1000 - requestCount}, reset=820`,
  );
});
