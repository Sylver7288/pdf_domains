import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { mock } from 'node:test';
import assert from 'node:assert/strict';

// Set these before importing any application module. Never open the workspace
// database or use workspace credentials / delivery settings in tests.
const dataDir = mkdtempSync(path.join(tmpdir(), 'pdf-genius-failover-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATA_DIR: dataDir,
  JWT_SECRET: randomBytes(48).toString('hex'),
  MAIL_TRANSPORT: 'memory',
  REQUIRE_EMAIL_VERIFICATION: 'true',
  BCRYPT_ROUNDS: '4',
  TEST_RATE_LIMITS: '',
});

export const { db } = await import('../../src/legacy/src/db.js');
const { signToken, COOKIE_NAME } = await import('../../src/legacy/src/services/auth.js');
const { createApp } = await import('../../src/legacy/src/app.js');
export const { checkRotationGroup, runRotationMonitor, normalizeTargetUrl } =
  await import('../../src/legacy/src/services/rotations.js');

export const network = {
  records: new Map(),
  responses: new Map(),
  lookups: [],
  requests: [],
  pending: new Set(),
  unexpected: [],
};

const localRequest = http.request;
// Prevent real DNS work; destination fixtures remain mandatory.
mock.method(dns, 'lookup', async (hostname, options) => {
  network.lookups.push({ hostname, options });
  const value = network.records.get(hostname);
  if (value instanceof Error) throw value;
  if (!value) network.unexpected.push(`Missing DNS fixture for ${hostname}`);
  assert.ok(value, `Missing DNS fixture for ${hostname}`);
  return value;
});

function request(url, options, callback) {
  const fixture = network.responses.get(url.hostname);
  if (!fixture) network.unexpected.push(`Unexpected outbound request to ${url.hostname}`);
  assert.ok(fixture, `Unexpected outbound request to ${url.hostname}`);
  const req = new EventEmitter();
  req.setTimeout = (duration, onTimeout) => {
    req.timeout = duration;
    req.onTimeout = onTimeout;
    return req;
  };
  req.destroy = (error) => req.emit('error', error);
  req.end = () => {
    const work = Promise.resolve().then(async () => {
      const address = await new Promise((resolve, reject) => {
        options.lookup(url.hostname, {}, (error, ip, family) => {
          if (error) reject(error);
          else resolve({ address: ip, family });
        });
      });
      const all = await new Promise((resolve, reject) => {
        options.lookup(url.hostname, { all: true }, (error, addresses) => {
          if (error) reject(error);
          else resolve(addresses);
        });
      });
      network.requests.push({ url: url.toString(), options, address, all });
      fixture.started?.();
      const outcome = await (fixture[options.method] ?? fixture.status);
      if (outcome === 'timeout') {
        assert.equal(req.timeout, 4500);
        req.onTimeout();
      } else if (outcome instanceof Error) {
        req.emit('error', outcome);
      } else {
        assert.equal(typeof outcome, 'number', 'Missing HTTP status fixture');
        callback({ statusCode: outcome, destroy() {} });
      }
    });
    network.pending.add(work);
    void work.finally(() => network.pending.delete(work));
  };
  return req;
}
mock.method(http, 'request', request);
mock.method(https, 'request', request);

let server;
let origin;
export async function startApi() {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
}

export async function stopApi() {
  await drainChecks();
  if (server) {
    const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
  }
  mock.restoreAll();
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
}

export async function drainChecks() {
  // Group creation starts a fire-and-forget health check after returning 201.
  // Drain it before changing fixtures or clearing the database.
  while (network.pending.size) await Promise.all([...network.pending]);
  await new Promise((resolve) => setImmediate(resolve));
}

export async function reset() {
  await drainChecks();
  db.exec('DELETE FROM users; DELETE FROM revoked_tokens; DELETE FROM settings;');
  network.records.clear();
  network.responses.clear();
  network.lookups.length = 0;
  network.requests.length = 0;
  network.unexpected.length = 0;
}

export async function assertNetworkFixtures() {
  await drainChecks();
  // The checker intentionally catches network errors. Missing mocks must still
  // fail the test rather than silently appear as an unhealthy fixture.
  assert.deepEqual(network.unexpected, []);
}

export function publicHost(hostname, response = { status: 200 }) {
  network.records.set(hostname, [{ address: '93.184.215.14', family: 4 }]);
  network.responses.set(hostname, response);
  return `https://${hostname}/`;
}

// Wait for the real checker to reach HTTP, then release its response explicitly.
// No sleeps, wall-clock races, or real network are involved.
export function deferredResponse(hostname) {
  let started;
  let release;
  const reached = new Promise((resolve) => { started = resolve; });
  const status = new Promise((resolve) => { release = resolve; });
  network.responses.set(hostname, { status, started });
  return { reached, release };
}

export function user({ plan = 'pro', role = 'user', verified = true } = {}) {
  const id = Number(db.prepare(`
    INSERT INTO users (name, email, password_hash, plan, role, email_verified, created_at)
    VALUES ('Test User', ?, 'unused-test-hash', ?, ?, ?, ?)
  `).run(`${randomBytes(8).toString('hex')}@example.test`, plan, role, verified ? 1 : 0, Date.now()).lastInsertRowid);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return { ...row, token: signToken(row) };
}

export async function api(method, pathname, { actor, body, headers = {}, cookie = false } = {}) {
  if (headers.host) {
    return new Promise((resolve, reject) => {
      const request = localRequest(`${origin}/api${pathname}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'pdfgenius',
          ...(actor ? { authorization: `Bearer ${actor.token}` } : {}),
          ...headers,
        },
      }, (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => resolve({
          status: response.statusCode,
          body: text ? JSON.parse(text) : null,
          headers: new Headers(response.headers),
        }));
      });
      request.on('error', reject);
      request.setTimeout(5000, () => request.destroy(new Error('Local API request timed out')));
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  const response = await fetch(`${origin}/api${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'pdfgenius',
      ...(actor ? cookie ? { cookie: `${COOKIE_NAME}=${actor.token}` } : { authorization: `Bearer ${actor.token}` } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(5000),
    redirect: 'manual',
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}

export function groupBody(slug = 'test-link', count = 2) {
  return {
    monitoringCountries: ['IN'],
    name: 'Test failover',
    slug,
    strategy: 'priority',
    targets: Array.from({ length: count }, (_, i) => ({
      url: publicHost(`target-${i}.example.test`),
      label: `Target ${i}`,
      priority: i + 1,
      enabled: true,
    })),
  };
}

export async function createGroup(actor, body = groupBody()) {
  const result = await api('POST', '/rotation-groups', { actor, body });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  await drainChecks();
  return (await api('GET', `/rotation-groups/${result.body.group.id}`, { actor })).body;
}

export function assertError(result, status, code) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error.code, code);
}
