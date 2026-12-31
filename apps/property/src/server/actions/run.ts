import 'server-only';
import { headers } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import { type ActionResult, scrub } from '@rental/kernel';
import { OrgError, reportError } from '@rental/platform';
import { actionNameFor, cleanPath, sessionKeyOf, track, workspaceOf } from '../activity';
import { ActionError, getSession } from '../context';

type Outcome = { outcome: 'ok' | 'fail' | 'error'; message: string | null; reference?: string | null; meta?: Record<string, unknown> };

/** Turns expected errors into a friendly result; anything else is logged and hidden behind a reference. Every call lands in the activity log. */
export async function run<T = undefined>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  const started = performance.now();
  try {
    const result = await fn();
    await record(started, result.ok
      ? { outcome: 'ok', message: result.message ?? null }
      : { outcome: 'fail', message: result.error, meta: result.fieldErrors ? { fields: result.fieldErrors } : undefined });
    return result;
  } catch (e) {
    const digest = (e as { digest?: unknown } | null)?.digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT')) {
      await record(started, { outcome: 'ok', message: `Went to ${cleanPath(digest.split(';')[2]) ?? 'another page'}` });
    } else if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK')) {
      await record(started, { outcome: 'fail', message: 'Not found or no access' });
    }
    unstable_rethrow(e);
    if (e instanceof OrgError || e instanceof ActionError) {
      await record(started, { outcome: 'fail', message: e.message });
      return { ok: false, error: e.message };
    }
    const requestId = await headers().then((h) => h.get('x-request-id')).catch(() => null);
    const reference = reportError(e, { routeType: 'action', requestId });
    await record(started, {
      outcome: 'error', message: `Something went wrong on our side. Reference: ${reference}`, reference,
      meta: { error: String(scrub(e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 500) : String(e).slice(0, 500))) },
    });
    return { ok: false, error: `Something went wrong on our side. Please try again. Reference: ${reference}` };
  }
}

/**
 * Writes one action to the activity log, tied to the signed-in person and to the workspace of the page
 * the action came from (only when they belong to it). Signed-out callers (public portals) are skipped.
 * Never throws.
 */
async function record(started: number, o: Outcome) {
  try {
    const h = await headers();
    const session = await getSession().catch(() => null);
    if (!session) return;
    const referer = h.get('referer');
    // Only a workspace this person belongs to (member, support session, or its owner/tenant portal).
    const where = await workspaceOf(referer, session.user.id, session.session.token);
    const action = actionNameFor(h.get('next-action'));
    track({
      tenantId: where.tenantId,
      userId: session.user.id,
      sessionKey: sessionKeyOf(session.session.token),
      kind: 'action',
      name: action.name,
      outcome: o.outcome,
      message: o.message,
      path: cleanPath(referer),
      durationMs: performance.now() - started,
      requestId: h.get('x-request-id'),
      reference: o.reference ?? null,
      ip: h.get('x-rh-client-ip'),
      userAgent: h.get('user-agent'),
      meta: { ...(action.fn ? { fn: action.fn, area: action.area } : {}), ...where.meta, ...o.meta },
    });
  } catch {
    // Logging must never change what the person sees.
  }
}
