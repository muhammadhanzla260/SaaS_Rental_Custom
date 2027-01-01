/** The first path segments the property app serves itself (everything else is a workspace address). */
import type { ProxyConfig } from '@rental/edge/proxy';

/** Staff invitations (invite), portals for owners, tenants, applicants and vendors, plus e-signing and the Plaid bank-link return. */
const PORTALS = ['invite', 'owner', 'owner-invite', 'tenant', 'tenant-invite', 'job', 'rentals', 'apply', 'sign', 'proposal', 'pay', 'plaid'];
/** Portals reached by an emailed or public link: they work without a session (each page checks its token or link). */
const PUBLIC_PORTALS = ['invite', 'owner-invite', 'tenant-invite', 'job', 'rentals', 'apply', 'sign', 'proposal', 'pay'];

const APP_ROUTES = new Set([
  'sign-in', 'register', 'reset-password', 'verify-email', 'account', 'console', 'api', 'privacy', 'terms', ...PORTALS, '_next', 'icon.svg', 'favicon.ico',
  'robots.txt', 'sitemap.xml', 'manifest.webmanifest', '.well-known',
]);
const PUBLIC_ROUTES = new Set(['', 'sign-in', 'register', 'reset-password', 'verify-email', 'privacy', 'terms', 'api', ...PUBLIC_PORTALS, '_next', 'icon.svg', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'manifest.webmanifest', '.well-known']);

/** First path segments that are never a workspace (activity log: which workspace an address belongs to). */
export const APP_ROUTE_SEGMENTS: ReadonlySet<string> = APP_ROUTES;

/** Its own sign-in cookie, so the events and property apps never share a session (decision A8). */
export const PROPERTY_COOKIE_PREFIX = 'rh-property';

/** Plaid Link (bank feeds) loads its script and frame from Plaid and talks to its API. */
const PLAID_CSP = { script: ['https://cdn.plaid.com'], connect: ['https://sandbox.plaid.com', 'https://production.plaid.com'], frame: ['https://cdn.plaid.com'] };

export const propertyProxyConfig: ProxyConfig = { routes: { app: APP_ROUTES, public: PUBLIC_ROUTES }, cookiePrefix: PROPERTY_COOKIE_PREFIX, csp: PLAID_CSP };
