/**
 * The events app's proxy (Next 16 "proxy", formerly middleware). The checks live in @rental/edge/proxy
 * and are the same in every app; this file says which first path segments the events app serves itself
 * (everything else must be a workspace address) and which need no session.
 */
import { createProxy } from '@rental/edge/proxy';

const APP_ROUTES = new Set([
  'sign-in', 'sign-up', 'register', 'reset-password', 'verify-email', 'book', 'api', 'account', 'coach', 'console', 'invite', 'onboarding', 'orgs',
  'print', 'privacy', 'q', 'terms', '_next', 'icon.svg', 'favicon.ico', 'robots.txt', 'sitemap.xml',
  'manifest.webmanifest', '.well-known',
]);

const PUBLIC_ROUTES = new Set(['', 'sign-in', 'sign-up', 'register', 'reset-password', 'verify-email', 'book', 'invite', 'privacy', 'terms', 'q', 'api', '_next', 'icon.svg', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'manifest.webmanifest', '.well-known']);

export const proxy = createProxy({ routes: { app: APP_ROUTES, public: PUBLIC_ROUTES }, customerLinks: ['q'] });

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
