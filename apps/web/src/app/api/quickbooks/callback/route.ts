import { NextResponse, type NextRequest } from 'next/server';
import { recordWebhook, saveAccountingConnection } from '@rental/db';
import { exchangeQboCode, qboClient, quickbooksConfigured, quickbooksEnvironment, readQboState } from '@rental/payments';
import { requireSettingsAccess } from '@/server/context';
import { db } from '@/server/db';
import { reportError } from '@/server/log';

export const dynamic = 'force-dynamic';

/**
 * Back from Intuit's "Connect to QuickBooks" page. The state must be ours (signed, under 10 minutes, used once) and name
 * the person signed in here, who must still manage this workspace's settings. Then the one-time code becomes tokens.
 */
export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const state = readQboState(q.get('state'));
  const back = (slug: string | null, result: string) => NextResponse.redirect(new URL(slug ? `/${slug}/settings/accounting?qbo=${result}` : '/', request.nextUrl.origin));
  if (!state) return back(null, 'expired');
  if (q.get('error')) return back(state.slug, q.get('error') === 'access_denied' ? 'cancelled' : 'failed');
  const code = q.get('code');
  const realmId = q.get('realmId');
  if (!code || !realmId || !/^\d{1,30}$/.test(realmId) || !quickbooksConfigured()) return back(state.slug, 'failed');
  try {
    const ctx = await requireSettingsAccess(state.slug);
    if (ctx.tenant.id !== state.tenantId || ctx.user.id !== state.userId) return back(state.slug, 'failed');
    if (!(await recordWebhook(db, 'qbo-connect-state', state.nonce, { tenant: state.tenantId }))) return back(state.slug, 'expired');
    const base = process.env.APP_URL || process.env.BETTER_AUTH_URL || request.nextUrl.origin;
    const t = await exchangeQboCode(code, `${base}/api/quickbooks/callback`);
    const env = quickbooksEnvironment();
    const companyName = await qboClient({ env, realmId, token: async () => t.accessToken }).companyName().catch(() => null);
    await saveAccountingConnection(db, ctx.tenant.id, ctx.actor, { environment: env, realmId, companyName, ...t });
    return back(state.slug, 'connected');
  } catch (e) {
    reportError(e, { routeType: 'route', requestId: request.headers.get('x-request-id') });
    return back(state.slug, 'failed');
  }
}
