import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';

// Separate test process: real limiter stores and the default one-hop setting.
const dataDir = mkdtempSync(path.join(tmpdir(), 'pdf-genius-proxy-limits-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  TEST_RATE_LIMITS: '1',
  DATA_DIR: dataDir,
  JWT_SECRET: randomBytes(48).toString('hex'),
  MAIL_TRANSPORT: 'memory',
  DOMAIN_MONITOR: 'false',
});
delete process.env.TRUST_PROXY;

export const { config } = await import('../../src/legacy/src/config.js');
export const { db } = await import('../../src/legacy/src/db.js');
const { createApp } = await import('../../src/legacy/src/app.js');
const servers = [];
export const unexpectedNetwork = [];

function blockNetwork(destination) {
  unexpectedNetwork.push(destination);
  throw new Error(`Unexpected outbound work: ${destination}`);
}
mock.method(dns, 'lookup', (host) => blockNetwork(host));
mock.method(https, 'request', () => blockNetwork('HTTPS'));
const nativeRequest = http.request;
mock.method(http, 'request', (options, ...args) => {
  if (options.hostname !== '127.0.0.1') return blockNetwork(options.hostname);
  return nativeRequest(options, ...args);
});

async function listen(server) {
  servers.push(server);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

export async function startFixture(trustProxy = config.trustProxy, proxyAddress = '127.0.0.1') {
  const original = config.trustProxy;
  let app;
  try {
    config.trustProxy = trustProxy;
    app = createApp();
  } finally {
    config.trustProxy = original;
  }
  return startProxyFixture(app, proxyAddress);
}

// Also supports a minimal middleware harness without mounting public routes.
export async function startProxyFixture(app, proxyAddress = '127.0.0.1') {
  const apiPort = await listen(http.createServer(app));
  const proxyPort = await listen(http.createServer((req, res) => {
    // Model a single ingress hop that APPENDS the actual socket peer.
    // Any visitor-supplied entries stay to the left of that verified address.
    const forwarded = [req.headers['x-forwarded-for'], req.socket.remoteAddress]
      .filter(Boolean).join(', ');
    const upstream = http.request({
      hostname: '127.0.0.1',
      port: apiPort,
      localAddress: proxyAddress,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, 'x-forwarded-for': forwarded },
    }, (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on('error', (error) => res.destroy(error));
    req.pipe(upstream);
  }));
  return { app, apiPort, proxyPort };
}

export function resolveLink(port, clientAddress, slug, headers = {}) {
  return requestLocal(port, clientAddress, `/api/r/${slug}`, { headers });
}

export function requestLocal(port, clientAddress, requestPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      hostname: '127.0.0.1', port, localAddress: clientAddress,
      path: requestPath, method,
      headers: {
        ...(payload === undefined ? {} : {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        }),
        ...headers,
      },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error('Local fixture request timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

export function seedLinks(prefix = 'proxy') {
  const now = Date.now();
  const owner = db.prepare(`
    INSERT INTO users (name, email, password_hash, plan, email_verified, created_at)
    VALUES ('Proxy fixture', ?, 'unused', 'pro', 1, ?)
  `).run(`${prefix}@example.test`, now).lastInsertRowid;
  return [`${prefix}-one`, `${prefix}-two`].map((slug) => {
    const id = db.prepare(`
      INSERT INTO rotation_groups (user_id, name, slug, strategy, last_checked_at, created_at, updated_at)
      VALUES (?, 'Proxy fixture', ?, 'round_robin', ?, ?, ?)
    `).run(owner, slug, now, now, now).lastInsertRowid;
    for (let i = 0; i < 2; i++) {
      db.prepare(`
        INSERT INTO rotation_targets
          (group_id, url, label, priority, health, http_status, last_checked_at, created_at, updated_at)
        VALUES (?, ?, 'Proxy target', ?, 'healthy', 200, ?, ?, ?)
      `).run(id, `https://${slug}-${i}.example.test/`, i + 1, now, now, now);
    }
    return slug;
  });
}

export function snapshot() {
  return {
    groups: db.prepare('SELECT * FROM rotation_groups ORDER BY id').all(),
    checks: db.prepare('SELECT * FROM rotation_checks ORDER BY id').all(),
    unexpectedNetwork: [...unexpectedNetwork],
  };
}

export async function cleanup() {
  try {
    await Promise.all(servers.map((server) => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    })));
    assert.deepEqual(unexpectedNetwork, [], 'No external traffic is allowed');
  } finally {
    mock.restoreAll();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}
