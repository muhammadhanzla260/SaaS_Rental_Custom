/**
 * Edge guard: the cheap checks that run in `proxy.ts` before any page renders or any database call.
 * Pure and dependency-free (it is bundled into the proxy), so it is unit-tested here.
 *
 *  - classifyPath: is this a known route, a workspace address, or something that cannot exist?
 *  - RateLimiter: sliding-window counters per key, with a block list for repeat offenders.
 *  - buildCsp: the Content-Security-Policy with a per-request nonce.
 */

// --- workspace addresses ------------------------------------------------------------------

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
export const RESERVED_SLUGS = new Set([
  'api', 'app', 'admin', 'auth', 'invite', 'onboarding', 'sign-in', 'sign-up', 'register', 'settings', 'www',
  'help', 'support', 'status', 'billing', 'static', 'assets', 'files', 'l', 'crew', 'coach', 'public', 'docs',
  'owner', 'owner-invite', 'tenant', 'tenant-invite', 'job', 'rentals', 'apply', 'sign', 'console', 'platform', 'orgs', 'mail', 'blog', 'pricing', 'terms', 'privacy', 'quote', 'pay', 'q', 'print',
  'plaid', 'access', 'account', 'login', 'logout', 'verify-email', 'reset-password', 'book', 'signin', 'signup', 'wp-admin', 'wp-login.php', 'xmlrpc.php', 'phpmyadmin',
]);

/** First path segments the app serves itself (everything else must be a workspace address). */
export const APP_ROUTES = new Set([
  'sign-in', 'sign-up', 'register', 'reset-password', 'verify-email', 'book', 'api', 'account', 'coach', 'console', 'invite', 'owner', 'owner-invite', 'tenant', 'tenant-invite', 'job', 'rentals', 'apply', 'sign', 'onboarding', 'orgs', 'plaid',
  'print', 'privacy', 'q', 'terms', '_next', 'icon.svg', 'favicon.ico', 'robots.txt', 'sitemap.xml',
  'manifest.webmanifest', '.well-known',
]);

/** Routes that need no session (public pages and the auth API). */
const PUBLIC_ROUTES = new Set(['', 'sign-in', 'sign-up', 'register', 'reset-password', 'verify-email', 'book', 'invite', 'owner-invite', 'tenant-invite', 'job', 'rentals', 'apply', 'sign', 'privacy', 'terms', 'q', 'api', '_next', 'icon.svg', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'manifest.webmanifest', '.well-known']);

export type PathClass =
  /** A route the app serves; `public` means it works without signing in. */
  | { kind: 'app'; segment: string; public: boolean }
  /** Shaped like a workspace address (needs a session; the page itself checks membership). */
  | { kind: 'workspace'; slug: string }
  /** Cannot exist: answer 404 without rendering anything. */
  | { kind: 'not_found'; reason: 'bad_segment' | 'reserved' | 'too_long' | 'bad_chars' };

