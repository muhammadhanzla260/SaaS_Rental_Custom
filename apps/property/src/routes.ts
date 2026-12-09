/** The first path segments the property app serves itself (everything else is a workspace address). */
import type { ProxyConfig } from '@rental/edge/proxy';

const APP_ROUTES = new Set([
  'sign-in', 'register', 'reset-password', 'verify-email', 'api', 'privacy', 'terms', '_next', 'icon.svg', 'favicon.ico',
  'robots.txt', 'sitemap.xml', 'manifest.webmanifest', '.well-known',
]);
const PUBLIC_ROUTES = new Set(['', 'sign-in', 'register', 'reset-password', 'verify-email', 'privacy', 'terms', 'api', '_next', 'icon.svg', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'manifest.webmanifest', '.well-known']);

/** Its own sign-in cookie, so the events and property apps never share a session (decision A8). */
export const PROPERTY_COOKIE_PREFIX = 'rh-property';

export const propertyProxyConfig: ProxyConfig = { routes: { app: APP_ROUTES, public: PUBLIC_ROUTES }, cookiePrefix: PROPERTY_COOKIE_PREFIX };
