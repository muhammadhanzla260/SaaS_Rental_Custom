/**
 * The first path segments the events app serves itself (everything else must be a workspace address) and
 * which of them need no session. Used by src/proxy.ts; src/routes.test.ts checks them in CI.
 */
import type { ProxyConfig } from '@rental/edge/proxy';

const APP_ROUTES = new Set([
  'sign-in', 'sign-up', 'register', 'reset-password', 'verify-email', 'book', 'api', 'account', 'coach', 'console', 'invite', 'onboarding', 'orgs',
  'print', 'privacy', 'q', 'terms', '_next', 'icon.svg', 'favicon.ico', 'robots.txt', 'sitemap.xml',
  'manifest.webmanifest', '.well-known',
]);

const PUBLIC_ROUTES = new Set(['', 'sign-in', 'sign-up', 'register', 'reset-password', 'verify-email', 'book', 'invite', 'privacy', 'terms', 'q', 'api', '_next', 'icon.svg', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'manifest.webmanifest', '.well-known']);

/** The events app's cookie prefix, for sign-in (src/server/auth.ts) and the proxy alike, so they cannot drift apart (QA JG-S106-03). */
export const EVENTS_COOKIE_PREFIX = 'better-auth';

export const eventsProxyConfig: ProxyConfig = { routes: { app: APP_ROUTES, public: PUBLIC_ROUTES }, customerLinks: ['q'], cookiePrefix: EVENTS_COOKIE_PREFIX };
