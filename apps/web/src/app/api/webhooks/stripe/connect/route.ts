import { disconnectStripeAccount, stripeConnectTarget, touchStripeAccount } from '@rental/db';
import { handleStripeEvent, StripeSignatureError, verifyStripeEvent } from '@rental/payments';
import { db } from '@/server/db';
import { reportError } from '@rental/platform';

export const dynamic = 'force-dynamic';

const MAX_BODY = 256 * 1024;

/**
 * The platform's Stripe webhook for accounts linked with Connect with Stripe (payment plan, release 2). One address
 * for every workspace: each event names the account (acct_…), which names exactly one workspace. The signature is
 * checked against STRIPE_WEBHOOK_SECRET_CONNECT before anything is read.
 */
export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET_CONNECT?.trim();
  if (!secret) return new Response('Connect webhooks are not configured', { status: 503 });
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY) return new Response('Too large', { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return new Response('Too large', { status: 413 });
  try {
    const event = verifyStripeEvent(raw, request.headers.get('stripe-signature'), secret);
    const target = event.account ? await stripeConnectTarget(db, event.account) : null;
    if (!target) return Response.json({ received: true, result: 'unknown account' });
    if (event.type === 'account.application.deauthorized') {
      // The owner removed Rent Hatch in their Stripe dashboard: stop using the account.
      await disconnectStripeAccount(db, target.tenantId, { type: 'system' }, target.accountId, 'stripe');
      return Response.json({ received: true, result: 'disconnected' });
    }
    const r = await handleStripeEvent(db, target.tenantId, event);
    await touchStripeAccount(db, target.tenantId, target.accountId).catch(() => {});
    return Response.json({ received: true, duplicate: r.duplicate, result: r.result });
  } catch (e) {
    if (e instanceof StripeSignatureError) return new Response('Bad signature', { status: 400 });
    reportError(e, { routeType: 'webhook', requestId: request.headers.get('x-request-id') });
    return new Response('Error', { status: 500 });
  }
}
