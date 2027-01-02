import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import http from 'node:http';
import { isIP } from 'node:net';
import { randomInt } from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { ApiError, badRequest } from '../lib/errors.js';
import { refreshGroupActiveTarget } from './telegramPageAutomation.js';

export const ID_DNS_RESOLVERS = [
  { ip: '103.155.26.28', name: 'TrustPositif DNS' },
  { ip: '180.131.144.144', name: 'Nawala ID DNS' },
];

const ID_NODE_PREFIXES = ['id', 'id1', 'id2', 'id3'];
const CHECK_HOST_BASE = 'https://check-host.net';
const TRUSTPOSITIF_PORTALS = [
  'https://trustpositif.komdigi.go.id',
  'https://trustpositif.kominfo.go.id',
];
const DOH_ENDPOINTS = [
  'https://1.1.1.1/dns-query',
  'https://8.8.8.8/resolve',
];

const ID_DNS_MARKERS = [
  ['trustpositif', 'Komdigi TrustPositif DNS filter'],
  ['aduankonten', 'Komdigi AduanKonten block redirect'],
  ['lamanlabuh', 'Komdigi LamanLabuh block page'],
  ['internetpositif', 'Internet Positif DNS filter'],
  ['mercusuar', 'Telkom IndiHome Internet Positif block'],
  ['uzone.id', 'Telkom IndiHome block page'],
  ['nawala', 'Nawala Indonesia DNS filter'],
  ['komdigi', 'Komdigi DNS block notice'],
  ['kominfo', 'Kominfo/Komdigi DNS block notice'],
  ['positif.id', 'Internet Positif DNS redirect'],
];

const ID_SINKHOLE_IPS = {
  '0.0.0.0': 'DNS blackhole (0.0.0.0)',
  '127.0.0.1': 'DNS sinkhole (127.0.0.1)',
  '36.86.63.185': 'Telkom Internet Positif block IP',
  '118.97.115.30': 'Telkom Internet Positif block IP',
  '180.131.144.144': 'Nawala block landing IP',
  '180.131.145.145': 'Nawala block landing IP',
  '103.155.26.28': 'TrustPositif block landing IP',
};

const PARKED_CNAME_MARKERS = [
  'exp.gname.net', 'gname-dns.com', 'cf-oss.gname.net',
  'sedoparking.com', 'bodis.com', 'parkingcrew.net',
  'parklogic.com', 'above.com', 'afternic.com',
  'hugedomains.com', 'undeveloped.com', 'ztomy.com',
];

const PARKED_SINKHOLE_IPS = new Set(['172.65.211.209']);

const BLOCK_BODY_MARKERS = [
  'internetpositif', 'internet positif', 'trustpositif', 'trust+positif',
  'aduankonten', 'lamanlabuh', 'mercusuar.uzone.id',
  'diblokir', 'pemblokiran', 'komdigi', 'kominfo', 'nawala',
  'laman ini diblokir', 'situs yang anda kunjungi',
];

const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const MAX_BULK_DOMAINS = 200;
const MAX_CHECK_HOST_BULK = 5;

