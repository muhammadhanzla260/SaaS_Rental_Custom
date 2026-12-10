import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { checkRoutes, createProxy } from './proxy';

const routes = { app: new Set(['sign-in', 'q', 'console', 'api']), public: new Set(['', 'sign-in', 'q', 'api']) };
const cookiePrefix = 'better-auth';
const req = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(new URL(path, 'http://localhost:3000'), { method: init.method ?? 'GET', headers: { 'x-real-ip': '203.0.113.7', ...init.headers } });

describe('checkRoutes', () => {
  it('accepts routes that can never be a workspace address', () => {
    expect(() => checkRoutes({ cookiePrefix, routes, customerLinks: ['q'] })).not.toThrow();
  });

  it('refuses an app route that is a valid workspace address', () => {
    expect(() => checkRoutes({ cookiePrefix, routes: { app: new Set(['tenants']), public: new Set() } })).toThrow(/"tenants" is a valid workspace address/);
  });

  it('refuses a public route or customer link that the app does not serve', () => {
    expect(() => checkRoutes({ cookiePrefix, routes: { app: new Set(['sign-in']), public: new Set(['terms']) } })).toThrow(/public route "terms"/);
    expect(() => checkRoutes({ cookiePrefix, routes, customerLinks: ['console'] })).toThrow(/customer link "console"/);
  });

  it('requires a cookie prefix', () => {
    expect(() => createProxy({ routes, cookiePrefix: '' })).toThrow(/Invalid cookie prefix/);
  });

  it('runs when the proxy is created', () => {
    expect(() => createProxy({ cookiePrefix, routes: { app: new Set(['tenants']), public: new Set() } })).toThrow(/Invalid proxy routes/);
  });
});

describe('createProxy', () => {
  it('answers 404 without rendering for paths that cannot exist', async () => {
    const res = createProxy({ routes, cookiePrefix })(req('/wp-login.php'));
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toContain('public');
    expect(await res.text()).toContain('Go to my organizations');
  });

  it('sends pages that need a session to sign-in, keeping where they were going', () => {
    const p = createProxy({ routes, cookiePrefix, signInPath: '/sign-in' });
    for (const path of ['/console', '/acme-rentals/orders?x=1']) {
      const res = p(req(path));
      expect(res.status).toBe(307);
      expect(new URL(res.headers.get('location')!).search).toBe(`?next=${encodeURIComponent(path)}`);
    }
  });

  it("reads the session from the app's own cookie prefix only", () => {
    const signedIn = (cookie: string) => req('/console', { headers: { cookie } });
    const events = createProxy({ routes, cookiePrefix });
    const property = createProxy({ routes, cookiePrefix: 'rh-property' });
    expect(events(signedIn('better-auth.session_token=abc.def')).status).toBe(200);
    expect(property(signedIn('better-auth.session_token=abc.def')).status).toBe(307);
    expect(property(signedIn('rh-property.session_token=abc.def')).status).toBe(200);
    expect(events(signedIn('rh-property.session_token=abc.def')).status).toBe(307);
  });

  it('lets public pages through with a nonce CSP and a request id', () => {
    const res = createProxy({ routes, cookiePrefix })(req('/sign-in'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toMatch(/nonce-/);
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('limits customer links more tightly than other pages', () => {
    const p = createProxy({ routes, cookiePrefix, customerLinks: ['q'] });
    const statuses = Array.from({ length: 80 }, () => p(req('/q/abc')).status);
    expect(statuses).toContain(429);
    // Another public page from the same address is still served.
    expect(createProxy({ routes, cookiePrefix })(req('/sign-in')).status).toBe(200);
  });

  it('blocks an address that keeps probing paths that cannot exist', () => {
    const p = createProxy({ routes, cookiePrefix });
    let status = 0;
    for (let i = 0; i < 200 && status !== 429; i++) status = p(req(`/.env${i}`)).status;
    expect(status).toBe(429);
    // Blocked everywhere, not only on 404 paths.
    expect(p(req('/sign-in')).status).toBe(429);
  });

  it('refuses bodies over the limit before anything reads them', () => {
    const res = createProxy({ routes, cookiePrefix })(req('/sign-in', { method: 'POST', headers: { 'content-length': String(50 * 1024 * 1024) } }));
    expect(res.status).toBe(413);
  });
});
