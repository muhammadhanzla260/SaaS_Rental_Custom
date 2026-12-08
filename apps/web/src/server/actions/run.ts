import 'server-only';
import { headers } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import { scrub } from '@rental/core';
import { OrgError } from '@rental/platform';
import type { ActionResult } from '@/lib/result';
import { actionNameFor, cleanPath, sessionKeyOf, track } from '../activity';
import { ActionError, getSession } from '../context';
import { reportError } from '../log';
import { inActionScope, type Holder } from '../scope';

type Outcome = { outcome: 'ok' | 'fail' | 'error'; message: string | null; reference?: string | null; meta?: Record<string, unknown> };

/** Turns expected errors into a friendly result; anything else is logged and hidden. Every call lands in the activity log. */
export async function run<T = undefined>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  const started = performance.now();
  const holder: Holder = { locationIds: null };
  try {
    const result = await inActionScope(fn, holder);
    await record(holder, started, result.ok
      ? { outcome: 'ok', message: result.message ?? null }
      : { outcome: 'fail', message: result.error, meta: result.fieldErrors ? { fields: result.fieldErrors } : undefined });
    return result;
  } catch (e) {
    const digest = (e as { digest?: unknown } | null)?.digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT')) {
      await record(holder, started, { outcome: 'ok', message: `Went to ${cleanPath(digest.split(';')[2]) ?? 'another page'}` });
    } else if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK')) {
      await record(holder, started, { outcome: 'fail', message: 'Not found or no access' });
    }
    unstable_rethrow(e);
    if (e instanceof OrgError || e instanceof ActionError) {
      await record(holder, started, { outcome: 'fail', message: e.message });
      return { ok: false, error: e.message };
    }
    const requestId = await headers().then((h) => h.get('x-request-id')).catch(() => null);
    const reference = reportError(e, { routeType: 'action', requestId, tenantId: holder.who?.tenantId, userId: holder.who?.userId });
    await record(holder, started, {
      outcome: 'error', message: `Something went wrong on our side. Reference: ${reference}`, reference,
      meta: { error: String(scrub(e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 500) : String(e).slice(0, 500))) },
    });
    return { ok: false, error: `Something went wrong on our side. Please try again. Reference: ${reference}` };
  }
}

/** Writes one action to the activity log. Never throws. */
async function record(holder: Holder, started: number, o: Outcome) {
  try {
    const h = await headers();
    const who = holder.who;
    let userId = who?.userId ?? null;
    let sessionKey = who?.sessionKey ?? null;
    if (!userId) {
      // Actions outside a workspace (account, onboarding start): still tied to the person if signed in.
      const session = await getSession().catch(() => null);
      userId = session?.user.id ?? null;
      sessionKey = sessionKeyOf(session?.session.token);
    }
    const action = actionNameFor(h.get('next-action'));
    track({
      tenantId: who?.tenantId ?? null,
      userId,
      sessionKey,
      kind: 'action',
      name: action.name,
      outcome: o.outcome,
      message: o.message,
      path: cleanPath(h.get('referer')),
      durationMs: performance.now() - started,
      requestId: h.get('x-request-id'),
      reference: o.reference ?? null,
      ip: h.get('x-rh-client-ip'),
      userAgent: h.get('user-agent'),
      meta: { ...(action.fn ? { fn: action.fn, area: action.area } : {}), ...(who?.support ? { support: true } : {}), ...o.meta },
    });
  } catch {
    // Logging must never change what the person sees.
  }
}

export async function readUpload(file: FormDataEntryValue | null) {
  if (!file || typeof file === 'string' || file.size === 0) return null;
  return { bytes: Buffer.from(await file.arrayBuffer()), mime: file.type, filename: file.name || 'upload' };
}
