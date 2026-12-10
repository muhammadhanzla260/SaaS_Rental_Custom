/**
 * Stripe webhooks for the event side (payment plan, release 2). Stripe tells us the moment a card payment
 * succeeds, a refund is made in the Stripe dashboard, or a customer disputes a charge. Each event is checked
 * against the account's signing secret, stored once (a resend changes nothing) and then applied with the same
 * code the 15-minute reconcile job uses, so the two can never disagree.
 */
import Stripe from 'stripe';
import { alertPayment, findGatewayPayment, recordGatewayRefund, type Db } from '@rental/db';
import { markWebhook, recordWebhook, releaseWebhook } from '@rental/platform';
import { settleIntent } from './flows';

/** Only the signature check: no API key is needed for it. */
const verifier = new Stripe('sk_test_signature_check_only', { maxNetworkRetries: 0 });

export class StripeSignatureError extends Error {}

/** Check the Stripe-Signature header against the raw body. Throws StripeSignatureError when it can't be trusted. */
export function verifyStripeEvent(rawBody: string, signature: string | null | undefined, secret: string): Stripe.Event {
  if (!signature) throw new StripeSignatureError('Missing Stripe-Signature header');
  try {
    return verifier.webhooks.constructEvent(rawBody, signature, secret, 300);
  } catch (e) {
    throw new StripeSignatureError((e as Error).message);
  }
}

const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;
const intentOf = (x: string | { id: string } | null | undefined) => (typeof x === 'string' ? x : x?.id ?? null);

/** Apply one verified event for one workspace. Returns what happened, in words, for the event log. */
export async function applyStripeEvent(db: Db, tenantId: string, event: Stripe.Event): Promise<string> {
  switch (event.type) {
    case 'payment_intent.succeeded': {
      const i = event.data.object as Stripe.PaymentIntent;
      // Only intents this workspace made (our metadata); anything else on the account is not ours to book.
      if (i.metadata?.tenant_id !== tenantId || !i.metadata?.order_id) return 'not one of ours';
      if (await findGatewayPayment(db, tenantId, i.id)) return 'already recorded';
      const r = await settleIntent(db, tenantId, i.metadata.order_id, i.id, i.metadata.purpose ?? '');
      if (!r) return 'order not found';
      return 'ok' in r && !r.ok ? `not recorded: ${r.error}` : 'payment recorded';
    }
    case 'charge.refunded': {
      const c = event.data.object as Stripe.Charge;
      const intent = intentOf(c.payment_intent);
      if (!intent) return 'no payment intent';
      let n = 0;
      for (const r of c.refunds?.data ?? []) {
        // Our own refunds are recorded where they are made; these are the ones made in Stripe.
        if (r.metadata?.source === 'tentpole' || r.status !== 'succeeded') continue;
        if (await recordGatewayRefund(db, tenantId, { paymentRef: intent, ref: r.id, amountCents: r.amount, reason: r.reason?.replace(/_/g, ' ') ?? 'refunded in Stripe' })) n++;
      }
      return n ? `${n} refund(s) recorded` : 'no new refunds';
    }
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed': {
      const d = event.data.object as Stripe.Dispute;
      const intent = intentOf(d.payment_intent);
      const pay = intent ? await findGatewayPayment(db, tenantId, intent) : null;
      if (!pay) return 'dispute on a payment we do not know';
      const what = event.type === 'charge.dispute.closed'
        ? `The dispute on card payment ${pay.number} (${dollars(d.amount)}) is closed: ${d.status.replace(/_/g, ' ')}.`
        : `The customer disputed the ${dollars(d.amount)} card payment ${pay.number} with their bank (reason: ${d.reason.replace(/_/g, ' ')}; status: ${d.status.replace(/_/g, ' ')}). Answer it in your Stripe dashboard before the deadline.`;
      await alertPayment(db, tenantId, pay.orderId, `dispute:${d.id}:${d.status}`, what);
      return `dispute ${d.status}`;
    }
    default:
      return `ignored ${event.type}`;
  }
}

/** Store once, apply, mark. A failure releases the event so Stripe's retry processes it. */
export async function handleStripeEvent(db: Db, tenantId: string, event: Stripe.Event) {
  // Keep what we store small: the id and type are enough to recognise a resend.
  // Event ids are unique per Stripe account, not across accounts: keep them apart per workspace (QA JG-06).
  const key = `${tenantId}:${event.id}`;
  const first = await recordWebhook(db, 'stripe', key, { type: event.type, account: event.account ?? null, object: (event.data.object as { id?: string }).id ?? null });
  if (!first) return { duplicate: true as const, result: 'already processed' };
  try {
    const result = await applyStripeEvent(db, tenantId, event);
    await markWebhook(db, 'stripe', key, tenantId, result);
    return { duplicate: false as const, result };
  } catch (e) {
    await releaseWebhook(db, 'stripe', key).catch(() => {});
    throw e;
  }
}