function isPublicIpv4(address) {
  const parts = String(address).split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isPublicIpv6(address) {
  const value = String(address).toLowerCase().split('%')[0];
  if (value.startsWith('::ffff:') || value === '::' || value === '::1') return false;
  const first = Number.parseInt(value.split(':')[0] || '0', 16);
  return first >= 0x2000 && first <= 0x3fff &&
    first !== 0x2002 && !value.startsWith('2001:db8:');
}

export function isPublicIpRecord(record) {
  return record?.family === 4
    ? isPublicIpv4(record.address)
    : record?.family === 6
      ? isPublicIpv6(record.address)
      : false;
}

export function normalizeBareHost(raw) {
  let host = String(raw || '').trim().toLowerCase();
  if (!host) return '';
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  host = host.split(/[/?#\s]/)[0] || '';
  host = host.replace(/^[^@]*@/, '');
  host = host.replace(/:\d+$/, '');
  host = host.replace(/^www\./, '');
  host = host.replace(/\.+$/, '');
  return host;
}

export function parseBulkDomains(rawInput, maxDomains = MAX_BULK_DOMAINS) {
  const tokens = String(rawInput || '').split(/[\s,;]+/);
  const out = [];
  const seen = new Set();
  for (const token of tokens) {
    const host = normalizeBareHost(token);
    if (!host || host.length > 253 || isIP(host)) continue;
    if (host.endsWith('.local') || host.endsWith('.localhost') || host.endsWith('.internal')) continue;
    if (!HOSTNAME_RE.test(host) || /^\d+$/.test(host.split('.').at(-1))) continue;
    if (seen.has(host)) continue;
    seen.add(host);
    out.push(host);
    if (out.length >= maxDomains) break;
  }
  return out;
}

export function validateProxyInput(rawProxy) {
  const raw = String(rawProxy || '').trim();
  if (!raw) return { ok: true, proxy: '', parsed: null };

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  const withScheme = hasScheme ? raw : `http://${raw}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, error: `"${raw.slice(0, 80)}" is not a valid HTTP proxy URL. Use format http://user:pass@ip:port or ip:port.` };
  }
  if (url.protocol !== 'http:') {
    return {
      ok: false,
      error: `Only http:// proxies are supported right now (got ${url.protocol}//). Leave Proxy empty to check using TrustPositif, Indonesian DNS, or check-host.net ID nodes.`,
    };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const port = Number(url.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      error: `"${raw.slice(0, 80)}" has no proxy port (IP:PORT). Leave Proxy empty to check using server sources, or enter a working Indonesian HTTP proxy (e.g. http://user:pass@ip:port).`,
    };
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, error: 'Localhost and internal proxy addresses are not permitted.' };
  }
  if (isIP(host)) {
    const family = isIP(host);
    if (!isPublicIpRecord({ address: host, family })) {
      return { ok: false, error: 'Private or reserved internal IP addresses are not permitted as proxies.' };
    }
  }
  return {
    ok: true,
    proxy: url.toString(),
    parsed: {
      host,
      port,
      auth: url.username || url.password
        ? `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`
        : '',
    },
  };
}

export function detectParkedDns(cnames = [], ips = []) {
  for (const raw of cnames) {
    const cn = String(raw || '').toLowerCase().replace(/\.$/, '');
    if (!cn) continue;
    for (const marker of PARKED_CNAME_MARKERS) {
      if (cn.includes(marker)) return cn;
    }
    if (/(?:^|\.)exp(?:ire|ired)?\./i.test(cn)) return cn;
  }
  for (const ip of ips) {
    if (PARKED_SINKHOLE_IPS.has(String(ip))) return `sinkhole IP ${ip}`;
  }
  return null;
}

export function buildDnsQueryPacket(domain, txId = randomInt(1, 65534)) {
  const clean = String(domain || '').trim().replace(/\.$/, '');
  const labels = clean.split('.');
  if (!labels.length || labels.some((l) => !l.length || l.length > 63)) return null;

  const header = Buffer.alloc(12);
  header.writeUInt16BE(txId & 0xffff, 0);
  header.writeUInt16BE(0x0100, 2); // RD=1
  header.writeUInt16BE(1, 4);      // QDCOUNT=1

  const nameParts = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'ascii');
    nameParts.push(Buffer.from([buf.length]), buf);
  }
  nameParts.push(Buffer.from([0]));

  const footer = Buffer.alloc(4);
  footer.writeUInt16BE(1, 0); // QTYPE=A
  footer.writeUInt16BE(1, 2); // QCLASS=IN
  return Buffer.concat([header, ...nameParts, footer]);
}

function skipDnsName(buf, startOffset) {
  let offset = startOffset;
  let steps = 0;
  while (offset < buf.length && steps++ < 128) {
    const len = buf[offset];
    if (len === 0) return offset + 1;
    if ((len & 0xc0) === 0xc0) return offset + 2;
    offset += 1 + len;
  }
  return buf.length;
}

export function inspectIndonesianDnsPacket(pkt, expectedTxId = null) {
  const buf = Buffer.isBuffer(pkt) ? pkt : Buffer.from(pkt || []);
  if (buf.length < 12) return { answered: false, blocked: false, refused: false, nxdomain: false, marker: '' };

  const id = buf.readUInt16BE(0);
  const flags = buf.readUInt16BE(2);
  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);
  const rcode = flags & 0x000f;
  const ra = (flags & 0x0080) !== 0;

  if (expectedTxId !== null && id !== (expectedTxId & 0xffff)) {
    return { answered: false, blocked: false, refused: false, nxdomain: false, marker: '' };
  }
  if ((flags & 0x8000) === 0) {
    return { answered: false, blocked: false, refused: false, nxdomain: false, marker: '' };
  }

  // REFUSED (RCODE=5), SERVFAIL (RCODE=2), or recursion unavailable with no answers
  // means the resolver refused our server's IP (common outside Indonesia), NOT a clean verdict.
  if (rcode === 5 || rcode === 2 || (!ra && anCount === 0)) {
    return { answered: false, blocked: false, refused: true, nxdomain: false, marker: '' };
  }

  // Inspect printable text in payload (catches CNAME targets, SOA records, RFC-8914 EDE info)
  const printable = buf.subarray(12).toString('latin1').toLowerCase().replace(/[^a-z0-9._+-]+/g, '.');
  for (const [needle, desc] of ID_DNS_MARKERS) {
    if (printable.includes(needle)) {
      return { answered: true, blocked: true, refused: false, nxdomain: false, marker: desc };
    }
  }

  if (rcode === 3) {
    return { answered: true, blocked: false, refused: false, nxdomain: true, marker: '' };
  }

  let offset = 12;
  for (let q = 0; q < qdCount && offset < buf.length; q++) {
    offset = skipDnsName(buf, offset) + 4;
  }

  for (let a = 0; a < anCount && offset + 10 <= buf.length; a++) {
    offset = skipDnsName(buf, offset);
    if (offset + 10 > buf.length) break;
    const type = buf.readUInt16BE(offset);
    const rdLen = buf.readUInt16BE(offset + 8);
    offset += 10;
    if (offset + rdLen > buf.length) break;
    if (type === 1 && rdLen === 4) {
      const ip = `${buf[offset]}.${buf[offset + 1]}.${buf[offset + 2]}.${buf[offset + 3]}`;
      if (ID_SINKHOLE_IPS[ip]) {
        return { answered: true, blocked: true, refused: false, nxdomain: false, marker: ID_SINKHOLE_IPS[ip] };
      }
    }
    offset += rdLen;
  }

  return { answered: true, blocked: false, refused: false, nxdomain: false, marker: '' };
}

