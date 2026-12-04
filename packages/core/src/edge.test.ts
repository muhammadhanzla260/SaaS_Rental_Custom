import { describe, expect, it } from 'vitest';
import { addressTrustFromEnv, buildCsp, classifyPath, clientAddress, clientIpOf, EDGE_LIMITS, makeNonce, RateLimiter } from './edge';
import { slugSchema } from './settings';

describe('classifyPath', () => {
  it('knows app routes and which are public', () => {
    expect(classifyPath('/')).toEqual({ kind: 'app', segment: '', public: true });
    expect(classifyPath('/sign-in')).toMatchObject({ kind: 'app', public: true });
    expect(classifyPath('/q/abc')).toMatchObject({ kind: 'app', public: true });
    expect(classifyPath('/console')).toMatchObject({ kind: 'app', public: false });
    expect(classifyPath('/coach/acme')).toMatchObject({ kind: 'app', public: false });
  });

  it('treats slug-shaped paths as workspaces', () => {
    expect(classifyPath('/acme-rentals/orders')).toEqual({ kind: 'workspace', slug: 'acme-rentals' });
  });

  it('answers 404 for paths that cannot exist, including the /access flood case', () => {
    expect(classifyPath('/access')).toMatchObject({ kind: 'not_found', reason: 'reserved' });
    expect(classifyPath('/wp-login.php')).toMatchObject({ kind: 'not_found' });
    expect(classifyPath('/.env')).toMatchObject({ kind: 'not_found', reason: 'bad_segment' });
    expect(classifyPath('/A')).toMatchObject({ kind: 'not_found' });
    expect(classifyPath('/x"><script>')).toMatchObject({ kind: 'not_found', reason: 'bad_chars' });
    expect(classifyPath(`/${'a'.repeat(3000)}`)).toMatchObject({ kind: 'not_found', reason: 'too_long' });
  });

  it('workspace addresses can never collide with app routes', () => {
    for (const r of ['api', 'coach', 'console', 'orgs', 'print', 'q', 'access']) expect(slugSchema.safeParse(r).success).toBe(false);
  });
});

describe('RateLimiter', () => {
  it('cuts a loop off within the window and lets it back after', () => {
    const rl = new RateLimiter();
    const rule = { limit: 5, windowMs: 1000 };
    const t0 = 10_000;
    for (let i = 0; i < 5; i++) expect(rl.hit('ip', rule, t0 + i).ok).toBe(true);
    const r = rl.hit('ip', rule, t0 + 10);
    expect(r.ok).toBe(false);
    // Another client is unaffected.
    expect(rl.hit('other', rule, t0 + 10).ok).toBe(true);
    // Two windows later the previous window no longer counts.
    expect(rl.hit('ip', rule, t0 + 2500).ok).toBe(true);
  });

  it('weights the previous window (no burst at the boundary)', () => {
    const rl = new RateLimiter();
    const rule = { limit: 10, windowMs: 1000 };
    for (let i = 0; i < 10; i++) rl.hit('ip', rule, 1900 + i);
    // Just after the boundary 95% of the previous window still counts (9.5 of 10): one more, then refused.
    expect(rl.hit('ip', rule, 2050).ok).toBe(true);
    expect(rl.hit('ip', rule, 2051).ok).toBe(false);
  });

  it('blocks repeat offenders and bounds memory', () => {
    const rl = new RateLimiter(100);
    rl.block('bad', 60_000, 0);
    expect(rl.hit('bad', EDGE_LIMITS.all, 1000)).toMatchObject({ ok: false, blocked: true, retryAfterSec: 59 });
    expect(rl.isBlocked('bad', 61_000)).toBe(false);
    for (let i = 0; i < 1000; i++) rl.hit(`k${i}`, EDGE_LIMITS.all, 0);
    expect(rl.size()).toBeLessThanOrEqual(100);
  });
});

