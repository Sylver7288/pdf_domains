import { domainToASCII } from 'node:url';
import { config } from '../config.js';

// Registry lookups over RDAP, the modern replacement for WHOIS. IANA publishes which server answers
// for each top-level domain, so the lookup goes straight to the registry that holds the record.

export class LookupError extends Error {
  constructor(message, { retryable = true } = {}) {
    super(message);
    this.name = 'LookupError';
    this.retryable = retryable;
  }
}

// Suffixes under which people register names, so "shop.co.uk" is the registered domain, not "co.uk".
// Names under shared private suffixes (it.com, us.com, eu.org...) are kept whole on purpose: looking
// up the parent would return the parent's expiry date, which would be silently wrong.
const SECOND_LEVEL = new Set([
  'co.uk', 'me.uk', 'org.uk', 'net.uk', 'ltd.uk', 'plc.uk', 'ac.uk', 'gov.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'co.nz', 'net.nz', 'org.nz', 'ac.nz',
  'co.za', 'org.za', 'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'com.cn', 'net.cn', 'org.cn', 'com.tw', 'org.tw', 'com.hk', 'org.hk',
  'com.sg', 'com.my', 'com.ph', 'com.vn', 'co.th', 'in.th', 'co.id', 'web.id', 'my.id', 'biz.id', 'or.id', 'ac.id',
  'com.pk', 'com.bd', 'com.ng', 'co.ke', 'com.eg', 'co.il', 'com.tr', 'com.sa', 'com.br', 'net.br', 'org.br',
  'com.mx', 'org.mx', 'com.ar', 'com.co', 'net.co', 'org.co', 'com.pe', 'com.ve', 'com.ua', 'co.kr',
  'it.com', 'us.com', 'uk.com', 'eu.com', 'br.com', 'cn.com', 'de.com', 'jpn.com', 'sa.com', 'za.com', 'co.com',
  'uk.net', 'gb.net', 'in.net', 'eu.org',
]);

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const TLD = /^(xn--[a-z0-9-]{2,59}|[a-z]{2,63})$/;

/** Turns whatever someone typed or pasted ("https://www.Example.com/page") into "example.com", or null. */
export function normalizeDomain(raw) {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s || s.length > 300) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.split(/[/?#\s]/)[0];
  s = s.replace(/^[^@]*@/, '').replace(/:\d*$/, '').replace(/\.+$/, '');
  const ascii = domainToASCII(s);
  if (!ascii || ascii.length > 253) return null;
  let labels = ascii.split('.');
  if (labels.length > 2 && labels[0] === 'www') labels = labels.slice(1);
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !TLD.test(labels.at(-1))) return null;
  return labels.join('.');
}

/** The part of a name that is actually registered: "mail.shop.co.uk" -> "shop.co.uk". */
export function registeredDomain(name) {
  const labels = name.split('.');
  if (labels.length <= 2) return name;
  const lastTwo = labels.slice(-2).join('.');
  return SECOND_LEVEL.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

// Registries that answer RDAP but are missing from IANA's list. Country-code registries are not
// required to be listed there. Each one was checked with a live lookup that returned an answer.
// .de and .ch answer without an expiry date, which gives a clear "enter it by hand" message instead
// of the fallback service's misleading "not found".
export const EXTRA_SERVERS = {
  io: 'https://rdap.identitydigital.services/rdap/',
  sh: 'https://rdap.identitydigital.services/rdap/',
  ac: 'https://rdap.identitydigital.services/rdap/',
  me: 'https://rdap.identitydigital.services/rdap/',
  co: 'https://rdap.registry.co/co/',
  us: 'https://rdap.nic.us/',
  so: 'https://rdap.nic.so/',
  my: 'https://rdap.mynic.my/rdap/',
  de: 'https://rdap.denic.de/',
  ch: 'https://rdap.nic.ch/',
};

// Some registries and rdap.org refuse requests that do not say who is asking.
const userAgent = () => `PDFGeniusAI-DomainMonitor/1.0 (+${config.appUrl})`;

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.domains.lookupTimeoutMs);
  try {
    return await fetch(url, { ...options, headers: { 'user-agent': userAgent(), ...options.headers }, signal: controller.signal });
  } catch (e) {
    if (e?.name === 'AbortError') throw new LookupError('The registry took too long to answer. It will be tried again later.');
    throw new LookupError('Could not reach the registry. It will be tried again later.');
  } finally {
    clearTimeout(timer);
  }
}

