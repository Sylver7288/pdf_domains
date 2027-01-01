import { isIP } from 'node:net';
import { detectParkedDns } from './indonesiaCheck.js';

const DOH_ENDPOINTS = [
  'https://1.1.1.1/dns-query',
  'https://8.8.8.8/resolve',
];

const BLOCK_MARKERS = [
  'internetpositif', 'internet positif', 'trustpositif', 'trust+positif',
  'aduankonten', 'lamanlabuh', 'mercusuar.uzone.id', 'diblokir',
  'pemblokiran', 'komdigi', 'kominfo', 'nawala',
  'laman ini diblokir', 'situs yang anda kunjungi', 'newkominfo', 'positifme',
];

const PARKED_BODY_MARKERS = [
  'cf-oss.gname.net', 'exp.gname.net', 'sedoparking.com',
  'parkingcrew.net', 'bodis.com', 'parklogic.com',
  'this domain has expired', 'domain has been suspended',
];

const BLOCK_REDIRECT_HOSTS = /(?:internetpositif|trustpositif|aduankonten|lamanlabuh|mercusuar|uzone\.id|nawala)/i;
const PARKED_REDIRECT_HOSTS = /(?:exp\.gname\.net|gname-dns\.com|cf-oss\.gname\.net|sedoparking\.com|bodis\.com|parkingcrew\.net|parklogic\.com|afternic\.com|hugedomains\.com)/i;

const STOPPED_SERVER_MARKERS = [
  'sorry, the website has been stopped',
  'congratulations, the site is created successfully',
  '站点创建成功',
  '没有找到站点',
  '<title>welcome to nginx!</title>',
  '<title>apache2 ubuntu default page',
  '<title>iis windows server</title>',
  'account has been suspended',
];

const CF_10XX_MARKERS = [
  'dns points to prohibited ip',
  'dns resolution error',
  'direct ip access not allowed',
  'cname cross-user banned',
  'origin dns error',
  'error code: 1000',
  'error code: 1001',
  'error code: 1003',
  'error code: 1014',
  'error code: 1016',
];

const SERVER_CRASH_MARKERS = [
  'fatal error:',
  'parse error:',
  'uncaught google\\service\\exception',
  'invalid_grant',
  'stack trace: #0',
  'call to undefined function',
  'failed to open stream',
];

const WAF_MARKERS = [
  'just a moment', 'challenges.cloudflare.com', '_cf_chl_', '__cf_chl_',
  'cf-browser-verification', 'attention required', 'checking your browser',
  'ddos-guard', 'sucuri', 'incapsula', 'captcha', 'enable javascript and cookies',
];

/**
 * Pure HTTP response classifier. Keeps compatibility with HEAD-only / mocked
 * responses (bodyRead = false) while deeply inspecting live GET responses for
 * ISP block pages, expired/parked domains, stopped origin pages, Cloudflare
 * 10xx/52x errors, blank pages, and WAF 403 challenges vs broken 403 errors.
 */