describe('clientAddress', () => {
  const h = (o: Record<string, string>) => ({ get: (n: string) => o[n] ?? null });
  it('uses the hop our proxy appended, not what the client sent, and groups IPv6 by /64 (QA JG-05)', () => {
    // The client forged 1.2.3.4; the proxy appended the real peer on the right.
    expect(clientAddress(h({ 'x-forwarded-for': '1.2.3.4, 203.0.113.5' }), { hops: 1 })).toBe('203.0.113.5');
    expect(clientAddress(h({ 'x-forwarded-for': '1.2.3.4, 203.0.113.5, 10.0.0.1' }), { hops: 2 })).toBe('203.0.113.5');
    expect(clientAddress(h({ 'x-forwarded-for': '9.9.9.9', 'x-real-ip': '203.0.113.7' }), { header: 'x-real-ip' })).toBe('203.0.113.7');
    expect(clientAddress(h({ 'x-forwarded-for': '2001:db8:1:2:3:4:5:6' }), { hops: 1 })).toBe('2001:db8:1:2::/64');
    expect(clientAddress(h({ 'x-forwarded-for': '<script>' }), { hops: 1 })).toBe('unknown');
    expect(clientAddress(h({}), { hops: 1 })).toBe('unknown');
    // Compressed IPv6 groups correctly (QA follow-up: '::1' became '::1::/64').
    expect(clientAddress(h({ 'x-forwarded-for': '::1' }), { hops: 1 })).toBe('0:0:0:0::/64');
    expect(clientAddress(h({ 'x-forwarded-for': '2001:db8::5' }), { hops: 1 })).toBe('2001:db8:0:0::/64');
  });
  it('the stored client IP is a real address (audit rows need a valid inet)', () => {
    expect(clientIpOf(h({ 'x-forwarded-for': '::1' }), { hops: 1 })).toBe('::1');
    expect(clientIpOf(h({ 'x-forwarded-for': '203.0.113.5' }), { hops: 1 })).toBe('203.0.113.5');
    expect(clientIpOf(h({ 'x-forwarded-for': '::ffff:203.0.113.5' }), { hops: 1 })).toBe('::ffff:203.0.113.5');
    expect(clientIpOf(h({ 'x-forwarded-for': '999.1.1.1' }), { hops: 1 })).toBeNull();
    expect(clientIpOf(h({ 'x-forwarded-for': '1::2::3' }), { hops: 1 })).toBeNull();
  });
  it('reads the trust settings from the environment', () => {
    expect(addressTrustFromEnv({})).toEqual({ header: null, hops: 1 });
    expect(addressTrustFromEnv({ CLIENT_IP_HEADER: 'X-Real-IP', TRUSTED_PROXY_HOPS: '2' })).toEqual({ header: 'x-real-ip', hops: 2 });
    expect(addressTrustFromEnv({ VERCEL: '1' })).toEqual({ header: 'x-real-ip', hops: 1 });
  });
});

describe('buildCsp', () => {
  it('is strict in production and allows HMR in development', () => {
    const nonce = makeNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    const prod = buildCsp({ nonce });
    expect(prod).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
    expect(prod).not.toContain('unsafe-eval');
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("object-src 'none'");
    expect(prod).toContain('upgrade-insecure-requests');
    expect(buildCsp({ nonce, https: false })).not.toContain('upgrade-insecure-requests');
    const dev = buildCsp({ nonce, dev: true });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain('ws:');
  });
});

describe('mfa policy', async () => {
  const { mfaRequirement, mfaMode } = await import('./security-policy');
  it('requires owners and admins in production, suggests in development', () => {
    expect(mfaMode({ NODE_ENV: 'production' })).toBe('on');
    expect(mfaMode({ NODE_ENV: 'development' })).toBe('warn');
    expect(mfaMode({ NODE_ENV: 'production', MFA_ENFORCE: 'off' })).toBe('off');
    expect(mfaRequirement(['owner'], 'on')).toBe('required');
    expect(mfaRequirement(['sales', 'admin'], 'warn')).toBe('suggested');
    expect(mfaRequirement(['sales', 'viewer'], 'on')).toBe('none');
  });
});