// IANA's list of RDAP servers, kept for six hours.
let bootstrap = { at: 0, map: null };
const BOOTSTRAP_TTL = 6 * 60 * 60 * 1000;

async function serverFor(tld) {
  if (!bootstrap.map || Date.now() - bootstrap.at > BOOTSTRAP_TTL) {
    try {
      const res = await fetchWithTimeout(config.domains.rdapBootstrapUrl, { headers: { accept: 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        const map = new Map();
        for (const [tlds, urls] of data.services || []) {
          for (const t of tlds) if (urls?.[0]) map.set(String(t).toLowerCase(), urls[0]);
        }
        bootstrap = { at: Date.now(), map };
      }
    } catch (e) {
      console.warn('[rdap] could not load the IANA server list:', e.message);
    }
  }
  const known = bootstrap.map?.get(tld) || (config.domains.rdapExtraServers ? EXTRA_SERVERS[tld] : null);
  const base = known || config.domains.rdapFallbackBase;
  return { base: base.endsWith('/') ? base : base + '/', fallback: !known };
}

/** Clears the cached server list (used by tests). */
export function resetRdapCache() {
  bootstrap = { at: 0, map: null };
}

const toDay = (d) => d.toISOString().slice(0, 10);

function registrarName(data) {
  for (const entity of data.entities || []) {
    if (!(entity.roles || []).includes('registrar')) continue;
    const fn = (entity.vcardArray?.[1] || []).find((p) => p[0] === 'fn');
    if (fn && typeof fn[3] === 'string') return fn[3].slice(0, 120);
  }
  return null;
}

/**
 * Looks up when a domain's registration expires.
 * Returns { expiresOn: 'YYYY-MM-DD', registrar, statuses } or throws a LookupError with a readable message.
 */
export async function lookupDomain(name) {
  const domain = registeredDomain(name);
  const tld = domain.split('.').at(-1);
  const server = await serverFor(tld);
  const res = await fetchWithTimeout(server.base + 'domain/' + encodeURIComponent(domain), {
    headers: { accept: 'application/rdap+json, application/json' },
  });

  // The fallback service forwards lookups to registries it knows about. A "not found" that was not
  // forwarded means it has no registry for this ending, not that the domain is unregistered.
  if (server.fallback && !res.redirected && res.status === 404) {
    throw new LookupError(
      'Expiry dates for .' + tld + ' domains cannot be looked up automatically. Enter the expiry date by hand.',
      { retryable: false },
    );
  }
  if (res.status === 404) {
    throw new LookupError('The registry has no record of ' + domain + '. Check the spelling, or enter the expiry date by hand.', { retryable: false });
  }
  if (res.status === 429) throw new LookupError('The registry is limiting lookups right now. It will be tried again later.');
  if (!res.ok) throw new LookupError('The registry lookup failed (HTTP ' + res.status + '). It will be tried again later.');

  let data;
  try {
    data = await res.json();
  } catch {
    throw new LookupError('The registry sent an answer that could not be read.');
  }
  const event = (data.events || []).find((e) => e.eventAction === 'expiration');
  const date = event ? new Date(event.eventDate) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new LookupError('The registry does not publish an expiry date for ' + domain + '. Enter it by hand instead.', { retryable: false });
  }
  return {
    expiresOn: toDay(date),
    registrar: registrarName(data),
    statuses: Array.isArray(data.status) ? data.status.map(String).slice(0, 20) : [],
  };
}
