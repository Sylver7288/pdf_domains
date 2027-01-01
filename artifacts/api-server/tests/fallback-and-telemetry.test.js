import { before, after, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertNetworkFixtures, createGroup, db, groupBody, publicHost, reset, startApi, stopApi, user,
} from './helpers/failover.js';
import { appendForwardedPathAndQuery } from '../src/legacy/src/services/fallbackAndTelemetry.js';

before(startApi);
after(stopApi);
beforeEach(reset);
afterEach(assertNetworkFixtures);

test('appendForwardedPathAndQuery forwards sub-paths and query params safely without overwriting target params', () => {
  assert.equal(
    appendForwardedPathAndQuery('https://mirror.example.com/', {
      subPath: 'promo/landing',
      query: { utm_source: 'fb', ref: 'abc', timestamp: '12345.678' },
    }),
    'https://mirror.example.com/promo/landing?utm_source=fb&ref=abc',
  );
  // Preserves existing path and target query parameters (e.g. siteId)
  assert.equal(
    appendForwardedPathAndQuery('https://chat.example.com/chatwindow.aspx?siteId=65000204', {
      subPath: 'ignored-subpath',
      query: { siteId: '999', utm_source: 'ads' },
    }),
    'https://chat.example.com/chatwindow.aspx?siteId=65000204&utm_source=ads',
  );
  // Strips path traversal and backslashes
  assert.equal(
    appendForwardedPathAndQuery('https://mirror.example.com/', {
      subPath: '../../etc/passwd\\evil',
      query: {},
    }),
    'https://mirror.example.com/etc/passwd/evil',
  );
});

test('global fallback pool is Pro-gated, account-scoped, checked, and appended as last-resort safety net', async () => {
  const freeUser = user({ plan: 'free' });
  const owner = user({ plan: 'pro' });
  const other = user({ plan: 'pro' });

  const denied = await api('GET', '/failover-extras/fallback-pool', { actor: freeUser });
  assert.equal(denied.status, 403);

  const fbUrl = publicHost('pool-backup.example.test', { status: 200 });
  const added = await api('POST', '/failover-extras/fallback-pool', {
    actor: owner,
    body: { url: fbUrl, label: 'Emergency Pool' },
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.targets.length, 1);

  // Other account cannot see owner's fallback pool
  const otherList = await api('GET', '/failover-extras/fallback-pool', { actor: other });
  assert.equal(otherList.body.targets.length, 0);

  // Check pool marks target healthy
  const checked = await api('POST', '/failover-extras/fallback-pool/check', { actor: owner });
  assert.equal(checked.status, 200);
  assert.equal(checked.body.healthyCount, 1);

  // Group candidates append healthy fallback pool behind group's own targets
  const detail = await createGroup(owner, groupBody('pool-slug'));
  const cand = await api('GET', '/r/pool-slug/candidates?path=welcome&utm_source=test');
  assert.equal(cand.status, 200);
  assert.equal(cand.body.candidates.length, 3);
  assert.equal(cand.body.candidates[0].url, 'https://target-0.example.test/welcome?utm_source=test');
  assert.equal(cand.body.candidates[2].baseUrl, fbUrl);
  assert.equal(cand.body.candidates[2].isFallback, true);

  // Even if all group targets go unhealthy, healthy fallback pool still rescues visitors
  db.prepare("UPDATE rotation_targets SET health='unhealthy' WHERE group_id=?").run(detail.group.id);
  const rescued = await api('GET', '/r/pool-slug/candidates');
  assert.equal(rescued.status, 200);
  assert.equal(rescued.body.candidates.length, 1);
  assert.equal(rescued.body.candidates[0].baseUrl, fbUrl);

  const rescuedResolve = await api('GET', '/r/pool-slug?utm_source=rescue');
  assert.equal(rescuedResolve.status, 200);
  assert.equal(rescuedResolve.body.destinationUrl, 'https://pool-backup.example.test/?utm_source=rescue');
});

test('visitor beacon records hits and blocks only for configured URLs and is ownership-scoped when read', async () => {
  const owner = user({ plan: 'pro' });
  const other = user({ plan: 'pro' });
  const detail = await createGroup(owner, groupBody('beacon-slug'));

  // Beacon works without CSRF header and ignores arbitrary external URLs
  const beaconRes = await api('POST', '/r/beacon-slug/beacon', {
    headers: { 'x-requested-with': '' },
    body: {
      active: detail.targets[1].url,
      blocked: [detail.targets[0].url, 'https://evil-unconfigured.example/'],
    },
  });
  assert.equal(beaconRes.status, 204);

  // Ownership enforced on stats endpoint
  const deniedStats = await api('GET', `/failover-extras/groups/${detail.group.id}/stats`, { actor: other });
  assert.equal(deniedStats.status, 404);

  const statsRes = await api('GET', `/failover-extras/groups/${detail.group.id}/stats`, { actor: owner });
  assert.equal(statsRes.status, 200);
  assert.equal(statsRes.body.stats[detail.targets[1].url].hits, 1);
  assert.equal(statsRes.body.stats[detail.targets[0].url].blocks, 1);
  assert.equal(statsRes.body.stats['https://evil-unconfigured.example/'], undefined);
});
