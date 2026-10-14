import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  cleanup, config, resolveLink, seedLinks, snapshot, startFixture, unexpectedNetwork,
} from './helpers/proxy-rate-limits.js';

let links;
before(() => { links = seedLinks(); });
after(cleanup);

function assertQuota(result, remaining) {
  assert.equal(result.headers['ratelimit-policy'], '300;w=60');
  assert.match(result.headers.ratelimit, new RegExp(`^limit=300, remaining=${remaining}, reset=\\d+$`));
  const reset = Number(result.headers.ratelimit.match(/reset=(\d+)/)[1]);
  assert.ok(reset > 0 && reset <= 60);
}

function assertAllowed(result, slug, remaining) {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(result.body.destinationUrl.startsWith(`https://${slug}-`));
  assertQuota(result, remaining);
}

function assertLimited(result) {
  assert.equal(result.status, 429, JSON.stringify(result.body));
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error.code, 'RATE_LIMITED');
  assert.equal(typeof result.body.error.message, 'string');
  assertQuota(result, 0);
  const retry = Number(result.headers['retry-after']);
  assert.ok(retry > 0 && retry <= 60);
}

test('default single-hop proxy gives two socket clients independent 300/IP quotas across slugs', { timeout: 20000 }, async () => {
  assert.equal(config.trustProxy, 1, 'Exercise the actual default, not a test override');
  const { app, proxyPort } = await startFixture();
  assert.equal(app.get('trust proxy'), 1, 'createApp must apply the configured hop count');
  const trust = app.get('trust proxy fn');
  assert.equal(trust('127.0.0.1', 0), true);
  assert.equal(trust('127.0.0.2', 1), false, 'Only the nearest hop is trusted');
  const clients = ['127.0.0.2', '127.0.0.3'];

  for (let i = 0; i < 300; i++) {
    const slug = links[i % links.length];
    for (const client of clients) {
      assertAllowed(await resolveLink(proxyPort, client, slug), slug, 299 - i);
    }
  }
  const exhausted = snapshot();
  for (const client of clients) {
    for (const [i, slug] of links.entries()) {
      assertLimited(await resolveLink(proxyPort, client, slug, {
        // Changing earlier XFF entries, Forwarded, and X-Real-IP must not reset quota.
        'x-forwarded-for': `198.51.100.${i + 1}, 203.0.113.${i + 1}`,
        forwarded: `for=192.0.2.${i + 1}`,
        'x-real-ip': `192.0.2.${i + 10}`,
      }));
    }
  }
  assert.deepEqual(snapshot(), exhausted, 'Blocked clients must not advance either slug or write history');
  assert.deepEqual(unexpectedNetwork, []);
});

test('address-restricted trust accepts the named proxy but ignores forwarded headers from an untrusted peer', { timeout: 20000 }, async () => {
  // Test-only topology: 127.0.0.1 is ingress; 127.0.0.4 is an untrusted peer.
  // Numeric hop trust assumes ingress-only reachability; it does not enforce that itself.
  const trusted = await startFixture('127.0.0.1/32');
  const untrusted = await startFixture('127.0.0.1/32', '127.0.0.4');
  for (const { app } of [trusted, untrusted]) {
    assert.equal(app.get('trust proxy'), '127.0.0.1/32');
    const trust = app.get('trust proxy fn');
    assert.equal(trust('127.0.0.1', 0), true);
    assert.equal(trust('127.0.0.4', 0), false);
  }

  for (let i = 0; i < 300; i++) {
    const slug = links[i % links.length];
    assertAllowed(await resolveLink(trusted.proxyPort, '127.0.0.5', slug), slug, 299 - i);
    // Neither changing client sockets nor spoofing headers behind the untrusted
    // relay can evade the quota belonging to its actual backend socket address.
    assertAllowed(await resolveLink(untrusted.proxyPort, i % 2 ? '127.0.0.6' : '127.0.0.7', slug, {
      'x-forwarded-for': `198.51.100.${i % 250 + 1}`,
    }), slug, 299 - i);
  }
  const exhausted = snapshot();
  for (const slug of links) {
    assertLimited(await resolveLink(trusted.proxyPort, '127.0.0.5', slug));
    assertLimited(await resolveLink(untrusted.proxyPort, '127.0.0.8', slug, {
      'x-forwarded-for': '203.0.113.254', forwarded: 'for=192.0.2.254',
      'x-real-ip': '192.0.2.253',
    }));
    // Direct traffic from that same untrusted peer is the same quota too.
    assertLimited(await resolveLink(untrusted.apiPort, '127.0.0.4', slug, {
      'x-forwarded-for': '203.0.113.253',
    }));
  }
  assert.deepEqual(snapshot(), exhausted);
  assert.equal(config.trustProxy, 1, 'Test-only overrides must be restored');
});
