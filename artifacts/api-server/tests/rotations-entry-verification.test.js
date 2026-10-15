import { before, after, beforeEach, afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import {
  api, assertError, assertNetworkFixtures, createGroup, db, groupBody,
  reset, startApi, stopApi, user,
} from './helpers/failover.js';

const txt = new Map();
const queries = [];
mock.method(dns.Resolver.prototype, 'resolveTxt', async (name) => {
  queries.push(name);
  assert.ok(txt.has(name), `Unexpected TXT lookup: ${name}`);
  const result = txt.get(name);
  if (result instanceof Error) throw result;
  return result;
});
before(startApi);
after(stopApi);
beforeEach(async () => { await reset(); txt.clear(); queries.length = 0; });
afterEach(assertNetworkFixtures);
const base = (group) => `/rotation-groups/${group.id}`;
async function draft(owner, slug = 'entry-route', hostname = 'go.example.com') {
  return (await createGroup(owner, { ...groupBody(slug), entryDomain: hostname })).group;
}
async function challenge(owner, group) {
  const result = await api('POST', `${base(group)}/entry-domain/verification`, { actor: owner });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.group.entryDomainHostingStatus, 'not_connected');
  return result.body.group.entryDomainChallenge;
}
async function prove(owner, group) {
  const record = await challenge(owner, group);
  txt.set(record.recordName, [[record.recordValue]]);
  const result = await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.group.entryDomainStatus, 'verified');
  assert.equal(result.body.group.entryDomainChallenge, null);
  return result;
}
const entry = (host, extra = {}) => api('GET', '/entry', { headers: { host, ...extra } });

test('draft host and forwarded-host claims never route; verified Host redirects with no caching', async () => {
  const owner = user();
  const group = await draft(owner);
  assertError(await entry(group.entryDomain), 404, 'NOT_FOUND');
  assert.equal((await api('GET', `/r/${group.slug}`)).status, 200);
  await prove(owner, group);
  const resolved = await entry('GO.EXAMPLE.COM.:443', { 'x-forwarded-host': 'other.example.com' });
  assert.equal(resolved.status, 302);
  assert.equal(resolved.headers.get('location'), 'https://target-0.example.test/');
  assert.equal(resolved.headers.get('cache-control'), 'no-store');
  assertError(await entry('unknown.example.com', { 'x-forwarded-host': group.entryDomain }), 404, 'NOT_FOUND');
  for (const host of ['go.example.com:444', 'go.example.com,other.example.com', 'localhost', '127.0.0.1', 'go.example.com/path']) {
    assert.equal((await entry(host)).status, 400);
  }
  const preview = await api('POST', `${base(group)}/entry-domain/preview`, { actor: owner });
  assert.equal(preview.body.destinationUrl, resolved.headers.get('location'));
  assert.equal((await api('GET', base(group), { actor: owner })).body.group.entryDomainHostingStatus, 'not_connected');
});

test('challenge and verification endpoints require account ownership, Pro, and verified email', async () => {
  const owner = user();
  const stranger = user();
  const group = await draft(owner);
  for (const action of ['verification', 'verify', 'preview']) {
    const url = `${base(group)}/entry-domain/${action}`;
    assertError(await api('POST', url), 401, 'UNAUTHORIZED');
    assertError(await api('POST', url, { actor: stranger }), 404, 'NOT_FOUND');
    assertError(await api('POST', url, { actor: user({ plan: 'free' }) }), 403, 'FAILOVER_PRO_REQUIRED');
  }
  const unverified = user({ verified: false });
  // An existing imported group may belong to an unverified account.
  db.prepare('UPDATE rotation_groups SET user_id = ? WHERE id = ?').run(unverified.id, group.id);
  assert.equal((await api('POST', `${base(group)}/entry-domain/verification`, { actor: unverified })).status, 403);
  assert.equal(queries.length, 0);
});

test('TXT proof is random per group, expires, matches exactly across chunks, and handles DNS failures', async () => {
  const owner = user();
  const group = await draft(owner);
  assertError(await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner }), 400, 'ENTRY_CHALLENGE_EXPIRED');
  const record = await challenge(owner, group);
  txt.set(record.recordName, [['prefix-' + record.recordValue]]);
  assertError(await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner }), 400, 'ENTRY_PROOF_MISMATCH');
  txt.set(record.recordName, new Error('NXDOMAIN'));
  assertError(await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner }), 400, 'ENTRY_DNS_NOT_READY');
  txt.set(record.recordName, [[record.recordValue.slice(0, 20), record.recordValue.slice(20)]]);
  assert.equal((await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner })).status, 200);
  const replacement = await challenge(owner, group);
  assert.notEqual(replacement.recordValue, record.recordValue);
  assertError(await entry(group.entryDomain), 404, 'NOT_FOUND');
  assertError(await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner }), 400, 'ENTRY_PROOF_MISMATCH');
  db.prepare('UPDATE rotation_groups SET entry_domain_expires_at = ? WHERE id = ?').run(Date.now() - 1, group.id);
  const beforeQueries = queries.length;
  assertError(await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner }), 400, 'ENTRY_CHALLENGE_EXPIRED');
  assert.equal(queries.length, beforeQueries);
});

