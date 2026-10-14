import { before, after, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNetworkFixtures, createGroup, groupBody,
  reset, startApi, stopApi, user,
} from './helpers/failover.js';

before(startApi);
after(stopApi);
beforeEach(reset);
afterEach(assertNetworkFixtures);

test('entry domain is blank by default; saved configuration survives reads and can be cleared', async () => {
  const owner = user();
  const detail = await createGroup(owner);
  const url = `/rotation-groups/${detail.group.id}`;
  assert.equal(detail.group.entryDomain, null);
  const saved = await api('PATCH', url, { actor: owner, body: { entryDomain: ' Go.Example.com. ' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.group.entryDomain, 'go.example.com');
  assert.equal((await api('GET', url, { actor: owner })).body.group.entryDomain, 'go.example.com');
  await api('PATCH', url, { actor: owner, body: { name: 'Other name' } });
  assert.equal((await api('GET', url, { actor: owner })).body.group.entryDomain, 'go.example.com');
  assertError(await api('PATCH', url, { actor: user(), body: { entryDomain: 'stolen.example.com' } }), 404, 'NOT_FOUND');
  assert.equal((await api('PATCH', url, { actor: owner, body: { entryDomain: null } })).body.group.entryDomain, null);
});

test('entry domain accepts a hostname on creation and rejects URLs, IPs and local names', async () => {
  const owner = user();
  const result = await api('POST', '/rotation-groups', {
    actor: owner, body: { ...groupBody('entry-created'), entryDomain: 'go.example.com' },
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.group.entryDomain, 'go.example.com');
  const url = `/rotation-groups/${result.body.group.id}`;
  for (const entryDomain of ['https://example.com', 'example.com/path', 'example.com:443', '127.0.0.1', 'localhost', 'foo.local', '-bad.example.com']) {
    assertError(await api('PATCH', url, { actor: owner, body: { entryDomain } }), 400, 'INVALID_ENTRY_DOMAIN');
  }
  assert.equal((await api('GET', url, { actor: owner })).body.group.entryDomain, 'go.example.com');
});
