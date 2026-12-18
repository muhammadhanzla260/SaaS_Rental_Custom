import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Workspaces choose the address Rent Hatch sends products to, so the server must never be pointed at
 * itself or at private networks (SSRF). https only, a real public host, no redirects (see website-sync.ts).
 */

/** Tests and local development only: lets the address be a local test server. Never honoured in production. */
const allowLocal = () => process.env.WEBSITE_SYNC_ALLOW_LOCAL === '1' && process.env.NODE_ENV !== 'production';

export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return true;
    if (x.startsWith('::ffff:')) return isPrivateIp(x.slice(7));
    if (x.startsWith('64:ff9b:') || x.startsWith('2002:') || x.startsWith('2001:db8') || x.startsWith('100:')) return true; // NAT64, 6to4, documentation, discard
    return /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff');
  }
  return true;
}

/** Parses the address a workspace typed; returns a clean URL or the reason it is refused. */
export function parseSyncUrl(input: string): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { ok: false, error: 'Enter the full address, like https://www.yoursite.com/api/sync/products.' };
  }
  if (allowLocal() && (url.protocol === 'http:' || url.protocol === 'https:')) { url.hash = ''; return { ok: true, url }; }
  if (url.protocol !== 'https:') return { ok: false, error: 'The address must start with https://.' };
  if (url.username || url.password) return { ok: false, error: 'Leave the user name and password out of the address.' };
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') && !isIP(host.replace(/^\[|\]$/g, ''))) return { ok: false, error: 'Enter a public website address.' };
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return { ok: false, error: 'Enter a public website address.' };
  if (url.port && url.port !== '443') return { ok: false, error: 'Use the standard https port (leave the :port out).' };
  url.hash = '';
  return { ok: true, url };
}

/** Resolves the host and refuses anything that lands on a private or reserved address. */
export async function assertPublicHost(url: URL): Promise<void> {
  if (allowLocal()) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error('That website address could not be found.');
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('That address is not a public website.');
}
