/**
 * The first thing every request meets (Next 16 "proxy", formerly middleware). Cheap checks only:
 * no database, no session lookup, no rendering. The firewall and DDoS protection in front of the
 * host come first; this is the layer behind them (plan section 13).
 *
 *  1. Rate limits per client address (all requests, writes, sign-in). Over the limit: 429 + Retry-After.
 *  2. Paths that cannot exist (not an app route, not shaped like a workspace address) get a tiny 404
 *     that the edge may cache. An address that keeps asking for them is blocked for 10 minutes.
 *  3. Workspace and staff pages without a session cookie go to sign-in without rendering.
 *  4. A fresh nonce and a strict Content-Security-Policy on every page, and a request id (x-request-id).
 *
 * Limits are counted per server instance; the shared Redis store replaces this in C4.
 */
import { getSessionCookie } from 'better-auth/cookies';
import { type NextRequest, NextResponse } from 'next/server';
import { buildCsp, classifyPath, clientAddress, clientIpOf, EDGE_LIMITS, makeNonce, RateLimiter } from '@rental/core/edge';

const limiter = new RateLimiter();
const dev = process.env.NODE_ENV !== 'production';
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

const NOT_FOUND_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Page not found</title><style>body{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;color:#1f2328;background:#fff}' +
  '@media (prefers-color-scheme:dark){body{color:#e6e6e6;background:#111}}a{color:inherit}</style></head>' +
  '<body><main style="text-align:center;padding:16px"><h1 style="font-size:24px">Page not found</h1><p><a href="/">Go to my organizations</a></p></main></body></html>';

function notFound(): NextResponse {
  return new NextResponse(NOT_FOUND_HTML, {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Shared caches may keep it: the answer is the same for everyone and costs nothing to repeat.
      'cache-control': 'public, max-age=300, s-maxage=3600',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'x-content-type-options': 'nosniff',
    },
  });
}

function tooMany(retryAfterSec: number): NextResponse {
  return new NextResponse('Too many requests. Please wait a moment and try again.', {
    status: 429,
    headers: { 'retry-after': String(retryAfterSec), 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
  });
}

function tooLarge(): NextResponse {
  return new NextResponse('That upload is too large. Files must be 10 MB or smaller.', { status: 413, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
}

export function proxy(request: NextRequest) {
  const ip = clientAddress(request.headers);
  const { pathname, search } = request.nextUrl;

  if (limiter.isBlocked(`nf:${ip}`)) return tooMany(Math.ceil(EDGE_LIMITS.notFoundBlockMs / 1000));
  const all = limiter.hit(`all:${ip}`, EDGE_LIMITS.all);
  if (!all.ok) return tooMany(all.retryAfterSec);

  const cls = classifyPath(pathname);
  if (cls.kind === 'not_found') {
    const nf = limiter.hit(`nf:${ip}`, EDGE_LIMITS.notFound);
    if (!nf.ok) limiter.block(`nf:${ip}`, EDGE_LIMITS.notFoundBlockMs);
    return notFound();
  }

  // Bodies too big are refused before anything reads them (QA AC-08). Server actions carry uploads.
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > EDGE_LIMITS.maxBodyBytes) return tooLarge();

  // Customer links: a tighter limit than the rest, before any database lookup (QA AC-05).
  if (cls.kind === 'app' && cls.segment === 'q') {
    const q = limiter.hit(`q:${ip}`, EDGE_LIMITS.customerLink);
    if (!q.ok) return tooMany(q.retryAfterSec);
  }

  const session = getSessionCookie(request);
  if (!READS.has(request.method)) {
    const auth = pathname.startsWith('/api/auth/');
    if (auth && length > EDGE_LIMITS.maxSmallBodyBytes) return tooLarge();
    // Signed-in staff are counted per session (an office shares one address); others per address (QA AC-10).
    const w = auth
      ? limiter.hit(`auth:${ip}`, EDGE_LIMITS.auth)
      : session
        ? limiter.hit(`write-s:${session.slice(0, 32)}`, EDGE_LIMITS.sessionWrite)
        : limiter.hit(`write:${ip}`, EDGE_LIMITS.write);
    if (!w.ok) return tooMany(w.retryAfterSec);
    // One address cannot spend more than the per-address write budget times 8, however many sessions it holds.
    if (session && !auth) {
      const all = limiter.hit(`write-ip:${ip}`, { limit: EDGE_LIMITS.write.limit * 8, windowMs: EDGE_LIMITS.write.windowMs });
      if (!all.ok) return tooMany(all.retryAfterSec);
    }
  }

  const needsSession = cls.kind === 'workspace' || (cls.kind === 'app' && !cls.public);
  if (needsSession && READS.has(request.method) && !session) {
    // Guessing workspace addresses without a session: each costs only a redirect, but past a limit the
    // address is blocked like any other prober (QA AC-11).
    if (cls.kind === 'workspace') {
      const a = limiter.hit(`anon-ws:${ip}`, EDGE_LIMITS.anonWorkspace);
      if (!a.ok) {
        limiter.block(`nf:${ip}`, EDGE_LIMITS.notFoundBlockMs);
        return tooMany(Math.ceil(EDGE_LIMITS.notFoundBlockMs / 1000));
      }
    }
    const url = request.nextUrl.clone();
    url.pathname = '/sign-in';
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }

  const nonce = makeNonce();
  // Behind Vercel the original scheme is in x-forwarded-proto; a plain-http local production run must not upgrade.
  const https = (request.headers.get('x-forwarded-proto') ?? request.nextUrl.protocol.replace(':', '')) === 'https';
  const csp = buildCsp({ nonce, dev, https });
  const requestHeaders = new Headers(request.headers);
  // One id per request, in logs and error reports, and returned so support can find a request.
  const requestId = crypto.randomUUID();
  requestHeaders.set('x-request-id', requestId);
  // The one client address everyone downstream uses (auth limits, audit). Overwrites anything the client sent.
  // A real address (better-auth stores it on sessions); limits downstream group IPv6 themselves.
  const realIp = clientIpOf(request.headers);
  if (realIp) requestHeaders.set('x-rh-client-ip', realIp);
  else requestHeaders.delete('x-rh-client-ip');
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', csp);
  response.headers.set('x-request-id', requestId);
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
