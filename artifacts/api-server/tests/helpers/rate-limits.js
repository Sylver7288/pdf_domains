import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';

// Intentionally independent of failover.js, which disables rate limits.
// Node's test runner gives this suite its own process and limiter stores.
const dataDir = mkdtempSync(path.join(tmpdir(), 'pdf-genius-rate-limits-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  TEST_RATE_LIMITS: '1',
  DATA_DIR: dataDir,
  JWT_SECRET: randomBytes(48).toString('hex'),
  MAIL_TRANSPORT: 'memory',
  REQUIRE_EMAIL_VERIFICATION: 'true',
  BCRYPT_ROUNDS: '4',
  TRUST_PROXY: '0',
});

export const { db } = await import('../../src/legacy/src/db.js');
export const { signToken, COOKIE_NAME } = await import('../../src/legacy/src/services/auth.js');
export const { runRotationMonitor } = await import('../../src/legacy/src/services/rotations.js');
const { createApp } = await import('../../src/legacy/src/app.js');

export const network = { lookups: 0, requests: 0, unexpected: [] };
const hosts = new Set();
mock.method(dns, 'lookup', async (hostname) => {
  network.lookups++;
  if (!hosts.has(hostname)) {
    network.unexpected.push(hostname);
    throw new Error(`Unexpected DNS lookup: ${hostname}`);
  }
  return [{ address: '93.184.215.14', family: 4 }];
});

function request(url, options, callback) {
  network.requests++;
  const req = new EventEmitter();
  req.setTimeout = () => req;
  req.destroy = (error) => req.emit('error', error);
  req.end = () => {
    if (!hosts.has(url.hostname)) {
      network.unexpected.push(url.hostname);
      queueMicrotask(() => req.emit('error', new Error('Unexpected outbound request')));
      return;
    }
    // Exercise the real checker's pinned lookup, without opening a socket.
    options.lookup(url.hostname, {}, (error, address, family) => {
      assert.ifError(error);
      assert.equal(address, '93.184.215.14');
      assert.equal(family, 4);
      queueMicrotask(() => callback({ statusCode: 200, destroy() {} }));
    });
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
  try {
    if (server) {
      const closed = new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    }
    assert.deepEqual(network.unexpected, [], 'All outbound work must use fixtures');
  } finally {
    mock.restoreAll();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

export function user() {
  const id = Number(db.prepare(`
    INSERT INTO users (name, email, password_hash, plan, email_verified, created_at)
    VALUES ('Limiter Test', ?, 'unused-test-hash', 'pro', 1, ?)
  `).run(`${randomBytes(8).toString('hex')}@example.test`, Date.now()).lastInsertRowid);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return { ...row, token: signToken(row) };
}

export function group(actor, slug, strategy = 'priority') {
  // Seed directly to avoid creation's background check contaminating counters.
  // All requests under test still use real auth, routes, services, and limiters.
  const now = Date.now();
  const id = Number(db.prepare(`
    INSERT INTO rotation_groups (user_id, name, slug, strategy, last_checked_at, created_at, updated_at)
    VALUES (?, 'Limiter group', ?, ?, ?, ?, ?)
  `).run(actor.id, slug, strategy, now, now, now).lastInsertRowid);
  for (let i = 0; i < 2; i++) {
    const hostname = `${slug}-${i}.example.test`;
    hosts.add(hostname);
    db.prepare(`
      INSERT INTO rotation_targets
        (group_id, url, label, priority, health, http_status, last_checked_at, created_at, updated_at)
      VALUES (?, ?, 'Limiter target', ?, 'healthy', 200, ?, ?, ?)
    `).run(id, `https://${hostname}/`, i + 1, now, now, now);
  }
  return { id, slug };
}

export async function api(method, pathname, { actor, cookie = false } = {}) {
  const response = await fetch(`${origin}/api${pathname}`, {
    method,
    headers: {
      'x-requested-with': 'pdfgenius',
      ...(actor ? cookie
        ? { cookie: `${COOKIE_NAME}=${actor.token}` }
        : { authorization: `Bearer ${actor.token}` } : {}),
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
  return { status: response.status, body: await response.json(), headers: response.headers };
}
