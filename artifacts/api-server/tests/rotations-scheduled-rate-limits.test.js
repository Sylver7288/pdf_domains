import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  api, db, group, network, runRotationMonitor, startApi, stopApi, user,
} from './helpers/rate-limits.js';

before(startApi);
after(stopApi);

const START = Date.UTC(2030, 0, 1);

function assertQuota(result, remaining, reset) {
  assert.equal(result.headers.get('ratelimit-policy'), '30;w=60');
  assert.equal(result.headers.get('ratelimit'), `limit=30, remaining=${remaining}, reset=${reset}`);
}

function snapshot(link) {
  return {
    lookups: network.lookups,
    requests: network.requests,
    group: db.prepare('SELECT * FROM rotation_groups WHERE id = ?').get(link.id),
    targets: db.prepare('SELECT * FROM rotation_targets WHERE group_id = ? ORDER BY id').all(link.id),
    checks: db.prepare('SELECT * FROM rotation_checks WHERE group_id = ? ORDER BY id').all(link.id),
  };
}

test('scheduled checks persist health/history without spending or resetting the manual quota, even when exhausted',
  { timeout: 20_000 }, async (t) => {
    // Keep HTTP/abort/checker timers real; no limiter resets or minute-long waits.
    t.mock.timers.enable({ apis: ['Date'], now: START });
    t.after(() => t.mock.timers.reset());
    const actor = user();
    const link = group(actor, 'scheduled-manual-quota');
    let apiRequests = 0;
    const check = () => {
      apiRequests++;
      return api('POST', `/rotation-groups/${link.id}/check`, { actor });
    };

    async function schedule(now) {
      t.mock.timers.setTime(now);
      // Pro cadence is five minutes. Make only this fixture due so scheduled
      // work can interleave within the unchanged one-minute manual window.
      db.prepare('UPDATE rotation_groups SET last_checked_at = ?, active_target_id = NULL WHERE id = ?')
        .run(now - 6 * 60_000, link.id);
      db.prepare(`
        UPDATE rotation_targets SET health = 'unknown', http_status = NULL,
          response_time_ms = NULL, last_checked_at = NULL, last_error = NULL
        WHERE group_id = ?
      `).run(link.id);
      const beforeWork = snapshot(link);
      assert.deepEqual(await runRotationMonitor({ now }), { checkedGroups: 1 });
      const afterWork = snapshot(link);
      assert.equal(afterWork.lookups - beforeWork.lookups, 2);
      assert.equal(afterWork.requests - beforeWork.requests, 2);
      assert.equal(afterWork.checks.length - beforeWork.checks.length, 2);
      assert.deepEqual(afterWork.checks.slice(0, -2), beforeWork.checks);
      assert.equal(afterWork.group.last_checked_at, now);
      assert.equal(afterWork.group.active_target_id, afterWork.targets[0].id);
      for (const [i, target] of afterWork.targets.entries()) {
        assert.equal(target.health, 'healthy');
        assert.equal(target.http_status, 200);
        assert.equal(target.last_checked_at, now);
        assert.equal(target.last_error, null);
        assert.ok(target.response_time_ms >= 0);
        const history = afterWork.checks.slice(-2)[i];
        assert.equal(history.group_id, link.id);
        assert.equal(history.user_id, actor.id);
        assert.equal(history.target_id, target.id);
        assert.equal(history.target_url, target.url);
        assert.equal(history.health, 'healthy');
        assert.equal(history.http_status, 200);
        assert.equal(history.checked_at, now);
        assert.equal(history.error, null);
        assert.ok(history.response_time_ms >= 0);
      }
      // Normal cadence still applies once the fixture has been checked.
      assert.deepEqual(await runRotationMonitor({ now }), { checkedGroups: 0 });
      assert.deepEqual(snapshot(link), afterWork);
    }

    async function manual(remaining, reset) {
      const beforeWork = snapshot(link);
      const result = await check();
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.checkedCount, 2);
      assert.equal(result.body.healthyCount, 2);
      assertQuota(result, remaining, reset);
      const afterWork = snapshot(link);
      assert.equal(afterWork.lookups - beforeWork.lookups, 2);
      assert.equal(afterWork.requests - beforeWork.requests, 2);
      assert.equal(afterWork.checks.length - beforeWork.checks.length, 2);
    }

    async function blocked(reset) {
      const beforeWork = snapshot(link);
      const result = await check();
      assert.equal(result.status, 429, JSON.stringify(result.body));
      assert.equal(result.body.ok, false);
      assert.equal(result.body.error.code, 'RATE_LIMITED');
      assertQuota(result, 0, reset);
      assert.equal(result.headers.get('retry-after'), String(reset));
      assert.deepEqual(snapshot(link), beforeWork, 'Rejected manual checks must not change health/history or do outbound work');
    }

    await schedule(START);
    // Scheduled work must not start a manual window: it starts ten seconds later.
    t.mock.timers.setTime(START + 10_000);
    for (let i = 0; i < 15; i++) await manual(29 - i, 60);
    await schedule(START + 30_000);
    for (let i = 15; i < 30; i++) await manual(29 - i, 40);
    await blocked(40);

    // Exhaustion cannot prevent scheduled work, nor may that work reopen or
    // extend the existing manual window (which ends at START + 70 seconds).
    await schedule(START + 50_000);
    await blocked(20);
    t.mock.timers.setTime(START + 69_999);
    await blocked(1);
    t.mock.timers.setTime(START + 70_000);
    for (let i = 0; i < 30; i++) await manual(29 - i, 60);
    await blocked(60);

    assert.equal(apiRequests, 64);
    assert.ok(apiRequests < 1000, 'Stay below the global 1000/IP/15-minute quota');
    const finalWork = snapshot(link);
    assert.equal(finalWork.lookups, 126);
    assert.equal(finalWork.requests, 126);
    assert.equal(finalWork.checks.length, 126, '60 manual and 3 scheduled runs persist two checks each');
  });
