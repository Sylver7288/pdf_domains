import { before, after, beforeEach, afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import {
  api, assertNetworkFixtures, createGroup, db, groupBody, publicHost, reset, startApi, stopApi, user,
} from './helpers/failover.js';

const {
  buildDnsQueryPacket,
  checkGroupIndonesia,
  checkHostIndonesia,
  checkIndonesiaBulk,
  detectParkedDns,
  inspectIndonesianDnsPacket,
  parseBulkDomains,
  queryKomdigiTrustPositif,
  validateProxyInput,
} = await import('../src/legacy/src/services/indonesiaCheck.js');

const { PUBLIC_RESOLVER_CSP } = await import('../src/legacy/src/middleware/security.js');

before(startApi);
after(stopApi);
beforeEach(async () => {
  await reset();
  // Prevent any real UDP DNS packets during route tests.
  mock.method(dgram, 'createSocket', () => {
    const sock = new EventEmitter();
    sock.send = (_pkt, _port, _addr, cb) => cb?.(new Error('disabled in test'));
    sock.close = () => {};
    return sock;
  });
});
afterEach(async () => {
  await assertNetworkFixtures();
});

function jsonRes(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (k) => headers[String(k).toLowerCase()] ?? null,
      getSetCookie: () => headers['set-cookie'] ? [headers['set-cookie']] : [],
    },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  };
}

function buildDnsResponsePacket(txId, { ip = null, cnameText = '' } = {}) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(txId & 0xffff, 0);
  header.writeUInt16BE(0x8180, 2); // QR=1, RD=1, RA=1
  header.writeUInt16BE(1, 4);      // QDCOUNT=1
  header.writeUInt16BE(ip || cnameText ? 1 : 0, 6); // ANCOUNT

  const question = Buffer.concat([
    Buffer.from([7]), Buffer.from('example'),
    Buffer.from([3]), Buffer.from('com'),
    Buffer.from([0]),
    Buffer.from([0, 1, 0, 1]),
  ]);

  const parts = [header, question];
  if (ip) {
    const octets = ip.split('.').map(Number);
    const answer = Buffer.alloc(16);
    answer.writeUInt16BE(0xc00c, 0); // name pointer to offset 12
    answer.writeUInt16BE(1, 2);      // TYPE=A
    answer.writeUInt16BE(1, 4);      // CLASS=IN
    answer.writeUInt32BE(60, 6);     // TTL
    answer.writeUInt16BE(4, 10);     // RDLENGTH
    answer[12] = octets[0];
    answer[13] = octets[1];
    answer[14] = octets[2];
    answer[15] = octets[3];
    parts.push(answer);
  } else if (cnameText) {
    const labels = cnameText.split('.');
    const rdata = Buffer.concat([
      ...labels.flatMap((l) => [Buffer.from([l.length]), Buffer.from(l, 'ascii')]),
      Buffer.from([0]),
    ]);
    const answerHead = Buffer.alloc(12);
    answerHead.writeUInt16BE(0xc00c, 0);
    answerHead.writeUInt16BE(5, 2); // TYPE=CNAME
    answerHead.writeUInt16BE(1, 4); // CLASS=IN
    answerHead.writeUInt32BE(60, 6);
    answerHead.writeUInt16BE(rdata.length, 10);
    parts.push(answerHead, rdata);
  }
  return Buffer.concat(parts);
}

test('parseBulkDomains normalizes URLs, deduplicates, drops IPs and internal hosts', () => {
  const parsed = parseBulkDomains(`
    https://www.Example.COM/path?x=1
    example.com,
    http://mirror-1.site.org:8443/landing
    127.0.0.1
    192.168.1.5
    localhost
    intranet.local
    not-a-domain
  `);
  assert.deepEqual(parsed, ['example.com', 'mirror-1.site.org']);
});