const SAFE_PATH = /^[A-Za-z0-9\-._~!$&'()*+,;=:@%/]*$/;

export function classifyPath(pathname: string): PathClass {
  if (pathname.length > 2048) return { kind: 'not_found', reason: 'too_long' };
  if (!SAFE_PATH.test(pathname)) return { kind: 'not_found', reason: 'bad_chars' };
  const first = pathname.split('/')[1] ?? '';
  if (first === '') return { kind: 'app', segment: '', public: true };
  if (APP_ROUTES.has(first)) return { kind: 'app', segment: first, public: PUBLIC_ROUTES.has(first) };
  if (RESERVED_SLUGS.has(first)) return { kind: 'not_found', reason: 'reserved' };
  if (!SLUG_RE.test(first)) return { kind: 'not_found', reason: 'bad_segment' };
  return { kind: 'workspace', slug: first };
}

// --- rate limiting --------------------------------------------------------------------------

export type LimitRule = { limit: number; windowMs: number };

export type LimitResult = { ok: true; remaining: number } | { ok: false; retryAfterSec: number; blocked: boolean };

type Counter = { windowStart: number; current: number; previous: number };

/**
 * Sliding-window counter (two fixed windows, the previous one weighted by how much of it still
 * overlaps). Memory is bounded: past `maxKeys` the oldest keys are dropped. One instance per process;
 * a shared store (Redis) replaces it when the app runs on several instances (plan: C4).
 */
export class RateLimiter {
  private readonly counters = new Map<string, Counter>();
  private readonly blocks = new Map<string, number>();

  constructor(private readonly maxKeys = 50_000) {}

  /** Count one hit for `key` under `rule`; refuse it when over the limit. */
  hit(key: string, rule: LimitRule, now = Date.now()): LimitResult {
    const until = this.blocks.get(key);
    if (until !== undefined) {
      if (until > now) return { ok: false, retryAfterSec: Math.ceil((until - now) / 1000), blocked: true };
      this.blocks.delete(key);
    }
    const windowStart = now - (now % rule.windowMs);
    let c = this.counters.get(key);
    if (!c) {
      c = { windowStart, current: 0, previous: 0 };
      this.set(key, c);
    } else if (c.windowStart !== windowStart) {
      const gap = (windowStart - c.windowStart) / rule.windowMs;
      c.previous = gap === 1 ? c.current : 0;
      c.current = 0;
      c.windowStart = windowStart;
    }
    const overlap = 1 - (now - windowStart) / rule.windowMs;
    const estimate = c.current + c.previous * overlap;
    if (estimate >= rule.limit) {
      const retryAfterSec = Math.max(1, Math.ceil((windowStart + rule.windowMs - now) / 1000));
      return { ok: false, retryAfterSec, blocked: false };
    }
    c.current += 1;
    return { ok: true, remaining: Math.max(0, Math.floor(rule.limit - estimate - 1)) };
  }

  /** Refuse every request from `key` for `ms`. */
  block(key: string, ms: number, now = Date.now()): void {
    this.blocks.set(key, now + ms);
    if (this.blocks.size > this.maxKeys) this.blocks.delete(this.blocks.keys().next().value!);
  }

  isBlocked(key: string, now = Date.now()): boolean {
    const until = this.blocks.get(key);
    return until !== undefined && until > now;
  }

  size(): number {
    return this.counters.size;
  }

  private set(key: string, c: Counter) {
    if (this.counters.size >= this.maxKeys) {
      // Drop the oldest tenth in insertion order (Map keeps it), so a flood of new keys can't grow memory.
      let drop = Math.ceil(this.maxKeys / 10);
      for (const k of this.counters.keys()) {
        this.counters.delete(k);
        if (--drop <= 0) break;
      }
    }
    this.counters.set(key, c);
  }
}

/** Default limits per client address. Tuned so a person never meets them and a loop is cut in seconds. */
export const EDGE_LIMITS = {
  /**
   * Every request that reaches the proxy. A production page view makes ~40 requests (route prefetches
   * included), so a person clicking quickly needs several hundred a minute; a loop still hits this in seconds.
   */
  all: { limit: 1200, windowMs: 60_000 },
  /** Writes: server actions, form posts, API posts. */
  write: { limit: 60, windowMs: 60_000 },
  /** Sign-in, sign-up, reset and one-time links. */
  auth: { limit: 20, windowMs: 60_000 },
  /** Requests for paths that cannot exist; past this the address is blocked. */
  notFound: { limit: 20, windowMs: 60_000 },
  notFoundBlockMs: 10 * 60_000,
  /** Writes by a signed-in person, counted per session: an office behind one address is not one person (QA AC-10). */
  sessionWrite: { limit: 240, windowMs: 60_000 },
  /** Customer links (/q/...): a person opens a handful; a guesser is cut early (QA AC-05). */
  customerLink: { limit: 60, windowMs: 60_000 },
  /** Workspace-shaped addresses opened without a session (each redirects to sign-in): past this, blocked (QA AC-11). */
  anonWorkspace: { limit: 60, windowMs: 60_000 },
  /** Largest request body accepted at all; uploads are 10 MB at most (QA AC-08). */
  maxBodyBytes: 12 * 1024 * 1024,
  /** Largest body for anything that is not an upload route. */
  maxSmallBodyBytes: 1024 * 1024,
} as const;

/** The client's address as the hosting edge reports it (first hop of x-forwarded-for). */
/**
 * Where the client address comes from. Only the hop our own proxy appended can be trusted: everything
 * to its left in X-Forwarded-For was sent by the client and can be forged (QA JG-05, AC-01).
 *   CLIENT_IP_HEADER    a header the platform sets and the client cannot (x-real-ip on Vercel, cf-connecting-ip behind Cloudflare)
 *                       (default on Vercel: x-real-ip)
 *   TRUSTED_PROXY_HOPS  proxies in front of the app that append to X-Forwarded-For (default 1: the
 *                       right-most entry, which the nearest proxy adds). A bare `next start` with no proxy
 *                       in front cannot know the client address: always run behind a proxy or set the header.
 */
export type AddressTrust = { header?: string | null; hops?: number };

export function addressTrustFromEnv(env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}): AddressTrust {
  const hops = Number.parseInt(env.TRUSTED_PROXY_HOPS ?? '', 10);
  // On Vercel the platform sets x-real-ip itself; a client cannot forge it.
  const header = env.CLIENT_IP_HEADER?.trim().toLowerCase() || (env.VERCEL ? 'x-real-ip' : null);
  return { header, hops: Number.isFinite(hops) && hops >= 1 ? hops : 1 };
}

