import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  api, db, group, network, startApi, stopApi, user,
} from './helpers/rate-limits.js';

before(startApi);
after(stopApi);

const WINDOW_MS = 60_000;
const START = Date.UTC(2030, 0, 1);

function freezeClock(t, now) {
  // Only Date is mocked: HTTP, abort deadlines, and the checker's timers stay real.
  // The real limiter store expires entries on access, without clearing its state.
  t.mock.timers.enable({ apis: ['Date'], now });
  t.after(() => t.mock.timers.reset());
}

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

test('manual check quota reopens at window expiry and runs a full new minute of checks', { timeout: 20_000 }, async (t) => {
  freezeClock(t, START);
  const actor = user();
  const link = group(actor, 'expiry-manual');
  const check = () => api('POST', `/rotation-groups/${link.id}/check`, { actor });
  const baseline = workSnapshot();

  for (let i = 0; i < 30; i++) {
    const result = await check();
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.checkedCount, 2);
    assertQuota(result, 30, 29 - i, 60);
  }
  assert.equal(network.lookups - baseline.lookups, 60);
  assert.equal(network.requests - baseline.requests, 60);
  assert.equal(workSnapshot().checks - baseline.checks, 60);

  const exhaustedWork = workSnapshot();
  const exhaustedState = groupState(link);
  assertLimited(await check(), 30, 60);
  t.mock.timers.setTime(START + WINDOW_MS / 2);
  assertLimited(await check(), 30, 30);
  t.mock.timers.setTime(START + WINDOW_MS - 1);
  assertLimited(await check(), 30, 1);
  assert.deepEqual(workSnapshot(), exhaustedWork, 'Blocked checks must do no outbound work or history writes');
  assert.deepEqual(groupState(link), exhaustedState, 'Blocked checks must not change persisted health');

  // Expire the entry lazily at the exact boundary, not by resetting the store.
  t.mock.timers.setTime(START + WINDOW_MS);
  for (let i = 0; i < 30; i++) {
    const result = await check();
    assert.equal(result.status, 200, `Resumed check ${i + 1}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.checkedCount, 2);
    assert.equal(result.body.healthyCount, 2);
    assertQuota(result, 30, 29 - i, 60);
  }
  assert.equal(network.lookups - exhaustedWork.lookups, 60);
  assert.equal(network.requests - exhaustedWork.requests, 60);
  assert.equal(workSnapshot().checks - exhaustedWork.checks, 60);
  const resumedState = groupState(link);
  assert.equal(resumedState.group.last_checked_at, START + WINDOW_MS);
  for (const target of resumedState.targets) {
    assert.equal(target.last_checked_at, START + WINDOW_MS);
    assert.equal(target.health, 'healthy');
  }
  const resumedWork = workSnapshot();
  assertLimited(await check(), 30, 60);
  assert.deepEqual(workSnapshot(), resumedWork, 'The renewed quota must also enforce its limit');
  assert.deepEqual(groupState(link), resumedState);
});

test('public resolution quota reopens after expiry and resumes round-robin selection without target checks', { timeout: 20_000 }, async (t) => {
  freezeClock(t, START + 10 * WINDOW_MS);
  const now = Date.now();
  const owner = user();
  const link = group(owner, 'expiry-public', 'round_robin');
  const targets = groupState(link).targets;
  const resolve = () => api('GET', `/r/${link.slug}`);
  const baseline = workSnapshot();

  for (let i = 0; i < 300; i++) {
    const result = await resolve();
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.destinationUrl, targets[i % 2].url);
    assertQuota(result, 300, 299 - i, 60);
  }
  const exhaustedState = groupState(link);
  assertLimited(await resolve(), 300, 60);
  t.mock.timers.setTime(now + WINDOW_MS / 2);
  assertLimited(await resolve(), 300, 30);
  t.mock.timers.setTime(now + WINDOW_MS - 1);
  assertLimited(await resolve(), 300, 1);
  assert.deepEqual(groupState(link), exhaustedState, 'Blocked resolutions must not advance selection');
  assert.deepEqual(workSnapshot(), baseline);

  // Move just beyond expiry; no minute-long wait or limiter-store bypass.
  t.mock.timers.setTime(now + WINDOW_MS + 1);
  for (let i = 0; i < 300; i++) {
    const result = await resolve();
    assert.equal(result.status, 200, `Resumed resolution ${i + 1}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.destinationUrl, targets[i % 2].url);
    assertQuota(result, 300, 299 - i, 60);
    if (i === 0) {
      const state = groupState(link);
      assert.equal(state.group.active_target_id, targets[0].id);
      assert.equal(state.group.cursor, 1);
      assert.equal(state.group.updated_at, now + WINDOW_MS + 1);
    }
  }
  const resumedState = groupState(link);
  assertLimited(await resolve(), 300, 60);
  assert.deepEqual(groupState(link), resumedState, 'The renewed quota must still block selection changes');
  assert.deepEqual(workSnapshot(), baseline, 'Public resolution must never check targets, even after expiry');
});
