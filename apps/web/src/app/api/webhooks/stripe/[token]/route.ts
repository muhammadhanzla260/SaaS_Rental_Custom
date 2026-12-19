import { stripeAccountSecrets, stripeWebhookTarget, touchStripeAccount } from '@rental/db';
import { handleStripeEvent, StripeSignatureError, verifyStripeEvent } from '@rental/payments';
import { db } from '@/server/db';
import { reportError } from '@rental/platform';

export const dynamic = 'force-dynamic';

const MAX_BODY = 256 * 1024;

/**
 * Stripe webhooks for an account connected with its own API keys (payment plan, release 2). The token in the
 * address names exactly one card account; the event must carry a valid signature for that account's signing
 * secret, or nothing is read. Each event is stored once, so Stripe's resends are answered 200 and change nothing.
 */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const target = await stripeWebhookTarget(db, token);
  if (!target) return new Response('Unknown webhook address', { status: 404 });
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY) return new Response('Too large', { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return new Response('Too large', { status: 413 });
  const secrets = await stripeAccountSecrets(db, target.tenantId, target.accountId);
  if (!secrets?.webhookSecret) return new Response('Signing secret not set for this account', { status: 503 });
  try {
    const event = verifyStripeEvent(raw, request.headers.get('stripe-signature'), secrets.webhookSecret);
    const r = await handleStripeEvent(db, target.tenantId, event);
    await touchStripeAccount(db, target.tenantId, target.accountId).catch(() => {});
    return Response.json({ received: true, duplicate: r.duplicate, result: r.result });
  } catch (e) {
    if (e instanceof StripeSignatureError) return new Response('Bad signature', { status: 400 });
    reportError(e, { routeType: 'webhook', requestId: request.headers.get('x-request-id') });
    return new Response('Error', { status: 500 });
  }
}