/** The client's own address (as trusted above), or null. Stored in audit rows and sessions: a real IP. */
export function clientIpOf(headers: { get(name: string): string | null }, trust: AddressTrust = addressTrustFromEnv()): string | null {
  let ip = trust.header ? headers.get(trust.header)?.split(',')[0]?.trim() : undefined;
  if (!ip) {
    const hops = (headers.get('x-forwarded-for') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    ip = hops.length ? hops[Math.max(0, hops.length - (trust.hops ?? 1))] : headers.get('x-real-ip')?.trim();
  }
  if (!ip) return null;
  ip = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, ''); // [::1] and zone ids
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip.split('.').every((o) => Number(o) <= 255) ? ip : null;
  return expandIpv6(ip) ? ip.toLowerCase() : null;
}

/** 8 groups of an IPv6 address (handles "::" and an IPv4 tail), or null when it is not one. */
function expandIpv6(ip: string): string[] | null {
  if (!/^[0-9a-fA-F:.]+$/.test(ip) || (ip.match(/::/g) ?? []).length > 1) return null;
  let tail: string[] = [];
  const v4 = ip.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    const o = v4[1]!.split('.').map(Number);
    if (o.some((n) => n > 255)) return null;
    tail = [((o[0]! << 8) | o[1]!).toString(16), ((o[2]! << 8) | o[3]!).toString(16)];
    ip = ip.slice(0, -v4[1]!.length).replace(/:$/, '') || '::';
    if (ip.endsWith(':') && !ip.endsWith('::')) ip = ip.slice(0, -1);
  }
  const [head, rest] = ip.includes('::') ? ip.split('::') : [ip, null];
  const a = head ? head.split(':').filter((x) => x !== '') : [];
  const b = rest ? rest.split(':').filter((x) => x !== '') : [];
  const fill = 8 - tail.length - a.length - b.length;
  if (rest === null ? fill !== 0 : fill < 1) return null;
  const groups = [...a, ...Array(rest === null ? 0 : fill).fill('0'), ...b, ...tail];
  return groups.length === 8 && groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g)) ? groups.map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')) : null;
}

/** The rate-limit key for a client: its IPv4 address, or its IPv6 /64 (one host usually holds a whole /64). */
export function clientAddress(headers: { get(name: string): string | null }, trust: AddressTrust = addressTrustFromEnv()): string {
  const ip = clientIpOf(headers, trust);
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return ip;
  return `${expandIpv6(ip)!.slice(0, 4).join(':')}::/64`;
}

// --- content security policy ------------------------------------------------------------------

export type CspOptions = { nonce: string; dev?: boolean; reportUri?: string; /** Request arrived over https (adds upgrade-insecure-requests). Defaults to !dev. */ https?: boolean };

/**
 * Strict CSP: scripts only with this request's nonce ('strict-dynamic' lets Stripe.js and Mapbox load
 * what they need). Styles allow inline because React style attributes and the tenant theme are inline;
 * that does not allow script. Frames: Stripe only. Nobody may frame us.
 */
export function buildCsp({ nonce, dev = false, reportUri, https = !dev }: CspOptions): string {
  const d: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", 'https://cdn.plaid.com', ...(dev ? ["'unsafe-eval'"] : [])],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:', 'https://api.mapbox.com', 'https://*.stripe.com'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'", 'https://api.stripe.com', 'https://api.mapbox.com', 'https://events.mapbox.com', 'https://sandbox.plaid.com', 'https://production.plaid.com', ...(dev ? ['ws:', 'wss:'] : [])],
    'frame-src': ['https://js.stripe.com', 'https://hooks.stripe.com', 'https://cdn.plaid.com'],
    'worker-src': ["'self'", 'blob:'],
    'child-src': ['blob:'],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
    'manifest-src': ["'self'"],
  };
  const parts = Object.entries(d).map(([k, v]) => `${k} ${v.join(' ')}`);
  if (https) parts.push('upgrade-insecure-requests');
  if (reportUri) parts.push(`report-uri ${reportUri}`);
  return parts.join('; ');
}

/** A fresh nonce (base64 of 16 random bytes) using Web Crypto, available in every runtime. */
export function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
