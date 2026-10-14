// Boots the real Express app against a temporary data directory, with local mock servers standing in
// for Gemini and Razorpay. Environment variables are set BEFORE the app is imported.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const secrets = {
  razorpayKeyId: 'rzp_test_abc123',
  razorpayKeySecret: 'test_secret_key_value_1234',
  webhookSecret: 'whsec_test_value_5678',
  geminiKey: 'test-gemini-key-do-not-leak',
  adminEmail: 'admin@example.test',
  adminPassword: 'AdminPass12345',
};

export const geminiMock = {
  calls: [],
  mode: 'ok', // ok | error | blocked | empty | busy
  reset() {
    this.calls = [];
    this.mode = 'ok';
  },
};

export const razorpayMock = {
  orders: [],
  payments: {}, // payment id -> { order_id, amount, status }, used to answer GET /payments/:id
  badAuth: 0,
  fail: false,
  reset() {
    this.orders = [];
    this.payments = {};
    this.badAuth = 0;
    this.fail = false;
  },
};

// Registry (RDAP) stand-in. `domains` maps a registered domain to { expiresOn, registrar, statuses }.
export const rdapMock = {
  domains: {},
  calls: [],
  userAgents: [],
  fail: false,
  reset() {
    this.domains = {};
    this.calls = [];
    this.userAgents = [];
    this.fail = false;
  },
};

// Telegram stand-in. Tokens listed in `validTokens` pass getMe; every sent message is kept.
export const telegramMock = {
  validTokens: new Set(),
  messages: [],
  fail: false,
  reset() {
    this.validTokens = new Set();
    this.messages = [];
    this.fail = false;
  },
};

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

const geminiServer = http.createServer(async (req, res) => {
  const body = JSON.parse((await readBody(req)) || '{}');
  geminiMock.calls.push({ url: req.url, headers: req.headers, body });
  const send = (status, json) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  };
  if (geminiMock.mode === 'error') return send(500, { error: { message: 'boom internal detail' } });
  if (geminiMock.mode === 'busy') return send(429, { error: { message: 'quota' } });
  if (geminiMock.mode === 'blocked') return send(200, { promptFeedback: { blockReason: 'SAFETY' } });
  if (geminiMock.mode === 'empty') return send(200, { candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] });
  const wantsJson = body.generationConfig?.responseMimeType === 'application/json';
  const lastUser = body.contents?.at(-1)?.parts?.[0]?.text || '';
  const text = wantsJson
    ? JSON.stringify({ points: [{ point: 'First key point.', page: 1 }, { point: 'Second key point.', page: 2 }, { point: 'Third key point.', page: null }] })
    : 'Mock answer for: ' + lastUser.slice(0, 60) + ' (p. 1)';
  send(200, { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 123 } });
});

const razorpayServer = http.createServer(async (req, res) => {
  const body = JSON.parse((await readBody(req)) || '{}');
  const expected = 'Basic ' + Buffer.from(secrets.razorpayKeyId + ':' + secrets.razorpayKeySecret).toString('base64');
  const send = (status, json) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  };
  if (req.headers.authorization !== expected) {
    razorpayMock.badAuth++;
    return send(401, { error: { description: 'Authentication failed' } });
  }
  if (razorpayMock.fail) return send(500, { error: { description: 'gateway down' } });
  if (req.method === 'POST' && req.url === '/orders') {
    const order = { id: 'order_TEST' + (razorpayMock.orders.length + 1) + crypto.randomBytes(3).toString('hex'), entity: 'order', amount: body.amount, currency: body.currency, receipt: body.receipt, notes: body.notes, status: 'created' };
    razorpayMock.orders.push(order);
    return send(200, order);
  }
  if (req.method === 'GET' && req.url.startsWith('/payments/')) {
    const id = decodeURIComponent(req.url.slice('/payments/'.length));
    const known = razorpayMock.payments[id];
    return known ? send(200, { id, entity: 'payment', currency: 'INR', ...known }) : send(404, { error: { description: 'not found' } });
  }
  send(404, { error: { description: 'not found' } });
});

let rdapPort = 0;
const rdapServer = http.createServer((req, res) => {
  const send = (status, json) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  };
  if (req.url === '/dns.json') {
    return send(200, { services: [[['com', 'net', 'org', 'test', 'id', 'uk'], ['http://127.0.0.1:' + rdapPort + '/rdap/']]] });
  }
  const m = /^\/(?:rdap|fallback)\/domain\/(.+)$/.exec(req.url);
  if (!m) return send(404, {});
  const name = decodeURIComponent(m[1]);
  rdapMock.calls.push(name);
  rdapMock.userAgents.push(req.headers['user-agent'] || '');
  if (rdapMock.fail) return send(503, {});
  const d = rdapMock.domains[name];
  if (!d) return send(404, { errorCode: 404 });
  send(200, {
    objectClassName: 'domain',
    ldhName: name,
    status: d.statuses || ['client transfer prohibited'],
    events: [{ eventAction: 'registration', eventDate: '2015-01-01T00:00:00Z' }, { eventAction: 'expiration', eventDate: d.expiresOn + 'T04:00:00Z' }],
    entities: [{ roles: ['registrar'], vcardArray: ['vcard', [['version', {}, 'text', '4.0'], ['fn', {}, 'text', d.registrar || 'Test Registrar LLC']]] }],
  });
});

