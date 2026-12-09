import 'server-only';
import { headers } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import type { ActionResult } from '@rental/kernel';
import { OrgError, reportError } from '@rental/platform';
import { ActionError } from '../context';

/** Turns expected errors into a friendly result; anything else is logged and hidden behind a reference. */
export async function run<T = undefined>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await fn();
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof OrgError || e instanceof ActionError) return { ok: false, error: e.message };
    const requestId = await headers().then((h) => h.get('x-request-id')).catch(() => null);
    const reference = reportError(e, { routeType: 'action', requestId });
    return { ok: false, error: `Something went wrong on our side. Please try again. Reference: ${reference}` };
  }
}