test('validateProxyInput enforces http:// scheme, port, and blocks private/internal hosts', () => {
  assert.equal(validateProxyInput('').ok, true);
  assert.equal(validateProxyInput('http://user:pass@8.8.8.8:8080').ok, true);
  assert.equal(validateProxyInput('1.1.1.1:3128').ok, true);
  assert.equal(validateProxyInput('socks5://8.8.8.8:1080').ok, false);
  assert.equal(validateProxyInput('8.8.8.8').ok, false);
  assert.equal(validateProxyInput('http://203.0.113.10:8080').ok, false);
  assert.equal(validateProxyInput('http://127.0.0.1:8080').ok, false);
  assert.equal(validateProxyInput('http://10.0.0.5:3128').ok, false);
  assert.equal(validateProxyInput('http://localhost:3128').ok, false);
});

test('DNS packet builder and Indonesian filter inspector detect sinkholes and markers', () => {
  const pkt = buildDnsQueryPacket('example.com', 0x1234);
  assert.ok(Buffer.isBuffer(pkt));
  assert.equal(pkt.readUInt16BE(0), 0x1234);
  assert.equal(pkt.readUInt16BE(4), 1);

  const sinkhole = buildDnsResponsePacket(0x1234, { ip: '36.86.63.185' });
  const sinkParsed = inspectIndonesianDnsPacket(sinkhole, 0x1234);
  assert.equal(sinkParsed.answered, true);
  assert.equal(sinkParsed.blocked, true);

  const markerPkt = buildDnsResponsePacket(0x1234, { cnameText: 'internetpositif.id' });
  const markerParsed = inspectIndonesianDnsPacket(markerPkt, 0x1234);
  assert.equal(markerParsed.answered, true);
  assert.equal(markerParsed.blocked, true);

  const cleanPkt = buildDnsResponsePacket(0x1234, { ip: '93.184.216.34' });
  const cleanParsed = inspectIndonesianDnsPacket(cleanPkt, 0x1234);
  assert.equal(cleanParsed.answered, true);
  assert.equal(cleanParsed.blocked, false);

  const wrongTx = inspectIndonesianDnsPacket(cleanPkt, 0x9999);
  assert.equal(wrongTx.answered, false);

  // REFUSED (RCODE=5, RA=0) from TrustPositif outside Indonesia must NOT count as answered/clean
  const refusedPkt = Buffer.from(cleanPkt);
  refusedPkt.writeUInt16BE(0x8105, 2); // QR=1, RD=1, RA=0, RCODE=5 (REFUSED)
  refusedPkt.writeUInt16BE(0, 6);      // ANCOUNT=0
  const refusedParsed = inspectIndonesianDnsPacket(refusedPkt, 0x1234);
  assert.equal(refusedParsed.answered, false);
  assert.equal(refusedParsed.refused, true);
  assert.equal(refusedParsed.blocked, false);

  // Recursive NXDOMAIN (RCODE=3, RA=1) is marked nxdomain=true so bulk check can compare against global DNS
  const nxdPkt = Buffer.from(cleanPkt);
  nxdPkt.writeUInt16BE(0x8183, 2); // QR=1, RD=1, RA=1, RCODE=3 (NXDOMAIN)
  nxdPkt.writeUInt16BE(0, 6);      // ANCOUNT=0
  const nxdParsed = inspectIndonesianDnsPacket(nxdPkt, 0x1234);
  assert.equal(nxdParsed.answered, true);
  assert.equal(nxdParsed.nxdomain, true);
});

test('detectParkedDns identifies expired registrar CNAMEs and sinkhole IPs', () => {
  assert.equal(detectParkedDns(['exp.gname.net'], []), 'exp.gname.net');
  assert.equal(detectParkedDns(['redirect.sedoparking.com'], []), 'redirect.sedoparking.com');
  assert.equal(detectParkedDns([], ['172.65.211.209']), 'sinkhole IP 172.65.211.209');
  assert.equal(detectParkedDns(['cdn.cloudflare.net'], ['93.184.216.34']), null);
});

