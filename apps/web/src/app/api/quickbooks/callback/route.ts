import { after, NextResponse, type NextRequest } from 'next/server';
import { queueActiveProducts, saveAccountingConnection } from '@rental/db';
import { recordWebhook } from '@rental/platform';
import { exchangeQboCode, qboClient, quickbooksConfigured, quickbooksEnvironment, readQboState, syncQuickBooks } from '@rental/payments';
import { track } from '@/server/activity';
import { requireSettingsAccess } from '@/server/context';
import { db } from '@/server/db';
import { reportError } from '@rental/platform';

export const dynamic = 'force-dynamic';
// Setting QuickBooks up (accounts, items) and the first send run after the redirect: allow them the time.
export const maxDuration = 120;

type Outcome = 'connected' | 'cancelled' | 'expired' | 'failed';

/**
 * Back from Intuit's "Connect to QuickBooks" page. The state must be ours (signed, under 10 minutes, used once) and name
 * the person signed in here, who must still manage this workspace's settings. Then the one-time code becomes tokens,
 * sending is switched on, and Rent Hatch sets QuickBooks up (after the redirect, so the person is not kept waiting).
 * Every outcome, with its reason, goes to the platform owner's activity log.
 */
export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const state = readQboState(q.get('state'));
  const log = (outcome: Outcome, reason: string) => track({
    tenantId: state?.tenantId ?? null, userId: state?.userId ?? null, kind: 'action', name: 'QuickBooks connection',
    outcome: outcome === 'connected' ? 'ok' : outcome === 'cancelled' ? 'info' : 'fail', message: `${outcome}: ${reason}`.slice(0, 2000),
    path: '/api/quickbooks/callback', requestId: request.headers.get('x-request-id'), meta: { provider: 'quickbooks', outcome },
  });
  const back = (slug: string | null, result: Outcome, reason: string) => {
    log(result, reason);
    return NextResponse.redirect(new URL(slug ? `/${slug}/settings/accounting?qbo=${result}` : '/', request.nextUrl.origin));
  };
  if (!state) return back(null, 'expired', 'The sign-in link was not ours, was changed, or is older than 10 minutes.');
  const err = q.get('error');
  if (err) {
    const why = (q.get('error_description') || err).slice(0, 300);
    return back(state.slug, err === 'access_denied' ? 'cancelled' : 'failed', err === 'access_denied' ? 'Cancelled on the QuickBooks page.' : `QuickBooks returned an error: ${why}`);
  }
  const code = q.get('code');
  const realmId = q.get('realmId');
  if (!quickbooksConfigured()) return back(state.slug, 'failed', 'QBO_CLIENT_ID / QBO_CLIENT_SECRET are not set on this server.');
  if (!code || !realmId || !/^\d{1,30}$/.test(realmId)) return back(state.slug, 'failed', 'QuickBooks sent no code or company id back.');
  try {
    const ctx = await requireSettingsAccess(state.slug);
    if (ctx.tenant.id !== state.tenantId || ctx.user.id !== state.userId) return back(state.slug, 'failed', 'Signed in here as someone else (or another workspace) than who started the connection.');
    if (!(await recordWebhook(db, 'qbo-connect-state', state.nonce, { tenant: state.tenantId }))) return back(state.slug, 'expired', 'That sign-in link was already used.');
    const base = process.env.APP_URL || process.env.BETTER_AUTH_URL || request.nextUrl.origin;
    let t: Awaited<ReturnType<typeof exchangeQboCode>>;
    try {
      t = await exchangeQboCode(code, `${base}/api/quickbooks/callback`);
    } catch (e) {
      return back(state.slug, 'failed', `Intuit refused the code: ${(e as Error).message} (check the redirect URI and the app keys for ${quickbooksEnvironment()}).`);
    }
    const env = quickbooksEnvironment();
    const companyName = await qboClient({ env, realmId, token: async () => t.accessToken }).companyName().catch(() => null);
    await saveAccountingConnection(db, ctx.tenant.id, ctx.actor, { environment: env, realmId, companyName, ...t });
    await queueActiveProducts(db, ctx.tenant.id);
    after(async () => {
      try {
        await syncQuickBooks(db, ctx.tenant.id, { userId: ctx.user.id, budgetMs: 100_000 });
      } catch (e) {
        reportError(e, { routeType: 'route', path: '/api/quickbooks/callback (setup)' });
      }
    });
    return back(state.slug, 'connected', `Connected to ${companyName ?? 'a QuickBooks company'} (${env}, company ${realmId}). Setting it up now.`);
  } catch (e) {
    const reference = reportError(e, { routeType: 'route', requestId: request.headers.get('x-request-id') });
    return back(state.slug, 'failed', `${(e as Error).message} Reference: ${reference}`);
  }
}