export function classifyHttpResponse({
  status = 0,
  location = '',
  headers = {},
  body = '',
  bodyRead = false,
} = {}) {
  const code = Number(status || 0);
  const loc = String(location || '').trim();
  const bodyStr = String(body || '');
  const bodyLen = bodyStr.trim().length;
  const hay = `${loc} ${bodyStr.slice(0, 8000)}`.toLowerCase();

  // 1. Inspect redirect Location host even on HEAD responses
  if (loc) {
    let locHost = '';
    try {
      locHost = new URL(loc, 'https://placeholder.invalid').hostname.toLowerCase();
    } catch { /* ignore malformed redirect */ }
    if (locHost && locHost !== 'placeholder.invalid') {
      if (BLOCK_REDIRECT_HOSTS.test(locHost)) {
        return {
          health: 'unhealthy',
          category: 'blocked',
          reason: 'Redirected to an ISP / Internet Positif block notice.',
        };
      }
      if (PARKED_REDIRECT_HOSTS.test(locHost)) {
        return {
          health: 'unhealthy',
          category: 'expired',
          reason: 'Redirected to a registrar parking or expiry page.',
        };
      }
    }
  }

  // 2. Cloudflare origin / SSL HTTP status codes (work even on HEAD)
  if (code === 525 || code === 526) {
    return {
      health: 'unhealthy',
      category: 'ssl',
      reason: `Origin SSL certificate invalid (Cloudflare HTTP ${code}).`,
    };
  }
  if (code === 521 || code === 522 || code === 523) {
    return {
      health: 'unhealthy',
      category: 'origin_offline',
      reason: `Origin web server offline or unreachable (Cloudflare HTTP ${code}).`,
    };
  }
  if (code === 520 || code === 524 || code === 530) {
    return {
      health: 'unhealthy',
      category: 'cloudflare_error',
      reason: `Cloudflare origin error (HTTP ${code}).`,
    };
  }

  // 3. Body-based classification (only when a real GET response body was read)
  if (bodyRead) {
    if (BLOCK_MARKERS.some((marker) => hay.includes(marker))) {
      return {
        health: 'unhealthy',
        category: 'blocked',
        reason: 'ISP block page detected (Internet Positif / TrustPositif / Komdigi).',
      };
    }
    if (PARKED_BODY_MARKERS.some((marker) => hay.includes(marker))) {
      return {
        health: 'unhealthy',
        category: 'expired',
        reason: 'Domain expired or parked at registrar.',
      };
    }
    if (STOPPED_SERVER_MARKERS.some((marker) => hay.includes(marker))) {
      return {
        health: 'unhealthy',
        category: 'stopped',
        reason: 'Website stopped or showing a default server placeholder page.',
      };
    }
    if (CF_10XX_MARKERS.some((marker) => hay.includes(marker))) {
      return {
        health: 'unhealthy',
        category: 'cloudflare_10xx',
        reason: 'Cloudflare DNS or origin configuration error (10xx).',
      };
    }
    if (SERVER_CRASH_MARKERS.some((marker) => hay.includes(marker))) {
      return {
        health: 'unhealthy',
        category: 'server_crash',
        reason: 'Origin script crashed (PHP / runtime fatal error).',
      };
    }
    if (bodyLen < 50 && ![204, 301, 302, 304, 307, 308].includes(code)) {
      return {
        health: 'unhealthy',
        category: 'blank',
        reason: 'Server returned a blank or empty page.',
      };
    }
    if (code === 403) {
      const cfMitigated = String(headers?.['cf-mitigated'] || '').toLowerCase();
      const isWaf = cfMitigated.includes('challenge') || WAF_MARKERS.some((marker) => hay.includes(marker));
      if (!isWaf) {
        const broken403 =
          hay.includes('<title>403 forbidden</title>') ||
          hay.includes('<h1>403 forbidden</h1>') ||
          hay.includes('error code: 1020') ||
          hay.includes('you do not have permission to access') ||
          bodyLen < 600;
        if (broken403) {
          return {
            health: 'unhealthy',
            category: 'forbidden',
            reason: 'Server returned 403 Forbidden (access denied or missing files).',
          };
        }
      }
      return {
        health: 'healthy',
        category: 'waf',
        reason: null,
      };
    }
  }

  // 4. Standard status classification
  if ((code >= 200 && code < 400) || code === 401 || code === 403 || code === 429) {
    return { health: 'healthy', category: 'ok', reason: null };
  }
  if (code === 404 || code === 410) {
    return {
      health: 'unhealthy',
      category: 'not_found',
      reason: `Page not found (HTTP ${code}).`,
    };
  }
  if (code > 0) {
    return {
      health: 'unhealthy',
      category: 'http_error',
      reason: 'The target returned an unsuccessful HTTP status.',
    };
  }
  return {
    health: 'unhealthy',
    category: 'unreachable',
    reason: 'The target could not be reached.',
  };
}

/**
 * Maps known Node TLS / network error codes to fixed safe messages without
 * leaking arbitrary internal host/IP/error details.
 */
export function classifyTransportError(error) {
  if (!error) return 'The target could not be reached.';
  if (error.message === 'Target check timed out.') return 'Target check timed out.';
  const code = String(error.code || '').toUpperCase();
  switch (code) {
    case 'CERT_HAS_EXPIRED':
      return 'SSL certificate has expired.';
    case 'CERT_NOT_YET_VALID':
      return 'SSL certificate is not valid yet.';
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return 'SSL certificate does not match this domain.';
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
      return 'SSL certificate is self-signed or untrusted.';
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'CERT_SIGNATURE_FAILURE':
      return 'SSL certificate chain could not be verified.';
    case 'ECONNREFUSED':
      return 'The target refused the connection.';
    case 'ECONNRESET':
      return 'Connection was reset by the target server.';
    case 'ETIMEDOUT':
      return 'Target check timed out.';
    default:
      return 'The target could not be reached.';
  }
}

/**
 * Live DNS-over-HTTPS check (Cloudflare / Google) used by deep health checks
 * to bypass stale OS DNS caches and catch expired/parked registrar domains.
 */
export async function dohLookupCheck(hostname, { fetchImpl = globalThis.fetch, timeoutMs = 3500 } = {}) {
  if (typeof fetchImpl !== 'function') return { status: 'unknown', reason: null };
  let sawServfail = false;
  for (const base of DOH_ENDPOINTS) {
    try {
      const res = await fetchImpl(`${base}?name=${encodeURIComponent(hostname)}&type=A`, {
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
      if (parked) {
        return {
          status: 'expired',
          reason: `Domain expired or parked at registrar (${parked}).`,
        };
      }
      if (json.Status === 3) {
        return { status: 'nxdomain', reason: 'Domain does not resolve (NXDOMAIN).' };
      }
      if (ips.length > 0) {
        return { status: 'ok', reason: null };
      }
      if (json.Status === 2) {
        sawServfail = true;
        continue;
      }
      if (json.Status === 0 && !ips.length) {
        return { status: 'nxdomain', reason: 'Domain has no DNS A record configured.' };
      }
    } catch {
      // Try backup DoH resolver
    }
  }
  if (sawServfail) {
    return { status: 'servfail', reason: 'Domain DNS failed (SERVFAIL — expired or unreachable nameservers).' };
  }
  return { status: 'unknown', reason: null };
}