test('checkHostIndonesia requires >=2 failed ID nodes to mark available=false', async () => {
  // 2 ID nodes respond and both fail -> available: false
  const bothFailFetch = async (url) => {
    if (url.includes('/check-http')) {
      return jsonRes({
        request_id: 'req-fail',
        nodes: { 'id1.node.check-host.net': ['id'], 'id2.node.check-host.net': ['id'], 'us1.node.check-host.net': ['us'] },
      });
    }
    return jsonRes({
      'id1.node.check-host.net': [[0, 0.4, 'Connection timed out', null]],
      'id2.node.check-host.net': [[0, 0.35, 'Connection reset', null]],
    });
  };
  const failed = await checkHostIndonesia('https://blocked.example', { fetchImpl: bothFailFetch, pollIntervalMs: 0, maxPolls: 1 });
  assert.equal(failed.available, false);
  assert.equal(failed.idNodesResponded, 2);
  assert.equal(failed.idNodesUp, 0);

  // 1 ID node responds and fails -> inconclusive (null)
  const oneFailFetch = async (url) => {
    if (url.includes('/check-http')) {
      return jsonRes({ request_id: 'req-one', nodes: { 'id1.node.check-host.net': ['id'] } });
    }
    return jsonRes({ 'id1.node.check-host.net': [[0, 0.5, 'Timeout', null]] });
  };
  const oneFail = await checkHostIndonesia('https://maybe.example', { fetchImpl: oneFailFetch, pollIntervalMs: 0, maxPolls: 1 });
  assert.equal(oneFail.available, null);
  assert.equal(oneFail.idNodesResponded, 1);

  // 1 ID node up -> available: true
  const oneUpFetch = async (url) => {
    if (url.includes('/check-http')) {
      return jsonRes({ request_id: 'req-up', nodes: { 'id1.node.check-host.net': ['id'], 'id2.node.check-host.net': ['id'] } });
    }
    return jsonRes({
      'id1.node.check-host.net': [[1, 0.12, 'OK', '200']],
      'id2.node.check-host.net': [[0, 0.3, 'Timeout', null]],
    });
  };
  const oneUp = await checkHostIndonesia('https://ok.example', { fetchImpl: oneUpFetch, pollIntervalMs: 0, maxPolls: 1 });
  assert.equal(oneUp.available, true);
  assert.equal(oneUp.idNodesUp, 1);
  assert.equal(oneUp.idNodesResponded, 2);
});

test('queryKomdigiTrustPositif parses TrustPositif response and skips CAPTCHA challenges honestly', async () => {
  const challengeRes = await queryKomdigiTrustPositif(['example.com'], {
    fetchImpl: async () => jsonRes('<html><div>cf-challenge turnstile</div></html>'),
  });
  assert.equal(challengeRes.reachable, false);
  assert.equal(challengeRes.challenged, true);

  const okRes = await queryKomdigiTrustPositif(['blocked.id', 'clean.id'], {
    fetchImpl: async (url) => {
      if (url.endsWith('/welcome')) {
        return jsonRes('<form><input name="csrf_token" value="tok123"></form>', 200, { 'set-cookie': 'ci_session=abc; Path=/' });
      }
      return jsonRes({ values: [{ Domain: 'blocked.id', Status: 'Ada' }, { Domain: 'clean.id', Status: 'Tidak Ada' }] });
    },
  });
  assert.equal(okRes.reachable, true);
  assert.equal(okRes.results['blocked.id'], 'blocked');
  assert.equal(okRes.results['clean.id'], 'clean');

  // Dedicated Indonesia relay takes priority when configured
  let sawToken = '';
  const relayRes = await queryKomdigiTrustPositif(['gold8881.icu', 'clean.id'], {
    relayUrl: 'http://id-relay.example.test:8787',
    relayToken: 'secret-relay-token',
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'http://id-relay.example.test:8787/check');
      sawToken = opts?.headers?.['x-relay-token'] || '';
      return jsonRes({
        reachable: true,
        challenged: false,
        results: { 'gold8881.icu': 'blocked', 'clean.id': 'clean' },
      });
    },
  });
  assert.equal(sawToken, 'secret-relay-token');
  assert.equal(relayRes.reachable, true);
  assert.equal(relayRes.source, 'Jakarta Relay → Komdigi TrustPositif');
  assert.equal(relayRes.results['gold8881.icu'], 'blocked');
  assert.equal(relayRes.results['clean.id'], 'clean');
});

