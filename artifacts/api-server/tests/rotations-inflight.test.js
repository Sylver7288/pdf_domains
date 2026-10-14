import { before, after, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNetworkFixtures, createGroup, db, deferredResponse,
  groupBody, network, publicHost, reset, startApi, stopApi, user,
} from './helpers/failover.js';

before(startApi);
after(stopApi);
beforeEach(reset);
afterEach(assertNetworkFixtures);

function assertUnknown(target) {
  assert.equal(target.health, 'unknown');
  for (const key of ['httpStatus', 'responseTimeMs', 'lastCheckedAt', 'lastError']) {
    assert.equal(target[key], null, key);
  }
}

const mutations = [
  ['edit hostname', (target) => [{ url: publicHost('replacement.example.test') }]],
  ['edit path on the same hostname', (target) => [{ url: `${target.url}new-path` }]],
  ['edit away and back', (target) => [
    { url: publicHost('replacement.example.test') }, { url: target.url },
  ]],
  ['disable', () => [{ enabled: false }]],
  ['disable and re-enable', () => [{ enabled: false }, { enabled: true }]],
  ['delete', () => null],
];

for (const [name, changes] of mutations) {
  test(`a pending healthy check cannot approve a target after ${name}`, { timeout: 5000 }, async () => {
    const owner = user({ plan: 'pro' });
    const detail = await createGroup(owner, groupBody('inflight-link', 3));
    const target = detail.targets[0];
    const base = `/rotation-groups/${detail.group.id}`;
    // No healthy alternative may mask an unsafe resolution of the changed row.
    for (const other of detail.targets.slice(1)) {
      assert.equal((await api('PATCH', `${base}/targets/${other.id}`, {
        actor: owner, body: { enabled: false },
      })).status, 200);
    }
    const historyCount = db.prepare('SELECT COUNT(*) AS n FROM rotation_checks WHERE target_id = ?').get(target.id).n;
    const deferred = deferredResponse(new URL(target.url).hostname);
    const pending = api('POST', `${base}/check`, { actor: owner });
    let result;
    let expectedUrl = target.url;
    const edits = changes(target);
    try {
      await deferred.reached;
      assert.equal(network.requests.at(-1).url, target.url);
      if (edits) {
        for (const body of edits) {
          const edited = await api('PATCH', `${base}/targets/${target.id}`, { actor: owner, body });
          assert.equal(edited.status, 200);
          assertUnknown(edited.body.targets.find((entry) => entry.id === target.id));
          expectedUrl = body.url ?? expectedUrl;
        }
      } else {
        assert.equal((await api('DELETE', `${base}/targets/${target.id}`, { actor: owner })).status, 204);
      }
      assertError(await api('GET', `/r/${detail.group.slug}`), 404, 'NOT_FOUND');
    } finally {
      deferred.release(200);
      result = await pending;
    }
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.checkedCount, 1, 'Count attempted checks even when their result is discarded');
    assert.equal(result.body.healthyCount, 0);
    assert.equal(result.body.activeTargetId, null);
    const changed = result.body.targets.find((entry) => entry.id === target.id);
    if (edits) {
      assertUnknown(changed);
      assert.equal(changed.url, expectedUrl);
    } else {
      assert.equal(changed, undefined);
      assert.equal(db.prepare('SELECT * FROM rotation_targets WHERE id = ?').get(target.id), undefined);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_checks WHERE target_id = ?').get(target.id).n,
      edits ? historyCount : 0, 'Discarded results must not enter history');
    assertError(await api('GET', `/r/${detail.group.slug}`), 404, 'NOT_FOUND');

    // Only a fresh check of the current enabled revision can restore resolution.
    if (changed?.enabled) {
      network.responses.set(new URL(expectedUrl).hostname, { status: 200 });
      const fresh = await api('POST', `${base}/check`, { actor: owner });
      assert.equal(fresh.status, 200);
      assert.equal(fresh.body.healthyCount, 1);
      assert.equal((await api('GET', `/r/${detail.group.slug}`)).body.destinationUrl, expectedUrl);
      const history = (await api('GET', `${base}/checks`, { actor: owner })).body;
      assert.equal(history[0].targetUrl, expectedUrl);
    }
  });
}

test('an old failed check cannot overwrite a fresh result for an edited destination', { timeout: 5000 }, async () => {
  const owner = user();
  const detail = await createGroup(owner);
  const target = detail.targets[0];
  const base = `/rotation-groups/${detail.group.id}`;
  const deferred = deferredResponse(new URL(target.url).hostname);
  const pending = api('POST', `${base}/check`, { actor: owner });
  const replacement = publicHost('replacement.example.test');
  try {
    await deferred.reached;
    const edited = await api('PATCH', `${base}/targets/${target.id}`, { actor: owner, body: { url: replacement } });
    assert.equal(edited.status, 200);
    assertUnknown(edited.body.targets.find((entry) => entry.id === target.id));
    const fresh = await api('POST', `${base}/check`, { actor: owner });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.targets.find((entry) => entry.id === target.id).health, 'healthy');
  } finally {
    deferred.release(503);
    await pending;
  }
  const current = (await api('GET', base, { actor: owner })).body;
  assert.equal(current.targets.find((entry) => entry.id === target.id).health, 'healthy');
  const history = current.checks.filter((entry) => entry.targetId === target.id);
  assert.deepEqual(history.map((entry) => entry.targetUrl), [replacement, target.url]);
  assert.ok(history.every((entry) => entry.health === 'healthy'));
  assert.equal((await api('GET', `/r/${detail.group.slug}`)).body.destinationUrl, replacement);
});

test('metadata edits and equivalent normalized URLs do not discard a valid pending result', { timeout: 5000 }, async () => {
  const owner = user();
  const detail = await createGroup(owner);
  const target = detail.targets[0];
  const base = `/rotation-groups/${detail.group.id}`;
  const deferred = deferredResponse(new URL(target.url).hostname);
  const pending = api('POST', `${base}/check`, { actor: owner });
  const version = db.prepare('SELECT destination_version FROM rotation_targets WHERE id = ?').get(target.id).destination_version;
  try {
    await deferred.reached;
    assert.equal((await api('PATCH', `${base}/targets/${target.id}`, {
      actor: owner, body: {
        label: 'Renamed', priority: 2, enabled: true,
        url: 'HTTPS://TARGET-0.EXAMPLE.TEST.:443/',
      },
    })).status, 200);
  } finally {
    deferred.release(204);
    await pending;
  }
  const current = (await api('GET', base, { actor: owner })).body;
  const checked = current.targets.find((entry) => entry.id === target.id);
  assert.equal(checked.health, 'healthy');
  assert.equal(checked.httpStatus, 204);
  assert.equal(checked.label, 'Renamed');
  assert.equal(checked.priority, 2);
  assert.equal(db.prepare('SELECT destination_version FROM rotation_targets WHERE id = ?').get(target.id).destination_version, version);
  assert.equal(current.checks.find((entry) => entry.targetId === target.id).targetUrl, target.url);
  assert.equal((await api('GET', `/r/${detail.group.slug}`)).body.destinationUrl, target.url);
});
