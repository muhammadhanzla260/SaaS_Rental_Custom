import { config } from 'dotenv';
import type { NextConfig } from 'next';
import { resolve } from 'node:path';

// The property app has its own env file and database (plan S6-03): .env.property at the repo root.
process.env.RH_APP ??= 'property';
if (process.env.RH_APP !== 'property') throw new Error(`RH_APP is "${process.env.RH_APP}", but this is the property app.`);
const loaded = config({ path: resolve(process.cwd(), '../../.env.property'), quiet: true });
if (loaded.parsed?.RH_APP && loaded.parsed.RH_APP !== 'property') throw new Error('.env.property names another app in RH_APP.');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), microphone=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
  ...(process.env.NODE_ENV === 'production' ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }] : []),
];

const nextConfig: NextConfig = {
  transpilePackages: ['@rental/kernel', '@rental/auth', '@rental/edge', '@rental/platform', '@rental/platform-db', '@rental/messaging', '@rental/property', '@rental/ui'],
  serverExternalPackages: ['postgres'],
  poweredByHeader: false,
  // Uploads are up to 4 MB a form; Next stops at 1 MB unless told otherwise (the host stops at 4.5 MB).
  experimental: { serverActions: { bodySizeLimit: '4.5mb' } },
  headers: async () => [{ source: '/:path*', headers: securityHeaders }],
};

export default nextConfig;
