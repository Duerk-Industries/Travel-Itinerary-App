import dns from 'node:dns';
import { assertAllowedUrl, guardedFetch, guardedLookup, isBlockedAddress, OutboundFetchError } from '../../src/agents/core/outboundFetchGuard';

describe('outbound fetch guard', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::10.0.0.1', '2001:db8::1', '2002::1',
    'not-an-ip',
  ])('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows public address %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });

  it.each([
    'http://example.com/a', 'ftp://example.com/a', 'https://user:pw@example.com/', 'https://example.com:8443/',
    'https://localhost/', 'https://metadata.google.internal/computeMetadata/v1/', 'https://printer.local/',
    'https://169.254.169.254/latest/meta-data/', 'https://[::1]/', 'https://10.0.0.1/', 'not a url',
  ])('refuses %s before any network access', (url) => {
    expect(() => assertAllowedUrl(url)).toThrow(OutboundFetchError);
  });

  it('accepts a public https URL', () => {
    expect(assertAllowedUrl('https://client.example.com/oauth/metadata.json').hostname).toBe('client.example.com');
  });

  it('refuses the whole DNS answer when any address is private (no partial use, no rebinding window)', (done) => {
    const spy = jest.spyOn(dns, 'lookup').mockImplementation(((_host: string, _opts: unknown, cb: (e: null, a: dns.LookupAddress[]) => void) => {
      cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]);
    }) as unknown as typeof dns.lookup);
    guardedLookup('rebind.example.com', {}, (error) => {
      spy.mockRestore();
      expect(error).toBeInstanceOf(OutboundFetchError);
      done();
    });
  });

  it('fails a fetch whose host resolves to a blocked address', async () => {
    const spy = jest.spyOn(dns, 'lookup').mockImplementation(((_host: string, _opts: unknown, cb: (e: null, a: dns.LookupAddress[]) => void) => {
      cb(null, [{ address: '127.0.0.1', family: 4 }]);
    }) as unknown as typeof dns.lookup);
    try {
      await expect(guardedFetch('https://sneaky.example.com/metadata.json', { timeoutMs: 2000 })).rejects.toMatchObject({ code: 'ADDRESS_NOT_ALLOWED' });
    } finally {
      spy.mockRestore();
    }
  });
});