test('checkIndonesiaBulk scopes group matches to caller and handles unreachable sources gracefully', async () => {
  const owner = user({ plan: 'pro' });
  const other = user({ plan: 'pro' });
  await createGroup(owner, {
    ...groupBody('owner-grp'),
    name: 'Group owner-grp',
    monitoringCountries: ['ID'],
    targets: [
      { url: publicHost('blocked-owner.example'), label: 'Primary', priority: 1, enabled: true },
      { url: publicHost('backup-owner.example'), label: 'Backup', priority: 2, enabled: true },
    ],
  });
  await createGroup(other, {
    ...groupBody('other-grp'),
    name: 'Group other-grp',
    monitoringCountries: ['ID'],
    targets: [
      { url: publicHost('secret-other.example'), label: 'Other', priority: 1, enabled: true },
      { url: publicHost('backup-other.example'), label: 'Other2', priority: 2, enabled: true },
    ],
  });

  const report = await checkIndonesiaBulk({
    userId: owner.id,
    domains: 'blocked-owner.example\nsecret-other.example\nclean.example\nexpired.example',
    fetchImpl: async (url) => {
      if (url.includes('trustpositif')) {
        if (url.endsWith('/welcome')) return jsonRes('<input name="csrf_token" value="t1">');
        return jsonRes({
          values: [
            { Domain: 'blocked-owner.example', Status: 'Ada' },
            { Domain: 'clean.example', Status: 'Tidak Ada' },
          ],
        });
      }
      if (url.includes('name=expired.example')) {
        return jsonRes({ Status: 0, Answer: [{ type: 5, data: 'exp.gname.net.' }] });
      }
      return jsonRes({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] });
    },
    dnsResolvers: [],
  });

  const byDom = Object.fromEntries(report.results.map((r) => [r.domain, r]));
  assert.equal(byDom['blocked-owner.example'].status, 'blocked');
  assert.deepEqual(byDom['blocked-owner.example'].matchedGroups, ['Group owner-grp']);
  // Must never leak another user's group names!
  assert.deepEqual(byDom['secret-other.example'].matchedGroups, []);
  assert.equal(byDom['clean.example'].status, 'clean');
  assert.equal(byDom['expired.example'].status, 'down');
});