function querySingleUdpDns(domain, resolverIp, timeoutMs = 1800) {
  return new Promise((resolve) => {
    const txId = randomInt(1, 65534);
    const pkt = buildDnsQueryPacket(domain, txId);
    if (!pkt) return resolve({ answered: false, blocked: false, marker: '' });

    let socket;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* already closed */ }
      resolve(result);
    };

    const timer = setTimeout(() => finish({ answered: false, blocked: false, marker: '' }), timeoutMs);
    timer.unref?.();

    try {
      socket = dgram.createSocket('udp4');
      socket.on('error', () => finish({ answered: false, blocked: false, marker: '' }));
      socket.on('message', (msg) => {
        const parsed = inspectIndonesianDnsPacket(msg, txId);
        if (parsed.answered || parsed.refused) finish(parsed);
      });
      socket.send(pkt, 53, resolverIp, (err) => {
        if (err) finish({ answered: false, blocked: false, marker: '' });
      });
    } catch {
      finish({ answered: false, blocked: false, marker: '' });
    }
  });
}

export async function queryIndonesianDnsFilters(domains, { resolvers = ID_DNS_RESOLVERS, timeoutMs = 1800 } = {}) {
  const results = {};
  let answered = 0;
  let refused = 0;

  for (const resolver of resolvers) {
    for (let i = 0; i < domains.length; i += 20) {
      const batch = domains.slice(i, i + 20).filter((dom) => !results[dom]?.blocked);
      if (!batch.length) continue;
      const responses = await Promise.all(
        batch.map(async (dom) => ({ dom, res: await querySingleUdpDns(dom, resolver.ip, timeoutMs) })),
      );
      for (const { dom, res } of responses) {
        if (res.refused) {
          refused++;
          continue;
        }
        if (!res.answered) continue;
        answered++;
        if (res.blocked) {
          results[dom] = { blocked: true, nxdomain: false, reason: `${res.marker} (${resolver.name})` };
        } else if (res.nxdomain) {
          if (!results[dom]?.blocked) {
            results[dom] = { blocked: false, nxdomain: true, resolver: resolver.name, reason: '' };
          }
        } else if (!results[dom]) {
          results[dom] = { blocked: false, nxdomain: false, reason: '' };
        }
      }
    }
  }

  return { reachable: answered > 0, answered, refused, results };
}

function extractSetCookies(response) {
  if (typeof response?.headers?.getSetCookie === 'function') {
    return response.headers.getSetCookie().map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  }
  const single = response?.headers?.get?.('set-cookie');
  return single ? single.split(';')[0] : '';
}

/**
 * Checks Indonesia's official Komdigi TrustPositif portal without attempting any
 * CAPTCHA or anti-bot bypass. Returns reachable=false immediately on challenge/error.
 */
