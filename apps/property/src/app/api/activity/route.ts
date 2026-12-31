import { z } from 'zod';
import { cleanPath, sessionKeyOf, track, workspaceOf } from '@/server/activity';
import { isUnattended } from '@/lib/activity-human';
import { getSession } from '@/server/context';

export const dynamic = 'force-dynamic';

/**
 * Browser events for the platform activity log (components/activity-tracker.tsx): pages opened, clicks,
 * messages shown, browser errors. Who and which workspace come from the session and the membership
 * check here, never from the browser. Signed-out visitors are ignored. Always answers 204 quickly.
 */

const event = z.object({
  at: z.number().int().optional(),
  kind: z.enum(['page', 'click', 'ui', 'client_error']),
  name: z.string().max(200),
  outcome: z.enum(['ok', 'fail', 'error', 'info']).optional(),
  message: z.string().max(1000).nullish(),
  path: z.string().max(500).nullish(),
  durationMs: z.number().int().min(0).max(86_400_000).nullish(),
  meta: z.record(z.string(), z.unknown()).nullish(),
});
const body = z.object({ slug: z.string().regex(/^[a-z0-9-]{3,40}$/).nullish(), portal: z.enum(['owner', 'tenant']).nullish(), events: z.array(event).max(50) });

const done = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });

export async function POST(request: Request) {
  try {
    if (Number(request.headers.get('content-length') ?? '0') > 64 * 1024) return done();
    const parsed = body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return done();
    // Also drops them from tabs still running an older version of the tracker.
    const events = parsed.data.events.filter((e) => !isUnattended(e.name));
    if (!events.length) return done();
    const session = await getSession();
    if (!session) return done();

    let tenantId: string | null = null;
    let where: Record<string, unknown> = {};
    if (parsed.data.slug) {
      // The same checks as the pages: a member (or support session), or that workspace's owner/tenant portal. No access, no events.
      const found = await workspaceOf(parsed.data.portal ? `/${parsed.data.portal}/${parsed.data.slug}` : `/${parsed.data.slug}`, session.user.id, session.session.token);
      if (!found.tenantId) return done();
      tenantId = found.tenantId;
      where = found.meta;
    }
    const sessionKey = sessionKeyOf(session.session.token);
    const ip = request.headers.get('x-rh-client-ip');
    const userAgent = request.headers.get('user-agent');
    const now = Date.now();
    track(events.map((e) => ({
      // The browser clock is trusted only within 10 minutes of ours.
      at: e.at && Math.abs(e.at - now) < 600_000 ? new Date(e.at) : new Date(now),
      tenantId,
      userId: session.user.id,
      sessionKey,
      kind: e.kind,
      name: e.name,
      outcome: e.outcome ?? 'info',
      message: e.message ?? null,
      path: cleanPath(e.path),
      durationMs: e.durationMs ?? null,
      ip,
      userAgent,
      meta: Object.keys(where).length ? { ...e.meta, ...where } : (e.meta ?? null),
    })));
  } catch {
    // Logging never fails loudly.
  }
  return done();
}
