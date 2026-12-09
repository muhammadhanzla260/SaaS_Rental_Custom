import { config } from 'dotenv';
import type { NextConfig } from 'next';
import { resolve } from 'node:path';

// One .env at the repo root serves the web app, worker and scripts.
config({ path: resolve(process.cwd(), '../../.env'), quiet: true });

/**
 * Sent with every page. No other site may show these pages in a frame (that would let it trick someone
 * into pressing "Sign & book" or "Charge"); links to other sites carry only our origin; the coach
 * portal may ask for the location and the camera, nothing else may.
 */
const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=(), payment=(self "https://js.stripe.com")' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
  // HTTPS only, for two years, subdomains included. Production only: in development it would pin localhost.
  ...(process.env.NODE_ENV === 'production' ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }] : []),
];
// The full Content-Security-Policy (with a per-request nonce) is set in src/proxy.ts; the
// frame-ancestors one above still covers static files the proxy skips.

const nextConfig: NextConfig = {
  transpilePackages: ['@rental/kernel', '@rental/auth', '@rental/edge', '@rental/cars', '@rental/core', '@rental/db', '@rental/platform', '@rental/platform-db', '@rental/messaging', '@rental/payments', '@rental/ui'],
  serverExternalPackages: ['postgres'],
  poweredByHeader: false,
  experimental: {
    // Vercel refuses bodies over 4.5 MB; uploads are 4 MB at most (photos are shrunk in the browser).
    serverActions: { bodySizeLimit: '4.5mb' },
  },
  headers: async () => [{ source: '/:path*', headers: securityHeaders }],
};

export default nextConfig;