export async function queryKomdigiTrustPositif(domains, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 7000,
  relayUrl = config.domains.trustpositifRelayUrl,
  relayToken = config.domains.trustpositifRelayToken,
} = {}) {
  if (!domains.length || typeof fetchImpl !== 'function') {
    return { reachable: false, source: '', challenged: false, results: {} };
  }

  // Prefer the dedicated Indonesia relay (e.g. AWS ap-southeast-3 Jakarta) when configured.
  if (relayUrl && relayToken && /^https?:\/\//i.test(relayUrl)) {
    try {
      const relayRes = await fetchImpl(`${relayUrl.replace(/\/+$/, '')}/check`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-relay-token': relayToken,
        },
        body: JSON.stringify({ domains }),
        signal: AbortSignal.timeout(Math.max(timeoutMs, 12000)),
      });
      if (relayRes?.ok) {
        const json = await relayRes.json().catch(() => null);
        if (json && json.reachable && json.results && typeof json.results === 'object') {
          const cleanResults = {};
          for (const [k, v] of Object.entries(json.results)) {
            const host = normalizeBareHost(k);
            if (host && (v === 'blocked' || v === 'clean')) cleanResults[host] = v;
          }
          return {
            reachable: true,
            source: 'Jakarta Relay → Komdigi TrustPositif',
            challenged: false,
            results: cleanResults,
          };
        }
        if (json?.challenged) {
          return { reachable: false, source: 'Jakarta Relay', challenged: true, results: {} };
        }
      }
    } catch {
      // Fall through to direct portal attempt if relay is temporarily unreachable
    }
  }

  for (const base of TRUSTPOSITIF_PORTALS) {
    try {
      const welcomeRes = await fetchImpl(`${base}/welcome`, {
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!welcomeRes?.ok) continue;
      const html = await welcomeRes.text();
      const csrfMatch = html.match(/name=["']csrf_token["']\s+value=["']([^"']+)["']/i)
        || html.match(/value=["']([^"']+)["']\s+name=["']csrf_token["']/i);
      const csrf = csrfMatch?.[1];
      if (!csrf) {
        if (/cf-challenge|__cf_chl_|g-recaptcha|h-captcha|cf-turnstile/i.test(html)) {
          return { reachable: false, source: base, challenged: true, results: {} };
        }
        continue;
      }
      const cookie = extractSetCookies(welcomeRes);

      const results = {};
      let okAny = false;
      for (let i = 0; i < domains.length; i += 50) {
        const chunk = domains.slice(i, i + 50);
        const body = new URLSearchParams({ csrf_token: csrf, name: chunk.join('\n') }).toString();
        const apiRes = await fetchImpl(`${base}/Rest_server/getrecordsname_home`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
            accept: 'application/json, text/javascript, */*; q=0.01',
            'x-requested-with': 'XMLHttpRequest',
            origin: base,
            referer: `${base}/welcome`,
            ...(cookie ? { cookie } : {}),
          },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!apiRes?.ok) continue;
        const json = await apiRes.json().catch(() => null);
        const rows = Array.isArray(json?.values) ? json.values : Array.isArray(json) ? json : null;
        if (!rows) continue;
        okAny = true;
        for (const row of rows) {
          const dName = normalizeBareHost(row?.Domain ?? row?.domain ?? '');
          const status = String(row?.Status ?? row?.status ?? '').trim().toLowerCase();
          if (!dName) continue;
          if (status === 'ada' || status.includes('blokir') || status === 'blocked') {
            results[dName] = 'blocked';
          } else if (status.includes('tidak') || status === 'clean') {
            results[dName] = 'clean';
          }
        }
      }

      if (okAny) return { reachable: true, source: base, challenged: false, results };
    } catch {
      // Try next portal gracefully
    }
  }

  return { reachable: false, source: '', challenged: false, results: {} };
}

async function resolvePublicProxyAddress(host) {
  if (isIP(host)) {
    const family = isIP(host);
    if (!isPublicIpRecord({ address: host, family })) {
      throw new Error('Private or reserved internal IP addresses are not permitted as proxies.');
    }
    return { address: host, family };
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some((record) => !isPublicIpRecord(record))) {
    throw new Error('Proxy hostname resolves to a private or reserved network address.');
  }
  return records[0];
}

function fetchViaHttpProxy(domain, parsedProxy, proxyAddress, timeoutMs = 6500) {
  return new Promise((resolve) => {
    const headers = {
      host: domain,
      'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
      accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      'accept-language': 'id-ID,id;q=0.9',
      connection: 'close',
    };
    if (parsedProxy.auth) {
      headers['proxy-authorization'] = `Basic ${Buffer.from(parsedProxy.auth).toString('base64')}`;
    }

    const req = http.request({
      hostname: parsedProxy.host,
      port: parsedProxy.port,
      method: 'GET',
      path: `http://${domain}/`,
      headers,
      lookup: (_hostname, options, callback) => {
        if (options?.all) callback(null, [proxyAddress]);
        else callback(null, proxyAddress.address, proxyAddress.family);
      },
    }, (res) => {
      const status = res.statusCode || 0;
      const location = String(res.headers.location || '');
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length >= 8192) res.destroy();
      });
      res.on('close', () => {
        const hay = `${location} ${body.slice(0, 8000)}`.toLowerCase();
        if (BLOCK_BODY_MARKERS.some((marker) => hay.includes(marker))) {
          resolve({ reached: true, status: 'blocked', reason: 'ISP block page detected via Indonesian proxy' });
          return;
        }
        if (location) {
          try {
            const locHost = normalizeBareHost(new URL(location, `http://${domain}/`).hostname);
            if (locHost && locHost !== domain && /(?:internetpositif|trustpositif|aduankonten|lamanlabuh|mercusuar|uzone\.id|nawala)/i.test(locHost)) {
              resolve({ reached: true, status: 'blocked', reason: `ISP redirected to ${locHost} (Indonesian proxy)` });
              return;
            }
          } catch { /* ignore malformed redirect URL */ }
        }
        resolve({ reached: status > 0, status: status >= 200 ? 'clean' : 'unknown', reason: status >= 200 ? `Reachable via Indonesian proxy (HTTP ${status})` : '' });
      });
    });

    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ reached: false, status: 'unknown', reason: '' }));
    req.end();
  });
}

export async function probeDomainsViaProxy(domains, parsedProxy) {
  if (!parsedProxy || !domains.length) return { reachable: false, results: {} };

  let proxyAddress;
  try {
    proxyAddress = await resolvePublicProxyAddress(parsedProxy.host);
  } catch (error) {
    return { reachable: false, error: error?.message || 'Proxy address could not be verified.', results: {} };
  }

  let reachable = false;
  const results = {};
  for (let i = 0; i < domains.length; i += 10) {
    const chunk = domains.slice(i, i + 10);
    const outcomes = await Promise.all(
      chunk.map(async (dom) => ({ dom, out: await fetchViaHttpProxy(dom, parsedProxy, proxyAddress) })),
    );
    for (const { dom, out } of outcomes) {
      if (out.reached) reachable = true;
      if (out.status === 'blocked' || out.status === 'clean') {
        results[dom] = { status: out.status, reason: out.reason };
      }
    }
  }
  return { reachable, results };
}

