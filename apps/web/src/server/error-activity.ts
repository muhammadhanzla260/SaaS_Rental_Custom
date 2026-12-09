import 'server-only';
import { scrub } from '@rental/kernel';
import { resolveTenantMembership } from '@rental/platform';
import { cleanPath, sessionKeyOf, track } from './activity';
import { auth } from './auth';
import { db } from './db';

const NOT_WORKSPACE = new Set(['api', 'console', 'orgs', 'account', 'onboarding', 'sign-in', 'register', 'reset-password', 'verify-email', 'invite', 'q', 'book', 'print', 'privacy', 'terms', '_next']);

/**
 * A server error (page render, route handler, server action, proxy) in the platform activity log, tied
 * to the signed-in person and the workspace in the address when there is one. Never throws.
 */
export async function logServerError(input: {
  headers: Record<string, string | string[] | undefined>; path: string; method: string; routeType: string; routePath: string; reference: string; digest?: string; message: string;
}) {
  try {
    const h = new Headers();
    for (const [k, v] of Object.entries(input.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(', ') : v);
    const session = await auth.api.getSession({ headers: h }).catch(() => null);
    // Workspace from the address: /<slug>/..., /coach/<slug>/..., /onboarding/<slug>.
    const parts = input.path.split('?')[0]!.split('/').filter(Boolean);
    const slug = parts[0] === 'coach' || parts[0] === 'onboarding' ? parts[1] : parts[0] && !NOT_WORKSPACE.has(parts[0]) ? parts[0] : undefined;
    let tenantId: string | null = null;
    if (session && slug) {
      const resolved = await resolveTenantMembership(db, slug, session.user.id).catch(() => null);
      tenantId = resolved?.tenant.id ?? null;
    }
    if (!session && !tenantId) return; // anonymous visitors: the server log has it
    track({
      tenantId,
      userId: session?.user.id ?? null,
      sessionKey: sessionKeyOf(session?.session.token),
      kind: 'error',
      name: input.routeType === 'render' ? 'Page failed to load' : input.routeType === 'action' ? 'Server action crashed' : input.routeType === 'route' ? 'Request failed' : 'Server error',
      outcome: 'error',
      message: String(scrub(input.message.slice(0, 500))),
      path: cleanPath(input.path),
      requestId: h.get('x-request-id'),
      reference: input.reference,
      ip: h.get('x-rh-client-ip'),
      userAgent: h.get('user-agent'),
      meta: { method: input.method, routeType: input.routeType, route: input.routePath, digest: input.digest },
    });
  } catch {
    // Never makes an error worse.
  }
}
