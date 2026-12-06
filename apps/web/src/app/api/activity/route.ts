import { z } from 'zod';
import { cleanPath, sessionKeyOf, track } from '@/server/activity';
import { getSession, getTenantContext } from '@/server/context';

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
const body = z.object({ slug: z.string().regex(/^[a-z0-9-]{3,40}$/).nullish(), events: z.array(event).max(50), sentAt: z.number().int().optional() });

const done = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });

export async function POST(request: Request) {
  try {
    if (Number(request.headers.get('content-length') ?? '0') > 64 * 1024) return done();
    const parsed = body.safeParse(await request.json().catch(() => null));
    if (!parsed.success || !parsed.data.events.length) return done();
    const session = await getSession();
    if (!session) return done();

    let tenantId: string | null = null;
    let support = false;
    if (parsed.data.slug) {
      // The same membership check as every workspace page; no access means the events are dropped.
      const ctx = await getTenantContext(parsed.data.slug).catch(() => null);
      if (!ctx) return done();
      tenantId = ctx.tenant.id;
      support = !!ctx.impersonation;
    }
    const sessionKey = sessionKeyOf(session.session.token);
    const ip = request.headers.get('x-rh-client-ip');
    const userAgent = request.headers.get('user-agent');
    const now = Date.now();
    // Browser clocks drift: shift the batch by (our clock - theirs at send time), so a page opened right after
    // signing in never shows before the sign-in. Without sentAt (an older tab), the browser time is used if it is
    // within 10 minutes of ours. Never later than now.
    const skew = parsed.data.sentAt && Math.abs(parsed.data.sentAt - now) < 86_400_000 ? now - parsed.data.sentAt : 0;
    const when = (at?: number) => {
      if (!at) return new Date(now);
      const t = at + skew;
      return Math.abs(t - now) < 600_000 ? new Date(Math.min(t, now)) : new Date(now);
    };
    track(parsed.data.events.map((e) => ({
      at: when(e.at),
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
      meta: support ? { ...e.meta, support: true } : (e.meta ?? null),
    })));
  } catch {
    // Logging never fails loudly.
  }
  return done();
}