async function globalDnsSingle(domain, fetchImpl = globalThis.fetch, timeoutMs = 3500) {
  let sawServfail = false;
  for (const base of DOH_ENDPOINTS) {
    try {
      const res = await fetchImpl(`${base}?name=${encodeURIComponent(domain)}&type=A`, {
        headers: { accept: 'application/dns-json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res?.ok) continue;
      const json = await res.json().catch(() => null);
      if (!json || typeof json.Status !== 'number') continue;

      const cnames = [];
      const ips = [];
      for (const ans of [...(json.Answer || []), ...(json.Authority || [])]) {
        const type = Number(ans?.type);
        const data = String(ans?.data || '').trim().replace(/\.$/, '');
        if ((type === 5 || type === 2) && data) cnames.push(data);
        if (type === 1 && isIP(data) === 4) ips.push(data);
      }

      const parked = detectParkedDns(cnames, ips);
      if (parked) return { status: 'expired', reason: `Expired or parked at registrar (${parked})` };
      if (json.Status === 3) return { status: 'nxdomain', reason: 'Domain does not resolve (DNS / NXDOMAIN)' };
      if (ips.length > 0) return { status: 'ok', reason: '' };
      if (json.Status === 2) {
        sawServfail = true;
        continue;
      }
      if (json.Status === 0 && !ips.length) {
        return { status: 'nxdomain', reason: 'Domain has no DNS A record configured' };
      }
    } catch {
      // Try backup DoH endpoint
    }
  }
  if (sawServfail) {
    return { status: 'nxdomain', reason: 'Domain DNS failed (SERVFAIL — expired or unreachable nameservers)' };
  }
  return { status: 'unknown', reason: '' };
}

export async function bulkGlobalDnsStatus(domains, { fetchImpl = globalThis.fetch } = {}) {
  const out = {};
  for (let i = 0; i < domains.length; i += 20) {
    const chunk = domains.slice(i, i + 20);
    const results = await Promise.all(chunk.map(async (dom) => ({ dom, res: await globalDnsSingle(dom, fetchImpl) })));
    for (const { dom, res } of results) out[dom] = res;
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Queries check-host.net HTTP probes from Indonesian vantage nodes (id1, id2, ...).
 * Marks available=false only when at least 2 Indonesian nodes explicitly responded and failed.
 */
export async function checkHostIndonesia(rawUrl, {
  fetchImpl = globalThis.fetch,
  pollIntervalMs = 2000,
  maxPolls = 6,
  timeoutMs = 8000,
} = {}) {
  const url = /^https?:\/\//i.test(String(rawUrl || '')) ? String(rawUrl) : `https://${rawUrl}`;
  try {
    const startRes = await fetchImpl(`${CHECK_HOST_BASE}/check-http?host=${encodeURIComponent(url)}&max_nodes=40`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!startRes?.ok) {
      return { available: null, idNodesUp: 0, idNodesTotal: 0, idNodesResponded: 0, nodes: [], error: `check-host.net returned HTTP ${startRes?.status || 0}` };
    }
    const started = await startRes.json().catch(() => null);
    const reqId = started?.request_id;
    const nodeMap = started?.nodes;
    if (!reqId || !nodeMap || typeof nodeMap !== 'object') {
      return { available: null, idNodesUp: 0, idNodesTotal: 0, idNodesResponded: 0, nodes: [], error: 'check-host.net did not return a request ID.' };
    }

    const idNodes = Object.keys(nodeMap).filter((node) => {
      const lower = node.toLowerCase();
      return ID_NODE_PREFIXES.some((prefix) => lower.startsWith(`${prefix}.`) || lower.startsWith(`${prefix}-`));
    });
    if (!idNodes.length) {
      return { available: null, idNodesUp: 0, idNodesTotal: 0, idNodesResponded: 0, nodes: [], error: 'No Indonesian check-host.net nodes were assigned.' };
    }

    let results = {};
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      if (pollIntervalMs > 0) await sleep(pollIntervalMs);
      const pollRes = await fetchImpl(`${CHECK_HOST_BASE}/check-result/${encodeURIComponent(reqId)}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!pollRes?.ok) continue;
      results = await pollRes.json().catch(() => ({}));
      const done = idNodes.every((n) => results[n] !== null && results[n] !== undefined);
      if (done) break;
    }

    let up = 0;
    let responded = 0;
    const nodeDetails = [];
    for (const node of idNodes) {
      const raw = results[node];
      if (Array.isArray(raw) && Array.isArray(raw[0])) {
        responded++;
        const ok = raw[0][0] === 1;
        if (ok) up++;
        nodeDetails.push({
          node,
          ok,
          statusText: String(raw[0][2] || (ok ? 'OK' : 'Failed')).slice(0, 80),
          httpStatus: raw[0][3] != null ? String(raw[0][3]).slice(0, 20) : null,
          responseTimeMs: Number.isFinite(Number(raw[0][1])) ? Math.round(Number(raw[0][1]) * 1000) : null,
        });
      } else {
        nodeDetails.push({ node, ok: null, statusText: 'No response', httpStatus: null, responseTimeMs: null });
      }
    }

    if (responded === 0) {
      return { available: null, idNodesUp: 0, idNodesTotal: idNodes.length, idNodesResponded: 0, nodes: nodeDetails, error: 'Indonesian nodes did not respond in time.' };
    }

    return {
      available: up > 0 ? true : responded >= 2 ? false : null,
      idNodesUp: up,
      idNodesTotal: idNodes.length,
      idNodesResponded: responded,
      nodes: nodeDetails,
      error: null,
    };
  } catch {
    return { available: null, idNodesUp: 0, idNodesTotal: 0, idNodesResponded: 0, nodes: [], error: 'Could not reach check-host.net.' };
  }
}

function userDomainMaps(userId) {
  const groupsByHost = new Map();
  const heldByHost = new Map();
  const reportedByHost = new Map();

  const targets = db.prepare(`
    SELECT g.id AS group_id, g.name AS group_name, t.url, t.telegram_unavailable, t.telegram_reason
    FROM rotation_targets t
    JOIN rotation_groups g ON g.id = t.group_id
    WHERE g.user_id = ?
  `).all(userId);

  for (const row of targets) {
    let host = '';
    try { host = normalizeBareHost(new URL(row.url).hostname); } catch { continue; }
    if (!host) continue;
    if (!groupsByHost.has(host)) groupsByHost.set(host, new Set());
    groupsByHost.get(host).add(row.group_name);
    if (row.telegram_unavailable) {
      heldByHost.set(host, row.telegram_reason || 'Held unavailable in failover group');
    }
  }

  const reports = db.prepare(`
    SELECT domain, reason, country
    FROM telegram_block_reports
    WHERE user_id = ? AND (page_status IS NULL OR page_status = 'DOWN')
    ORDER BY id DESC LIMIT 200
  `).all(userId);

  for (const rep of reports) {
    const host = normalizeBareHost(rep.domain);
    if (!host || reportedByHost.has(host)) continue;
    if (rep.country === 'ID' || /komdigi|kominfo|internet\s*positif|trust\s*positif|nawala/i.test(rep.reason || '')) {
      reportedByHost.set(host, rep.reason || 'Previously reported blocked via Telegram');
    }
  }

  return { groupsByHost, heldByHost, reportedByHost };
}

export async function checkIndonesiaBulk({
  userId,
  domains: rawInput,
  proxy: rawProxy = '',
  useCheckHost = false,
  fetchImpl = globalThis.fetch,
  dnsResolvers = ID_DNS_RESOLVERS,
  dnsTimeoutMs = 1800,
}) {
  const proxyCheck = validateProxyInput(rawProxy);
  if (!proxyCheck.ok) {
    throw badRequest(proxyCheck.error, 'INVALID_PROXY');
  }

  const domains = parseBulkDomains(rawInput, MAX_BULK_DOMAINS);
  if (!domains.length) {
    throw badRequest('Enter at least one valid public domain name (e.g. example.com).', 'INVALID_DOMAINS');
  }

  const { groupsByHost, heldByHost, reportedByHost } = userDomainMaps(userId);

  const [komdigiRes, idDnsRes, proxyRes, globalDns] = await Promise.all([
    queryKomdigiTrustPositif(domains, { fetchImpl }),
    queryIndonesianDnsFilters(domains, { resolvers: dnsResolvers, timeoutMs: dnsTimeoutMs }),
    proxyCheck.parsed ? probeDomainsViaProxy(domains, proxyCheck.parsed) : Promise.resolve({ reachable: false, results: {} }),
    bulkGlobalDnsStatus(domains, { fetchImpl }),
  ]);

  if (proxyCheck.parsed && !proxyRes.reachable) {
    const msg = proxyRes.error
      || `Could not connect through proxy "${String(rawProxy).trim()}". Verify the IP:PORT is online, or leave Proxy empty.`;
    throw new ApiError(400, 'PROXY_UNREACHABLE', msg);
  }

  let checkHostResults = {};
  let checkHostReached = false;
  let checkHostNote = null;
  if (useCheckHost) {
    const subset = domains.slice(0, MAX_CHECK_HOST_BULK);
    if (domains.length > MAX_CHECK_HOST_BULK) {
      checkHostNote = `check-host.net Indonesian node checks ran on the first ${MAX_CHECK_HOST_BULK} domains to avoid rate limits.`;
    }
    const outcomes = await Promise.all(
      subset.map(async (dom) => ({ dom, res: await checkHostIndonesia(`https://${dom}`, { fetchImpl }) })),
    );
    for (const { dom, res } of outcomes) {
      checkHostResults[dom] = res;
      if (res.idNodesResponded > 0) checkHostReached = true;
    }
  }

  const sources = [
    { id: 'trustpositif', label: 'Komdigi TrustPositif DB', reachable: komdigiRes.reachable, note: komdigiRes.challenged ? 'Challenged by CAPTCHA/WAF (skipped)' : komdigiRes.reachable ? komdigiRes.source : 'Unreachable from this server location' },
    { id: 'id_dns', label: 'Indonesian Filtering DNS', reachable: idDnsRes.reachable, note: idDnsRes.reachable ? `${idDnsRes.answered} recursive DNS response(s)` : idDnsRes.refused > 0 ? 'Refused recursion (server is outside Indonesia)' : 'Unreachable (UDP 53 blocked or outside ID)' },
    ...(proxyCheck.parsed ? [{ id: 'id_proxy', label: 'Indonesian HTTP Proxy', reachable: proxyRes.reachable, note: proxyRes.reachable ? 'Connected' : 'Unreachable' }] : []),
    ...(useCheckHost ? [{ id: 'check_host', label: 'check-host.net ID Nodes', reachable: checkHostReached, note: checkHostNote || (checkHostReached ? 'Datacenter node responses only (may bypass ISP blocks)' : 'No Indonesian node responses') }] : []),
    { id: 'account_records', label: 'Your Account Alert Records', reachable: true, note: 'Scoped to your failover groups and Telegram reports' },
  ];

  const rows = [];
  const summary = { total: domains.length, clean: 0, blocked: 0, down: 0, inconclusive: 0 };
  const regionalOk = komdigiRes.reachable || idDnsRes.reachable || proxyRes.reachable;

  for (const domain of domains) {
    const groups = groupsByHost.has(domain) ? [...groupsByHost.get(domain)] : [];
    const heldReason = heldByHost.get(domain) || null;
    const reportedReason = reportedByHost.get(domain) || null;
    const kVerdict = komdigiRes.results[domain] || null;
    const dnsVerdict = idDnsRes.results[domain] || null;
    const pVerdict = proxyRes.results[domain] || null;
    const chVerdict = checkHostResults[domain] || null;
    const gDns = globalDns[domain] || { status: 'unknown', reason: '' };

    let status = 'inconclusive';
    const reasons = [];

    if (kVerdict === 'blocked') {
      status = 'blocked';
      reasons.push('Listed in official Komdigi TrustPositif database ("Ada")');
    }
    if (dnsVerdict?.blocked) {
      status = 'blocked';
      reasons.push(dnsVerdict.reason);
    } else if (dnsVerdict?.nxdomain && gDns.status === 'ok') {
      status = 'blocked';
      reasons.push(`Blocked via NXDOMAIN on ${dnsVerdict.resolver || 'Indonesian filtering DNS'} (resolves globally)`);
    }
    if (pVerdict?.status === 'blocked') {
      status = 'blocked';
      reasons.push(pVerdict.reason);
    }
    if (chVerdict?.available === false && chVerdict.idNodesResponded >= 2 && gDns.status === 'ok') {
      status = 'blocked';
      reasons.push(`0/${chVerdict.idNodesResponded} Indonesian check-host.net nodes could reach this site`);
    }
    if (heldReason) {
      status = 'blocked';
      reasons.push(`Already held in failover group: ${heldReason}`);
    } else if (reportedReason) {
      status = 'blocked';
      reasons.push(reportedReason);
    }

    if (status !== 'blocked' && (gDns.status === 'expired' || gDns.status === 'nxdomain')) {
      status = 'down';
      reasons.push(gDns.reason || 'Domain does not resolve');
    }

    if (status !== 'blocked' && status !== 'down') {
      if (kVerdict === 'clean') {
        status = 'clean';
        reasons.push('Not listed in Komdigi TrustPositif ("Tidak Ada")');
      } else if (pVerdict?.status === 'clean') {
        status = 'clean';
        reasons.push(pVerdict.reason);
      } else if (idDnsRes.reachable && dnsVerdict && !dnsVerdict.blocked && !dnsVerdict.nxdomain) {
        status = 'clean';
        reasons.push('Clean on Indonesian recursive filtering DNS');
      } else if (chVerdict?.available === true) {
        // Datacenter check-host.net nodes often use unfiltered DNS (1.1.1.1/8.8.8.8)
        // and cannot confirm a domain is unblocked on consumer Indonesian ISPs.
        status = 'inconclusive';
        reasons.push(`${chVerdict.idNodesUp}/${chVerdict.idNodesResponded} ID datacenter node(s) reachable, but Komdigi TrustPositif DB & ID filtering DNS did not answer. Datacenter nodes often bypass ISP blocking — use an Indonesian HTTP proxy or Telegram Komdigi alerts for real ISP verification.`);
      } else {
        status = 'inconclusive';
        reasons.push('No Indonesian ISP source answered from this server location. Supply an Indonesian HTTP proxy or connect your Telegram Komdigi alert bot.');
      }
    }

    summary[status]++;
    rows.push({
      domain,
      status,
      reason: [...new Set(reasons)].join(' · '),
      matchedGroups: groups,
      alreadyHeld: Boolean(heldReason),
      idNodes: chVerdict ? {
        up: chVerdict.idNodesUp,
        responded: chVerdict.idNodesResponded,
        total: chVerdict.idNodesTotal,
      } : null,
    });
  }

  return {
    ok: true,
    regionalOk,
    sources,
    summary,
    results: rows,
    checkedAt: new Date().toISOString(),
  };
}

export function markDomainsBlockedForUser(userId, rawDomains, customReason = '') {
  const domains = parseBulkDomains(Array.isArray(rawDomains) ? rawDomains.join('\n') : rawDomains, MAX_BULK_DOMAINS);
  if (!domains.length) {
    throw badRequest('Provide at least one valid domain name to mark blocked.', 'INVALID_DOMAINS');
  }
  const domainSet = new Set(domains);
  const safeReason = String(customReason || 'Marked blocked by Indonesia regional check')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 240) || 'Marked blocked by Indonesia regional check';

  const now = Date.now();
  let updatedTargets = 0;
  const affectedGroups = new Set();

  db.transaction(() => {
    const targets = db.prepare(`
      SELECT t.id, t.group_id, t.url, g.name AS group_name
      FROM rotation_targets t
      JOIN rotation_groups g ON g.id = t.group_id
      WHERE g.user_id = ?
    `).all(userId);

    const updateStmt = db.prepare(`
      UPDATE rotation_targets
      SET telegram_unavailable = 1, telegram_reason = ?, telegram_reported_at = ?, updated_at = ?
      WHERE id = ? AND group_id = ?
    `);

    for (const target of targets) {
      let host = '';
      try { host = normalizeBareHost(new URL(target.url).hostname); } catch { continue; }
      if (!domainSet.has(host)) continue;
      updateStmt.run(safeReason, now, now, target.id, target.group_id);
      updatedTargets++;
      affectedGroups.add(target.group_id);
    }

    for (const groupId of affectedGroups) {
      refreshGroupActiveTarget(groupId);
    }
  }).immediate();

  return {
    ok: true,
    markedDomains: domains.length,
    updatedTargets,
    affectedGroupCount: affectedGroups.size,
  };
}

export function listUserDomainsForRegionalCheck(userId) {
  const failoverSet = new Set();
  const monitorSet = new Set();

  const targets = db.prepare(`
    SELECT t.url
    FROM rotation_targets t
    JOIN rotation_groups g ON g.id = t.group_id
    WHERE g.user_id = ?
  `).all(userId);
  for (const row of targets) {
    try {
      const host = normalizeBareHost(new URL(row.url).hostname);
      if (host) failoverSet.add(host);
    } catch { /* ignore malformed url */ }
  }

  const entryRows = db.prepare(`
    SELECT entry_domain
    FROM rotation_groups
    WHERE user_id = ? AND entry_domain IS NOT NULL AND entry_domain <> ''
  `).all(userId);
  for (const row of entryRows) {
    const host = normalizeBareHost(row.entry_domain);
    if (host) failoverSet.add(host);
  }

  const domainRows = db.prepare(`
    SELECT name
    FROM domains
    WHERE user_id = ?
  `).all(userId);
  for (const row of domainRows) {
    const host = normalizeBareHost(row.name);
    if (host) monitorSet.add(host);
  }

  const failoverDomains = [...failoverSet].slice(0, MAX_BULK_DOMAINS);
  const monitorDomains = [...monitorSet].slice(0, MAX_BULK_DOMAINS);
  const allDomains = [...new Set([...failoverSet, ...monitorSet])].slice(0, MAX_BULK_DOMAINS);

  return { ok: true, failoverDomains, monitorDomains, allDomains };
}

export async function checkGroupIndonesia(groupId, userId, { fetchImpl = globalThis.fetch } = {}) {
  const group = db.prepare('SELECT id, name FROM rotation_groups WHERE id = ? AND user_id = ?').get(groupId, userId);
  if (!group) return null;

  const targets = db.prepare(`
    SELECT id, label, url, health, telegram_unavailable
    FROM rotation_targets
    WHERE group_id = ? AND enabled = 1
    ORDER BY priority, id
  `).all(groupId);

  const results = [];
  for (const target of targets) {
    const idCheck = await checkHostIndonesia(target.url, { fetchImpl });
    let regionalStatus = 'inconclusive';
    if (idCheck.available === true) regionalStatus = 'reachable';
    else if (idCheck.available === false && idCheck.idNodesResponded >= 2 && target.health === 'healthy') {
      regionalStatus = 'likely_blocked';
    } else if (idCheck.available === false && idCheck.idNodesResponded >= 2) {
      regionalStatus = 'unreachable';
    }
    results.push({
      targetId: Number(target.id),
      label: target.label,
      url: target.url,
      serverHealth: target.health,
      heldUnavailable: Boolean(target.telegram_unavailable),
      regionalStatus,
      idNodesUp: idCheck.idNodesUp,
      idNodesResponded: idCheck.idNodesResponded,
      idNodesTotal: idCheck.idNodesTotal,
      nodes: idCheck.nodes,
      error: idCheck.error,
    });
  }

  return {
    ok: true,
    groupId: Number(group.id),
    groupName: group.name,
    source: 'check-host.net Indonesian nodes',
    results,
    checkedAt: new Date().toISOString(),
  };
}