test('regional check routes enforce Pro access, hold caller targets only, and check group ID nodes without mutating health', async () => {
  const freeUser = user({ plan: 'free' });
  const proUser = user({ plan: 'pro' });
  const otherUser = user({ plan: 'pro' });

  const denied = await api('POST', '/regional-checks/indonesia/bulk', {
    actor: freeUser,
    body: { domains: 'example.com' },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'FAILOVER_PRO_REQUIRED');

  const g1 = await createGroup(proUser, {
    ...groupBody('pro-group'),
    name: 'Group pro-group',
    monitoringCountries: ['ID'],
    targets: [
      { url: publicHost('primary-id.example'), label: 'Primary', priority: 1, enabled: true },
      { url: publicHost('backup-id.example'), label: 'Backup', priority: 2, enabled: true },
    ],
  });
  const g2 = await createGroup(otherUser, {
    ...groupBody('other-group'),
    name: 'Group other-group',
    monitoringCountries: ['ID'],
    targets: [
      { url: publicHost('primary-id.example'), label: 'Other Primary', priority: 1, enabled: true },
      { url: publicHost('other-backup.example'), label: 'Other Backup', priority: 2, enabled: true },
    ],
  });

  const now = Date.now();
  db.prepare("UPDATE rotation_targets SET health = 'healthy', last_checked_at = ? WHERE group_id IN (?, ?)").run(now, g1.group.id, g2.group.id);
  db.prepare('UPDATE rotation_groups SET last_checked_at = ?, active_target_id = ? WHERE id = ?').run(now, g1.targets[0].id, g1.group.id);

  // Mark primary-id.example blocked as proUser -> holds only proUser's target, rotates to backup
  const markRes = await api('POST', '/regional-checks/indonesia/mark-blocked', {
    actor: proUser,
    body: { domains: ['primary-id.example'], reason: 'Komdigi blocked' },
  });
  assert.equal(markRes.status, 200);
  assert.equal(markRes.body.updatedTargets, 1);
  assert.equal(markRes.body.affectedGroupCount, 1);

  const proTarget = db.prepare('SELECT telegram_unavailable FROM rotation_targets WHERE id = ?').get(g1.targets[0].id);
  const otherTarget = db.prepare('SELECT telegram_unavailable FROM rotation_targets WHERE id = ?').get(g2.targets[0].id);
  assert.equal(proTarget.telegram_unavailable, 1);
  assert.equal(otherTarget.telegram_unavailable, 0);

  const refreshedGroup = db.prepare('SELECT active_target_id FROM rotation_groups WHERE id = ?').get(g1.group.id);
  assert.equal(refreshedGroup.active_target_id, g1.targets[1].id);

  // Non-owner cannot run group Indonesia probe
  const forbiddenGroup = await api('POST', `/regional-checks/indonesia/group/${g1.group.id}`, { actor: otherUser });
  assert.equal(forbiddenGroup.status, 404);

  // checkGroupIndonesia does not overwrite server health
  const groupProbe = await checkGroupIndonesia(g1.group.id, proUser.id, {
    fetchImpl: async (url) => {
      if (url.includes('/check-http')) {
        return jsonRes({ request_id: 'req-g', nodes: { 'id1.node.check-host.net': ['id'], 'id2.node.check-host.net': ['id'] } });
      }
      return jsonRes({
        'id1.node.check-host.net': [[0, 0.2, 'Timeout', null]],
        'id2.node.check-host.net': [[0, 0.2, 'Timeout', null]],
      });
    },
  });
  assert.equal(groupProbe.ok, true);
  assert.equal(groupProbe.results[0].regionalStatus, 'likely_blocked');
  const dbHealthAfter = db.prepare('SELECT health FROM rotation_targets WHERE id = ?').get(g1.targets[0].id);
  assert.equal(dbHealthAfter.health, 'healthy');
});

test('GET /api/r/:slug/candidates is fail-closed, preserves cursor, and PUBLIC_RESOLVER_CSP allows http/https probes', async () => {
  const owner = user({ plan: 'pro' });
  const detail = await createGroup(owner, {
    ...groupBody('cand-slug'),
    name: 'Group cand-slug',
    strategy: 'round_robin',
    monitoringCountries: ['ID'],
    targets: [
      { url: publicHost('m1.example'), label: 'M1', priority: 1, enabled: true },
      { url: publicHost('m2.example'), label: 'M2', priority: 2, enabled: true },
    ],
  });

  // Unchecked / stale group fails closed
  db.prepare('UPDATE rotation_groups SET last_checked_at = NULL WHERE id = ?').run(detail.group.id);
  const unchecked = await api('GET', '/r/cand-slug/candidates');
  assert.equal(unchecked.status, 404);

  const now = Date.now();
  db.prepare("UPDATE rotation_targets SET health = 'healthy', last_checked_at = ? WHERE group_id = ?").run(now, detail.group.id);
  db.prepare('UPDATE rotation_groups SET last_checked_at = ?, cursor = 1 WHERE id = ?').run(now, detail.group.id);

  // Returns rotated order starting at cursor=1 without mutating cursor
  const cand1 = await api('GET', '/r/cand-slug/candidates');
  assert.equal(cand1.status, 200);
  assert.equal(cand1.body.groupName, 'Group cand-slug');
  assert.equal(cand1.body.strategy, 'round_robin');
  assert.deepEqual(cand1.body.candidates, [
    { url: 'https://m2.example/', baseUrl: 'https://m2.example/', label: 'M2' },
    { url: 'https://m1.example/', baseUrl: 'https://m1.example/', label: 'M1' },
  ]);
  const cursorAfter = db.prepare('SELECT cursor FROM rotation_groups WHERE id = ?').get(detail.group.id).cursor;
  assert.equal(cursorAfter, 1);

  // Scoped CSP helper includes http: https: in connect-src and img-src
  assert.match(PUBLIC_RESOLVER_CSP, /connect-src [^;]*http: https:/);
  assert.match(PUBLIC_RESOLVER_CSP, /img-src [^;]*http: https:/);
});

test('GET /api/regional-checks/indonesia/my-domains returns only caller domains across failover, entry domains, and domain monitor', async () => {
  const owner = user({ plan: 'pro' });
  const other = user({ plan: 'pro' });
  await createGroup(owner, {
    ...groupBody('my-doms'),
    entryDomain: 'go.owner-entry.example',
    targets: [
      { url: publicHost('a-owner.example'), label: 'A', priority: 1, enabled: true },
      { url: publicHost('b-owner.example'), label: 'B', priority: 2, enabled: true },
    ],
  });
  await createGroup(other, {
    ...groupBody('other-doms'),
    entryDomain: 'go.other-entry.example',
    targets: [
      { url: publicHost('secret-other.example'), label: 'S', priority: 1, enabled: true },
      { url: publicHost('secret-other-2.example'), label: 'S2', priority: 2, enabled: true },
    ],
  });
  const now = Date.now();
  db.prepare('INSERT INTO domains (user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(owner.id, 'monitored-owner.example', now, now);
  db.prepare('INSERT INTO domains (user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(other.id, 'monitored-other.example', now, now);

  const res = await api('GET', '/regional-checks/indonesia/my-domains', { actor: owner });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.failoverDomains.sort(), ['a-owner.example', 'b-owner.example', 'go.owner-entry.example']);
  assert.deepEqual(res.body.monitorDomains, ['monitored-owner.example']);
  assert.deepEqual(res.body.allDomains.sort(), ['a-owner.example', 'b-owner.example', 'go.owner-entry.example', 'monitored-owner.example']);
});

test('checkIndonesiaBulk returns inconclusive (not false Clean) when only check-host.net ID datacenter node responds', async () => {
  const owner = user({ plan: 'pro' });
  const report = await checkIndonesiaBulk({
    userId: owner.id,
    domains: 'gold8881.icu',
    useCheckHost: true,
    dnsResolvers: [],
    fetchImpl: async (url) => {
      if (url.includes('trustpositif')) throw new Error('geo blocked');
      if (url.includes('/check-http')) {
        return jsonRes({ request_id: 'req-dc', nodes: { 'id1.node.check-host.net': ['id'] } });
      }
      if (url.includes('/check-result/')) {
        return jsonRes({ 'id1.node.check-host.net': [[1, 0.2, 'OK', '200']] });
      }
      return jsonRes({ Status: 0, Answer: [{ type: 1, data: '45.194.53.26' }] });
    },
  });
  assert.equal(report.regionalOk, false);
  assert.equal(report.results[0].status, 'inconclusive');
  assert.match(report.results[0].reason, /datacenter node/i);
});