test('cross-account drafts do not reserve hosts; competing proofs cannot steal a verified claim', async () => {
  const owner = user();
  const stranger = user();
  const group = await draft(owner);
  const other = await draft(stranger, 'other-entry');
  const theirProof = await challenge(stranger, other);
  const record = await challenge(owner, group);
  assert.notEqual(theirProof.recordValue, record.recordValue);
  txt.set(record.recordName, [[record.recordValue]]);
  assertError(await api('POST', `${base(other)}/entry-domain/verify`, { actor: stranger }), 400, 'ENTRY_PROOF_MISMATCH');
  assert.equal((await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner })).status, 200);
  txt.set(record.recordName, [[theirProof.recordValue]]);
  assertError(await api('POST', `${base(other)}/entry-domain/verify`, { actor: stranger }), 409, 'ENTRY_DOMAIN_CLAIMED');
  assertError(await api('POST', `${base(other)}/entry-domain/preview`, { actor: stranger }), 404, 'NOT_FOUND');
  // Removing the domain immediately releases the mapping without breaking /r.
  await api('PATCH', base(group), { actor: owner, body: { entryDomain: null } });
  assertError(await entry(group.entryDomain), 404, 'NOT_FOUND');
  assert.equal((await api('GET', `/r/${group.slug}`)).status, 200);
  // An existing unexpired account-bound challenge can now claim the released host.
  assert.equal((await api('POST', `${base(other)}/entry-domain/verify`, { actor: stranger })).status, 200);
  await api('DELETE', base(other), { actor: stranger });
  assertError(await entry(group.entryDomain), 404, 'NOT_FOUND');
  await api('PATCH', base(group), { actor: owner, body: { entryDomain: group.entryDomain } });
  const newProof = await challenge(owner, group);
  assert.notEqual(newProof.recordValue, record.recordValue);
  assertError(await api('POST', `${base(group)}/entry-domain/verify`, { actor: owner }), 400, 'ENTRY_PROOF_MISMATCH');
});

test('hostname edits reset verification but metadata and normalized no-op edits preserve it', async () => {
  const owner = user();
  const group = await draft(owner);
  await prove(owner, group);
  const noOp = await api('PATCH', base(group), {
    actor: owner, body: { entryDomain: ' GO.EXAMPLE.COM. ', name: 'Renamed', strategy: 'round_robin' },
  });
  assert.equal(noOp.body.group.entryDomainStatus, 'verified');
  const changed = await api('PATCH', base(group), { actor: owner, body: { entryDomain: 'next.example.com' } });
  assert.equal(changed.body.group.entryDomainStatus, 'unverified');
  assert.equal(changed.body.group.entryDomainVerifiedAt, null);
  assert.equal(changed.body.group.entryDomainChallenge, null);
  assertError(await entry(group.entryDomain), 404, 'NOT_FOUND');
  await api('PATCH', base(group), { actor: owner, body: { entryDomain: group.entryDomain } });
  assertError(await entry(group.entryDomain), 404, 'NOT_FOUND');
});

test('in-flight DNS proof cannot outlive edits, deletion, challenge replacement, or entitlement changes', async () => {
  for (const mode of ['edit-back', 'delete', 'reissue', 'downgrade', 'block']) {
    const owner = user();
    const group = await draft(owner, `race-${mode}`, `${mode}.example.com`);
    const record = await challenge(owner, group);
    let release, reached;
    const started = new Promise((resolve) => { reached = resolve; });
    const waiting = new Promise((resolve) => { release = resolve; });
    txt.set(record.recordName, waiting);
    const offset = queries.length;
    // Wait deterministically until the resolver is awaiting this proof.
    const watcher = setInterval(() => { if (queries.length > offset) reached(); }, 1);
    const verifying = api('POST', `${base(group)}/entry-domain/verify`, { actor: owner });
    await started;
    clearInterval(watcher);
    if (mode === 'edit-back') {
      await api('PATCH', base(group), { actor: owner, body: { entryDomain: 'changed.example.com' } });
      await api('PATCH', base(group), { actor: owner, body: { entryDomain: group.entryDomain } });
    } else if (mode === 'delete') {
      await api('DELETE', base(group), { actor: owner });
    } else if (mode === 'reissue') {
      await challenge(owner, group);
    } else if (mode === 'downgrade') {
      db.prepare("UPDATE users SET plan = 'free' WHERE id = ?").run(owner.id);
    } else {
      db.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(owner.id);
    }
    release([[record.recordValue]]);
    const result = await verifying;
    assert.equal(result.status, ['downgrade', 'block'].includes(mode) ? 403 : mode === 'delete' ? 404 : 409);
    assertError(await entry(group.entryDomain), 404, 'NOT_FOUND');
  }
});

test('verified entry routing shares all fail-closed rules and round-robin selection with generated links', async () => {
  const owner = user();
  const group = await draft(owner);
  await prove(owner, group);
  db.prepare("UPDATE rotation_groups SET strategy = 'round_robin', cursor = 0 WHERE id = ?").run(group.id);
  const first = await entry(group.entryDomain);
  const second = await api('GET', `/r/${group.slug}`);
  assert.notEqual(first.headers.get('location'), second.body.destinationUrl);
  for (const [change, restore] of [
    ["UPDATE rotation_groups SET enabled = 0", "UPDATE rotation_groups SET enabled = 1"],
    ["UPDATE users SET plan = 'free'", "UPDATE users SET plan = 'pro'"],
    ["UPDATE users SET status = 'suspended'", "UPDATE users SET status = 'active'"],
    ["UPDATE rotation_groups SET last_checked_at = 1", `UPDATE rotation_groups SET last_checked_at = ${Date.now()}`],
    ["UPDATE rotation_targets SET health = 'unhealthy'", "UPDATE rotation_targets SET health = 'healthy'"],
    ["UPDATE rotation_targets SET enabled = 0", "UPDATE rotation_targets SET enabled = 1"],
  ]) {
    db.exec(change);
    assertError(await entry(group.entryDomain), 404, 'NOT_FOUND');
    assertError(await api('GET', `/r/${group.slug}`), 404, 'NOT_FOUND');
    db.exec(restore);
  }
  db.exec("UPDATE users SET plan = 'free', role = 'admin'");
  assert.equal((await entry(group.entryDomain)).status, 302);
});