const telegramServer = http.createServer(async (req, res) => {
  const body = JSON.parse((await readBody(req)) || '{}');
  const send = (status, json) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  };
  const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url);
  if (!m || !telegramMock.validTokens.has(m[1])) return send(401, { ok: false, description: 'Unauthorized' });
  if (telegramMock.fail) return send(400, { ok: false, description: 'Bad Request: chat not found' });
  if (m[2] === 'getMe') return send(200, { ok: true, result: { id: 1, is_bot: true, username: 'test_alert_bot' } });
  if (m[2] === 'sendMessage') {
    telegramMock.messages.push({ token: m[1], ...body });
    return send(200, { ok: true, result: { message_id: telegramMock.messages.length } });
  }
  send(404, { ok: false, description: 'Not Found' });
});

const geminiPort = await listen(geminiServer);
const razorpayPort = await listen(razorpayServer);
rdapPort = await listen(rdapServer);
const telegramPort = await listen(telegramServer);

export const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfgenius-api-'));

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATA_DIR: dataDir,
  JWT_SECRET: 'test-jwt-secret-that-is-long-enough-for-hs256-signing',
  ADMIN_EMAIL: secrets.adminEmail,
  ADMIN_PASSWORD: secrets.adminPassword,
  GEMINI_API_KEY: secrets.geminiKey,
  GEMINI_API_BASE: 'http://127.0.0.1:' + geminiPort + '/v1beta',
  GEMINI_MODEL: 'gemini-test-model',
  RAZORPAY_KEY_ID: secrets.razorpayKeyId,
  RAZORPAY_KEY_SECRET: secrets.razorpayKeySecret,
  RAZORPAY_WEBHOOK_SECRET: secrets.webhookSecret,
  RAZORPAY_API_BASE: 'http://127.0.0.1:' + razorpayPort,
  APP_URL: 'http://localhost:5000',
  RDAP_BOOTSTRAP_URL: 'http://127.0.0.1:' + rdapPort + '/dns.json',
  RDAP_FALLBACK_BASE: 'http://127.0.0.1:' + rdapPort + '/fallback',
  TELEGRAM_API_BASE: 'http://127.0.0.1:' + telegramPort,
  CLIENT_DIST: process.env.CLIENT_DIST || path.join(dataDir, 'no-client'),
});

const { createApp } = await import('../../src/app.js');
const { seedAdmin } = await import('../../src/services/auth.js');
export const { db } = await import('../../src/db.js');
export const { pdfPool } = await import('../../src/services/pdf/jobPool.js');
export const { updateSettings, getSettings } = await import('../../src/settings.js');

await seedAdmin();

const app = createApp();
const appServer = http.createServer(app);
const appPort = await listen(appServer);
export const baseUrl = 'http://127.0.0.1:' + appPort;

export async function shutdown() {
  appServer.close();
  geminiServer.close();
  razorpayServer.close();
  rdapServer.close();
  telegramServer.close();
  await pdfPool.close();
  db.close();
  await fs.rm(dataDir, { recursive: true, force: true });
}

// A minimal browser: keeps cookies between requests and sends the CSRF header.
export function makeClient() {
  const jar = {};
  async function request(method, url, { json, form, headers = {}, noCsrf = false, rawBody } = {}) {
    const h = { ...headers };
    if (!noCsrf) h['x-requested-with'] = 'pdfgenius';
    const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    if (cookie) h.cookie = cookie;
    let body;
    if (json !== undefined) {
      h['content-type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form) {
      body = form;
    } else if (rawBody !== undefined) {
      body = rawBody;
    }
    const res = await fetch(baseUrl + url, { method, headers: h, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      const name = pair.slice(0, idx);
      const value = pair.slice(idx + 1);
      if (!value || /max-age=0|expires=thu, 01 jan 1970/i.test(c)) delete jar[name];
      else jar[name] = value;
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  }
  return {
    jar,
    request,
    get: (url, o) => request('GET', url, o),
    post: (url, json, o = {}) => request('POST', url, { json, ...o }),
    put: (url, json, o = {}) => request('PUT', url, { json, ...o }),
    patch: (url, json, o = {}) => request('PATCH', url, { json, ...o }),
    del: (url, json, o = {}) => request('DELETE', url, { json, ...o }),
    upload: (url, files, fields = {}, fieldName = 'files') => {
      const form = new FormData();
      for (const f of files) form.append(fieldName, new Blob([f.bytes], { type: f.type || 'application/pdf' }), f.name);
      for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
      return request('POST', url, { form });
    },
  };
}

let counter = 0;
export async function signup(name = 'Test User', extra = {}) {
  const client = makeClient();
  const email = 'user' + ++counter + '-' + crypto.randomBytes(3).toString('hex') + '@example.test';
  const res = await client.post('/api/auth/register', { name, email, password: 'Passw0rdTest', ...extra });
  if (res.status !== 201) throw new Error('signup failed: ' + JSON.stringify(res.data));
  return { client, email, user: res.data.user, password: 'Passw0rdTest' };
}

export async function adminClient() {
  const client = makeClient();
  const res = await client.post('/api/auth/login', { email: secrets.adminEmail, password: secrets.adminPassword });
  if (res.status !== 200) throw new Error('admin login failed: ' + JSON.stringify(res.data));
  return client;
}

export const razorpaySignature = (orderId, paymentId, secret = secrets.razorpayKeySecret) =>
  crypto.createHmac('sha256', secret).update(orderId + '|' + paymentId).digest('hex');

export const webhookSignature = (raw, secret = secrets.webhookSecret) => crypto.createHmac('sha256', secret).update(raw).digest('hex');
