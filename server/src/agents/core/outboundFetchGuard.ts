// Outbound fetch guard (MCP/A2A plan task 2.5, spec §6.9): the only way agent code may fetch a URL
// that someone outside WanderBunnies chose, such as an OAuth client's metadata document, logo or
// JWKS. Phase 6 (outside planners) reuses it for Agent Cards.
//
// Rules: HTTPS only, default port only; every address the host resolves to is checked at connect
// time (inside the socket's own lookup, so a DNS answer cannot change between check and connect);
// private, loopback, link-local, metadata and other special ranges are refused, including IPv4
// embedded in IPv6; redirects are refused; response size and total time are capped; successful
// responses are cached in a small bounded cache.
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

export class OutboundFetchError extends Error {
  constructor(public code: 'URL_NOT_ALLOWED' | 'ADDRESS_NOT_ALLOWED' | 'REDIRECT_NOT_ALLOWED' | 'TOO_LARGE' | 'TIMEOUT' | 'HTTP_STATUS' | 'NETWORK' | 'BAD_CONTENT', message: string) {
    super(message);
    this.name = 'OutboundFetchError';
  }
}

const blockList = (() => {
  const list = new net.BlockList();
  const v4: Array<[string, number]> = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ];
  for (const [address, prefix] of v4) list.addSubnet(address, prefix, 'ipv4');
  const v6: Array<[string, number]> = [
    ['::', 128], ['::1', 128], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
    ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
  ];
  for (const [address, prefix] of v6) list.addSubnet(address, prefix, 'ipv6');
  return list;
})();

/** The IPv4 address carried inside an IPv4-mapped, IPv4-compatible or NAT64 IPv6 address. */
const embeddedIpv4 = (address: string): string | null => {
  const lower = address.toLowerCase();
  const dotted = lower.match(/^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return null;
};

/** True for any address an outbound fetch must never reach. */
export const isBlockedAddress = (address: string): boolean => {
  const family = net.isIP(address);
  if (family === 4) return blockList.check(address, 'ipv4');
  if (family === 6) {
    const inner = embeddedIpv4(address);
    if (inner) return blockList.check(inner, 'ipv4');
    if (/^(?:::ffff:|64:ff9b::)/i.test(address)) return true; // mapped or NAT64 in a form we do not parse
    return blockList.check(address, 'ipv6');
  }
  return true;
};

/** Parses and checks a URL before any network access. Throws OutboundFetchError. */
export const assertAllowedUrl = (raw: string): URL => {
  let url: URL;
  try { url = new URL(raw); } catch { throw new OutboundFetchError('URL_NOT_ALLOWED', 'Not a valid URL.'); }
  if (url.protocol !== 'https:') throw new OutboundFetchError('URL_NOT_ALLOWED', 'Only https URLs can be fetched.');
  if (url.username || url.password) throw new OutboundFetchError('URL_NOT_ALLOWED', 'URLs with credentials cannot be fetched.');
  if (url.port && url.port !== '443') throw new OutboundFetchError('URL_NOT_ALLOWED', 'Only the default https port can be fetched.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new OutboundFetchError('URL_NOT_ALLOWED', 'That host cannot be fetched.');
  }
  if (net.isIP(host) && isBlockedAddress(host)) throw new OutboundFetchError('ADDRESS_NOT_ALLOWED', 'That address cannot be fetched.');
  return url;
};

/** A socket lookup that refuses the whole answer if any resolved address is blocked. */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true, verbatim: true }, (error, addresses) => {
    if (error) { callback(error, '', 4); return; }
    const list = (Array.isArray(addresses) ? addresses : []) as dns.LookupAddress[];
    if (!list.length || list.some((entry) => isBlockedAddress(entry.address))) {
      callback(new OutboundFetchError('ADDRESS_NOT_ALLOWED', 'That host resolves to an address that cannot be fetched.') as unknown as NodeJS.ErrnoException, '', 4);
      return;
    }
    if ((options as { all?: boolean }).all) (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    else callback(null, list[0].address, list[0].family);
  });
};

export interface GuardedFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  accept?: string;
  /** Cache successful responses for this long (0 = no caching). */
  cacheTtlMs?: number;
}

export interface GuardedResponse { status: number; contentType: string | null; body: Buffer }

const CACHE_MAX_ENTRIES = 200;
const cache = new Map<string, { expiresAt: number; response: GuardedResponse }>();

const remember = (key: string, response: GuardedResponse, ttlMs: number) => {
  if (ttlMs <= 0) return;
  if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(key, { expiresAt: Date.now() + ttlMs, response });
};

export const clearOutboundFetchCacheForTesting = (): void => cache.clear();

/** Fetches a URL under the guard. Non-2xx answers and redirects are errors. */
export const guardedFetch = async (raw: string, options: GuardedFetchOptions = {}): Promise<GuardedResponse> => {
  const url = assertAllowedUrl(raw);
  const maxBytes = options.maxBytes ?? 64 * 1024;
  const timeoutMs = options.timeoutMs ?? 5000;
  const key = `${options.accept ?? ''} ${url.href}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.response;
  if (cached) cache.delete(key);

  const response = await new Promise<GuardedResponse>((resolve, reject) => {
    const request = https.request(url, {
      method: 'GET',
      lookup: guardedLookup,
      headers: { Accept: options.accept ?? 'application/json', 'User-Agent': 'WanderBunnies-agent-fetch/1' },
      timeout: timeoutMs,
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.resume(); reject(new OutboundFetchError('REDIRECT_NOT_ALLOWED', 'Redirects are not followed.')); return; }
      if (status < 200 || status >= 300) { res.resume(); reject(new OutboundFetchError('HTTP_STATUS', `The server answered ${status}.`)); return; }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) { res.destroy(); reject(new OutboundFetchError('TOO_LARGE', 'The response is too large.')); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) { res.destroy(); reject(new OutboundFetchError('TOO_LARGE', 'The response is too large.')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status, contentType: (res.headers['content-type'] as string | undefined) ?? null, body: Buffer.concat(chunks) }));
      res.on('error', (error) => reject(error instanceof OutboundFetchError ? error : new OutboundFetchError('NETWORK', 'The response could not be read.')));
    });
    const deadline = setTimeout(() => { request.destroy(new OutboundFetchError('TIMEOUT', 'The request took too long.')); }, timeoutMs);
    request.on('timeout', () => request.destroy(new OutboundFetchError('TIMEOUT', 'The request took too long.')));
    request.on('error', (error) => reject(error instanceof OutboundFetchError ? error : new OutboundFetchError('NETWORK', 'The request failed.')));
    request.on('close', () => clearTimeout(deadline));
    request.end();
  });
  remember(key, response, options.cacheTtlMs ?? 0);
  return response;
};

/** guardedFetch, parsed as a JSON object. */
export const guardedFetchJson = async <T = unknown>(raw: string, options: GuardedFetchOptions = {}): Promise<T> => {
  const response = await guardedFetch(raw, { accept: 'application/json', ...options });
  try {
    return JSON.parse(response.body.toString('utf8')) as T;
  } catch {
    throw new OutboundFetchError('BAD_CONTENT', 'The response is not JSON.');
  }
};
