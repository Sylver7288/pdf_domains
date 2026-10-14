import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  api, db, group, network, runRotationMonitor, startApi, stopApi, user,
} from './helpers/rate-limits.js';

// The default Node test runner isolates this file's real limiter stores.
before(startApi);
after(stopApi);

const MINUTE = 60_000;
const GLOBAL_WINDOW = 15 * MINUTE;
const START = Date.UTC(2030, 0, 1);

function assertQuota(result, limit, remaining, reset, windowSeconds) {
  assert.equal(result.headers.get('ratelimit-policy'), `${limit};w=${windowSeconds}`);
  assert.equal(
    result.headers.get('ratelimit'),
    `limit=${limit}, remaining=${remaining}, reset=${reset}`,
  );
  assert.equal(result.headers.get('x-ratelimit-limit'), null);
  assert.equal(result.headers.get('x-ratelimit-remaining'), null);
  assert.equal(result.headers.get('x-ratelimit-reset'), null);
}

function snapshot() {
  return {
    network: { ...network, unexpected: [...network.unexpected] },
    groups: db.prepare('SELECT * FROM rotation_groups ORDER BY id').all(),
    targets: db.prepare('SELECT * FROM rotation_targets ORDER BY id').all(),
    checks: db.prepare('SELECT * FROM rotation_checks ORDER BY id').all(),
  };
}

test('the overall 1000/IP/15-minute quota survives renewed public windows and recovers only at its original boundary',
  { timeout: 30_000 }, async (t) => {
    // Mock Date only: keep HTTP, abort deadlines, and checker timers real.
    // Do not reset stores, shorten windows, or change the helper's bypass.
    t.mock.timers.enable({ apis: ['Date'], now: START });
    t.after(() => t.mock.timers.reset());
    const owner = user();
    const links = [
      group(owner, 'global-one', 'round_robin'),
      group(owner, 'global-two', 'round_robin'),
    ];
    const targets = links.map((link) =>
      db.prepare('SELECT * FROM rotation_targets WHERE group_id = ? ORDER BY priority, id').all(link.id));
    const resolve = (link) => api('GET', `/r/${link.slug}`);
    const baseline = snapshot();
    const selections = [0, 0];

    // 250 < 300 in every minute, across both slugs on the same loopback IP.
    // All 1000 requests must succeed; no local rejections spend global slots.
    for (let minute = 0; minute < 4; minute++) {
      t.mock.timers.setTime(START + minute * MINUTE);
      for (let i = 0; i < 250; i++) {
        const index = i % links.length;
        const result = await resolve(links[index]);
        assert.equal(result.status, 200, `Minute ${minute}, request ${i + 1}: ${JSON.stringify(result.body)}`);
        assert.equal(result.body.destinationUrl, targets[index][selections[index] % 2].url);
        selections[index]++;
        // The route's headers overwrite the global headers on success.
        assertQuota(result, 300, 299 - i, 60, 60);
        assert.equal(result.headers.get('retry-after'), null);
      }
    }
    const exhausted = snapshot();
    assert.deepEqual(exhausted.network, baseline.network);
    assert.deepEqual(exhausted.targets, baseline.targets);
    assert.deepEqual(exhausted.checks, baseline.checks);
    for (const [index, state] of exhausted.groups.entries()) {
      assert.equal(state.cursor, selections[index] % 2);
      assert.equal(state.active_target_id, targets[index][(selections[index] - 1) % 2].id);
      assert.equal(state.updated_at, START + 3 * MINUTE);
    }

    async function assertGloballyBlocked(now, reset) {
      t.mock.timers.setTime(now);
      const beforeRejection = snapshot();
      for (const link of links) {
        const result = await resolve(link);
        assert.equal(result.status, 429, JSON.stringify(result.body));
        assert.equal(result.body.ok, false);
        assert.equal(result.body.error.code, 'RATE_LIMITED');
        assert.equal(result.body.error.message,
          'Too many requests. Please slow down and try again in a few minutes.');
        assertQuota(result, 1000, 0, reset, 900);
        assert.equal(result.headers.get('retry-after'), String(reset));
        assert.deepEqual(snapshot(), beforeRejection,
          'Each globally blocked request must leave outbound work, history, health, and selection unchanged');
      }
    }

    // The current public window still has 50 slots; the next has all 300.
    await assertGloballyBlocked(START + 3 * MINUTE, 720);
    await assertGloballyBlocked(START + 4 * MINUTE, 660);
    assert.deepEqual(snapshot(), exhausted);

    // Pro health becomes stale after ten minutes. Refresh via the real
    // scheduled monitor (not an API request) before approaching global expiry,
    // so recovery cannot be confused with stale-health rejection.
    t.mock.timers.setTime(START + 9 * MINUTE);
    assert.deepEqual(await runRotationMonitor({ now: Date.now() }), { checkedGroups: 2 });
    const refreshed = snapshot();
    assert.equal(refreshed.network.lookups - exhausted.network.lookups, 4);
    assert.equal(refreshed.network.requests - exhausted.network.requests, 4);
    assert.equal(refreshed.checks.length - exhausted.checks.length, 4);
    assert.deepEqual(refreshed.checks.slice(0, -4), exhausted.checks);
    for (const state of refreshed.groups) {
      assert.equal(state.last_checked_at, START + 9 * MINUTE);
    }
    await assertGloballyBlocked(START + 9 * MINUTE, 360);
    await assertGloballyBlocked(START + GLOBAL_WINDOW - 1, 1);
    assert.deepEqual(snapshot(), refreshed);

    // Lazy expiry at the exact original deadline: denied requests neither
    // extend the global window nor prevent a complete renewed public quota.
    t.mock.timers.setTime(START + GLOBAL_WINDOW);
    const health = await api('GET', '/health');
    assert.equal(health.status, 200, JSON.stringify(health.body));
    assert.equal(health.body.ok, true);
    assertQuota(health, 1000, 999, 900, 900);
    assert.equal(health.headers.get('retry-after'), null);
    assert.deepEqual(snapshot(), refreshed);

    const cursors = refreshed.groups.map((state) => state.cursor);
    for (let i = 0; i < 300; i++) {
      const index = i % links.length;
      const result = await resolve(links[index]);
      assert.equal(result.status, 200, `Recovered request ${i + 1}: ${JSON.stringify(result.body)}`);
      assert.equal(result.body.destinationUrl, targets[index][cursors[index] % 2].url);
      cursors[index] = (cursors[index] + 1) % 2;
      assertQuota(result, 300, 299 - i, 60, 60);
      assert.equal(result.headers.get('retry-after'), null);
      if (i < links.length) {
        const state = db.prepare('SELECT * FROM rotation_groups WHERE id = ?').get(links[index].id);
        assert.equal(state.cursor, cursors[index]);
        assert.equal(state.active_target_id, targets[index][(cursors[index] + 1) % 2].id);
        assert.equal(state.updated_at, START + GLOBAL_WINDOW);
      }
    }
    const recovered = snapshot();
    assert.deepEqual(recovered.network, refreshed.network, 'Recovered resolution must not check destinations');
    assert.deepEqual(recovered.targets, refreshed.targets);
    assert.deepEqual(recovered.checks, refreshed.checks);
  });
