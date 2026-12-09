import { NextResponse, type NextRequest } from 'next/server';
import { saveConnectedStripeAccount } from '@rental/db';
import { recordWebhook } from '@rental/platform';
import { connectConfigured, finishConnect, readConnectState } from '@rental/payments';
import { requireSettingsAccess } from '@/server/context';
import { db } from '@/server/db';
import { reportError } from '@rental/platform';

export const dynamic = 'force-dynamic';

/**
 * Back from Stripe's "Connect" page (payment plan, release 2). The state must be ours (signed, under 10 minutes
 * old, used once) and name the person who is signed in here, who must still manage this workspace's settings.
 * Only then is Stripe's one-time code swapped for the account id. Every outcome lands back on Settings › Payments.
 */
export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const state = readConnectState(q.get('state'));
  const back = (slug: string | null, result: string) => NextResponse.redirect(new URL(slug ? `/${slug}/settings/payments?stripe=${result}` : '/', request.nextUrl.origin));
  if (!state) return back(null, 'expired');
  if (q.get('error')) return back(state.slug, q.get('error') === 'access_denied' ? 'cancelled' : 'failed');
  const code = q.get('code');
  if (!code || !connectConfigured()) return back(state.slug, 'failed');
  try {
    const ctx = await requireSettingsAccess(state.slug);
    if (ctx.tenant.id !== state.tenantId || ctx.user.id !== state.userId) return back(state.slug, 'failed');
    // Used once: a replayed link (back button, shared URL) does nothing.
    if (!(await recordWebhook(db, 'stripe-connect-state', state.nonce, { tenant: state.tenantId }))) return back(state.slug, 'expired');
    const acct = await finishConnect(code);
    await saveConnectedStripeAccount(db, ctx.tenant.id, ctx.actor, acct);
    return back(state.slug, acct.chargesEnabled === false ? 'connected-pending' : 'connected');
  } catch (e) {
    reportError(e, { routeType: 'route', requestId: request.headers.get('x-request-id') });
    return back(state.slug, 'failed');
  }
}
