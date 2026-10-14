import { before, after, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNetworkFixtures, createGroup, db, groupBody,
  reset, startApi, stopApi, user,
} from './helpers/failover.js';

before(startApi);
after(stopApi);
beforeEach(reset);
afterEach(assertNetworkFixtures);

test('country choices persist on create, list and detail, and can be changed without changing other settings', async () => {
  const owner = user();
  const result = await api('POST', '/rotation-groups', {
    actor: owner, body: { ...groupBody('regional'), monitoringCountries: ['IN', 'ID', 'VN', 'MY'] },
  });
  assert.equal(result.status, 201);
  const url = `/rotation-groups/${result.body.group.id}`;
  assert.deepEqual(result.body.group.monitoringCountries, ['IN', 'ID', 'VN', 'MY']);
  assert.deepEqual((await api('GET', '/rotation-groups', { actor: owner })).body[0].monitoringCountries, ['IN', 'ID', 'VN', 'MY']);
  const changed = await api('PATCH', url, { actor: owner, body: { monitoringCountries: ['VN', 'MY'] } });
  assert.equal(changed.status, 200);
  await api('PATCH', url, { actor: owner, body: { name: 'Renamed' } });
  assert.deepEqual((await api('GET', url, { actor: owner })).body.group.monitoringCountries, ['VN', 'MY']);
  assertError(await api('PATCH', url, { actor: user(), body: { monitoringCountries: ['IN'] } }), 404, 'NOT_FOUND');
});

test('country selection is required for new groups and rejects empty, unknown or duplicate choices', async () => {
  const owner = user();
  for (const countries of [undefined, [], ['US'], ['IN', 'IN'], null]) {
    const response = await api('POST', '/rotation-groups', {
      actor: owner, body: { ...groupBody('invalid-region'), monitoringCountries: countries },
    });
    assert.equal(response.status, 400);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rotation_groups').get().n, 0);
  const detail = await createGroup(owner);
  for (const countries of [[], ['US'], ['IN', 'IN'], null]) {
    assert.equal((await api('PATCH', `/rotation-groups/${detail.group.id}`, {
      actor: owner, body: { monitoringCountries: countries },
    })).status, 400);
  }
  assert.deepEqual((await api('GET', `/rotation-groups/${detail.group.id}`, { actor: owner })).body.group.monitoringCountries, ['IN']);
});

test('older groups remain readable without assigning countries or changing their targets', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  db.prepare("UPDATE rotation_groups SET monitoring_countries = '[]' WHERE id = ?").run(detail.group.id);
  const response = await api('GET', `/rotation-groups/${detail.group.id}`, { actor: owner });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.group.monitoringCountries, []);
  assert.equal(response.body.targets.length, 2);
});
