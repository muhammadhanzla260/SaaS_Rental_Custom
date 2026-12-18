import { describe, expect, it } from 'vitest';
import { isPrivateIp, parseSyncUrl } from './website-net';

describe('website address checks', () => {
  it('refuses private, loopback, link-local and reserved IPs', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });
  it('allows public IPs', () => {
    for (const ip of ['8.8.8.8', '75.2.60.5', '172.32.0.1', '2606:4700::1111']) expect(isPrivateIp(ip), ip).toBe(false);
  });
  it('accepts a normal https address', () => {
    const r = parseSyncUrl('https://www.example.com/api/sync/products');
    expect(r.ok).toBe(true);
  });
  it('refuses http, credentials, localhost and bare hosts', () => {
    for (const u of ['http://www.example.com/x', 'https://user:pw@example.com/x', 'https://localhost/x', 'https://intranet/x', 'https://foo.internal/x', 'not a url', '']) {
      expect(parseSyncUrl(u).ok, u).toBe(false);
    }
  });
});
