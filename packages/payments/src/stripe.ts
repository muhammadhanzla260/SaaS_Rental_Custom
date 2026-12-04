/**
 * Stripe, per workspace (each one connects its own account; keys are decrypted
 * server-side only). Card numbers never reach our servers: the browser talks to
 * Stripe's Payment Element, and we only see ids, the brand and the last 4 digits.
 */
import Stripe from 'stripe';

const clients = new Map<string, Stripe>();

/** A client for one account: pasted keys, or the platform key acting on a Connect account (`account` = acct_…). */
export function stripeClient(secret: string, account?: string | null) {
  const key = `${secret}|${account ?? ''}`;
  let c = clients.get(key);
  if (!c) {
    c = new Stripe(secret, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'Rent Hatch' }, ...(account ? { stripeAccount: account } : {}) });
    clients.set(key, c);
  }
  return c;
}

export type CardInfo = { brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null };

export async function ensureStripeCustomer(stripe: Stripe, existingId: string | null, who: { name: string; email: string | null; phone: string | null; ref: string }) {
  if (existingId) return existingId;
  const c = await stripe.customers.create(
    { name: who.name, email: who.email ?? undefined, phone: who.phone ?? undefined, metadata: { tentpole_customer: who.ref } },
    { idempotencyKey: `customer:${who.ref}` },
  );
  return c.id;
}

export async function createIntent(
  stripe: Stripe,
  p: { amountCents: number; currency: string; customerId: string; saveCard: boolean; description: string; metadata: Record<string, string>; idempotencyKey: string; methods?: string[] },
) {
  const intent = await stripe.paymentIntents.create(
    {
      amount: p.amountCents,
      currency: p.currency.toLowerCase(),
      customer: p.customerId,
      allowed_payment_method_types: (p.methods ?? ['card']) as Stripe.PaymentIntentCreateParams.AllowedPaymentMethodType[],
      setup_future_usage: p.saveCard ? 'off_session' : undefined,
      description: p.description,
      metadata: p.metadata,
    },
    { idempotencyKey: p.idempotencyKey },
  );
  return { id: intent.id, clientSecret: intent.client_secret! };
}

/** The intent as Stripe has it (never trust what the browser says happened). */
export async function readIntent(stripe: Stripe, id: string) {
  const i = await stripe.paymentIntents.retrieve(id, { expand: ['payment_method', 'latest_charge'] });
  const pm = typeof i.payment_method === 'object' ? i.payment_method : null;
  const card: CardInfo = { brand: pm?.card?.brand ?? null, last4: pm?.card?.last4 ?? null, expMonth: pm?.card?.exp_month ?? null, expYear: pm?.card?.exp_year ?? null };
  return {
    id: i.id,
    status: i.status,
    amountCents: i.amount_received || i.amount,
    currency: i.currency,
    metadata: i.metadata,
    customerId: typeof i.customer === 'string' ? i.customer : i.customer?.id ?? null,
    paymentMethodId: pm?.id ?? (typeof i.payment_method === 'string' ? i.payment_method : null),
    savedForLater: i.setup_future_usage === 'off_session',
    card,
    created: new Date(i.created * 1000),
  };
}

export type ChargeResult = { ok: true; intentId: string; card: CardInfo } | { ok: false; declined: boolean; message: string; intentId?: string };

/** Charge a saved card without the customer present (event-day balance). */
export async function chargeSaved(
  stripe: Stripe,
  p: { amountCents: number; currency: string; customerId: string; paymentMethodId: string; description: string; metadata: Record<string, string>; idempotencyKey: string },
): Promise<ChargeResult> {
  try {
    const i = await stripe.paymentIntents.create(
      {
        amount: p.amountCents, currency: p.currency.toLowerCase(), customer: p.customerId, payment_method: p.paymentMethodId, off_session: true, confirm: true,
        description: p.description, metadata: p.metadata,
      },
      { idempotencyKey: p.idempotencyKey },
    );
    if (i.status !== 'succeeded') {
      const message = i.status === 'requires_action' ? 'The bank asked the customer to approve this payment.' : `The payment did not go through (${i.status.replace(/_/g, ' ')}).`;
      return { ok: false, declined: true, message, intentId: i.id };
    }
    const r = await readIntent(stripe, i.id);
    return { ok: true, intentId: i.id, card: r.card };
  } catch (e) {
    const err = e as { type?: string; message?: string; code?: string; raw?: { payment_intent?: { id?: string } } };
    const declined = err.type === 'StripeCardError' || err.code === 'authentication_required';
    return { ok: false, declined, message: err.message ?? 'The charge failed.', intentId: err.raw?.payment_intent?.id };
  }
}

/**
 * Refund a card payment (all of it, or `amountCents`). Returns the gateway's refund id.
 * `rowId` is our refunds row written before the call: it is the idempotency key, so asking
 * again can never refund twice. Our refunds are marked, so the reconciler leaves them alone.
 */
export async function refundIntent(stripe: Stripe, intentId: string, reason: string, amountCents?: number, rowId?: string) {
  const r = await stripe.refunds.create(
    {
      payment_intent: intentId, ...(amountCents ? { amount: amountCents } : {}), reason: 'requested_by_customer',
      metadata: { note: reason.slice(0, 400), source: 'tentpole', ...(rowId ? { refund_row: rowId } : {}) },
    },
    { idempotencyKey: rowId ? `refund-row:${rowId}` : `refund:${intentId}:${amountCents ?? 'all'}` },
  );
  return r.id;
}

/** Refunds Stripe has already made for a payment that came from our refunds row (a retry after a crash). */
export async function refundForRow(stripe: Stripe, intentId: string, rowId: string) {
  const list = await stripe.refunds.list({ payment_intent: intentId, limit: 100 });
  return list.data.find((r) => r.metadata?.refund_row === rowId && r.status !== 'failed' && r.status !== 'canceled')?.id ?? null;
}

/** The PaymentIntents made for an order (Stripe search, which can be a minute behind). */
export async function orderIntents(stripe: Stripe, orderId: string) {
  try {
    return (await stripe.paymentIntents.search({ query: `metadata['order_id']:'${orderId}'`, limit: 50 })).data;
  } catch {
    return [];
  }
}

/** Close a pay form's PaymentIntent that is no longer needed (the balance was paid another way). */
export async function cancelIntent(stripe: Stripe, id: string) {
  try {
    await stripe.paymentIntents.cancel(id);
  } catch {
    // Already confirmed or cancelled: nothing to do.
  }
}

/** Check a secret key before saving it (Settings → Connect). */
export async function verifyStripeKey(secret: string) {
  try {
    const acct = await stripeClient(secret).accounts.retrieve(null);
    return { ok: true as const, account: acct.settings?.dashboard?.display_name ?? acct.business_profile?.name ?? acct.id };
  } catch (e) {
    return { ok: false as const, message: (e as Error).message };
  }
}
