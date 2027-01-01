import 'server-only';
import { scrub } from '@rental/kernel';
import { cleanPath, sessionKeyOf, track, workspaceOf } from './activity';
import { auth } from './auth';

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
    if (!session) return; // anonymous visitors and public links: the server log has it
    const where = await workspaceOf(input.path, session.user.id, session.session.token);
    track({
      tenantId: where.tenantId,
      userId: session.user.id,
      sessionKey: sessionKeyOf(session.session.token),
      kind: 'error',
      name: input.routeType === 'render' ? 'Page failed to load' : input.routeType === 'action' ? 'Server action crashed' : input.routeType === 'route' ? 'Request failed' : 'Server error',
      outcome: 'error',
      message: String(scrub(input.message.slice(0, 500))),
      path: cleanPath(input.path),
      requestId: h.get('x-request-id'),
      reference: input.reference,
      ip: h.get('x-rh-client-ip'),
      userAgent: h.get('user-agent'),
      meta: { method: input.method, routeType: input.routeType, route: input.routePath, digest: input.digest, ...where.meta },
    });
  } catch {
    // Never makes an error worse.
  }
}
